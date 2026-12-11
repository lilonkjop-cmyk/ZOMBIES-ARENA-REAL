#!/usr/bin/env python3
"""geobake -- bakes the data the game's custom maps download (see tools/geobake/README.md).

Zombies Aren't Real ships this script as maps/geobake.py: it is the "method of making" the
custom-map data that the data's license, the Open Database License (ODbL, section 4.6),
asks to be offered to everyone who gets the data.

The game turns a typed postal code (plus optional cross streets) into a playable campaign
by downloading two kinds of static file from `custom.data_url` (config.ini):

  postal/<CC>.tsv.gz        one row per postal code: its busiest spot, extent and size
  tiles/13/<x>/<y>.ztl      the buildings, roads, water, parks and places (shops, police
                            stations, hospitals ...) of one zoom-13 web-map tile (about
                            2-4 km across), in the game's own compact format
  tiles/13/idx/<cx>_<cy>.bin which of a 64x64 block of tiles exist (a 512-byte bitset)

This script builds all of it from open data:

  * Overture Maps (buildings, roads, water, parks) -- ODbL; read straight from Overture's
    public release (--release), whose sources are listed at
    https://docs.overturemaps.org/attribution/
  * Overture Maps places (what each business or service is: its category and location) --
    CDLA Permissive 2.0, Foursquare's part Apache 2.0, AllThePlaces' part CC0
  * US Census ZCTA boundaries (US zip-code areas) -- public domain
  * GeoNames postal codes (every country but the US, and US zip names) -- CC BY 4.0
  * Natural Earth country outlines (which land is covered) -- public domain

It needs Python 3.9+ with `pip install duckdb numpy shapely pyarrow`, and the three
non-Overture inputs downloaded into <root>/src (geodata/src by default):

  allCountries.txt              unzipped from https://download.geonames.org/export/zip/allCountries.zip
  cb_2020_us_zcta520_500k.zip   https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_zcta520_500k.zip
  ne_10m_admin_0_countries.zip  https://naciscdn.org/naturalearth/10m/cultural/ne_10m_admin_0_countries.zip

Steps (run in order; each is resumable and skips work already done):

  geobake.py coverage   which zoom-13 tiles to bake: every country but the conflict
                        zones (LEFT_OUT), or the --countries picked, +9 km
  geobake.py mirror     (optional, needs --mirror) download every Overture file the bake
                        reads into a local copy first, many at a time, so `tiles` and every
                        later re-bake of the same release read from disk
  geobake.py tiles      read Overture file by file (from --mirror, or downloaded and deleted
                        after use), cut it into tiles, write .ztl files
  geobake.py postal     postal-code areas, their busiest spots, the per-country indexes
  geobake.py towns      place names for the search box, per country, and the world index
  geobake.py world      (re)build just the world index from the towns files already baked
                        (or --into's): seconds, no download
  geobake.py meta       manifest.json, countries.tsv, the license/attribution files
  geobake.py merge      fold this bake (one region of a bake done region by region:
                        vps/world.sh) into the hosted version's indexes (--into)
  geobake.py prune      delete baked tiles the coverage no longer holds (after a country
                        is taken out: `coverage --force`, then `prune`, `postal`, `meta`)
  geobake.py check      counts and sizes of what is baked

`geobake.py all` runs the four build steps. `--only-bbox W,S,E,N` restricts every step to
a box, for a quick test bake of one city. Work files go in <root>/work/<release>, the
output in <root>/out/<DATA_VERSION>.

The .ztl layout is documented at the top of src/map/geodata.odin (the reader) and in
write_tile() below (the writer); they must change together, with the version number.
"""

import argparse
import concurrent.futures as cf
import gzip
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import time
import unicodedata
import urllib.request
import zipfile

import numpy as np

# --- constants shared with the game (src/map/geodata.odin) -----------------------------

Z = 13                 # tile zoom the game downloads
CZ = 7                 # zoom of the index blocks: a block is 64 x 64 zoom-13 tiles
SHIFT = Z - CZ         # 6
QPD = 1_000_000        # coordinate units per degree (1e-6 degree, ~11 cm)
TILE_MAGIC = b"ZTL1"
TILE_VERSION = 1
SUB = 16               # density grid: 16 x 16 cells per tile (~150-250 m each)

SEC_BUILDINGS, SEC_ROADS, SEC_WATER_AREAS, SEC_WATER_LINES, SEC_GREEN, SEC_NAMES = 1, 2, 3, 4, 5, 6
SEC_BUILDING_ATTRS = 7
SEC_PLACES = 8

# Places (section 8). A place is kept when Overture is at least this sure it exists
# (`confidence`, 0..1) and it isn't marked permanently closed; --place-min-confidence
# overrides it. Its category is Overture's taxonomy path, the levels joined by "/"
# (shopping/specialty_store/pharmacy_and_drug_store/pharmacy): the last level is the
# exact kind, the first ones group it.
PLACE_MIN_CONFIDENCE = 0.5

# Building attributes (section 7). Byte values are the game's Building_Kind and
# Roof_Shape enums (src/map/osm.odin); 0 = unknown. Heights are stored in decimeters, and
# a building with only a floor count gets METERS_PER_FLOOR a floor (the game's guess too).
BUILDING_KIND = {
    "residential": 1, "commercial": 2, "industrial": 3, "education": 4, "medical": 5,
    "religious": 6, "civic": 7, "transportation": 8, "entertainment": 9, "agricultural": 10,
    "military": 11, "service": 12, "outbuilding": 13,
}
ROOF_SHAPE = {
    "flat": 1, "skillion": 2, "gabled": 3, "half_hipped": 4, "hipped": 5, "pyramidal": 6,
    "gambrel": 7, "mansard": 8, "saltbox": 9, "sawtooth": 10, "dome": 11, "onion": 12,
    "round": 13, "spherical": 14,
}
METERS_PER_FLOOR = 3.0

# How far past a country's coast / border to bake, in meters. A campaign's biggest stage
# is a circle of NY's final-stage area (191 km^2, radius 7.8 km) plus the 800 m the game
# keeps loaded past a play area, so a postal code on a border still has its whole circle.
COVER_BUFFER_M = 9000

DATA_VERSION = "v2"  # v2: places (section 8) and Overture 2026-09-23.1; v1 is still hosted for older builds

# The bake covers every country in Natural Earth's outlines (`--countries` picks a part of
# them, for a bake done in chunks) except LEFT_OUT and NOT_BAKED. The US's zips come from
# the Census (Puerto Rico's are in the US list); every other country's postal codes are
# GeoNames' (a country GeoNames has none for can still be found by its place names).
US_COUNTRIES = ["US", "PR"]
# The first bake's countries (v2 as first hosted): the US and Europe -- the EU, EEA/EFTA, the
# UK and its crown dependencies, the microstates, and the Balkans and eastern neighbors
# GeoNames has postal codes for. `--countries ...,-first` leaves them out of a later chunk.
EU_COUNTRIES = (
    "AT BE BG HR CY CZ DK EE FI FR DE HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE "
    "IS LI NO CH GB AD MC SM AX FO GI IM JE GG AL MK RS MD"
).split()
# Countries taken out of the bake: `coverage` bakes no tile of their own and also drops every
# tile whose centre is inside one, which a covered neighbor's COVER_BUFFER_M would otherwise
# reach into (a map near the border stops at it), and `postal` / `towns` delete the index a
# past bake wrote for one.
LEFT_OUT = "IR KP CU SY".split()
# Natural Earth areas with no country code (ISO_A2_EH -99), by ADMIN name, left out like a
# LEFT_OUT country. None now (Somaliland and the Siachen Glacier were put back 2026-11-15).
LEFT_OUT_AREAS = []
# Parts of a covered country left out like a LEFT_OUT one, by the ISO 3166-2 code in Natural
# Earth's provinces (ne_10m_admin_1_states_provinces.zip in --src); `postal` and `towns` drop
# the codes and places inside them. None now (Ukraine's Crimea, Sevastopol, Donetsk and
# Luhansk, "UA-43 UA-40 UA-14 UA-09", were put back 2026-11-15).
LEFT_OUT_REGIONS = []
# Not baked for want of anyone to play there.
NOT_BAKED = ["AQ"]  # Antarctica


COUNTRY_NAMES = {
    "US": "United States", "PR": "Puerto Rico", "AT": "Austria", "BE": "Belgium", "BG": "Bulgaria",
    "HR": "Croatia", "CY": "Cyprus", "CZ": "Czechia", "DK": "Denmark", "EE": "Estonia",
    "FI": "Finland", "FR": "France", "DE": "Germany", "HU": "Hungary", "IE": "Ireland",
    "IT": "Italy", "LV": "Latvia", "LT": "Lithuania", "LU": "Luxembourg", "MT": "Malta",
    "NL": "Netherlands", "PL": "Poland", "PT": "Portugal", "RO": "Romania", "SK": "Slovakia",
    "SI": "Slovenia", "ES": "Spain", "SE": "Sweden", "IS": "Iceland", "LI": "Liechtenstein",
    "NO": "Norway", "CH": "Switzerland", "GB": "United Kingdom", "AD": "Andorra", "MC": "Monaco",
    "SM": "San Marino", "AX": "Aland Islands", "FO": "Faroe Islands",
    "GI": "Gibraltar", "IM": "Isle of Man", "JE": "Jersey", "GG": "Guernsey", "AL": "Albania",
    "MK": "North Macedonia", "RS": "Serbia", "MD": "Moldova", "UA": "Ukraine",
}

# Overture road classes -> the byte stored per road (the game maps it to a width).
ROAD_CLASS = {
    "motorway": 1, "trunk": 2, "primary": 3, "secondary": 4, "tertiary": 5, "residential": 6,
    "living_street": 7, "unclassified": 8, "service": 9, "pedestrian": 10, "footway": 11,
    "steps": 12, "path": 13, "track": 14, "cycleway": 15, "bridleway": 16, "unknown": 17,
}
FLAG_BRIDGE, FLAG_TUNNEL = 1, 2

# Water polygons kept as hard water (subtype -> classes; None = every class).
WATER_AREA = {
    "ocean": None, "lake": None, "river": None, "reservoir": None, "pond": None, "canal": None,
    "stream": None, "water": {"water", "dock", "tidal_channel", "fairway"}, "physical": {"bay", "strait"},
}
# Water centerlines kept, with the width code the game maps (1 river 14 m, 2 canal 8 m, 3 stream 4 m).
WATER_LINE = {("river", "river"): 1, ("canal", "canal"): 2, ("stream", "stream"): 3}

GREEN_GRASS, GREEN_FOREST = 0, 1
LAND_USE_GREEN = {
    "park": None, "cemetery": None,
    "managed": {"grass"}, "horticulture": {"garden", "flowerbed", "allotments", "orchard"},
    "recreation": {"pitch", "playground", "recreation_ground", "track"},
    "golf": {"fairway", "green", "tee", "rough", "golf_course"},
    "agriculture": {"meadow"},
}
LAND_GREEN = {"forest": GREEN_FOREST, "grass": GREEN_GRASS, "shrub": GREEN_GRASS}

THEMES = {  # name -> (Overture theme/type, columns read)
    "buildings": ("buildings/building", ["bbox", "geometry", "is_underground", "subtype", "height", "num_floors", "roof_shape"]),
    "roads": ("transportation/segment", ["id", "subtype", "class", "names", "road_flags", "bbox", "geometry"]),
    "water": ("base/water", ["subtype", "class", "is_intermittent", "bbox", "geometry"]),
    "land_use": ("base/land_use", ["subtype", "class", "bbox", "geometry"]),
    "land": ("base/land", ["subtype", "class", "bbox", "geometry"]),
    "places": ("places/place", ["bbox", "operating_status", "confidence", "taxonomy"]),
}

# A water/park polygon spanning more tiles than this is clipped per tile; smaller ones are
# stored whole in every tile they touch (duplicates overlap harmlessly: water rasterizes to
# the same cells, parks are opaque fills).
CLIP_OVER_TILES = 4
CLIP_PAD_DEG = 0.0004   # clip boxes overlap by ~40 m so pieces from neighbors meet with no gap

# --- small helpers ---------------------------------------------------------------------


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def tiles_of(lon, lat, z=Z):
    """lon/lat (numpy) -> integer web-map tile x, y at zoom z (y counts down from the north)."""
    n = 1 << z
    x = np.floor((np.asarray(lon, np.float64) + 180.0) / 360.0 * n)
    lr = np.radians(np.clip(np.asarray(lat, np.float64), -85.0511, 85.0511))
    y = np.floor((1.0 - np.log(np.tan(lr) + 1.0 / np.cos(lr)) / math.pi) / 2.0 * n)
    return np.clip(x, 0, n - 1).astype(np.int64), np.clip(y, 0, n - 1).astype(np.int64)


def tile_frac(lon, lat, z=Z):
    """Like tiles_of but the unfloored (fractional) tile coordinates."""
    n = 1 << z
    x = (np.asarray(lon, np.float64) + 180.0) / 360.0 * n
    lr = np.radians(np.clip(np.asarray(lat, np.float64), -85.0511, 85.0511))
    y = (1.0 - np.log(np.tan(lr) + 1.0 / np.cos(lr)) / math.pi) / 2.0 * n
    return x, y


def tile_bounds(tx, ty, z=Z):
    """Tile x, y -> (west, south, east, north) in degrees."""
    n = float(1 << z)
    tx = np.asarray(tx, np.float64)
    ty = np.asarray(ty, np.float64)
    w = tx / n * 360.0 - 180.0
    e = (tx + 1) / n * 360.0 - 180.0
    nlat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * ty / n))))
    slat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (ty + 1) / n))))
    return w, slat, e, nlat


def gather_ranges(starts, counts):
    """Concatenated indices of the ranges [starts[i], starts[i]+counts[i])."""
    counts = np.asarray(counts, np.int64)
    total = int(counts.sum())
    if total == 0:
        return np.zeros(0, np.int64)
    before = np.concatenate([[0], np.cumsum(counts)[:-1]])
    return np.arange(total, dtype=np.int64) + np.repeat(np.asarray(starts, np.int64) - before, counts)


def ascii_fold(s):
    """ASCII-only version of a name (the game's bitmap font is ASCII)."""
    if not s:
        return ""
    s = s.replace("ß", "ss").replace("ẞ", "SS").replace("æ", "ae").replace("Æ", "AE")
    s = s.replace("ø", "o").replace("Ø", "O").replace("œ", "oe").replace("Œ", "OE")
    s = s.replace("ł", "l").replace("Ł", "L").replace("đ", "d").replace("Đ", "D").replace("ı", "i")
    s = s.replace("þ", "th").replace("Þ", "Th").replace("ð", "d").replace("Ð", "D")
    s = unicodedata.normalize("NFKD", s)
    out = "".join(c for c in s if not unicodedata.combining(c))
    return out.encode("ascii", "ignore").decode("ascii").strip()


# Cyrillic and Greek to Latin letters, for a place whose name is in one of them and that has
# no English name (a village: every city has one): without it the name folds to nothing and
# the place is left out. One table for every Cyrillic country, close to the usual romanization
# (Russian's BGN/PCGN), with the national ones' own letters (Serbian, Macedonian, Ukrainian);
# a country's own use of a shared letter goes in TRANSLIT_COUNTRY. Greek is ELOT 743's.
TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z",
    "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r",
    "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh",
    "щ": "shch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
    "ђ": "dj", "ј": "j", "љ": "lj", "њ": "nj", "ћ": "c", "џ": "dz", "ѓ": "gj", "ќ": "kj",
    "ѕ": "dz", "є": "ye", "і": "i", "ї": "yi", "ґ": "g", "ў": "u",
    "α": "a", "β": "v", "γ": "g", "δ": "d", "ε": "e", "ζ": "z", "η": "i", "θ": "th", "ι": "i",
    "κ": "k", "λ": "l", "μ": "m", "ν": "n", "ξ": "x", "ο": "o", "π": "p", "ρ": "r", "σ": "s",
    "ς": "s", "τ": "t", "υ": "y", "φ": "f", "χ": "ch", "ψ": "ps", "ω": "o",
}
TRANSLIT_COUNTRY = {
    # Serbian and Macedonian Latin spell these letters with one letter (č, ž, š ... folded).
    "RS": {"ж": "z", "х": "h", "ц": "c", "ч": "c", "ш": "s", "ј": "j"},
    "MK": {"ж": "z", "х": "h", "ц": "c", "ч": "c", "ш": "s", "ј": "j"},
    "ME": {"ж": "z", "х": "h", "ц": "c", "ч": "c", "ш": "s", "ј": "j"},
    "BA": {"ж": "z", "х": "h", "ц": "c", "ч": "c", "ш": "s", "ј": "j"},
    "BG": {"х": "h", "щ": "sht", "ъ": "a", "й": "y", "ю": "yu", "я": "ya"},
    "UA": {"г": "h", "и": "y", "ї": "i"},
}


def transliterate(s, cc=""):
    """s with its Cyrillic and Greek letters in Latin ones (a capital keeps its first letter
    capital), then ascii_fold-ed. An accented Greek letter (ά) takes its bare letter's."""
    if not s:
        return ""
    s = unicodedata.normalize("NFC", s)
    for gr, lat in (("ου", "ou"), ("ού", "ou"), ("Ου", "Ou"), ("Ού", "Ou"), ("ΟΥ", "OU")):
        s = s.replace(gr, lat)  # Greek's one digraph read as one sound
    own = TRANSLIT_COUNTRY.get(cc, {})
    out = []
    for ch in s:
        low = ch.lower()
        lat = own.get(low, TRANSLIT.get(low))
        if lat is None:  # an accented Greek letter (ώ): its bare letter's
            base = unicodedata.normalize("NFD", low)[0]
            lat = own.get(base, TRANSLIT.get(base))
        if lat is None:
            out.append(ch)
        elif ch != low and lat:
            out.append(lat[0].upper() + lat[1:])
        else:
            out.append(lat)
    return ascii_fold("".join(out))


def norm_code(cc, code):
    """The postal-code form the game compares: upper case, no spaces or dashes, and no
    leading country prefix (LV-1001 -> 1001, L-1111 -> 1111, MD-2000 -> 2000). Mirrored by
    postal_normalize in src/map/geodata.odin."""
    s = "".join(ch for ch in code.upper() if ch.isalnum())
    for p in (cc, cc[:1]):
        if len(s) > len(p) and s.startswith(p) and s[len(p)].isdigit():
            s = s[len(p):]
            break
    return s


def country_code_for_area(cc, raw):
    """The area-level code a raw GeoNames code belongs to, or None to drop it."""
    code = raw.strip()
    if "CEDEX" in code.upper():
        return None  # French business-delivery codes: same places as the regular codes
    if cc == "PT":
        code = code.split("-")[0]  # CP4: the 4-digit area (the 3-digit suffix is a street)
    return code


def run(cmd):
    return subprocess.run(cmd, check=True)


def curl_download(url, path, tries=6, size=None):
    """Download url to path with retries (resumes a partial file). With `size` (bytes, from
    Overture's file list) a download of any other length is thrown away and fetched again."""
    tmp = path + ".part"
    for attempt in range(tries):
        try:
            subprocess.run(
                ["curl", "-f", "-sS", "-L", "--retry", "5", "--retry-delay", "5", "--connect-timeout", "30",
                 "-C", "-", "-o", tmp, url],
                check=True,
            )
            if size and os.path.getsize(tmp) != size:
                got = os.path.getsize(tmp)
                os.remove(tmp)  # a short or overlong file: start it again from the beginning
                raise subprocess.CalledProcessError(0, "curl", f"got {got} bytes, expected {size}")
            os.replace(tmp, path)
            return
        except subprocess.CalledProcessError as ex:
            if ex.returncode == 33:  # range not satisfiable: the partial file is stale
                try:
                    os.remove(tmp)
                except OSError:
                    pass
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"download failed: {url}")


def fetch_json(url, tries=6):
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                return json.load(r)
        except Exception:
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"could not fetch {url}")


def duck():
    """A DuckDB connection with the spatial extension (for reading shapefiles)."""
    import duckdb
    con = duckdb.connect()
    ext = os.environ.get("GEOBAKE_DUCKDB_EXT")  # optional: a directory holding spatial.duckdb_extension
    if ext:
        con.execute(f"SET extension_directory='{ext}'")
        local = os.path.join(ext, "spatial.duckdb_extension")
        if os.path.exists(local):
            con.execute(f"INSTALL '{local}'")
        else:
            con.execute("INSTALL spatial")
    else:
        con.execute("INSTALL spatial")
    con.execute("LOAD spatial")
    return con


def read_shapefile(path_zip, workdir, attrs):
    """Unzip a shapefile and return (list of attribute tuples, numpy array of WKB)."""
    d = os.path.join(workdir, os.path.splitext(os.path.basename(path_zip))[0])
    if not os.path.isdir(d):
        with zipfile.ZipFile(path_zip) as z:
            z.extractall(d)
    shp = [f for f in os.listdir(d) if f.endswith(".shp")][0]
    con = duck()
    cols = ", ".join(attrs)
    rows = con.execute(f"SELECT {cols}, ST_AsWKB(geom) FROM ST_Read('{os.path.join(d, shp)}')").fetchall()
    return [r[:-1] for r in rows], np.array([bytes(r[-1]) for r in rows], dtype=object)


def ne_countries(a):
    """Natural Earth's country outlines: a list of (code, name, continent, subregion, geometry);
    the code is ISO_A2_EH, "-99" for the few areas with none (Northern Cyprus, Somaliland ...)."""
    import shapely
    attrs, wkb = read_shapefile(os.path.join(a.src, "ne_10m_admin_0_countries.zip"), a.work,
                                ["ISO_A2_EH", "ADMIN", "CONTINENT", "SUBREGION"])
    return [tuple(r) + (g,) for r, g in zip(attrs, shapely.from_wkb(wkb))]


_regions_cache = {}


def left_out_regions(a):
    """LEFT_OUT_REGIONS' outlines, unioned (None when the list is empty)."""
    import shapely
    if not LEFT_OUT_REGIONS:
        return None
    if "g" not in _regions_cache:
        attrs, wkb = read_shapefile(os.path.join(a.src, "ne_10m_admin_1_states_provinces.zip"), a.work, ["iso_3166_2"])
        gs = [g for (code,), g in zip(attrs, shapely.from_wkb(wkb)) if code in LEFT_OUT_REGIONS]
        found = len(gs)
        if found != len(LEFT_OUT_REGIONS):
            sys.exit(f"LEFT_OUT_REGIONS: found {found} of {len(LEFT_OUT_REGIONS)} in Natural Earth's provinces")
        g = shapely.make_valid(shapely.union_all(gs))
        shapely.prepare(g)
        _regions_cache["g"] = g
    return _regions_cache["g"]


def area_left_out(iso, admin):
    return iso in LEFT_OUT or iso in NOT_BAKED or admin in LEFT_OUT_AREAS


def selected_areas(a):
    """The Natural Earth rows this run bakes: every one `--countries` names (all by default),
    less the LEFT_OUT and NOT_BAKED ones. An item of --countries is a country code, a
    continent or a subregion as Natural Earth names them ("Africa", "South America",
    "Southern Asia"), an area's ADMIN name (for one with no code: "Somaliland"), or "first" (the first bake's US_COUNTRIES + EU_COUNTRIES); an item
    starting with "-" takes those away again ("Europe,-first")."""
    rows = ne_countries(a)
    first = set(US_COUNTRIES + EU_COUNTRIES)

    def match(item, r):
        it = item.lower()
        return it == "all" or (it == "first" and r[0] in first) or r[0].lower() == it or \
            r[1].lower() == it or r[2].lower() == it or r[3].lower() == it

    items = [s.strip() for s in (a.countries or "all").split(",") if s.strip()]
    known = {"all", "first"} | {r[0].lower() for r in rows} | {r[1].lower() for r in rows} | \
        {r[2].lower() for r in rows} | {r[3].lower() for r in rows}
    for it in items:
        if it.lstrip("-").lower() not in known:
            sys.exit(f"--countries: {it!r} is not a country code, continent or subregion Natural Earth knows")
    keep = []
    for r in rows:
        if area_left_out(r[0], r[1]):
            continue
        on = False
        for it in items:
            if it.startswith("-"):
                if match(it[1:], r):
                    on = False
            elif match(it, r):
                on = True
        if on:
            keep.append(r)
    return keep


def selected_countries(a):
    """The country codes this run makes postal and town indexes for."""
    cs = {r[0] for r in selected_areas(a) if r[0] != "-99"}
    if "US" in cs:
        cs.add("PR")  # Puerto Rico's zips are in the US list
    return cs


def bbox_filter(only):
    if not only:
        return None
    w, s, e, n = [float(v) for v in only.split(",")]
    return (w, s, e, n)


# --- step 1: coverage -------------------------------------------------------------------


def buffer_meters(geom, meters):
    """Buffer a lon/lat polygon by `meters` (longitude scaled by the part's own latitude)."""
    import shapely
    parts = shapely.get_parts(geom)
    out = []
    for p in parts:
        minx, miny, maxx, maxy = p.bounds
        k = math.cos(math.radians(min(80.0, max(abs(miny), abs(maxy)))))
        scaled = shapely.transform(p, lambda c: c * np.array([k, 1.0]))
        b = shapely.buffer(scaled, meters / 111320.0, quad_segs=3)
        out.append(shapely.transform(b, lambda c: c / np.array([k, 1.0])))
    return out


def step_coverage(a):
    import shapely
    work = a.work
    out_path = os.path.join(work, "coverage.npy")
    if os.path.exists(out_path) and not a.force:
        log("coverage: already built")
        return
    log("coverage: reading Natural Earth countries")
    picked = {r[1] for r in selected_areas(a)}
    parts = []
    left_out = []
    for iso, admin, _, _, g in ne_countries(a):
        if admin in picked:
            parts.extend(buffer_meters(g, COVER_BUFFER_M))
        elif iso in LEFT_OUT or admin in LEFT_OUT_AREAS:
            left_out.append(g)
    regions = left_out_regions(a)
    if regions is not None:
        left_out.append(regions)
    only = bbox_filter(a.only_bbox)
    if only:
        box = shapely.box(*only)
        parts = [p.intersection(box) for p in parts if p.intersects(box)]
        parts = [p for p in parts if not p.is_empty]
    log(f"coverage: {len(parts)} buffered land parts")
    tree = shapely.STRtree(parts)
    n = 1 << Z
    cov = np.zeros((n, n), dtype=bool)  # [x, y]
    # Candidate blocks: every block a part's bounding box touches.
    blocks = set()
    for p in parts:
        w, s, e, nn = p.bounds
        x0, y0 = tiles_of([w], [nn], CZ)
        x1, y1 = tiles_of([e], [s], CZ)
        for bx in range(int(x0[0]), int(x1[0]) + 1):
            for by in range(int(y0[0]), int(y1[0]) + 1):
                blocks.add((bx, by))
    log(f"coverage: testing {len(blocks)} blocks")
    txl, tyl = np.meshgrid(np.arange(64), np.arange(64), indexing="ij")
    txl = txl.ravel()
    tyl = tyl.ravel()
    for bx, by in sorted(blocks):
        tx = bx * 64 + txl
        ty = by * 64 + tyl
        w, s, e, nn = tile_bounds(tx, ty)
        boxes = shapely.box(w, s, e, nn)
        hit, _ = tree.query(boxes, predicate="intersects")
        if len(hit):
            cov[tx[hit], ty[hit]] = True
    if left_out:
        # The buffer of a covered neighbor reaches over the border: take back every tile
        # whose centre is inside a LEFT_OUT country (part by part: Russia's bounds span the
        # globe).
        dropped = 0
        for p in shapely.get_parts(shapely.union_all(left_out)):
            w, s, e, nn = p.bounds
            x0, y0 = tiles_of([w], [nn])
            x1, y1 = tiles_of([e], [s])
            tx, ty = np.meshgrid(np.arange(int(x0[0]), int(x1[0]) + 1), np.arange(int(y0[0]), int(y1[0]) + 1), indexing="ij")
            tx = tx.ravel()
            ty = ty.ravel()
            keep = cov[tx, ty]
            tx, ty = tx[keep], ty[keep]
            if not len(tx):
                continue
            tw, ts, te, tn = tile_bounds(tx, ty)
            inside = shapely.contains_xy(p, (tw + te) / 2, (ts + tn) / 2)
            cov[tx[inside], ty[inside]] = False
            dropped += int(inside.sum())
        log(f"coverage: left out {' '.join(LEFT_OUT + LEFT_OUT_REGIONS)}: {dropped} tiles dropped")
    for d in a.skip_idx:
        # Tiles an earlier bake (or chunk) already holds: this one bakes only the rest.
        skipped = 0
        for name in os.listdir(d):
            if not name.endswith(".bin"):
                continue
            bx, by = (int(v) for v in name[:-4].split("_"))
            bits = np.unpackbits(np.fromfile(os.path.join(d, name), np.uint8), bitorder="little")[:4096]
            ly, lx = np.divmod(np.flatnonzero(bits), 64)
            tx, ty = bx * 64 + lx, by * 64 + ly
            skipped += int(cov[tx, ty].sum())
            cov[tx, ty] = False
        log(f"coverage: {skipped} tiles already baked in {d}")
    np.save(out_path, cov)
    stale = os.path.join(work, "coverage_blocks.npy")
    if os.path.exists(stale):
        os.remove(stale)
    log(f"coverage: {int(cov.sum())} tiles in {len(blocks)} candidate blocks")


def load_coverage(work):
    return np.load(os.path.join(work, "coverage.npy"), mmap_mode="r")


_BLOCK_BOUNDS = None


def coverage_block_bounds(work):
    """(west, south, east, north) arrays of every block holding a covered tile."""
    global _BLOCK_BOUNDS
    if _BLOCK_BOUNDS is None:
        p = os.path.join(work, "coverage_blocks.npy")
        if os.path.exists(p):
            _BLOCK_BOUNDS = tuple(np.load(p))
        else:
            blocks = covered_blocks(load_coverage(work))
            bxs = np.array([b[0] for b in blocks]); bys = np.array([b[1] for b in blocks])
            w, s, e, n = tile_bounds(bxs, bys, CZ)
            np.save(p, np.stack([w, s, e, n]))
            _BLOCK_BOUNDS = (w, s, e, n)
    return _BLOCK_BOUNDS


# --- step 2: tiles ----------------------------------------------------------------------


def stac_files(a):
    """Overture's file list (with per-file extents) for the needed themes, cached."""
    path = os.path.join(a.work, f"stac_{a.release}.json")
    if os.path.exists(path):
        return json.load(open(path))
    res = {}
    for name, (tt, _) in THEMES.items():
        col = fetch_json(f"https://stac.overturemaps.org/{a.release}/{tt}/collection.json")
        items = [l["href"] for l in col["links"] if l.get("rel") == "item"]
        with cf.ThreadPoolExecutor(16) as ex:
            docs = list(ex.map(fetch_json, items))
        res[name] = [{"bbox": d["bbox"], "url": d["assets"]["aws"]["href"], "rows": d["properties"].get("num_rows"),
                      "size": d["assets"]["aws"].get("file:size")}
                     for d in docs]
        log(f"stac: {name} {len(items)} files")
    json.dump(res, open(path, "w"))
    return res


def mirror_path(mirror, url):
    """Where --mirror keeps an Overture file: Overture's own layout under the mirror folder,
    <mirror>/<release>/theme=<theme>/type=<type>/<file>.parquet, so the copy can also be
    queried directly (DuckDB: read_parquet('<mirror>/<release>/theme=places/type=place/*'))."""
    rel = url.split("/release/", 1)[1] if "/release/" in url else os.path.basename(url)
    return os.path.join(mirror, *rel.split("/"))


def mirror_has(path, size):
    """A mirrored file is usable when it exists and (if its size is known) is whole."""
    return os.path.exists(path) and (not size or os.path.getsize(path) == size)


class Frag:
    """Per-block accumulator of one theme's features from one input file."""

    def __init__(self):
        self.parts = {}  # block key -> list of dicts of arrays

    def add(self, block_keys, arrays):
        """arrays: dict of per-feature arrays plus 'npts' and 'xy' (xy is per point)."""
        order = np.argsort(block_keys, kind="stable")
        keys = block_keys[order]
        npts_all = arrays["npts"].astype(np.int64)
        npts = npts_all[order]
        starts = np.concatenate([[0], np.cumsum(npts_all)[:-1]])[order]
        xy_idx = gather_ranges(starts, npts)
        xy = arrays["xy"][xy_idx]
        feat = {k: (v[order] if isinstance(v, np.ndarray) else [v[i] for i in order])
                for k, v in arrays.items() if k not in ("xy",)}
        uniq, first = np.unique(keys, return_index=True)
        bounds = list(first) + [len(keys)]
        pt_off = np.concatenate([[0], np.cumsum(npts)]).astype(np.int64)
        for i, k in enumerate(uniq):
            lo, hi = bounds[i], bounds[i + 1]
            d = {kk: (vv[lo:hi] if isinstance(vv, np.ndarray) else vv[lo:hi]) for kk, vv in feat.items()}
            d["xy"] = xy[pt_off[lo]:pt_off[hi]]
            self.parts.setdefault(int(k), []).append(d)

    def write(self, root, theme, file_idx):
        for k, lst in self.parts.items():
            merged = {}
            for kk in lst[0].keys():
                if isinstance(lst[0][kk], np.ndarray):
                    merged[kk] = np.concatenate([d[kk] for d in lst])
                else:
                    merged[kk] = sum((d[kk] for d in lst), [])
            bx, by = k >> 16, k & 0xFFFF
            d = os.path.join(root, "frag", f"{bx}_{by}")
            os.makedirs(d, exist_ok=True)
            names = merged.pop("name", None)
            path = os.path.join(d, f"{theme}__{file_idx}.npz")
            tmp = path + ".tmp.npz"
            if names is not None:
                enc = [n.encode("utf-8") if n else b"" for n in names]
                merged["name_len"] = np.array([len(e) for e in enc], dtype=np.uint32)
                merged["name_blob"] = np.frombuffer(b"".join(enc), dtype=np.uint8) if enc else np.zeros(0, np.uint8)
            # Points delta-encoded within each ring, then zlib: ~4x smaller on disk, which
            # matters -- a whole-US+Europe bake holds every block's fragments until it runs
            # the assembly.
            merged["xy"] = ring_delta(merged["xy"], merged["npts"])
            np.savez_compressed(tmp, **merged)
            os.replace(tmp, path)


def ring_delta(xy, npts):
    """Absolute points -> deltas within each ring (the first point of a ring kept whole)."""
    npts = np.asarray(npts, np.int64)
    d = xy.astype(np.int32).copy()
    if len(d) > 1:
        d[1:] -= xy[:-1].astype(np.int32)
    starts = np.concatenate([[0], np.cumsum(npts)[:-1]]).astype(np.int64)
    if len(starts):
        d[starts[npts > 0]] = xy[starts[npts > 0]]
    return d


def ring_undelta(d, npts):
    """Inverse of ring_delta."""
    npts = np.asarray(npts, np.int64)
    if len(d) == 0:
        return d.astype(np.int32)
    c = np.cumsum(d.astype(np.int64), axis=0)
    starts = np.concatenate([[0], np.cumsum(npts)[:-1]]).astype(np.int64)
    nz = npts > 0
    base = c[starts[nz]] - d[starts[nz]].astype(np.int64)
    return (c - np.repeat(base, npts[nz], axis=0)).astype(np.int32)


def block_key(tx, ty):
    return ((tx >> SHIFT) << 16) | (ty >> SHIFT)


def ring_arrays(geoms_rings):
    """Coordinates of shapely LinearRings/LineStrings -> (npts per ring, xy int32 absolute,
    ring centroid lon, lat). Drops the closing duplicate vertex of closed rings."""
    import shapely
    coords, idx = shapely.get_coordinates(geoms_rings, return_index=True)
    n = len(geoms_rings)
    counts = np.bincount(idx, minlength=n).astype(np.int64)
    if len(coords):
        starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
        closed = np.zeros(n, bool)
        has = counts >= 2
        s = starts[has]
        e = starts[has] + counts[has] - 1
        closed[np.where(has)[0]] = np.all(coords[s] == coords[e], axis=1)
        drop = np.zeros(len(coords), bool)
        drop[(starts + counts - 1)[closed]] = True
        coords = coords[~drop]
        idx = idx[~drop]
        counts = counts - closed
    sx = np.bincount(idx, weights=coords[:, 0], minlength=n) if len(coords) else np.zeros(n)
    sy = np.bincount(idx, weights=coords[:, 1], minlength=n) if len(coords) else np.zeros(n)
    c = np.maximum(counts, 1)
    q = np.round(coords * QPD).astype(np.int32) if len(coords) else np.zeros((0, 2), np.int32)
    return counts, q, sx / c, sy / c


def tile_span(xmin, ymin, xmax, ymax):
    tx0, ty0 = tiles_of(xmin, ymax)
    tx1, ty1 = tiles_of(xmax, ymin)
    return tx0, ty0, tx1, ty1


def expand_tiles(tx0, ty0, tx1, ty1, cov):
    """For each feature, every covered tile in its span: (feature index, tx, ty)."""
    nx = tx1 - tx0 + 1
    ny = ty1 - ty0 + 1
    cnt = nx * ny
    feat = np.repeat(np.arange(len(tx0)), cnt)
    local = np.arange(int(cnt.sum())) - np.repeat(np.concatenate([[0], np.cumsum(cnt)[:-1]]), cnt)
    tx = np.repeat(tx0, cnt) + local % np.repeat(nx, cnt)
    ty = np.repeat(ty0, cnt) + local // np.repeat(nx, cnt)
    keep = cov[tx, ty]
    return feat[keep], tx[keep], ty[keep]


def gers_u64(ids):
    """Overture ids (UUID strings) -> u64 from their first 16 hex digits."""
    import pyarrow as pa
    import pyarrow.compute as pc
    s = pc.replace_substring(ids, "-", "")
    s = pc.utf8_slice_codeunits(s, 0, 16)
    b = np.frombuffer(np.array(s.to_pylist(), dtype="S16").tobytes(), dtype=np.uint8).reshape(-1, 16)
    v = np.where(b >= 97, b - 87, np.where(b >= 65, b - 55, b - 48)).astype(np.uint64) & np.uint64(15)
    out = np.zeros(len(b), np.uint64)
    for k in range(16):
        out = (out << np.uint64(4)) | v[:, k]
    return out


def process_buildings(tbl, cov, frag):
    import shapely
    bb = tbl.column("bbox").combine_chunks()
    xmin = bb.field("xmin").to_numpy(zero_copy_only=False).astype(np.float64)
    xmax = bb.field("xmax").to_numpy(zero_copy_only=False).astype(np.float64)
    ymin = bb.field("ymin").to_numpy(zero_copy_only=False).astype(np.float64)
    ymax = bb.field("ymax").to_numpy(zero_copy_only=False).astype(np.float64)
    tx, ty = tiles_of((xmin + xmax) * 0.5, (ymin + ymax) * 0.5)
    keep = cov[tx, ty]
    und = tbl.column("is_underground").to_numpy(zero_copy_only=False)
    und = np.array([bool(u) if u is not None else False for u in und]) if und.dtype == object else und.astype(bool)
    keep &= ~und
    if not keep.any():
        return 0
    wkb = tbl.column("geometry").to_numpy(zero_copy_only=False)[keep]
    battr = building_attrs(tbl, keep)
    geoms = shapely.from_wkb(wkb)
    parts, part_of = shapely.get_parts(geoms, return_index=True)
    battr = battr[part_of]  # every part of a multi-part building carries its attributes
    ext = shapely.get_exterior_ring(parts)
    counts, xy, clon, clat = ring_arrays(ext)
    rtx, rty = tiles_of(clon, clat)
    ok = (counts >= 3) & cov[rtx, rty]
    if not ok.any():
        return 0
    starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
    idx = gather_ranges(starts[ok], counts[ok])
    frag.add(block_key(rtx[ok], rty[ok]), {
        "tile": ((rtx[ok] << 13) | rty[ok]).astype(np.uint32),
        "npts": counts[ok].astype(np.uint32),
        "battr": battr[ok],
        "xy": xy[idx],
    })
    return int(ok.sum())


def pack_building_attrs(ba):
    """Section 7's payload from the per-building u32s building_attrs made."""
    ba = np.asarray(ba, np.uint32)
    return (struct.pack("<I", len(ba)) + (ba & 0xFF).astype(np.uint8).tobytes() +
            ((ba >> 8) & 0xFF).astype(np.uint8).tobytes() + (ba >> 16).astype("<u2").tobytes())


def building_attrs(tbl, keep):
    """Per kept building: kind | roof << 8 | height_dm << 16 as a u32 (0 = all unknown)."""
    n = int(keep.sum())

    def col(name):
        if name not in tbl.column_names:
            return [None] * n
        return np.asarray(tbl.column(name).to_numpy(zero_copy_only=False), dtype=object)[keep]

    sub, roof, h, fl = col("subtype"), col("roof_shape"), col("height"), col("num_floors")
    out = np.zeros(n, np.uint32)
    for i in range(n):
        k = BUILDING_KIND.get(sub[i], 0) if sub[i] else 0
        r = ROOF_SHAPE.get(roof[i], 0) if roof[i] else 0
        hm = float(h[i]) if h[i] is not None and h[i] == h[i] else 0.0
        if hm <= 0 and fl[i] is not None and fl[i] == fl[i] and float(fl[i]) > 0:
            hm = float(fl[i]) * METERS_PER_FLOOR
        dm = int(min(max(hm, 0.0) * 10 + 0.5, 65535)) if hm > 0 else 0
        out[i] = k | (r << 8) | (dm << 16)
    return out


def process_places(tbl, cov, frag, min_conf):
    """Places (Overture's places theme): one point each, with its taxonomy path as the
    category. Dropped: permanently closed, less sure than min_conf, no category, or outside
    the covered tiles. Stored in the tile holding the point."""
    import pyarrow.compute as pc
    if len(tbl) == 0:
        return 0
    if "taxonomy" not in tbl.column_names:
        raise RuntimeError("this Overture release has no places `taxonomy` column (2026-08-19.0 or newer has it)")
    bb = tbl.column("bbox").combine_chunks()
    x = np.asarray(bb.field("xmin").to_numpy(zero_copy_only=False), np.float64)  # a point's box is the point
    y = np.asarray(bb.field("ymin").to_numpy(zero_copy_only=False), np.float64)
    keep = np.isfinite(x) & np.isfinite(y)
    status = np.asarray(tbl.column("operating_status").to_numpy(zero_copy_only=False), dtype=object)
    keep &= status != "permanently_closed"
    if min_conf > 0:
        conf = np.asarray(tbl.column("confidence").to_numpy(zero_copy_only=False), np.float64)
        keep &= np.nan_to_num(conf, nan=-1.0) >= min_conf
    hier = tbl.column("taxonomy").combine_chunks().field("hierarchy")
    paths = pc.binary_join(hier, "/").to_numpy(zero_copy_only=False)  # None where there is no taxonomy
    paths = np.asarray(paths, dtype=object)
    keep &= np.array([bool(v) for v in paths])
    if not keep.any():
        return 0
    x, y, paths = x[keep], y[keep], paths[keep]
    tx, ty = tiles_of(x, y)
    inside = cov[tx, ty]
    if not inside.any():
        return 0
    x, y, paths, tx, ty = x[inside], y[inside], paths[inside], tx[inside], ty[inside]
    xy = np.stack([np.round(x * QPD), np.round(y * QPD)], axis=1).astype(np.int32)
    frag.add(block_key(tx, ty), {
        "tile": ((tx << 13) | ty).astype(np.uint32),
        "npts": np.ones(len(x), np.uint32),
        "xy": xy,
        "name": list(paths),
    })
    return int(len(x))


def pack_places(names, xy, ox, oy):
    """Section 8's payload for one tile's places: names = category path per place (bytes),
    xy = their absolute points. Exact duplicates (same category at the same point, as when
    two sources list the same shop) are kept once; the rest are sorted by position so the
    point deltas stay small."""
    cats = sorted(set(names))
    cat_id = {c: i for i, c in enumerate(cats)}
    cid = np.array([cat_id[n] for n in names], np.int64)
    rows = np.unique(np.stack([xy[:, 1].astype(np.int64), xy[:, 0].astype(np.int64), cid], axis=1), axis=0)  # y, x, cat
    pts = np.stack([rows[:, 1], rows[:, 0]], axis=1).astype(np.int32)
    lens = np.array([min(len(c), 65535) for c in cats], np.uint16)
    return (struct.pack("<I", len(cats)) + lens.tobytes() + b"".join(c[:65535] for c in cats) +
            struct.pack("<I", len(rows)) + rows[:, 2].astype("<u2").tobytes() +
            delta_rings(pts, np.array([len(pts)], np.uint32), ox, oy).tobytes())


def parse_flags(flag_list):
    """Overture road_flags for one segment -> [(kind, from16, to16)]."""
    out = []
    if not flag_list:
        return out
    for f in flag_list:
        vals = f.get("values") or []
        kind = FLAG_BRIDGE if "is_bridge" in vals else (FLAG_TUNNEL if "is_tunnel" in vals else 0)
        if not kind:
            continue
        bt = f.get("between")
        a, b = (0.0, 1.0) if not bt else (float(bt[0]), float(bt[1]))
        out.append((kind, int(round(max(0.0, min(1.0, a)) * 65535)), int(round(max(0.0, min(1.0, b)) * 65535))))
    return out


def process_roads(tbl, cov, frag):
    import pyarrow.compute as pc
    import shapely
    sub = tbl.column("subtype").to_numpy(zero_copy_only=False)
    keep = sub == "road"
    if not keep.any():
        return 0
    tbl = tbl.filter(keep)
    bb = tbl.column("bbox").combine_chunks()
    xmin = bb.field("xmin").to_numpy(zero_copy_only=False).astype(np.float64)
    xmax = bb.field("xmax").to_numpy(zero_copy_only=False).astype(np.float64)
    ymin = bb.field("ymin").to_numpy(zero_copy_only=False).astype(np.float64)
    ymax = bb.field("ymax").to_numpy(zero_copy_only=False).astype(np.float64)
    tx0, ty0, tx1, ty1 = tile_span(xmin, ymin, xmax, ymax)
    feat, tx, ty = expand_tiles(tx0, ty0, tx1, ty1, cov)
    if len(feat) == 0:
        return 0
    used = np.unique(feat)
    geoms = shapely.from_wkb(tbl.column("geometry").to_numpy(zero_copy_only=False)[used])
    parts, pgi = shapely.get_parts(geoms, return_index=True)
    # A MultiLineString segment is rare; keep its first part only (segments are single lines).
    gi, first = np.unique(pgi, return_index=True)
    line_geoms = parts[first]
    counts, xy, _, _ = ring_arrays(line_geoms)
    # Original feature index -> its line's position (-1: no geometry).
    pos = np.full(len(tbl), -1, np.int64)
    pos[used[gi]] = np.arange(len(gi))
    cls_s = tbl.column("class").to_numpy(zero_copy_only=False)
    cls = np.array([ROAD_CLASS.get(c, 17) if c else 17 for c in cls_s], dtype=np.uint8)
    names_col = tbl.column("names").combine_chunks()
    prim = names_col.field("primary").to_pylist() if names_col.type.num_fields else [None] * len(tbl)
    ids = gers_u64(tbl.column("id").combine_chunks())
    flags_col = tbl.column("road_flags").combine_chunks()
    valid = np.asarray(pc.is_valid(flags_col).to_numpy(zero_copy_only=False))
    flags = [[] for _ in range(len(tbl))]
    if valid.any():
        vi = np.where(valid)[0]
        lst = flags_col.take(vi).to_pylist()
        for i, fl in zip(vi, lst):
            flags[i] = parse_flags(fl)
    # Per replicated row.
    p = pos[feat]
    ok = p >= 0
    ok[ok] = counts[p[ok]] >= 2
    feat, tx, ty, p = feat[ok], tx[ok], ty[ok], p[ok]
    if len(feat) == 0:
        return 0
    starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
    idx = gather_ranges(starts[p], counts[p])
    nfl = np.array([len(flags[i]) for i in feat], dtype=np.uint8)
    fk, ff, ft = [], [], []
    for i in feat:
        for (k, f0, f1) in flags[i]:
            fk.append(k); ff.append(f0); ft.append(f1)
    arrays = {
        "tile": ((tx << 13) | ty).astype(np.uint32),
        "id": ids[feat],
        "cls": cls[feat],
        "nflags": nfl,
        "npts": counts[p].astype(np.uint32),
        "xy": xy[idx],
        "name": [prim[i] or "" for i in feat],
    }
    # Flags are per-feature variable-length: store them flat with the per-feature counts,
    # and re-split at assembly (Frag.add keeps rows in order within a block).
    frag_flags = (np.array(fk, np.uint8), np.array(ff, np.uint16), np.array(ft, np.uint16))
    add_with_flags(frag, arrays, frag_flags)
    return len(feat)


def add_with_flags(frag, arrays, flags):
    """Frag.add for roads: also carries the flat flag arrays, re-split per block."""
    fk, ff, ft = flags
    nfl = arrays["nflags"].astype(np.int64)
    fstart = np.concatenate([[0], np.cumsum(nfl)[:-1]])
    keys = block_key(arrays["tile"] >> 13, arrays["tile"] & 0x1FFF)
    order = np.argsort(keys, kind="stable")
    fidx = gather_ranges(fstart[order], nfl[order])
    # Reorder features by block first, then let Frag.add (stable, same keys) keep that order.
    re = {k: (v[order] if isinstance(v, np.ndarray) else [v[i] for i in order]) for k, v in arrays.items() if k != "xy"}
    npts_all = arrays["npts"].astype(np.int64)
    pstart = np.concatenate([[0], np.cumsum(npts_all)[:-1]])
    re["xy"] = arrays["xy"][gather_ranges(pstart[order], npts_all[order])]
    fk, ff, ft = fk[fidx], ff[fidx], ft[fidx]
    keys = keys[order]
    uniq, first = np.unique(keys, return_index=True)
    bounds = list(first) + [len(keys)]
    pt_off = np.concatenate([[0], np.cumsum(re["npts"].astype(np.int64))]).astype(np.int64)
    fl_off = np.concatenate([[0], np.cumsum(re["nflags"].astype(np.int64))])
    for i, k in enumerate(uniq):
        lo, hi = bounds[i], bounds[i + 1]
        d = {kk: vv[lo:hi] for kk, vv in re.items() if kk != "xy"}
        d["xy"] = re["xy"][pt_off[lo]:pt_off[hi]]
        d["fkind"] = fk[fl_off[lo]:fl_off[hi]]
        d["ffrom"] = ff[fl_off[lo]:fl_off[hi]]
        d["fto"] = ft[fl_off[lo]:fl_off[hi]]
        frag.parts.setdefault(int(k), []).append(d)


def emit_polygons(frag, geoms, attr, cov, holes):
    """Water/park polygons: stored whole per touched tile when small, clipped when large.
    attr is the per-geometry byte (hole flag computed here for water; kind for parks)."""
    import shapely
    if len(geoms) == 0:
        return 0
    b = shapely.bounds(geoms)
    tx0, ty0, tx1, ty1 = tile_span(b[:, 0], b[:, 1], b[:, 2], b[:, 3])
    span = (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
    small = span <= CLIP_OVER_TILES
    rows_geom, rows_tile, rows_attr = [], [], []
    # Small: whole polygon in every covered tile it touches.
    si = np.where(small)[0]
    if len(si):
        feat, tx, ty = expand_tiles(tx0[si], ty0[si], tx1[si], ty1[si], cov)
        rows_geom.append(geoms[si][feat])
        rows_tile.append((tx << 13) | ty)
        rows_attr.append(attr[si][feat])
    # Large: clip to each covered tile.
    for i in np.where(~small)[0]:
        f, tx, ty = expand_tiles(tx0[i:i + 1], ty0[i:i + 1], tx1[i:i + 1], ty1[i:i + 1], cov)
        if len(f) == 0:
            continue
        w, s, e, n = tile_bounds(tx, ty)
        boxes = shapely.box(w - CLIP_PAD_DEG, s - CLIP_PAD_DEG, e + CLIP_PAD_DEG, n + CLIP_PAD_DEG)
        try:
            pieces = shapely.intersection(geoms[i], boxes)
        except Exception:
            pieces = shapely.intersection(shapely.make_valid(geoms[i]), boxes)
        ne = ~shapely.is_empty(pieces)
        if ne.any():
            rows_geom.append(pieces[ne])
            rows_tile.append(((tx << 13) | ty)[ne])
            rows_attr.append(np.full(int(ne.sum()), attr[i], np.uint8))
    if not rows_geom:
        return 0
    g = np.concatenate(rows_geom)
    tiles = np.concatenate(rows_tile).astype(np.uint32)
    at = np.concatenate(rows_attr).astype(np.uint8)
    # Explode to polygons (clip results may be collections), then to rings.
    parts, pidx = shapely.get_parts(g, return_index=True)
    ptype = shapely.get_type_id(parts)
    poly = ptype == 3
    parts, pidx = parts[poly], pidx[poly]
    if len(parts) == 0:
        return 0
    if holes:
        rings, ridx = shapely.get_rings(parts, return_index=True)
        first = np.r_[True, ridx[1:] != ridx[:-1]]
        flag = (~first).astype(np.uint8)  # 1 = an island punched out of the water
    else:
        rings = shapely.get_exterior_ring(parts)
        ridx = np.arange(len(parts))
        flag = None
    counts, xy, _, _ = ring_arrays(rings)
    tile_r = tiles[pidx[ridx]]
    attr_r = at[pidx[ridx]] if not holes else flag
    ok = counts >= 3
    starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
    idx = gather_ranges(starts[ok], counts[ok])
    frag.add(block_key(tile_r[ok] >> 13, tile_r[ok] & 0x1FFF), {
        "tile": tile_r[ok], "attr": attr_r[ok].astype(np.uint8), "npts": counts[ok].astype(np.uint32), "xy": xy[idx],
    })
    return int(ok.sum())


def emit_lines(frag, geoms, attr, cov):
    import shapely
    if len(geoms) == 0:
        return 0
    b = shapely.bounds(geoms)
    tx0, ty0, tx1, ty1 = tile_span(b[:, 0], b[:, 1], b[:, 2], b[:, 3])
    span = (tx1 - tx0 + 1) * (ty1 - ty0 + 1)
    small = span <= CLIP_OVER_TILES
    rows_geom, rows_tile, rows_attr = [], [], []
    si = np.where(small)[0]
    if len(si):
        feat, tx, ty = expand_tiles(tx0[si], ty0[si], tx1[si], ty1[si], cov)
        rows_geom.append(geoms[si][feat])
        rows_tile.append((tx << 13) | ty)
        rows_attr.append(attr[si][feat])
    for i in np.where(~small)[0]:
        f, tx, ty = expand_tiles(tx0[i:i + 1], ty0[i:i + 1], tx1[i:i + 1], ty1[i:i + 1], cov)
        if len(f) == 0:
            continue
        w, s, e, n = tile_bounds(tx, ty)
        boxes = shapely.box(w - CLIP_PAD_DEG, s - CLIP_PAD_DEG, e + CLIP_PAD_DEG, n + CLIP_PAD_DEG)
        pieces = shapely.intersection(geoms[i], boxes)
        ne = ~shapely.is_empty(pieces)
        if ne.any():
            rows_geom.append(pieces[ne])
            rows_tile.append(((tx << 13) | ty)[ne])
            rows_attr.append(np.full(int(ne.sum()), attr[i], np.uint8))
    if not rows_geom:
        return 0
    g = np.concatenate(rows_geom)
    tiles = np.concatenate(rows_tile).astype(np.uint32)
    at = np.concatenate(rows_attr).astype(np.uint8)
    parts, pidx = shapely.get_parts(g, return_index=True)
    lt = shapely.get_type_id(parts) == 1
    parts, pidx = parts[lt], pidx[lt]
    if len(parts) == 0:
        return 0
    counts, xy, _, _ = ring_arrays(parts)
    ok = counts >= 2
    starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
    idx = gather_ranges(starts[ok], counts[ok])
    t = tiles[pidx][ok]
    frag.add(block_key(t >> 13, t & 0x1FFF), {
        "tile": t, "attr": at[pidx][ok], "npts": counts[ok].astype(np.uint32), "xy": xy[idx],
    })
    return int(ok.sum())


def class_pick(sub, cls, table):
    """Rows whose (subtype, class) the table accepts; table value None = any class."""
    keep = np.zeros(len(sub), bool)
    for i, (s, c) in enumerate(zip(sub, cls)):
        if s in table:
            allowed = table[s]
            keep[i] = allowed is None or c in allowed
    return keep


def process_water(tbl, cov, frags):
    import shapely
    sub = tbl.column("subtype").to_numpy(zero_copy_only=False)
    cls = tbl.column("class").to_numpy(zero_copy_only=False)
    inter = tbl.column("is_intermittent").to_numpy(zero_copy_only=False)
    inter = np.array([bool(v) if v is not None else False for v in inter]) if inter.dtype == object else inter.astype(bool)
    bb = tbl.column("bbox").combine_chunks()
    cx = (bb.field("xmin").to_numpy(zero_copy_only=False) + bb.field("xmax").to_numpy(zero_copy_only=False)) * 0.5
    cy = (bb.field("ymin").to_numpy(zero_copy_only=False) + bb.field("ymax").to_numpy(zero_copy_only=False)) * 0.5
    # Cheap pre-filter: anything whose box center is far from coverage still may cross it
    # (a lake), so only drop rows whose whole box misses coverage below (expand_tiles).
    area_ok = class_pick(sub, cls, WATER_AREA) & ~inter
    line_code = np.array([WATER_LINE.get((s, c), 0) for s, c in zip(sub, cls)], np.uint8)
    line_ok = (line_code > 0) & ~inter
    n = 0
    sel = np.where(area_ok | line_ok)[0]
    if len(sel) == 0:
        return 0
    geoms = shapely.from_wkb(tbl.column("geometry").to_numpy(zero_copy_only=False)[sel])
    tid = shapely.get_type_id(geoms)
    is_area = np.isin(tid, [3, 6]) & area_ok[sel]
    is_line = np.isin(tid, [1, 5]) & line_ok[sel]
    if is_area.any():
        n += emit_polygons(frags["water_area"], geoms[is_area], np.zeros(int(is_area.sum()), np.uint8), cov, holes=True)
    if is_line.any():
        n += emit_lines(frags["water_line"], geoms[is_line], line_code[sel][is_line], cov)
    return n


def process_green(tbl, cov, frag, theme):
    import shapely
    sub = tbl.column("subtype").to_numpy(zero_copy_only=False)
    cls = tbl.column("class").to_numpy(zero_copy_only=False)
    if theme == "land_use":
        keep = class_pick(sub, cls, LAND_USE_GREEN)
        kind = np.full(len(sub), GREEN_GRASS, np.uint8)
    else:
        keep = np.array([s in LAND_GREEN for s in sub])
        kind = np.array([LAND_GREEN.get(s, GREEN_GRASS) for s in sub], np.uint8)
    sel = np.where(keep)[0]
    if len(sel) == 0:
        return 0
    geoms = shapely.from_wkb(tbl.column("geometry").to_numpy(zero_copy_only=False)[sel])
    tid = shapely.get_type_id(geoms)
    ar = np.isin(tid, [3, 6])
    return emit_polygons(frag, geoms[ar], kind[sel][ar], cov, holes=False)


def file_overlaps_cov(bbox, cov_blocks_bounds):
    w, s, e, n = bbox
    bw, bs, be, bn = cov_blocks_bounds
    return bool(np.any((be >= w) & (bw <= e) & (bn >= s) & (bs <= n)))


def process_file(job):
    """One Overture file: cut into per-block fragments. Read from the --mirror copy (fetched
    into it first if it isn't there yet, and kept), or downloaded into the work folder and
    deleted once cut. Runs in a pool."""
    import pyarrow.parquet as pq
    theme, idx, url, work, _only, mirror, size, min_conf = job
    done = os.path.join(work, "done", f"{theme}_{idx}")
    if os.path.exists(done):
        return theme, idx, "skip", 0
    cov = load_coverage(work)
    t0 = time.time()
    if mirror:
        path = mirror_path(mirror, url)
        if not mirror_has(path, size):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            curl_download(url, path, size=size)
    else:
        dl = os.path.join(work, "dl")
        os.makedirs(dl, exist_ok=True)
        path = os.path.join(dl, f"{theme}_{idx}.parquet")
        if not os.path.exists(path):
            curl_download(url, path, size=size)
    t1 = time.time()
    cols = THEMES[theme][1]
    frags = {"buildings": Frag(), "roads": Frag(), "water_area": Frag(), "water_line": Frag(), "green": Frag(),
             "places": Frag()}
    total = 0
    try:
        pf = pq.ParquetFile(path)
    except Exception:
        os.remove(path)  # unreadable (cut short): the next run fetches it again
        raise
    bw, bs, be, bn = coverage_block_bounds(work)
    for rg in range(pf.num_row_groups):
        # Skip row groups whose extent (from the file's own statistics) misses every
        # covered block -- most of a file that only grazes the US or Europe.
        try:
            md = pf.metadata.row_group(rg)
            names = [md.column(i).path_in_schema for i in range(md.num_columns)]
            st = {nm: md.column(names.index(nm)).statistics for nm in ("bbox.xmin", "bbox.xmax", "bbox.ymin", "bbox.ymax")}
            w_, e_ = st["bbox.xmin"].min, st["bbox.xmax"].max
            s_, n_ = st["bbox.ymin"].min, st["bbox.ymax"].max
            if not np.any((be >= w_) & (bw <= e_) & (bn >= s_) & (bs <= n_)):
                continue
        except Exception:
            pass
        tbl = pf.read_row_group(rg, columns=cols)
        if theme == "buildings":
            total += process_buildings(tbl, cov, frags["buildings"])
        elif theme == "roads":
            total += process_roads(tbl, cov, frags["roads"])
        elif theme == "water":
            total += process_water(tbl, cov, frags)
        elif theme == "places":
            total += process_places(tbl, cov, frags["places"], min_conf)
        else:
            total += process_green(tbl, cov, frags["green"], theme)
    for name, fr in frags.items():
        if fr.parts:
            fr.write(work, f"{name}__{theme}", idx)
    if not mirror:
        os.remove(path)
    os.makedirs(os.path.dirname(done), exist_ok=True)
    open(done, "w").write(f"{total}\n")
    return theme, idx, f"{total} features, download {t1 - t0:.0f}s, cut {time.time() - t1:.0f}s", total


def load_frags(dirpath, prefix):
    """Every fragment file of one kind in a block dir -> concatenated arrays (or None)."""
    files = sorted(f for f in os.listdir(dirpath)
                   if f.startswith(prefix + "__") and f.endswith(".npz") and ".tmp" not in f)
    if not files:
        return None
    parts = []
    for f in files:
        d = dict(np.load(os.path.join(dirpath, f)))
        d["xy"] = ring_undelta(d["xy"], d["npts"])
        parts.append(d)
    if any("battr" in p for p in parts):  # buildings fragments from before section 7 read as unknown
        for p in parts:
            p.setdefault("battr", np.zeros(len(p["npts"]), np.uint32))
    out = {}
    for k in parts[0].keys():
        out[k] = np.concatenate([p[k] for p in parts])
    return out


def split_names(d):
    if d is None or "name_len" not in d:
        return None
    lens = d["name_len"].astype(np.int64)
    blob = d["name_blob"].tobytes()
    offs = np.concatenate([[0], np.cumsum(lens)])
    return [blob[offs[i]:offs[i + 1]] for i in range(len(lens))]


def delta_rings(xy, npts, ox, oy):
    """Absolute int32 points -> tile-relative, delta-encoded within each ring."""
    rel = xy.astype(np.int64) - np.array([ox, oy], np.int64)
    d = rel.copy()
    if len(d) > 1:
        d[1:] -= rel[:-1]
    starts = np.concatenate([[0], np.cumsum(npts.astype(np.int64))[:-1]]).astype(np.int64)
    if len(starts):
        d[starts] = rel[starts]
    return d.astype(np.int32)


class ByTile:
    """A fragment dict re-sorted by tile, so each tile's rows and points are one slice."""

    def __init__(self, d, extra=(), names=None, flags=False):
        order = np.argsort(d["tile"], kind="stable")
        self.tile = d["tile"][order]
        npts = d["npts"].astype(np.int64)
        pstart = np.concatenate([[0], np.cumsum(npts)[:-1]])
        self.npts = d["npts"][order].astype(np.uint32)
        self.xy = d["xy"][gather_ranges(pstart[order], npts[order])]
        self.poff = np.concatenate([[0], np.cumsum(self.npts.astype(np.int64))])
        self.extra = {k: d[k][order] for k in extra}
        self.names = [names[i] for i in order] if names is not None else None
        if flags:
            nfl = d["nflags"].astype(np.int64)
            fstart = np.concatenate([[0], np.cumsum(nfl)[:-1]])
            fidx = gather_ranges(fstart[order], nfl[order])
            self.fkind, self.ffrom, self.fto = d["fkind"][fidx], d["ffrom"][fidx], d["fto"][fidx]
            self.foff = np.concatenate([[0], np.cumsum(nfl[order])])
        u, first = np.unique(self.tile, return_index=True)
        ends = list(first[1:]) + [len(self.tile)]
        self.ranges = {int(t): (int(a_), int(b_)) for t, a_, b_ in zip(u, first, ends)}

    def tiles(self):
        return self.ranges.keys()

    def get(self, t):
        return self.ranges.get(t)


def write_tile(path, tx, ty, secs):
    """The .ztl writer. Layout (all little-endian), gzip-compressed as a whole:
        char[4] "ZTL1" | u32 version | u32 z | u32 x | u32 y | i32 qlon0 | i32 qlat0 | u32 nsections
        then per section: u32 kind | u32 nbytes | payload
      Coordinates are 1e-6 degree units relative to (qlon0, qlat0) -- the tile's south-west
      corner -- and delta-encoded within each ring/line: the first point of a ring is
      relative to the corner, every next point relative to the one before.
        1 buildings    u32 n | u32 npts[n] | i32 xy[2*sum]
        2 roads        u32 n | u64 id[n] | u8 cls[n] | u8 nflags[n] | u32 name[n] | u32 npts[n]
                       | u8 fkind[nf] | u16 ffrom[nf] | u16 fto[nf] | i32 xy[2*sum]
                       (nf = sum(nflags); name is 1-based into section 6, 0 = unnamed;
                        ffrom/fto are 0..65535 along the line; fkind 1 bridge, 2 tunnel)
        3 water areas  u32 n | u8 hole[n] | u32 npts[n] | i32 xy
        4 water lines  u32 n | u8 cls[n] | u32 npts[n] | i32 xy   (1 river, 2 canal, 3 stream)
        5 green areas  u32 n | u8 kind[n] | u32 npts[n] | i32 xy  (0 grass, 1 forest)
        6 names        u32 n | u16 len[n] | utf-8 bytes
        7 bldg attrs   u32 n | u8 kind[n] | u8 roof[n] | u16 height_dm[n]
                       (parallel to section 1; written only when a building has any)
        8 places       u32 ncat | u16 len[ncat] | utf-8 category paths
                       | u32 n | u16 cat[n] | i32 xy[2*n]
                       (cat is 0-based into this tile's category list; the points are one
                        delta-encoded run: the first relative to the corner, each next to the
                        one before; a place sits in the tile holding it)
    """
    w, s, e, n = tile_bounds(tx, ty)
    ox = int(round(float(w) * QPD))
    oy = int(round(float(s) * QPD))
    body = []
    nsec = 0
    for kind, payload in secs:
        if payload is None:
            continue
        body.append(struct.pack("<II", kind, len(payload)))
        body.append(payload)
        nsec += 1
    head = TILE_MAGIC + struct.pack("<IIIIiiI", TILE_VERSION, Z, tx, ty, ox, oy, nsec)
    data = gzip.compress(head + b"".join(body), compresslevel=6, mtime=0)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    return len(data), ox, oy


def assemble_block(job):
    """One 64x64 block: gather its fragments from every file and write its tiles, its
    existence bitset and its building-density grid."""
    bx, by, work, out = job
    bdir = os.path.join(work, "frag", f"{bx}_{by}")
    idx_path = os.path.join(out, "tiles", str(Z), "idx", f"{bx}_{by}.bin")
    dens_path = os.path.join(work, "density", f"{bx}_{by}.npy")
    if os.path.exists(idx_path) and os.path.exists(dens_path):
        return bx, by, "skip", 0, 0
    cov = load_coverage(work)
    bits = np.zeros(4096, np.uint8)
    dens = np.zeros((64 * SUB, 64 * SUB), np.uint32)  # [x, y] within the block
    written = 0
    nbytes = 0
    if os.path.isdir(bdir):
        def cat(prefixes):
            ds = [load_frags(bdir, p_) for p_ in prefixes]
            ds = [d for d in ds if d is not None]
            if not ds:
                return None
            if len(ds) == 1:
                return ds[0]
            return {k: np.concatenate([d[k] for d in ds]) for k in ds[0].keys()}
        Bd = cat(["buildings__buildings"])
        Rd = cat(["roads__roads"])
        WAd = cat(["water_area__water"])
        WLd = cat(["water_line__water"])
        Gd = cat(["green__land_use", "green__land"])
        Pd = cat(["places__places"])
        if Bd is not None and "battr" not in Bd:
            Bd["battr"] = np.zeros(len(Bd["npts"]), np.uint32)  # fragments from a bake before section 7
        B = ByTile(Bd, extra=("battr",)) if Bd is not None else None
        R = ByTile(Rd, extra=("id", "cls", "nflags"), names=split_names(Rd), flags=True) if Rd is not None else None
        WA = ByTile(WAd, extra=("attr",)) if WAd is not None else None
        WL = ByTile(WLd, extra=("attr",)) if WLd is not None else None
        G = ByTile(Gd, extra=("attr",)) if Gd is not None else None
        P = ByTile(Pd, names=split_names(Pd)) if Pd is not None else None
        tiles = set()
        for d in (B, R, WA, WL, G, P):
            if d is not None:
                tiles.update(d.tiles())
        for t in sorted(tiles):
            tx, ty = t >> 13, t & 0x1FFF
            if not cov[tx, ty]:
                continue
            secs = []
            w, s_, e, n = tile_bounds(tx, ty)
            ox = int(round(float(w) * QPD))
            oy = int(round(float(s_) * QPD))
            if B is not None and B.get(t) is not None:
                lo, hi = B.get(t)
                npts = B.npts[lo:hi]
                xy = B.xy[B.poff[lo]:B.poff[hi]]
                secs.append((SEC_BUILDINGS, struct.pack("<I", len(npts)) + npts.tobytes() +
                             delta_rings(xy, npts, ox, oy).tobytes()))
                ba = B.extra["battr"][lo:hi]
                if ba.any():
                    secs.append((SEC_BUILDING_ATTRS, pack_building_attrs(ba)))
                st = np.concatenate([[0], np.cumsum(npts.astype(np.int64))[:-1]])
                cxs = np.add.reduceat(xy[:, 0].astype(np.float64), st) / npts / QPD
                cys = np.add.reduceat(xy[:, 1].astype(np.float64), st) / npts / QPD
                fx, fy = tile_frac(cxs, cys)
                gx = np.clip(((fx - bx * 64) * SUB).astype(np.int64), 0, 64 * SUB - 1)
                gy = np.clip(((fy - by * 64) * SUB).astype(np.int64), 0, 64 * SUB - 1)
                np.add.at(dens, (gx, gy), 1)
            if R is not None and R.get(t) is not None:
                lo, hi = R.get(t)
                ids = R.extra["id"][lo:hi]
                _, keep = np.unique(ids, return_index=True)
                rows = np.sort(keep) + lo  # dedupe: one row per segment id
                npts_all = R.npts.astype(np.int64)
                npts = R.npts[rows]
                xy = R.xy[gather_ranges(R.poff[rows], npts_all[rows])]
                fidx = gather_ranges(R.foff[rows], R.extra["nflags"][rows].astype(np.int64))
                name_ids = np.zeros(len(rows), np.uint32)
                table = {}
                for j, ri in enumerate(rows):
                    nm = R.names[ri] if R.names is not None else b""
                    if nm:
                        if nm not in table:
                            table[nm] = len(table) + 1
                        name_ids[j] = table[nm]
                payload = (struct.pack("<I", len(rows)) + R.extra["id"][rows].astype(np.uint64).tobytes() +
                           R.extra["cls"][rows].astype(np.uint8).tobytes() +
                           R.extra["nflags"][rows].astype(np.uint8).tobytes() +
                           name_ids.tobytes() + npts.astype(np.uint32).tobytes() +
                           R.fkind[fidx].astype(np.uint8).tobytes() + R.ffrom[fidx].astype(np.uint16).tobytes() +
                           R.fto[fidx].astype(np.uint16).tobytes() + delta_rings(xy, npts, ox, oy).tobytes())
                secs.append((SEC_ROADS, payload))
                if table:
                    names_sorted = sorted(table.items(), key=lambda kv: kv[1])
                    lens = np.array([min(len(k), 65535) for k, _ in names_sorted], np.uint16)
                    secs.append((SEC_NAMES, struct.pack("<I", len(names_sorted)) + lens.tobytes() +
                                 b"".join(k[:65535] for k, _ in names_sorted)))
            for d, kind in ((WA, SEC_WATER_AREAS), (WL, SEC_WATER_LINES), (G, SEC_GREEN)):
                if d is None or d.get(t) is None:
                    continue
                lo, hi = d.get(t)
                npts = d.npts[lo:hi]
                xy = d.xy[d.poff[lo]:d.poff[hi]]
                secs.append((kind, struct.pack("<I", len(npts)) + d.extra["attr"][lo:hi].astype(np.uint8).tobytes() +
                             npts.tobytes() + delta_rings(xy, npts, ox, oy).tobytes()))
            if P is not None and P.get(t) is not None:
                lo, hi = P.get(t)
                secs.append((SEC_PLACES, pack_places(P.names[lo:hi], P.xy[P.poff[lo]:P.poff[hi]], ox, oy)))
            if not secs:
                continue
            path = os.path.join(out, "tiles", str(Z), str(tx), f"{ty}.ztl")
            sz, _, _ = write_tile(path, tx, ty, secs)
            nbytes += sz
            written += 1
            lx, ly = tx - bx * 64, ty - by * 64
            bits[ly * 64 + lx] = 1
    os.makedirs(os.path.dirname(idx_path), exist_ok=True)
    os.makedirs(os.path.dirname(dens_path), exist_ok=True)
    np.save(dens_path + ".tmp.npy", np.minimum(dens, 65535).astype(np.uint16))
    os.replace(dens_path + ".tmp.npy", dens_path)
    packed = np.packbits(bits, bitorder="little")
    with open(idx_path + ".tmp", "wb") as f:
        f.write(packed.tobytes())
    os.replace(idx_path + ".tmp", idx_path)
    if os.path.isdir(bdir) and not os.environ.get("GEOBAKE_KEEP_FRAGS"):
        shutil.rmtree(bdir)  # its tiles are written: free the disk for the next blocks
    return bx, by, "ok", written, nbytes


def run_pool(kind, jobs, n, work, weights=None, budget=None):
    """Run jobs in up to n child processes (`geobake.py _job <kind> <json>`) and yield
    (job, result, error) as each finishes. Plain subprocesses rather than
    multiprocessing: no shared semaphores, so it runs anywhere a shell does. With weights
    and a budget, a job only starts while the running jobs' weights plus its own fit the
    budget (one job always runs) -- how the block assembly keeps several dense metro
    blocks from filling memory at once."""
    logs = os.path.join(work, "logs")
    os.makedirs(logs, exist_ok=True)
    pending = list(jobs)
    wts = list(weights) if weights is not None else [0] * len(pending)
    running = {}
    seq = 0
    while pending or running:
        while pending and len(running) < n:
            if budget is not None and running:
                load = sum(r[4] for r in running.values())
                if load + wts[0] > budget:
                    break
            j = pending.pop(0)
            w = wts.pop(0)
            seq += 1
            res = os.path.join(logs, f"{kind}_{seq}.json")
            err = open(os.path.join(logs, f"{kind}_{seq}.err"), "w")
            cmd = [sys.executable, os.path.abspath(__file__), "_job", kind, json.dumps(j), res]
            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=err)
            running[proc.pid] = (proc, j, res, err, w)
        pid, status = os.wait()
        if pid not in running:
            continue
        proc, j, res, err, _w = running.pop(pid)
        err.close()
        code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
        if code == 0 and os.path.exists(res):
            yield j, json.load(open(res)), None
        else:
            try:
                tail = open(err.name).read()[-1500:]
            except OSError:
                tail = ""
            yield j, None, f"exit {code}: {tail}"


def covered_blocks(cov):
    xs, ys = np.nonzero(cov)
    return sorted(set(zip((xs >> SHIFT).tolist(), (ys >> SHIFT).tolist())))


def needed_files(a):
    """Every Overture file (theme, index, url, size) whose extent touches a covered block."""
    cov = load_coverage(a.work)
    blocks = covered_blocks(cov)
    bw, bs, be, bn = [], [], [], []
    for bx, by in blocks:
        w, s, e, n = tile_bounds(bx, by, CZ)
        bw.append(float(w)); bs.append(float(s)); be.append(float(e)); bn.append(float(n))
    bounds = (np.array(bw), np.array(bs), np.array(be), np.array(bn))
    files = stac_files(a)
    out = []
    for theme in THEMES:
        for i, f in enumerate(files[theme]):
            if file_overlaps_cov(f["bbox"], bounds):
                out.append((theme, i, f["url"], f.get("size")))
    return out


def step_mirror(a):
    """Download every file `tiles` will read into --mirror, several at a time, checking each
    one's size against Overture's file list. Resumable: whole files are skipped, a partial
    one is resumed."""
    if not a.mirror:
        sys.exit("mirror: pass --mirror DIR (where to keep the Overture files)")
    files = needed_files(a)
    todo = [(t, i, u, sz) for t, i, u, sz in files if not mirror_has(mirror_path(a.mirror, u), sz)]
    total = sum(sz or 0 for _, _, _, sz in files)
    need = sum(sz or 0 for _, _, _, sz in todo)
    log(f"mirror: {len(files)} files ({total / 2**30:.1f} GiB) for release {a.release}; "
        f"{len(todo)} to fetch ({need / 2**30:.1f} GiB) into {a.mirror}")

    def fetch(job):
        theme, i, url, size = job
        path = mirror_path(a.mirror, url)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        t0 = time.time()
        curl_download(url, path, size=size)
        return theme, i, size or os.path.getsize(path), time.time() - t0

    done_bytes = 0
    t0 = time.time()
    with cf.ThreadPoolExecutor(max(1, a.downloads)) as ex:
        futs = [ex.submit(fetch, j) for j in todo]
        for k, fu in enumerate(cf.as_completed(futs), 1):
            try:
                theme, i, size, dt = fu.result()
            except Exception as ex_:
                log(f"mirror: [{k}/{len(todo)}] FAILED (re-run to retry): {ex_}")
                continue
            done_bytes += size
            rate = done_bytes / max(time.time() - t0, 1e-6) / 2**20
            log(f"mirror: [{k}/{len(todo)}] {theme} #{i} {size / 2**20:.0f} MiB in {dt:.0f}s "
                f"({done_bytes / 2**30:.1f}/{need / 2**30:.1f} GiB, {rate:.0f} MiB/s)")
    left = [j for j in files if not mirror_has(mirror_path(a.mirror, j[2]), j[3])]
    log(f"mirror: done in {time.time() - t0:.0f}s; {len(left)} files still missing" + (" (re-run)" if left else ""))


def step_tiles(a):
    work, out = a.work, a.out
    cov = load_coverage(work)
    blocks = covered_blocks(cov)
    log(f"tiles: {int(np.asarray(cov).sum())} covered tiles in {len(blocks)} blocks")
    only = bbox_filter(a.only_bbox)
    coverage_block_bounds(work)  # cache the block extents once, before the workers read them
    jobs = [(theme, i, url, work, only, a.mirror, size, a.place_min_confidence)
            for theme, i, url, size in needed_files(a)]
    # Big building files first so the long poles start early.
    jobs.sort(key=lambda j: (0 if j[0] == "buildings" else 1, j[1]))
    log(f"tiles: {len(jobs)} Overture files to cut ({a.jobs} at a time)")
    t0 = time.time()
    done = 0
    for j, res, err in run_pool("file", [list(x) for x in jobs], a.jobs, work):
        done += 1
        if err is None:
            log(f"tiles: [{done}/{len(jobs)}] {j[0]} #{j[1]}: {res[2]}")
        else:
            log(f"tiles: [{done}/{len(jobs)}] FAILED {j[0]} #{j[1]} (re-run to retry): {err}")
    log(f"tiles: cut in {time.time() - t0:.0f}s; assembling {len(blocks)} blocks")
    t1 = time.time()
    tot_w = tot_b = 0
    # Biggest blocks first, and never more than ~budget MB of their (compressed) fragments
    # being assembled at once: a dense metro block expands to a few GB in memory.
    def frag_bytes(bx, by):
        d = os.path.join(work, "frag", f"{bx}_{by}")
        if not os.path.isdir(d):
            return 0
        return sum(e.stat().st_size for e in os.scandir(d))
    sized = sorted(((frag_bytes(bx, by), bx, by) for bx, by in blocks), reverse=True)
    budget = int(os.environ.get("GEOBAKE_ASSEMBLY_BUDGET_MB", "500")) << 20
    k = 0
    for j, res, err in run_pool("block", [[bx, by, work, out] for _, bx, by in sized], a.jobs, work,
                                weights=[w for w, _, _ in sized], budget=budget):
        k += 1
        if err is None:
            tot_w += res[3]
            tot_b += res[4]
        else:
            log(f"tiles: block {j[0]}_{j[1]} FAILED (re-run to retry): {err}")
        if k % 20 == 0 or k == len(blocks):
            log(f"tiles: assembled {k}/{len(blocks)} blocks, {tot_w} tiles, {tot_b / 2**30:.2f} GB so far")
    log(f"tiles: assembled in {time.time() - t1:.0f}s")


# --- step 3: postal ---------------------------------------------------------------------


def read_geonames(path_txt, countries):
    """GeoNames postal rows for the given countries: cc -> list of (code, place, admin1, lat, lon)."""
    out = {c: [] for c in countries}
    with open(path_txt, encoding="utf-8") as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) < 11 or p[0] not in out:
                continue
            try:
                lat, lon = float(p[9]), float(p[10])
            except ValueError:
                continue
            out[p[0]].append((p[1], p[2], p[4], lat, lon))
    return out


def density_sampler(work):
    """Building counts on the 16x16-per-tile grid, loaded per block on demand."""
    cache = {}

    def block(bx, by):
        k = (bx, by)
        if k not in cache:
            p = os.path.join(work, "density", f"{bx}_{by}.npy")
            cache[k] = np.load(p) if os.path.exists(p) else None
            if len(cache) > 64:
                cache.pop(next(iter(cache)))
        return cache[k]

    return block


def busiest_spot(poly, sampler, radius_cells=3):
    """The grid cell inside `poly` with the most buildings within ~radius_cells cells.
    Returns (lon, lat, buildings_near) or None when the area has no buildings baked."""
    import shapely
    w, s, e, n = poly.bounds
    fx0, fy0 = tile_frac([w], [n])
    fx1, fy1 = tile_frac([e], [s])
    gx0, gy0 = int(fx0[0] * SUB) - radius_cells, int(fy0[0] * SUB) - radius_cells
    gx1, gy1 = int(fx1[0] * SUB) + radius_cells, int(fy1[0] * SUB) + radius_cells
    if (gx1 - gx0) * (gy1 - gy0) > 4_000_000:  # absurdly large (e.g. an Alaskan borough): subsample
        return None
    W, H = gx1 - gx0 + 1, gy1 - gy0 + 1
    grid = np.zeros((W, H), np.float64)
    bs = 64 * SUB
    for bx in range(gx0 // bs, gx1 // bs + 1):
        for by in range(gy0 // bs, gy1 // bs + 1):
            d = sampler(bx, by)
            if d is None:
                continue
            x0 = max(gx0, bx * bs); x1 = min(gx1, bx * bs + bs - 1)
            y0 = max(gy0, by * bs); y1 = min(gy1, by * bs + bs - 1)
            if x0 > x1 or y0 > y1:
                continue
            grid[x0 - gx0:x1 - gx0 + 1, y0 - gy0:y1 - gy0 + 1] = d[x0 - bx * bs:x1 - bx * bs + 1, y0 - by * bs:y1 - by * bs + 1]
    if grid.sum() == 0:
        return None
    # Box sum over (2r+1)^2 cells via a summed-area table.
    r = radius_cells
    sat = np.pad(grid, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    X, Y = np.meshgrid(np.arange(W), np.arange(H), indexing="ij")
    xa, xb = np.clip(X - r, 0, W), np.clip(X + r + 1, 0, W)
    ya, yb = np.clip(Y - r, 0, H), np.clip(Y + r + 1, 0, H)
    boxsum = sat[xb, yb] - sat[xa, yb] - sat[xb, ya] + sat[xa, ya]
    # Cell centers -> lon/lat; keep the ones inside the area.
    n_ = float(1 << Z)
    cxs = (gx0 + X + 0.5) / SUB
    cys = (gy0 + Y + 0.5) / SUB
    lon = cxs / n_ * 360.0 - 180.0
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * cys / n_))))
    inside = shapely.contains_xy(poly, lon.ravel(), lat.ravel()).reshape(lon.shape)
    if not inside.any():
        return None
    score = np.where(inside, boxsum, -1)
    k = np.unravel_index(np.argmax(score), score.shape)
    if score[k] <= 0:
        return None
    return float(lon[k]), float(lat[k]), int(score[k])


def meters_between(lon0, lat0, lon1, lat1):
    k = math.cos(math.radians((lat0 + lat1) * 0.5))
    return math.hypot((lon1 - lon0) * 111320.0 * k, (lat1 - lat0) * 111320.0)


def area_km2(poly):
    import shapely
    c = poly.centroid
    k = math.cos(math.radians(c.y))
    return shapely.area(poly) * (111.32 ** 2) * k


def cover_radius(poly, lon, lat):
    import shapely
    pts = shapely.get_coordinates(shapely.boundary(poly))
    if len(pts) == 0:
        return 0.0
    k = math.cos(math.radians(lat))
    d = np.hypot((pts[:, 0] - lon) * 111320.0 * k, (pts[:, 1] - lat) * 111320.0)
    return float(d.max())


def voronoi_areas(rows, clip, cc):
    """GeoNames sites of one country -> {area code: polygon}, the union of each code's
    Voronoi cells clipped to the country outline."""
    import shapely
    codes, pts = [], []
    for code, place, admin, lat, lon in rows:
        c = country_code_for_area(cc, code)
        if c is None:
            continue
        codes.append(c)
        pts.append((lon, lat))
    if not pts:
        return {}
    pts = np.array(pts)
    # Identical points (many codes share a centroid) -> keep one site per distinct point.
    _, uniq = np.unique(np.round(pts, 5), axis=0, return_index=True)
    uniq = np.sort(uniq)
    if len(uniq) < 3:
        # One or two sites (Monaco, Gibraltar): a Voronoi diagram needs more;
        # every code there covers the whole (small) country.
        return {c: clip for c in set(codes)}
    mp = shapely.multipoints(pts[uniq])
    minx, miny, maxx, maxy = pts[:, 0].min(), pts[:, 1].min(), pts[:, 0].max(), pts[:, 1].max()
    env = shapely.box(minx - 2, miny - 2, maxx + 2, maxy + 2)
    cells = shapely.get_parts(shapely.voronoi_polygons(mp, extend_to=env))
    # Match each cell to its site.
    tree = shapely.STRtree(cells)
    site_pts = shapely.points(pts[uniq])
    si, ci = tree.query(site_pts, predicate="within")
    cell_of_site = {int(a): int(b) for a, b in zip(si, ci)}
    # Every original row -> the cell of its (deduplicated) point.
    key_to_site = {tuple(np.round(pts[u], 5)): k for k, u in enumerate(uniq)}
    by_code = {}
    for code, p in zip(codes, pts):
        k = key_to_site.get(tuple(np.round(p, 5)))
        if k is None or k not in cell_of_site:
            continue
        by_code.setdefault(code, set()).add(cell_of_site[k])
    out = {}
    for code, cellset in by_code.items():
        g = shapely.union_all([cells[i] for i in cellset]) if len(cellset) > 1 else cells[next(iter(cellset))]
        # A union of cells can cross itself; GEOS refuses to intersect that (step_postal makes clip valid).
        g = shapely.intersection(shapely.make_valid(g), clip)
        if not g.is_empty:
            out[code] = g
    return out


def step_postal(a):
    import shapely
    work, out = a.work, a.out
    os.makedirs(os.path.join(out, "postal"), exist_ok=True)
    sampler = density_sampler(work)
    only = bbox_filter(a.only_bbox)
    only_box = shapely.box(*only) if only else None
    for cc in LEFT_OUT:
        stale = os.path.join(out, "postal", f"{cc}.tsv.gz")
        if os.path.exists(stale):
            os.remove(stale)
            log(f"postal: removed {cc} (LEFT_OUT)")
    sel = selected_countries(a)
    geon = read_geonames(os.path.join(a.src, "allCountries.txt"), sorted(sel | set(US_COUNTRIES)))
    counts = {}

    def finish_rows(cc, areas, names):
        """areas: code -> polygon; names: code -> place name. Writes postal/<cc>.tsv.gz."""
        rows = []
        for code, poly in areas.items():
            if only_box is not None and not poly.intersects(only_box):
                continue
            poly = shapely.make_valid(poly)
            spot = busiest_spot(poly, sampler)
            if spot is None:
                rp = shapely.point_on_surface(poly)
                lon, lat, near = rp.x, rp.y, 0
            else:
                lon, lat, near = spot
            w, s, e, n = poly.bounds
            rows.append((norm_code(cc, code), code, ascii_fold(names.get(code, "")), lat, lon, s, w, n, e,
                         area_km2(poly), cover_radius(poly, lon, lat), near))
        return rows

    def write_rows(cc, rows):
        rows.sort(key=lambda r: r[0])
        path = os.path.join(out, "postal", f"{cc}.tsv.gz")
        with gzip.open(path + ".tmp", "wt", encoding="ascii", compresslevel=9) as f:
            f.write("# code\tdisplay\tname\tlat\tlon\tminlat\tminlon\tmaxlat\tmaxlon\tarea_km2\tcover_m\tbuildings_near\n")
            for r in rows:
                f.write(f"{r[0]}\t{r[1]}\t{r[2]}\t{r[3]:.6f}\t{r[4]:.6f}\t{r[5]:.6f}\t{r[6]:.6f}\t{r[7]:.6f}\t{r[8]:.6f}\t{r[9]:.3f}\t{r[10]:.0f}\t{r[11]}\n")
        os.replace(path + ".tmp", path)
        counts[cc] = len(rows)
        log(f"postal: {cc} {len(rows)} codes")

    # --- US: Census ZCTA polygons, GeoNames for names and for zips with no ZCTA. -------
    if "US" in sel and (not os.path.exists(os.path.join(out, "postal", "US.tsv.gz")) or a.force):
        log("postal: reading ZCTA polygons")
        attrs, wkb = read_shapefile(os.path.join(a.src, "cb_2020_us_zcta520_500k.zip"), work, ["ZCTA5CE20"])
        z_code = [r[0] for r in attrs]
        z_geom = shapely.from_wkb(wkb)
        names = {}
        for code, place, admin, lat, lon in geon["US"]:
            names.setdefault(code, f"{place}, {admin}" if admin else place)
        for code, place, admin, lat, lon in geon["PR"]:
            names.setdefault(code, f"{place}, PR")  # GeoNames gives PR a numeric admin code
        areas = {c: g for c, g in zip(z_code, z_geom)}
        rows = finish_rows("US", areas, names)
        # Zips without a ZCTA (PO boxes, single-business zips): the ZCTA their point is in.
        by_norm = {r[1]: r for r in rows}
        tree = shapely.STRtree(z_geom)
        extra = []
        for code, place, admin, lat, lon in geon["US"] + geon["PR"]:
            if code in areas or code in by_norm or (lat == 0 and lon == 0):
                continue
            hit = tree.query(shapely.points(lon, lat), predicate="within")
            if len(hit) == 0:
                continue
            host = by_norm.get(z_code[int(hit[0])])
            if host is None:
                continue
            extra.append((norm_code("US", code), code, ascii_fold(names.get(code, "")),) + host[3:])
        write_rows("US", rows + extra)

    # --- Everywhere else: Voronoi cells of GeoNames sites, clipped to each country. -----
    ne = {}
    for iso, _, _, _, g in ne_countries(a):
        ne[iso] = g if iso not in ne else shapely.union(ne[iso], g)
    for cc in sorted(sel - set(US_COUNTRIES)):
        if not geon.get(cc):
            continue
        path = os.path.join(out, "postal", f"{cc}.tsv.gz")
        if os.path.exists(path) and not a.force:
            continue
        clip = ne.get(cc)
        if clip is None:
            log(f"postal: {cc} has no Natural Earth outline; skipped")
            continue
        clip = shapely.union_all(buffer_meters(clip, 500))  # keep coastal cells a little past the coast line
        clip = shapely.make_valid(clip)  # Natural Earth's UAE crosses itself at Dubai; GEOS won't cut against that
        regions = left_out_regions(a)
        if regions is not None and clip.intersects(regions):
            # A code inside one gets no area and is dropped. 1 km wider than the region, or the
            # clip's 500 m past the coast / border would leave a strip along its far side.
            clip = shapely.make_valid(clip.difference(shapely.union_all(buffer_meters(regions, 1000))))
        areas = voronoi_areas(geon[cc], clip, cc)
        names = {}
        for code, place, admin, lat, lon in geon[cc]:
            c = country_code_for_area(cc, code)
            if c is not None:
                names.setdefault(c, place)
        write_rows(cc, finish_rows(cc, areas, names))
    json.dump(counts, open(os.path.join(work, "postal_counts.json"), "w"))


# --- step 3b: towns ---------------------------------------------------------------------
#
# The CUSTOM MAP dialog's search box takes a city, town, village or district name ("Portland,
# OR", "Kreuzberg") as well as a postal code. Its index is towns/<CC>.tsv.gz, one row per
# place, cut from Overture's divisions theme (ODbL, like the tiles): the label point of each
# locality / macrohood / neighborhood, and the outline its division_area gives it (its
# extent, its area, and how far its outline reaches from the label point). A place inside a
# big city's outline names that city as its parent, so the game can offer it as one of the
# city's districts when the whole city is too big for one map.

TOWN_THEMES = {"division": "divisions/division", "division_area": "divisions/division_area"}
TOWN_MIN_POPULATION = 250    # a hamlet (or unclassed locality) is listed only with at least this many people
TOWN_PARENT_MIN_KM2 = 25.0   # a place inside the outline of a city at least this big lists that city as its parent
TOWN_DEDUPE_M = 1500.0       # two rows of one name and parent closer than this are one place (Brooklyn the locality and the borough)
TOWN_JUNK = ("council district", "neighborhood council", "planning area", "census", "ward ", "precinct")
TOWN_ESTIMATE_MIN_POPULATION = 50_000  # a city with no outline anywhere gets a circle sized from its population ...
TOWN_ESTIMATE_DENSITY = 4000.0         # ... at this many people per km^2 (London: ~2,200 km^2 for 8.9 million)
TOWN_KIND_WEIGHT = {"city": 100_000, "town": 10_000, "district": 5_000, "village": 1_000, "hamlet": 100}
# A city or town's other names (Bombay for Mumbai, Calcutta for Kolkata, Peking for Beijing):
# Overture's "alternate" name rules in English or no language, written to the towns files'
# aka column, which the game searches but shows only when one is what the player typed.
TOWN_AKA_KINDS = ("city", "town")
TOWN_AKA_MAX = 3           # names kept per place, in Overture's order
TOWN_AKA_MIN_LETTERS = 4   # a shorter one ("LE" for Leipzig, "FFM") is an abbreviation, not a name
TOWN_AKA_MAX_LEN = 40      # a longer one is a full historic title, never typed
# A locality whose name is its English name plus one of these ("Chennai Corporation", "Belfast
# City District") is listed under the English name.
TOWN_ADMIN_SUFFIXES = ("municipal corporation", "city corporation", "corporation", "city district", "municipality")


def town_files(a):
    """Overture's divisions files (division, division_area), cached like stac_files."""
    path = os.path.join(a.work, f"stac_towns_{a.release}.json")
    if os.path.exists(path):
        return json.load(open(path))
    res = {}
    for name, tt in TOWN_THEMES.items():
        col = fetch_json(f"https://stac.overturemaps.org/{a.release}/{tt}/collection.json")
        items = [l["href"] for l in col["links"] if l.get("rel") == "item"]
        with cf.ThreadPoolExecutor(16) as ex:
            docs = list(ex.map(fetch_json, items))
        res[name] = [{"url": d["assets"]["aws"]["href"], "size": d["assets"]["aws"].get("file:size")} for d in docs]
        log(f"towns: {name} {len(items)} files")
    json.dump(res, open(path, "w"))
    return res


def town_local(a, f):
    """A divisions file on disk: the --mirror copy (fetched into it if missing), else a
    download into the work folder, kept until the step ends."""
    if a.mirror:
        path = mirror_path(a.mirror, f["url"])
    else:
        path = os.path.join(a.work, "towns_dl", os.path.basename(f["url"]))
    if not mirror_has(path, f.get("size")):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        curl_download(f["url"], path, size=f.get("size"))
    return path


def town_name_ok(name):
    low = name.lower()
    return bool(name) and not any(j in low for j in TOWN_JUNK)


def town_cmp_key(s):
    """A name in roughly the game's search form (town_key): lower-case letters and digits,
    anything else one space. Only for telling names apart."""
    return " ".join("".join(c if c.isalnum() else " " for c in s.lower()).split())


def latin_only(s):
    """Whether every letter of s is a Latin one (an accent is fine): a name in another script is
    the place's own name in a language the game can't show, not another English one."""
    for c in s:
        if c.isascii() or unicodedata.combining(c):
            continue
        if c.isalpha() and not unicodedata.name(c, "").startswith("LATIN"):
            return False
    return True


def town_proper_name(primary, en):
    """The name a locality is listed under: its English name when its name is that plus an
    administrative word (TOWN_ADMIN_SUFFIXES), else its name."""
    if en and primary != en:
        pl, el = primary.lower(), en.lower()
        if pl.startswith(el + " ") and pl[len(el) + 1:] in TOWN_ADMIN_SUFFIXES:
            return en
    return primary


def town_akas(rules, name, alt):
    """A place's other names, ASCII-folded, from Overture's name rules: the "alternate" ones in
    English or in no language, Latin-script, at least TOWN_AKA_MIN_LETTERS letters and at most
    TOWN_AKA_MAX_LEN long, not a nickname ("The Windy City"), and neither holding nor held by
    its name or English name ("New York City", "Newcastle": the search finds those already).
    At most TOWN_AKA_MAX, in Overture's order."""
    own = [k for k in (town_cmp_key(name), town_cmp_key(alt)) if k]
    out, seen = [], set(own)
    for rule in rules or []:
        if rule.get("variant") != "alternate" or (rule.get("language") or "en") != "en":
            continue
        v = rule.get("value") or ""
        if not latin_only(v):
            continue
        f = " ".join(ascii_fold(v).replace("|", " ").split())
        k = town_cmp_key(f)
        if len(k.replace(" ", "")) < TOWN_AKA_MIN_LETTERS or len(f) > TOWN_AKA_MAX_LEN or k.startswith("the "):
            continue
        if k in seen or any(o in k or k in o for o in own) or not town_name_ok(f):
            continue
        seen.add(k)
        out.append(f)
        if len(out) >= TOWN_AKA_MAX:
            break
    return out


def step_towns(a):
    import pyarrow.parquet as pq
    import shapely
    countries = selected_countries(a)
    only = bbox_filter(a.only_bbox)
    out_dir = os.path.join(a.out, "towns")
    os.makedirs(out_dir, exist_ok=True)
    for cc in LEFT_OUT:
        stale = os.path.join(out_dir, f"{cc}.tsv.gz")
        if os.path.exists(stale):
            os.remove(stale)
            log(f"towns: removed {cc} (LEFT_OUT)")
    files = town_files(a)
    sampler = density_sampler(a.work)

    # 1. Divisions: regions (for their names), the admin areas a city may borrow its outline
    #    from, and the places worth listing.
    regions = {}  # "US-OR" -> [names, English first]
    admins = {}   # id -> (cc, folded name): regions, counties, localadmins
    rows = {}     # id -> dict
    cols = ["id", "country", "subtype", "class", "names", "region", "hierarchies", "population", "wikidata", "bbox"]
    for f in files["division"]:
        pf = pq.ParquetFile(town_local(a, f))
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg, columns=cols)
            cc_col = tbl.column("country").to_pylist()
            keep = [i for i, cc in enumerate(cc_col) if cc in countries]
            if not keep:
                continue
            for r in tbl.take(keep).to_pylist():
                sub, cls = r["subtype"], r["class"]
                names = r["names"] or {}
                primary = ascii_fold(names.get("primary") or "")
                common = dict(names.get("common") or [])
                en = ascii_fold(common.get("en") or "")
                if not primary and en:
                    primary = en  # a name in another script folds to nothing: 銀座 is listed as Ginza
                if not primary:
                    primary = transliterate(names.get("primary") or "", r["country"])  # Ниш with no English name: Nis
                cc = "US" if r["country"] == "PR" else r["country"]
                if sub in ("region", "county", "localadmin", "macrocounty"):
                    admins[r["id"]] = (cc, primary.lower())
                if sub == "region":
                    alts = []
                    for n in [en, primary] + [p.strip() for p in primary.split(" / ")]:  # English first: the game shows the first
                        if n and n not in alts:
                            alts.append(n)
                    regions[r["region"]] = alts
                    continue
                if sub not in ("locality", "macrohood", "neighborhood"):
                    continue
                if sub == "locality":
                    primary = town_proper_name(primary, en)  # Chennai Corporation: Chennai
                pop = r["population"] or 0
                if sub == "locality":
                    kind = cls if cls in ("city", "town", "village") else "hamlet"
                    if kind == "hamlet" and pop < TOWN_MIN_POPULATION:
                        continue
                else:
                    kind = "district"
                    if not (r["wikidata"] or pop):
                        continue
                if not town_name_ok(primary):
                    continue
                b = r["bbox"]
                lon, lat = (b["xmin"] + b["xmax"]) * 0.5, (b["ymin"] + b["ymax"]) * 0.5
                if only and not (only[0] <= lon <= only[2] and only[1] <= lat <= only[3]):
                    continue
                # Context: the nearest named locality above it, else its county.
                ctx = ""
                hier = (r["hierarchies"] or [[]])[0] or []
                for h in reversed(hier[:-1]):
                    if h["subtype"] in ("locality", "county") and h["name"]:
                        ctx = ascii_fold(h["name"]) or transliterate(h["name"], r["country"])
                        break
                alt = en if en != primary else ""
                akas = town_akas(names.get("rules"), primary, alt) if kind in TOWN_AKA_KINDS else []
                rows[r["id"]] = {"cc": cc, "kind": kind, "name": primary, "alt": alt, "aka": "|".join(akas),
                                 "region": r["region"] or "", "ctx": ctx if ctx != primary else "",
                                 "lat": lat, "lon": lon, "pop": pop, "sub": sub}
        log(f"towns: {len(rows)} places so far")
    cut_out = left_out_regions(a)
    if cut_out is not None:
        ids = list(rows)
        inside = shapely.contains_xy(cut_out, [rows[i]["lon"] for i in ids], [rows[i]["lat"] for i in ids])
        for i, out in zip(ids, inside):
            if out:
                del rows[i]
        log(f"towns: {int(inside.sum())} places inside {' '.join(LEFT_OUT_REGIONS)} left out")
    city_names = {(r["cc"], r["name"].lower()) for r in rows.values() if r["kind"] in ("city", "town")}
    admins = {d: v for d, v in admins.items() if v in city_names}

    # 2. Outlines (land only, the biggest part when there are several): each place's own,
    #    and the same-named admin areas (Berlin the city has none; Berlin the state has).
    geoms, admin_geoms = {}, {}
    for f in files["division_area"]:
        pf = pq.ParquetFile(town_local(a, f))
        for rg in range(pf.num_row_groups):
            tbl = pf.read_row_group(rg, columns=["division_id", "class", "geometry"])
            ids = tbl.column("division_id").to_pylist()
            cls = tbl.column("class").to_pylist()
            keep = [i for i, d in enumerate(ids) if (d in rows or d in admins) and cls[i] != "maritime"]
            if not keep:
                continue
            wkb = tbl.column("geometry").take(keep).to_pylist()
            for i, g in zip(keep, shapely.from_wkb(wkb)):
                if g is None or g.is_empty:
                    continue
                d = ids[i]
                dst = geoms if d in rows else admin_geoms
                if d not in dst or shapely.area(g) > shapely.area(dst[d]):
                    dst[d] = g
    log(f"towns: {len(geoms)} outlines, {len(admin_geoms)} same-named admin areas")
    by_name = {}
    for d, g in admin_geoms.items():
        by_name.setdefault(admins[d], []).append(g)
    borrowed = estimated = 0
    for d, r in rows.items():
        if d in geoms or r["kind"] not in ("city", "town"):
            continue
        pt = shapely.points(r["lon"], r["lat"])
        fits = [g for g in by_name.get((r["cc"], r["name"].lower()), []) if shapely.contains(g, pt)]
        if fits:
            geoms[d] = min(fits, key=shapely.area)
            borrowed += 1

    for d, r in rows.items():
        g = geoms.get(d)
        if g is not None:
            g = shapely.make_valid(g)
            geoms[d] = g
            w, s, e, n = g.bounds
            r.update(minlat=s, minlon=w, maxlat=n, maxlon=e, area=area_km2(g), cover=cover_radius(g, r["lon"], r["lat"]))
        elif r["kind"] in ("city", "town") and r["pop"] >= TOWN_ESTIMATE_MIN_POPULATION:
            # No outline anywhere (London): a circle the size its population suggests, so a
            # big city still reads as too big for one map and still gets its districts.
            area = r["pop"] / TOWN_ESTIMATE_DENSITY
            rad = math.sqrt(area / math.pi) * 1000.0
            dlat = rad / 111320.0
            dlon = dlat / max(0.1, math.cos(math.radians(r["lat"])))
            r.update(minlat=r["lat"] - dlat, minlon=r["lon"] - dlon, maxlat=r["lat"] + dlat, maxlon=r["lon"] + dlon,
                     area=area, cover=rad, est=rad)
            estimated += 1
        else:
            r.update(minlat=r["lat"], minlon=r["lon"], maxlat=r["lat"], maxlon=r["lon"], area=0.0, cover=0.0)
        spot = busiest_spot(shapely.buffer(shapely.points(r["lon"], r["lat"]), 0.0005), sampler)
        r["near"] = spot[2] if spot else 0
    log(f"towns: {borrowed} outlines borrowed from a same-named area, {estimated} estimated from population")

    # 3. Parents: the smallest bigger place whose outline holds the place's label point (or,
    #    for a city with only an estimated circle, a district in that circle with none).
    def can_host(host, r):
        if host is r or host["cc"] != r["cc"] or host["area"] <= r["area"]:
            return False
        return not (r["pop"] and host["pop"] and host["pop"] <= r["pop"])  # Berlin is not part of Mitte
    big = [d for d, r in rows.items() if r["kind"] != "district" and r["area"] >= TOWN_PARENT_MIN_KM2 and d in geoms]
    tree = shapely.STRtree([geoms[d] for d in big])
    ids = list(rows)
    pts = shapely.points([rows[d]["lon"] for d in ids], [rows[d]["lat"] for d in ids])
    pi, gi = tree.query(pts, predicate="within")
    for p, gk in zip(pi.tolist(), gi.tolist()):
        d, host = ids[p], big[gk]
        if not can_host(rows[host], rows[d]):
            continue
        cur = rows[d].get("parent")
        if cur is None or rows[host]["area"] < rows[cur]["area"]:
            rows[d]["parent"] = host
    for host, h in rows.items():
        if "est" not in h:
            continue
        for d in ids:
            r = rows[d]
            if r["kind"] != "district" or r.get("parent") or r["region"] != h["region"] or not can_host(h, r):
                continue
            if meters_between(h["lon"], h["lat"], r["lon"], r["lat"]) <= h["est"]:
                r["parent"] = host
    for r in rows.values():
        if r.get("parent") and r["kind"] == "hamlet":
            r["kind"] = "district"  # an unclassed locality inside a city (Brooklyn, Pacific Palisades)

    # 4. One row per place: the same name within TOWN_DEDUPE_M is one place (Brooklyn the
    #    locality and Brooklyn the borough); the row kept is the more important -- on a tie a
    #    city / town over a district (Hollywood, FL the city, not its neighborhood twin), then
    #    the one with an outline -- and whatever named the other as its parent names it instead.
    def weight(r):
        return max(r["pop"], TOWN_KIND_WEIGHT[r["kind"]]) + r["near"]
    order = sorted(rows, key=lambda d: (-weight(rows[d]), rows[d]["kind"] == "district", -rows[d]["area"], d))
    by_key, merged = {}, {}
    for d in order:
        r = rows[d]
        twins = by_key.setdefault((r["cc"], r["name"].lower()), [])
        twin = next((o for o in twins if meters_between(r["lon"], r["lat"], rows[o]["lon"], rows[o]["lat"]) < TOWN_DEDUPE_M), None)
        if twin is not None:
            merged[d] = twin
            continue
        twins.append(d)
    for r in rows.values():
        p = r.get("parent")
        while p in merged:
            p = merged[p]
        r["parent"] = p
    for d, twin in merged.items():
        if rows[twin].get("parent") == twin:
            rows[twin]["parent"] = None

    # 5. Per country, most important first; parents as row numbers in the same file.
    by_cc = {}
    for d in order:
        if d not in merged:
            by_cc.setdefault(rows[d]["cc"], []).append(d)
    for cc, ds in sorted(by_cc.items()):
        row_of = {d: i for i, d in enumerate(ds)}
        path = os.path.join(out_dir, f"{cc}.tsv.gz")
        with gzip.open(path + ".tmp", "wt", encoding="ascii", compresslevel=9) as fh:
            fh.write("# kind\tname\talt\tregion\tregion_names\tcontext\tlat\tlon\tminlat\tminlon\tmaxlat\tmaxlon"
                     "\tarea_km2\tcover_m\tpopulation\tbuildings_near\tparent\taka\n")
            for d in ds:
                r = rows[d]
                reg = r["region"]
                code = reg.split("-", 1)[1] if "-" in reg else reg
                rn = "|".join(regions.get(reg, []))
                par = row_of.get(r.get("parent"), -1)
                clean = lambda s: s.replace("\t", " ").replace("\n", " ")
                fh.write(f"{r['kind']}\t{clean(r['name'])}\t{clean(r['alt'])}\t{code}\t{clean(rn)}\t{clean(r['ctx'])}"
                         f"\t{r['lat']:.6f}\t{r['lon']:.6f}\t{r['minlat']:.6f}\t{r['minlon']:.6f}\t{r['maxlat']:.6f}"
                         f"\t{r['maxlon']:.6f}\t{r['area']:.3f}\t{r['cover']:.0f}\t{r['pop']}\t{r['near']}\t{par}"
                         f"\t{clean(r['aka'])}\n")
        os.replace(path + ".tmp", path)
        log(f"towns: {cc} {len(ds)} places")
    if not a.mirror:
        shutil.rmtree(os.path.join(a.work, "towns_dl"), ignore_errors=True)

    write_world_towns(out_dir, os.path.join(a.out, TOWN_WORLD_FILE))


# The world index: the places worth finding without naming their country, across every
# country's towns file -- so "Cancun" finds Cancun, Mexico from a player whose home country is
# the United States. One row per place, the most important first: its country, its row in
# towns/<CC>.tsv.gz, its kind, name and English name, the region label the game shows after it
# (a US state's code, elsewhere the region's English name), its population and its weight
# (TOWN_KIND_WEIGHT's order). Only what the search needs: a pick loads the country's own file.
# It sits beside towns/, not in it, so `merge` never copies one region's partial index over
# the whole one: it is rebuilt from every towns file there (merge and cut do it themselves).
TOWN_WORLD_FILE = "towns-world.tsv.gz"
TOWN_WORLD_MIN_WEIGHT = 10_000  # every city and town; a village, district or hamlet from this weight (population + buildings near)


def write_world_towns(towns_dir, path):
    rows = []
    for f in sorted(os.listdir(towns_dir)) if os.path.isdir(towns_dir) else []:
        if not f.endswith(".tsv.gz") or len(f) != len("XX.tsv.gz"):
            continue
        cc = f[:2]
        if cc in LEFT_OUT or cc in NOT_BAKED:
            continue  # a stale index a bucket still holds (merge only deletes local ones)
        with gzip.open(os.path.join(towns_dir, f), "rt", encoding="ascii", errors="replace") as fh:
            row = -1
            for line in fh:
                if line.startswith("#"):
                    continue
                row += 1  # the game counts rows as it reads them: every non-comment line
                c = line.rstrip("\n").split("\t")
                if len(c) < 17 or c[0] not in TOWN_KIND_WEIGHT:
                    continue
                try:
                    pop, near = int(c[14] or 0), int(c[15] or 0)
                except ValueError:
                    continue
                weight = max(pop, TOWN_KIND_WEIGHT[c[0]]) + near
                if c[0] not in ("city", "town") and weight < TOWN_WORLD_MIN_WEIGHT:
                    continue
                region = c[3] if cc == "US" or not c[4] else c[4].split("|")[0]
                aka = c[17] if len(c) > 17 else ""  # a towns file baked before the aka column has none
                rows.append((weight, cc, row, c[0], c[1], c[2], region, pop, aka))
    rows.sort(key=lambda r: (-r[0], r[1], r[2]))
    with gzip.open(path + ".tmp", "wt", encoding="ascii", compresslevel=9) as fh:
        fh.write("# cc\trow\tkind\tname\talt\tregion\tpopulation\tweight\taka\n")
        for weight, cc, row, kind, name, alt, region, pop, aka in rows:
            fh.write(f"{cc}\t{row}\t{kind}\t{name}\t{alt}\t{region}\t{pop}\t{weight}\t{aka}\n")
    os.replace(path + ".tmp", path)
    log(f"world: {len(rows)} places in {TOWN_WORLD_FILE} ({os.path.getsize(path) / 1e6:.1f} MB)")


def step_world(a):
    """The world index (TOWN_WORLD_FILE) from the towns files already baked: in --into (the
    hosted version's small files, as for merge) when given, else in this root's output. Takes
    seconds; `towns`, `merge` and `cut` run it themselves."""
    root = a.into or a.out
    write_world_towns(os.path.join(root, "towns"), os.path.join(root, TOWN_WORLD_FILE))
    stamp_manifest(root)


def stamp_manifest(root):
    """Re-date root's manifest.json (when it has one). The game re-downloads its cached
    indexes (tiles/13/idx, postal/, towns/, the world index) when the hosted manifest changes
    (geo_index_check in src/map/geodata.odin), so upload it with any changed index file."""
    path = os.path.join(root, "manifest.json")
    if not os.path.isfile(path):
        return
    manifest = json.load(open(path))
    manifest["created"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    json.dump(manifest, open(path, "w"), indent=2)

# --- step 4: meta -----------------------------------------------------------------------

# The credits the data needs wherever it is shown or handed out (manifest.json,
# ATTRIBUTION.txt, LICENSE.txt): every source Overture lists for the themes baked here
# (https://docs.overturemaps.org/attribution/ -- buildings, transportation, base) plus the
# postal codes' sources. The game shows the same list: lang/en.lang's credit.custom /
# credit.postal, its credits screen (credits.*) and maps/LICENSE.txt, the notice it copies
# beside the tiles players download. After changing either text, re-run `meta` and upload
# LICENSE.txt, ATTRIBUTION.txt and manifest.json again (the game doesn't read them).
ATTRIBUTION = (
    "Map data (c) OpenStreetMap contributors, Overture Maps Foundation (ODbL). "
    "Roads: data from TomTom (ODbL). "
    "Buildings: Global ML Building Footprints, licensed by Microsoft under the ODbL; "
    "Esri Community Maps contributors, Google Open Buildings and work derived from "
    "BTN 2024 ign.es (CC BY 4.0); USGS 3D Elevation Program (public domain). "
    "Postal codes: GeoNames (CC BY 4.0), US Census Bureau (public domain). "
    "Borders: Natural Earth (public domain). "
    "Places: data from Meta, Microsoft, PinMeTo, Krick, RenderSEO, DAC and BrightQuery "
    "(CDLA Permissive 2.0); data from Foursquare, Copyright 2024 Foursquare Labs, Inc., "
    "All rights reserved (Apache 2.0; transformed to the Overture schema, changed 2026-03-18); "
    "data from AllThePlaces (CC0 1.0)."
)

# The license texts the meta step copies beside the bake: the places' CDLA Permissive 2.0
# and Apache 2.0 (both ask for their text to go with the data) and Foursquare's notice.
# They live in the game's maps/ folder, which is also where this script ships.
LICENSE_FILES = ["ODbL-1.0.txt", "CDLA-Permissive-2.0.txt", "Apache-2.0.txt", "FOURSQUARE-NOTICE.txt"]

LICENSE_TEXT = """These files are a derivative database of OpenStreetMap and Overture Maps data,
made available under the Open Database License (ODbL) 1.0:
https://opendatacommons.org/licenses/odbl/1-0/

Contents and sources:
  tiles/   buildings, roads, water, green areas and places from Overture Maps (release {release}):
             OpenStreetMap contributors (ODbL)
             roads: data from TomTom (ODbL)
             buildings: Global ML Building Footprints, licensed by Microsoft under the
               ODbL; Esri Community Maps contributors (CC BY 4.0); Google Open Buildings
               (CC BY 4.0); work derived from BTN 2024 ign.es (CC BY 4.0); Qian Shi,
               et al., A First High-quality Vector Data of Buildings in East Asian
               Countries Based on a Comprehensive Large-scale Mapping Framework,
               Zenodo, 2023, doi:10.5281/zenodo.8174931 (CC BY 4.0); USGS 3D
               Elevation Program (public domain)
           places (each place's location and category only), which are NOT under the
           ODbL but under their own licenses:
             data from Meta, Microsoft, PinMeTo, Krick, RenderSEO, DAC, BrightQuery,
             Birdeye, Uberall and OpenTravel Alliance:
               Community Data License Agreement - Permissive 2.0 (CDLA-Permissive-2.0.txt)
             data from Foursquare. Copyright 2024 Foursquare Labs, Inc. All rights
               reserved. Apache License 2.0 (Apache-2.0.txt); Foursquare data was
               transformed to the Overture schema, changed 2026-03-18; Foursquare's
               notice is FOURSQUARE-NOTICE.txt
             data from AllThePlaces: CC0 1.0
             Places marked permanently closed, or that Overture is less sure than
             {min_conf} exist, were dropped.
  postal/  postal-code areas: US Census Bureau ZCTAs (public domain) and GeoNames postal
           codes (CC BY 4.0, https://www.geonames.org/), clipped to Natural Earth country
           outlines (public domain), with building density from the tiles.
  towns/   town and city names for the search box (each place's name, label point and
           size), from Overture Maps' divisions (ODbL): OpenStreetMap contributors;
           geoBoundaries (CC BY 4.0, https://www.geoboundaries.org/); Esri Community
           Maps contributors (CC BY 4.0); Land Information New Zealand (LINZ) (CC BY
           4.0).

Attribution: (c) OpenStreetMap contributors, https://www.openstreetmap.org/copyright;
Overture Maps Foundation, https://overturemaps.org (every source's credit:
https://docs.overturemaps.org/attribution/); GeoNames, https://www.geonames.org.

The CC BY 4.0 data above (license: https://creativecommons.org/licenses/by/4.0/) was
modified: cut into map tiles, filtered to what the game draws and converted to its own
format, the GeoNames postal codes turned into postal-code areas, and the divisions' town
names cut into a per-country search index.

How these files were made (ODbL 4.6): geobake.py, which ships with Zombies Aren't Real in
its maps/ folder (maps/geobake.py). Run it against the same Overture release to make them
again; its opening comment lists the inputs and where to get them.
"""


def step_meta(a):
    out = a.out
    counts = {}
    pdir = os.path.join(out, "postal")
    if os.path.isdir(pdir):
        for f in sorted(os.listdir(pdir)):
            if f.endswith(".tsv.gz"):
                with gzip.open(os.path.join(pdir, f), "rt") as fh:
                    counts[f[:2]] = sum(1 for line in fh if not line.startswith("#"))
    with open(os.path.join(out, "countries.tsv"), "w") as f:
        f.write("# cc\tname\tcodes\n")
        for cc in US_COUNTRIES[:1] + sorted(c for c in counts if c != "US"):
            if cc in counts:
                f.write(f"{cc}\t{COUNTRY_NAMES.get(cc, cc)}\t{counts[cc]}\n")
    tiles_dir = os.path.join(out, "tiles", str(Z))
    ntiles = 0
    if os.path.isdir(tiles_dir):
        for d in os.listdir(tiles_dir):
            p = os.path.join(tiles_dir, d)
            if d != "idx" and os.path.isdir(p):
                ntiles += len(os.listdir(p))
    manifest = {
        "format": "zombies-arent-real custom map data",
        "data_version": DATA_VERSION,
        "tile_zoom": Z, "index_zoom": CZ, "tile_format": "ZTL1", "tile_version": TILE_VERSION,
        "overture_release": a.release,
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "countries": counts, "tiles": ntiles,
        "attribution": ATTRIBUTION, "license": "ODbL-1.0 (places: CDLA-Permissive-2.0, Apache-2.0, CC0-1.0)",
        "place_min_confidence": a.place_min_confidence,
    }
    json.dump(manifest, open(os.path.join(out, "manifest.json"), "w"), indent=2)
    open(os.path.join(out, "LICENSE.txt"), "w").write(
        LICENSE_TEXT.format(release=a.release, min_conf=a.place_min_confidence))
    open(os.path.join(out, "ATTRIBUTION.txt"), "w").write(ATTRIBUTION + "\n")
    here = os.path.dirname(os.path.abspath(__file__))
    for name in LICENSE_FILES:  # beside the script when shipped as maps/geobake.py, else the repo's maps/
        for d in (here, os.path.join(here, "..", "..", "maps")):
            if os.path.exists(os.path.join(d, name)):
                shutil.copyfile(os.path.join(d, name), os.path.join(out, name))
                break
        else:
            log(f"meta: WARNING: {name} not found beside geobake.py or in maps/; copy it into {out} by hand")
    log(f"meta: {len(counts)} countries, {ntiles} tiles")


def step_prune(a):
    """Delete every baked tile the coverage no longer holds, and clear its bit in the block's
    index (run `coverage --force` first, after a country is taken out: LEFT_OUT)."""
    cov = load_coverage(a.work)
    idx_dir = os.path.join(a.out, "tiles", str(Z), "idx")
    if not os.path.isdir(idx_dir):
        log("prune: nothing baked")
        return
    removed = 0
    for name in sorted(os.listdir(idx_dir)):
        if not name.endswith(".bin"):
            continue
        bx, by = (int(v) for v in name[:-4].split("_"))
        path = os.path.join(idx_dir, name)
        bits = np.unpackbits(np.fromfile(path, np.uint8), bitorder="little")[:4096].copy()
        changed = False
        for i in np.flatnonzero(bits):
            ly, lx = divmod(int(i), 64)
            tx, ty = bx * 64 + lx, by * 64 + ly
            if cov[tx, ty]:
                continue
            tp = os.path.join(a.out, "tiles", str(Z), str(tx), f"{ty}.ztl")
            if os.path.exists(tp):
                os.remove(tp)
            bits[i] = 0
            changed = True
            removed += 1
        if changed:
            with open(path + ".tmp", "wb") as f:
                f.write(np.packbits(bits, bitorder="little").tobytes())
            os.replace(path + ".tmp", path)
    log(f"prune: removed {removed} tiles outside the coverage")


def step_merge(a):
    """Fold this root's bake -- one chunk of a bake done a part of the world at a time, its
    tiles already uploaded -- into --into, a folder holding the hosted version's small files
    (tiles/13/idx/, postal/, towns/, manifest.json, countries.tsv): each block index is ORed
    into the hosted one, the chunk's postal and town indexes are copied over, and the
    manifest's counts and countries.tsv are brought up to date. Upload --into's files after
    the chunk's tiles, so the game never finds an index bit for a tile not there yet."""
    into = a.into
    if not into or not os.path.isfile(os.path.join(into, "manifest.json")):
        sys.exit("merge: pass --into DIR, a folder holding the hosted version's manifest.json")
    src_idx = os.path.join(a.out, "tiles", str(Z), "idx")
    dst_idx = os.path.join(into, "tiles", str(Z), "idx")
    os.makedirs(dst_idx, exist_ok=True)
    added = 0
    for name in sorted(os.listdir(src_idx)) if os.path.isdir(src_idx) else []:
        if not name.endswith(".bin"):
            continue
        new = np.fromfile(os.path.join(src_idx, name), np.uint8)
        dp = os.path.join(dst_idx, name)
        old = np.fromfile(dp, np.uint8) if os.path.exists(dp) else np.zeros(len(new), np.uint8)
        added += int(np.unpackbits(new & ~old).sum())
        with open(dp + ".tmp", "wb") as f:
            f.write((new | old).tobytes())
        os.replace(dp + ".tmp", dp)
    manifest = json.load(open(os.path.join(into, "manifest.json")))
    counts = manifest.get("countries", {})
    copied = []
    for sub in ("postal", "towns"):
        sd, dd = os.path.join(a.out, sub), os.path.join(into, sub)
        os.makedirs(dd, exist_ok=True)
        for cc in LEFT_OUT:
            stale = os.path.join(dd, f"{cc}.tsv.gz")
            if os.path.exists(stale):
                os.remove(stale)
                log(f"merge: removed {sub}/{cc} (LEFT_OUT); delete it from the bucket too")
            if sub == "postal":
                counts.pop(cc, None)
        for f in sorted(os.listdir(sd)) if os.path.isdir(sd) else []:
            if not f.endswith(".tsv.gz"):
                continue
            shutil.copyfile(os.path.join(sd, f), os.path.join(dd, f))
            copied.append(f"{sub}/{f}")
            if sub == "postal":
                with gzip.open(os.path.join(sd, f), "rt") as fh:
                    counts[f[:2]] = sum(1 for line in fh if not line.startswith("#"))
    names = {iso: admin for iso, admin, _, _, _ in ne_countries(a)}
    with open(os.path.join(into, "countries.tsv"), "w") as f:
        f.write("# cc\tname\tcodes\n")
        for cc in US_COUNTRIES[:1] + sorted(c for c in counts if c != "US"):
            if cc in counts:
                f.write(f"{cc}\t{COUNTRY_NAMES.get(cc) or names.get(cc, cc)}\t{counts[cc]}\n")
    manifest["countries"] = dict(sorted(counts.items()))
    manifest["tiles"] = int(manifest.get("tiles", 0)) + added
    manifest["created"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    json.dump(manifest, open(os.path.join(into, "manifest.json"), "w"), indent=2)
    log(f"merge: {added} tiles added ({manifest['tiles']} in all), {len(copied)} index files copied, "
        f"{len(counts)} countries with postal codes")
    write_world_towns(os.path.join(into, "towns"), os.path.join(into, TOWN_WORLD_FILE))


def left_out_geoms(a):
    """Every left-out outline as separate parts: the LEFT_OUT countries, LEFT_OUT_AREAS and
    LEFT_OUT_REGIONS."""
    import shapely
    gs = [g for iso, admin, _, _, g in ne_countries(a) if iso in LEFT_OUT or admin in LEFT_OUT_AREAS]
    regions = left_out_regions(a)
    if regions is not None:
        gs.append(regions)
    return list(shapely.get_parts(shapely.union_all(gs))) if gs else []


def step_cut(a):
    """Take what is left out now out of a bake already hosted: --into holds the hosted
    version's small files (as for merge). Every tile whose centre is inside a left-out
    country or region loses its index bit, the LEFT_OUT countries' postal and town files are
    removed, and the manifest and countries.tsv follow. The tiles to delete from the bucket
    are written to <into>/cut-tiles.txt (paths under the version), the removed postal / town
    files to cut-files.txt: upload the indexes first (`rclone copy`), then `rclone delete
    --files-from-raw` both lists, so the game never asks for a tile already gone."""
    import shapely
    into = a.into
    if not into or not os.path.isfile(os.path.join(into, "manifest.json")):
        sys.exit("cut: pass --into DIR, a folder holding the hosted version's manifest.json")
    idx_dir = os.path.join(into, "tiles", str(Z), "idx")
    parts = left_out_geoms(a)
    for p in parts:
        shapely.prepare(p)
    tree = shapely.STRtree(parts)
    tiles, cut = [], 0
    for name in sorted(os.listdir(idx_dir)):
        if not name.endswith(".bin"):
            continue
        bx, by = (int(v) for v in name[:-4].split("_"))
        w, s, e, n = tile_bounds(np.array([bx * 64, bx * 64 + 63]), np.array([by * 64, by * 64 + 63]))
        if not len(tree.query(shapely.box(w.min(), s.min(), e.max(), n.max()))):
            continue
        path = os.path.join(idx_dir, name)
        bits = np.unpackbits(np.fromfile(path, np.uint8), bitorder="little")
        on = np.flatnonzero(bits[:4096])
        if not len(on):
            continue
        ly, lx = np.divmod(on, 64)
        tx, ty = bx * 64 + lx, by * 64 + ly
        tw, ts, te, tn = tile_bounds(tx, ty)
        cx, cy = (tw + te) / 2, (ts + tn) / 2
        inside = np.zeros(len(on), bool)
        for p in parts:
            inside |= shapely.contains_xy(p, cx, cy)
        if not inside.any():
            continue
        bits[on[inside]] = 0
        with open(path + ".tmp", "wb") as f:
            f.write(np.packbits(bits, bitorder="little").tobytes())
        os.replace(path + ".tmp", path)
        tiles += [f"tiles/{Z}/{x}/{y}.ztl" for x, y in zip(tx[inside], ty[inside])]
        cut += int(inside.sum())
    with open(os.path.join(into, "cut-tiles.txt"), "w") as f:
        f.write("".join(t + "\n" for t in tiles))
    manifest = json.load(open(os.path.join(into, "manifest.json")))
    counts = manifest.get("countries", {})
    files = []
    for sub in ("postal", "towns"):
        for cc in LEFT_OUT:
            fp = os.path.join(into, sub, f"{cc}.tsv.gz")
            if os.path.exists(fp):
                os.remove(fp)
                files.append(f"{sub}/{cc}.tsv.gz")
            if sub == "postal":
                counts.pop(cc, None)
    with open(os.path.join(into, "cut-files.txt"), "w") as f:
        f.write("".join(t + "\n" for t in files))
    names = {iso: admin for iso, admin, _, _, _ in ne_countries(a)}
    with open(os.path.join(into, "countries.tsv"), "w") as f:
        f.write("# cc\tname\tcodes\n")
        for cc in US_COUNTRIES[:1] + sorted(c for c in counts if c != "US"):
            if cc in counts:
                f.write(f"{cc}\t{COUNTRY_NAMES.get(cc) or names.get(cc, cc)}\t{counts[cc]}\n")
    manifest["countries"] = dict(sorted(counts.items()))
    manifest["tiles"] = int(manifest.get("tiles", 0)) - cut
    manifest["created"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    json.dump(manifest, open(os.path.join(into, "manifest.json"), "w"), indent=2)
    log(f"cut: {cut} tiles taken out ({manifest['tiles']} left), {len(files)} postal / town files removed: "
        f"{' '.join(files) or '-'}")
    write_world_towns(os.path.join(into, "towns"), os.path.join(into, TOWN_WORLD_FILE))


def step_check(a):
    out = a.out
    total = 0
    n = 0
    biggest = (0, "")
    tiles_dir = os.path.join(out, "tiles", str(Z))
    for d in os.listdir(tiles_dir):
        p = os.path.join(tiles_dir, d)
        if d == "idx" or not os.path.isdir(p):
            continue
        for f in os.listdir(p):
            s = os.path.getsize(os.path.join(p, f))
            total += s
            n += 1
            if s > biggest[0]:
                biggest = (s, f"{d}/{f}")
    log(f"check: {n} tiles, {total / 2**30:.2f} GB, biggest {biggest[0] / 2**20:.2f} MB ({biggest[1]})")


def job_main(argv):
    """Child-process entry: `geobake.py _job <file|block> <json args> <result path>`."""
    kind, args, res = argv[0], json.loads(argv[1]), argv[2]
    if kind == "file":
        r = process_file(tuple(args))
    else:
        r = assemble_block(tuple(args))
    with open(res + ".tmp", "w") as f:
        json.dump(list(r), f)
    os.replace(res + ".tmp", res)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "_job":
        job_main(sys.argv[2:])
        return
    # A box west of Greenwich starts with "-", which argparse would take for an option:
    # glue "--only-bbox -74.0,..." into "--only-bbox=-74.0,..." first.
    argv = sys.argv[1:]
    for k in range(len(argv) - 1):
        if argv[k] == "--only-bbox" and argv[k + 1].startswith("-"):
            argv[k:k + 2] = [f"--only-bbox={argv[k + 1]}", ""]
    argv = [v for v in argv if v != ""]
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=["coverage", "mirror", "tiles", "postal", "towns", "world", "meta", "prune", "merge", "cut", "check", "all"])
    ap.add_argument("--root", default="geodata", help="working root (default ./geodata)")
    ap.add_argument("--release", default="2026-09-23.1", help="Overture release to bake from")
    ap.add_argument("--jobs", type=int, default=4, help="parallel workers (cutting / assembling)")
    ap.add_argument("--downloads", type=int, default=8, help="parallel downloads in the mirror step")
    ap.add_argument("--mirror", default="", help="folder that keeps the Overture files (reused by every later bake of the release)")
    ap.add_argument("--place-min-confidence", type=float, default=PLACE_MIN_CONFIDENCE,
                    help=f"drop places Overture is less sure exist (0..1, default {PLACE_MIN_CONFIDENCE})")
    ap.add_argument("--countries", default="all",
                    help="which countries to bake: codes, continents or subregions, comma-separated; "
                         "'first' is the US + Europe bake, '-X' takes X away (default all)")
    ap.add_argument("--skip-idx", action="append", default=[],
                    help="an idx/ folder of tiles already baked elsewhere: coverage leaves them out (repeatable)")
    ap.add_argument("--only-bbox", default="", help="W,S,E,N: bake only this box (a test bake)")
    ap.add_argument("--into", default="", help="merge / cut: the folder holding the hosted version's small files")
    ap.add_argument("--force", action="store_true", help="rebuild the step's outputs")
    a = ap.parse_args(argv)
    a.src = os.path.join(a.root, "src")
    a.work = os.path.join(a.root, "work", a.release)  # per release: its done-markers and fragments are that release's
    a.out = os.path.join(a.root, "out", DATA_VERSION)
    a.mirror = os.path.abspath(a.mirror) if a.mirror else ""
    a.skip_idx = [os.path.abspath(d) for d in a.skip_idx]
    a.into = os.path.abspath(a.into) if a.into else ""
    for d in (a.src, a.work, a.out):
        os.makedirs(d, exist_ok=True)
    steps = ["coverage", "tiles", "postal", "towns", "meta"] if a.step == "all" else [a.step]
    for s in steps:
        {"coverage": step_coverage, "mirror": step_mirror, "tiles": step_tiles, "postal": step_postal,
         "towns": step_towns, "world": step_world, "meta": step_meta, "prune": step_prune, "merge": step_merge, "cut": step_cut, "check": step_check}[s](a)


if __name__ == "__main__":
    main()

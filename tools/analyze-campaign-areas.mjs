import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'map/data/district-1.json');
const raw = JSON.parse(await fs.readFile(FILE, 'utf8'));

function decode(runs, size) {
  const output = new Uint8Array(size);
  let offset = 0;
  for (const [value, count] of runs) {
    if (!Number.isInteger(value) || !Number.isInteger(count) || count < 1 || offset + count > size) {
      throw new Error('Invalid RLE map data');
    }
    output.fill(value, offset, offset + count);
    offset += count;
  }
  if (offset !== size) throw new Error(`RLE size mismatch: ${offset}/${size}`);
  return output;
}

const size = raw.width * raw.height;
const surface = decode(raw.surfaceRle, size);
const terrain = decode(raw.terrainRle, size);
const centerX = -raw.offsetMeters.x / raw.cellMeters;
const centerY = -raw.offsetMeters.y / raw.cellMeters;
const maxRadius = Math.ceil(Math.hypot(
  Math.max(centerX, raw.width - centerX) * raw.cellMeters,
  Math.max(centerY, raw.height - centerY) * raw.cellMeters
) / 200) * 200;
const step = 200;
const bands = [];
const cumulative = [];

for (let radius = step; radius <= maxRadius; radius += step) {
  const counts = new Uint32Array(6);
  let cells = 0, landCells = 0, buildingCells = 0, roadCells = 0;
  for (let y = 0; y < raw.height; y++) {
    for (let x = 0; x < raw.width; x++) {
      const distance = Math.hypot(
        (x + 0.5 - centerX) * raw.cellMeters,
        (y + 0.5 - centerY) * raw.cellMeters
      );
      if (distance >= radius - step && distance < radius) {
        const index = y * raw.width + x;
        const type = surface[index];
        counts[type] = (counts[type] ?? 0) + 1;
        cells++;
        if (terrain[index] !== 1) landCells++;
        if (type === 4) buildingCells++;
        if (type === 3) roadCells++;
      }
    }
  }
  if (!cells) continue;
  const band = {
    fromMeters: radius - step,
    toMeters: radius,
    cells,
    landPercent: +(100 * landCells / cells).toFixed(1),
    waterPercent: +(100 * counts[1] / cells).toFixed(1),
    roadPercent: +(100 * roadCells / cells).toFixed(1),
    buildingPercent: +(100 * buildingCells / cells).toFixed(1),
    parkPercent: +(100 * counts[2] / cells).toFixed(1),
    bridgePercent: +(100 * counts[5] / cells).toFixed(1)
  };
  bands.push(band);
}

for (const radius of [400, 800, 1200, 1600, 1800, 2000, 2200]) {
  let cells = 0, land = 0, water = 0, roads = 0, buildings = 0, parks = 0, bridges = 0;
  for (let y = 0; y < raw.height; y++) {
    for (let x = 0; x < raw.width; x++) {
      const distance = Math.hypot(
        (x + 0.5 - centerX) * raw.cellMeters,
        (y + 0.5 - centerY) * raw.cellMeters
      );
      if (distance >= radius) continue;
      const index = y * raw.width + x, type = surface[index];
      cells++;
      if (terrain[index] !== 1) land++;
      if (type === 1) water++;
      if (type === 2) parks++;
      if (type === 3) roads++;
      if (type === 4) buildings++;
      if (type === 5) bridges++;
    }
  }
  cumulative.push({
    radiusMeters: radius,
    cells,
    landPercent: +(100 * land / cells).toFixed(1),
    waterPercent: +(100 * water / cells).toFixed(1),
    roadPercent: +(100 * roads / cells).toFixed(1),
    buildingPercent: +(100 * buildings / cells).toFixed(1),
    parkPercent: +(100 * parks / cells).toFixed(1),
    bridgePercent: +(100 * bridges / cells).toFixed(1)
  });
}

console.log(JSON.stringify({
  map: raw.name,
  grid: { width: raw.width, height: raw.height, cellMeters: raw.cellMeters },
  centerCell: { x: +centerX.toFixed(2), y: +centerY.toFixed(2) },
  note: 'Radial statistics are an analysis aid, not final campaign boundaries. Final boundaries must follow OSM streets and connected urban blocks.',
  cumulative,
  bands
}, null, 2));

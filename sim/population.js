import { COHORT, UNIT_KIND, UNIT_STATE } from '../config/balance.js';
import { createUnits } from './units.js';
import { createRng } from './rng.js';

export function createWalkableGrid(district) {
  const { width, height } = district;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new TypeError('District dimensions must be positive integers');
  }
  const size = width * height;
  const blocked = district.blocked ? new Uint8Array(district.blocked) :
    district.terrain ? new Uint8Array(district.terrain) : new Uint8Array(size);
  if (blocked.length !== size) throw new RangeError('District terrain size mismatch');
  for (const building of district.buildings ?? []) {
    for (const cell of building.cells ?? []) {
      if (Number.isInteger(cell) && cell >= 0 && cell < size) blocked[cell] = 1;
    }
  }
  // A real road/park entry is always walkable, including a bridge over water.
  for (const entry of district.entries ?? []) {
    for (const point of entry.cells ?? [entry]) {
      if (Number.isInteger(point.x) && Number.isInteger(point.y) &&
          point.x >= 0 && point.y >= 0 && point.x < width && point.y < height) {
        blocked[point.y * width + point.x] = 0;
      }
    }
  }
  return blocked;
}


function reachableFromEntries(blocked, width, height, entries) {
  if (!entries?.length) return new Uint8Array(blocked.length).fill(1);
  const reachable = new Uint8Array(blocked.length), queue = new Int32Array(blocked.length);
  let read = 0, write = 0;
  for (const entry of entries) for (const point of entry.cells ?? [entry]) {
    if (!Number.isInteger(point.x) || !Number.isInteger(point.y) ||
        point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) continue;
    const cell = point.y * width + point.x;
    if (!blocked[cell] && !reachable[cell]) { reachable[cell] = 1; queue[write++] = cell; }
  }
  while (read < write) {
    const cell = queue[read++], x = cell % width, y = Math.floor(cell / width);
    if (y > 0) { const next = cell - width; if (!blocked[next] && !reachable[next]) { reachable[next] = 1; queue[write++] = next; } }
    if (x + 1 < width) { const next = cell + 1; if (!blocked[next] && !reachable[next]) { reachable[next] = 1; queue[write++] = next; } }
    if (y + 1 < height) { const next = cell + width; if (!blocked[next] && !reachable[next]) { reachable[next] = 1; queue[write++] = next; } }
    if (x > 0) { const next = cell - 1; if (!blocked[next] && !reachable[next]) { reachable[next] = 1; queue[write++] = next; } }
  }
  return reachable;
}

function nearestWalkable(blocked, width, height, x, y, radius = 12) {
  const cx = Math.floor(x), cy = Math.floor(y);
  for (let r = 0; r <= radius; r++) {
    let best = -1, bestDistance = Infinity;
    for (let oy = -r; oy <= r; oy++) for (let ox = -r; ox <= r; ox++) {
      if (Math.max(Math.abs(ox), Math.abs(oy)) !== r) continue;
      const px = cx + ox, py = cy + oy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      const index = py * width + px;
      if (blocked[index]) continue;
      const distance = ox * ox + oy * oy;
      if (distance < bestDistance) { best = index; bestDistance = distance; }
    }
    if (best !== -1) return best;
  }
  return -1;
}

function randomWalkable(blocked, candidates, rng) {
  return candidates[Math.floor(rng.next() * candidates.length)];
}

export function createResidentPopulation(district, count, seed = 1) {
  if (!Number.isInteger(count) || count < 0 || count > 6000) {
    throw new RangeError('Resident count must be an integer from 0 to 6000');
  }
  const { width, height } = district;
  const blocked = createWalkableGrid(district);
  const reachable = reachableFromEntries(blocked, width, height, district.entries ?? []);
  const spawnBlocked = new Uint8Array(blocked);
  for (let i = 0; i < spawnBlocked.length; i++) if (!reachable[i]) spawnBlocked[i] = 1;
  const walkable = [];
  for (let i = 0; i < spawnBlocked.length; i++) if (!spawnBlocked[i]) walkable.push(i);
  if (count && !walkable.length) throw new Error('District has no walkable cells for residents');

  const rng = createRng(seed);
  const units = createUnits(count, { state: UNIT_STATE.CALM, kind: UNIT_KIND.RESIDENT, cohort: COHORT.NEW_DISTRICT });
  const parks = [...(district.clusters ?? [])].sort((a, b) => (b.areaCells ?? 0) - (a.areaCells ?? 0)).slice(0, 8);
  const anchors = parks.map(park => nearestWalkable(spawnBlocked, width, height, park.x, park.y));
  const macroAnchors = anchors.filter(index => index >= 0);
  while (macroAnchors.length < 8 && walkable.length) macroAnchors.push(randomWalkable(blocked, walkable, rng));

  const majorCount = Math.floor(count * 0.6);
  const majorPerAnchor = Math.floor(majorCount / Math.max(1, macroAnchors.length));
  const remainder = majorCount % Math.max(1, macroAnchors.length);
  let cursor = 0, groupId = 1;

  function placeGroup(amount, anchor, spread) {
    while (amount > 0) {
      const size = Math.min(amount, 5 + Math.floor(rng.next() * 56));
      const candidates = [];
      const ax = anchor % width, ay = Math.floor(anchor / width);
      for (let y = Math.max(0, ay - spread); y <= Math.min(height - 1, ay + spread); y++) {
        for (let x = Math.max(0, ax - spread); x <= Math.min(width - 1, ax + spread); x++) {
          const index = y * width + x;
          if (!spawnBlocked[index] && (x - ax) ** 2 + (y - ay) ** 2 <= spread * spread) candidates.push(index);
        }
      }
      const pool = candidates.length ? candidates : [anchor];
      for (let i = 0; i < size; i++) {
        const cell = randomWalkable(blocked, pool, rng);
        const x = cell % width, y = Math.floor(cell / width);
        units.x[cursor] = x + 0.2 + rng.next() * 0.6;
        units.y[cursor] = y + 0.2 + rng.next() * 0.6;
        units.group[cursor] = groupId;
        units.speed[cursor] = 1.2;
        cursor++;
      }
      groupId++;
      amount -= size;
    }
  }

  if (count) {
    for (let i = 0; i < macroAnchors.length; i++) {
      const amount = majorPerAnchor + (i < remainder ? 1 : 0);
      if (amount) placeGroup(amount, macroAnchors[i], 8);
    }
    while (cursor < count) {
      const amount = Math.min(count - cursor, 5 + Math.floor(rng.next() * 56));
      placeGroup(amount, randomWalkable(blocked, walkable, rng), 5);
    }
  }

  units.prevX.set(units.x);
  units.prevY.set(units.y);
  return { units, blocked, groupCount: groupId - 1 };
}

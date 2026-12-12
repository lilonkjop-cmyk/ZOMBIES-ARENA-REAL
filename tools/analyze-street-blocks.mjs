import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractStreetBlocks } from '../map/street-blocks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = path.join(ROOT, 'map/data/district-1.json');
const output = path.join(ROOT, 'map/data/street-blocks.json');
const raw = JSON.parse(await fs.readFile(input, 'utf8'));

function decode(runs, size) {
  const cells = new Uint8Array(size);
  let offset = 0;
  for (const [value, count] of runs) {
    if (!Number.isInteger(value) || !Number.isInteger(count) || count < 1 || offset + count > size) {
      throw new Error('Invalid surface RLE in district map');
    }
    cells.fill(value, offset, offset + count);
    offset += count;
  }
  if (offset !== size) throw new Error(`Surface RLE size mismatch: ${offset}/${size}`);
  return cells;
}

const surface = decode(raw.surfaceRle, raw.width * raw.height);
const center = {
  x: -raw.offsetMeters.x / raw.cellMeters,
  y: -raw.offsetMeters.y / raw.cellMeters
};
const result = extractStreetBlocks(raw.width, raw.height, surface, raw.cellMeters, center);
const byStep = new Map();
for (const block of result.blocks) {
  if (block.roadStepsFromAnchor < 0) continue;
  byStep.set(block.roadStepsFromAnchor, (byStep.get(block.roadStepsFromAnchor) ?? 0) + 1);
}
const report = {
  map: raw.name,
  source: 'OpenStreetMap',
  generatedAtOsm: raw.osm?.timestamp ?? null,
  grid: { width: raw.width, height: raw.height, cellMeters: raw.cellMeters },
  anchorCell: { x: +center.x.toFixed(2), y: +center.y.toFixed(2) },
  anchorBlock: result.anchorBlock,
  blockCount: result.blockCount,
  reachableBlockCount: result.reachableBlockCount,
  disconnectedBlockCount: result.blockCount - result.reachableBlockCount,
  blocksByRoadSteps: [...byStep].sort((a, b) => a[0] - b[0]).map(([steps, count]) => ({ steps, count })),
  blocks: result.blocks,
  note: 'Components are separated by mapped roads and water. Road-step distance is a topology aid; final campaign borders must be traced along the actual separating streets.'
};
await fs.writeFile(output, JSON.stringify(report) + '\n');
console.log(JSON.stringify({
  output: path.relative(ROOT, output),
  blockCount: report.blockCount,
  reachableBlockCount: report.reachableBlockCount,
  disconnectedBlockCount: report.disconnectedBlockCount,
  anchorBlock: report.anchorBlock,
  expansionSteps: report.blocksByRoadSteps.length
}, null, 2));

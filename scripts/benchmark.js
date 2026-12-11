import { performance } from 'node:perf_hooks';
import { createUnits } from '../sim/units.js';
import { createSpatialGrid, rebuildSpatialGrid } from '../sim/grid.js';

const units = createUnits(6000);
for (let i = 0; i < units.count; i++) {
  units.x[i] = (i * 37) % 512;
  units.y[i] = (i * 71) % 512;
}
const grid = createSpatialGrid(512, 512);
for (let i = 0; i < 5; i++) rebuildSpatialGrid(grid, units);
const samples = [];
for (let i = 0; i < 30; i++) {
  const start = performance.now();
  rebuildSpatialGrid(grid, units);
  samples.push(performance.now() - start);
}
samples.sort((a, b) => a - b);
console.log(JSON.stringify({
  units: units.count,
  gridRebuildMedianMs: Number(samples[15].toFixed(3)),
  gridRebuildP95Ms: Number(samples[28].toFixed(3)),
  note: 'Desktop Node benchmark; does not establish low-end Android 12 ms compliance.'
}, null, 2));

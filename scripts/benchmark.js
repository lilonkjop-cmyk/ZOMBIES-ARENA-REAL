import { performance } from 'node:perf_hooks';
import { createUnits } from '../sim/units.js';
import { createSpatialGrid, rebuildSpatialGrid } from '../sim/grid.js';
import { createNavField, rebuildNavField } from '../sim/nav.js';
import { createBattle } from '../sim/battle.js';
const width = 512, height = 512, units = createUnits(6000);
for (let i = 0; i < units.count; i++) { units.x[i] = (i * 37) % width; units.y[i] = (i * 71) % height; }
const grid = createSpatialGrid(width, height), gridSamples = [];
for (let i = 0; i < 35; i++) { const start = performance.now(); rebuildSpatialGrid(grid, units); const elapsed = performance.now() - start; if (i >= 5) gridSamples.push(elapsed); }
const blocked = new Uint8Array(width * height), nav = createNavField(width, height), navStart = performance.now();
rebuildNavField(nav, blocked, width - 1, height - 1); const navMs = performance.now() - navStart;
const battle = createBattle({ width, height, blocked }, { units }, 20261211), tickSamples = [];
for (let i = 0; i < 35; i++) { const start = performance.now(); battle.step(); const elapsed = performance.now() - start; if (i >= 5) tickSamples.push(elapsed); }
const percentile = (values, p) => { values.sort((a, b) => a - b); return values[Math.min(values.length - 1, Math.floor(values.length * p))]; };
console.log(JSON.stringify({ units: units.count, gridRebuildMedianMs: Number(percentile(gridSamples, .5).toFixed(3)), gridRebuildP95Ms: Number(percentile(gridSamples, .95).toFixed(3)), fullPrototypeTickMedianMs: Number(percentile(tickSamples, .5).toFixed(3)), fullPrototypeTickP95Ms: Number(percentile(tickSamples, .95).toFixed(3)), navField512x512Ms: Number(navMs.toFixed(3)), note: 'Desktop Node measurements only; Android performance target remains unverified.' }, null, 2));

import test from 'node:test';
import assert from 'node:assert/strict';
import { extractStreetBlocks } from './street-blocks.js';

test('street grid separates city blocks and links them across the mapped road', () => {
  const width = 5, height = 3;
  const surface = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) surface[y * width + 2] = 3;
  const result = extractStreetBlocks(width, height, surface, 8, { x: 1, y: 1 });
  assert.equal(result.blockCount, 2);
  assert.equal(result.reachableBlockCount, 2);
  assert.equal(result.anchorBlock, 0);
  assert.deepEqual(result.blocks[0].neighbors, [1]);
  assert.deepEqual(result.blocks[1].neighbors, [0]);
  assert.equal(result.blocks[0].roadStepsFromAnchor, 0);
  assert.equal(result.blocks[1].roadStepsFromAnchor, 1);
  assert.equal(result.blocks[0].cellCount, result.blocks[0].cellIndices.length);
});

test('water separates blocks and isolated blocks remain explicitly unreachable', () => {
  const width = 5, height = 1;
  const surface = new Uint8Array([0, 3, 1, 3, 0]);
  const result = extractStreetBlocks(width, height, surface, 8, { x: 0.5, y: 0.5 });
  assert.equal(result.blockCount, 2);
  assert.equal(result.reachableBlockCount, 1);
  assert.equal(result.blocks[1].roadStepsFromAnchor, -1);
});

test('invalid grids are rejected before traversal', () => {
  assert.throws(() => extractStreetBlocks(2, 2, new Uint8Array(3)), /Invalid/);
});

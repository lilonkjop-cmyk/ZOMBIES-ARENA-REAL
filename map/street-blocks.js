// Extract street-bounded land blocks and their road-separated adjacency.
// Water and mapped roads are barriers; buildings, parks and open land remain
// part of their surrounding city block. All calculations are offline.
export function extractStreetBlocks(width, height, surface, cellMeters = 8, anchor = null) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      !surface || surface.length !== width * height || !(cellMeters > 0)) {
    throw new TypeError('Invalid street-block map input');
  }

  const size = width * height;
  const blockAt = new Int32Array(size);
  blockAt.fill(-1);
  const queue = new Int32Array(size);
  const blocks = [];

  for (let start = 0; start < size; start++) {
    // Surface 1 = water, 3 = road. Every other mapped surface belongs to a block.
    if (blockAt[start] !== -1 || surface[start] === 1 || surface[start] === 3) continue;
    const id = blocks.length;
    let read = 0, write = 0, sumX = 0, sumY = 0, minX = width, minY = height, maxX = 0, maxY = 0;
    const cellIndices = [];
    queue[write++] = start;
    blockAt[start] = id;
    while (read < write) {
      const index = queue[read++], x = index % width, y = Math.floor(index / width);
      cellIndices.push(index);
      sumX += x + 0.5; sumY += y + 0.5;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      const visit = next => {
        if (blockAt[next] === -1 && surface[next] !== 1 && surface[next] !== 3) {
          blockAt[next] = id;
          queue[write++] = next;
        }
      };
      if (y > 0) visit(index - width);
      if (x + 1 < width) visit(index + 1);
      if (y + 1 < height) visit(index + width);
      if (x > 0) visit(index - 1);
    }
    blocks.push({
      id,
      cellCount: write,
      cellIndices,
      center: { x: sumX / write, y: sumY / write },
      bounds: { minX, minY, maxX, maxY },
      neighbors: []
    });
  }

  // A road cell touching two distinct blocks is a real mapped connection
  // between them. Deduplicate each pair so wide roads do not create fake weight.
  const edges = new Map();
  for (let index = 0; index < size; index++) {
    if (surface[index] !== 3) continue;
    const x = index % width, y = Math.floor(index / width), touching = new Set();
    if (y > 0 && blockAt[index - width] >= 0) touching.add(blockAt[index - width]);
    if (x + 1 < width && blockAt[index + 1] >= 0) touching.add(blockAt[index + 1]);
    if (y + 1 < height && blockAt[index + width] >= 0) touching.add(blockAt[index + width]);
    if (x > 0 && blockAt[index - 1] >= 0) touching.add(blockAt[index - 1]);
    const ids = [...touching].sort((a, b) => a - b);
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      const key = ids[a] + ':' + ids[b];
      if (!edges.has(key)) edges.set(key, [ids[a], ids[b]]);
    }
  }
  for (const [a, b] of edges.values()) {
    blocks[a].neighbors.push(b);
    blocks[b].neighbors.push(a);
  }
  for (const block of blocks) block.neighbors.sort((a, b) => a - b);

  let anchorBlock = -1;
  if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y) && blocks.length) {
    let best = Infinity;
    for (const block of blocks) {
      const dx = block.center.x - anchor.x, dy = block.center.y - anchor.y;
      const distance = dx * dx + dy * dy;
      if (distance < best) { best = distance; anchorBlock = block.id; }
    }
  }

  // Road-to-road block steps give a stable, street-connected expansion order.
  // Final campaign borders are later traced along roads between selected blocks.
  const distance = new Int32Array(blocks.length);
  distance.fill(-1);
  if (anchorBlock >= 0) {
    const blockQueue = new Int32Array(blocks.length);
    let read = 0, write = 0;
    blockQueue[write++] = anchorBlock;
    distance[anchorBlock] = 0;
    while (read < write) {
      const id = blockQueue[read++];
      for (const next of blocks[id].neighbors) {
        if (distance[next] !== -1) continue;
        distance[next] = distance[id] + 1;
        blockQueue[write++] = next;
      }
    }
  }
  for (const block of blocks) block.roadStepsFromAnchor = distance[block.id];

  return {
    width, height, cellMeters, anchorBlock,
    blockCount: blocks.length,
    reachableBlockCount: distance.reduce((n, value) => n + (value >= 0 ? 1 : 0), 0),
    blocks
  };
}

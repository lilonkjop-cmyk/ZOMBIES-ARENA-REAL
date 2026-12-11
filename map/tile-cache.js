export function createTileCache({
  tileSize = 256,
  resolution = 2,
  maxTiles = 36,
  createCanvas,
  renderTile
}) {
  if (typeof createCanvas !== 'function' || typeof renderTile !== 'function') {
    throw new TypeError('Tile cache requires canvas and renderer factories');
  }
  const cache = new Map();

  function get(keyX, keyY) {
    const key = keyX + ',' + keyY;
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }

    const canvas = createCanvas(tileSize * resolution, tileSize * resolution);
    renderTile(canvas, keyX * tileSize, keyY * tileSize, tileSize, resolution);
    cache.set(key, canvas);

    while (cache.size > maxTiles) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
    return canvas;
  }

  return {
    get,
    has(x, y) { return cache.has(x + ',' + y); },
    get size() { return cache.size; },
    clear() { cache.clear(); },
    tileSize,
    resolution
  };
}

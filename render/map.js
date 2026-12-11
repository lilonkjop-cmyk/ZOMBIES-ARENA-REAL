const COLORS = Object.freeze({
  outside: '#20272e',
  land: '#505a63',
  water: '#1c4058',
  park: '#304b3a',
  road: '#3b444d',
  bridge: '#758692',
  buildingCell: '#505a63'
});
const ROOFS = ['#c8c8c2', '#bdc2c5', '#d0cec5', '#b8bec2', '#c5c1b8'];
const BUILDING_CACHE = new WeakMap();
const SPATIAL_BUCKET_CELLS = 32;

function recordsFor(list) {
  const records = (list ?? []).map(building => {
    const points = building.points ?? [];
    if (points.length < 3) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, centerY = 0;
    for (const point of points) {
      const x = point[0], y = point[1];
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      centerY += y;
    }
    return { building, points, minX, minY, maxX, maxY, centerY: centerY / points.length };
  }).filter(Boolean).sort((a, b) => a.centerY - b.centerY);

  // Index each footprint into coarse map buckets once. Camera movement then
  // visits only buckets under the viewport instead of scanning every city block.
  const buckets = new Map();
  for (let order = 0; order < records.length; order++) {
    const record = records[order];
    record.order = order;
    const left = Math.floor(record.minX / SPATIAL_BUCKET_CELLS);
    const right = Math.floor(record.maxX / SPATIAL_BUCKET_CELLS);
    const top = Math.floor(record.minY / SPATIAL_BUCKET_CELLS);
    const bottom = Math.floor(record.maxY / SPATIAL_BUCKET_CELLS);
    for (let by = top; by <= bottom; by++) {
      for (let bx = left; bx <= right; bx++) {
        const key = bx + ',' + by;
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key, bucket = []);
        bucket.push(record);
      }
    }
  }
  return { records, buckets };
}

function cachedRecords(key, list) {
  let cache = BUILDING_CACHE.get(key);
  if (!cache) {
    cache = recordsFor(list);
    BUILDING_CACHE.set(key, cache);
  }
  return cache;
}

function visibleRecords(cache, left, top, right, bottom) {
  const firstX = Math.floor(left / SPATIAL_BUCKET_CELLS);
  const lastX = Math.floor(right / SPATIAL_BUCKET_CELLS);
  const firstY = Math.floor(top / SPATIAL_BUCKET_CELLS);
  const lastY = Math.floor(bottom / SPATIAL_BUCKET_CELLS);
  const found = new Set();
  for (let by = firstY; by <= lastY; by++) {
    for (let bx = firstX; bx <= lastX; bx++) {
      const bucket = cache.buckets.get(bx + ',' + by);
      if (bucket) for (const record of bucket) found.add(record);
    }
  }
  return [...found]
    .filter(record => record.maxX >= left && record.minX <= right &&
      record.maxY >= top && record.minY <= bottom)
    .sort((a, b) => a.order - b.order);
}

function screenPoint(point, pad, cellPixels, camera, zoom, lift = 0) {
  return {
    x: ((point[0] + pad) * cellPixels - camera.x) * zoom,
    y: ((point[1] + pad) * cellPixels - camera.y) * zoom - lift
  };
}

function pathForProjectedPoints(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

function drawBuilding(ctx, record, district, camera, zoom, alpha = 1) {
  const { building, points } = record;
  const pad = district.visualPaddingCells ?? 0;
  const cellPixels = district.cellPixels ?? 8;
  const lift = Math.min(18, Math.max(2, (Number(building.floors) || 2) * 2)) * zoom;
  const roofIndex = Math.abs(Number(building.id) || 0) % ROOFS.length;

  // Project each vertex once per frame and reuse it for all faces and roof strokes.
  const projected = points.map(point => screenPoint(point, pad, cellPixels, camera, zoom));
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.65, Math.min(1.35, zoom));
  ctx.fillStyle = '#303941';
  for (let i = 0; i < projected.length; i++) {
    const a = projected[i], b = projected[(i + 1) % projected.length];
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x, b.y - lift);
    ctx.lineTo(a.x, a.y - lift);
    ctx.closePath();
    ctx.fill();
  }
  pathForProjectedPoints(ctx, projected.map(point => ({ x: point.x, y: point.y - lift })));
  ctx.fillStyle = ROOFS[roofIndex];
  ctx.fill();
  ctx.strokeStyle = '#252c32';
  ctx.stroke();

  // Keep the existing inner roof highlight exactly at the same zoom threshold.
  if (zoom >= 0.72) {
    pathForProjectedPoints(ctx, projected.map(point => ({ x: point.x, y: point.y - lift - 0.6 * zoom })));
    ctx.strokeStyle = 'rgba(255,255,255,.18)';
    ctx.lineWidth = Math.max(0.45, 0.55 * zoom);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawDistrict(ctx, district, camera, options = {}) {
  const { width, height, surface, cellPixels = 8 } = district;
  const pad = district.visualPaddingCells ?? 0;
  if (!surface || surface.length !== width * height) throw new TypeError('District surface is missing or invalid');
  const zoom = camera.zoom;
  const viewLeft = camera.x / cellPixels - pad - 2;
  const viewTop = camera.y / cellPixels - pad - 2;
  const viewRight = (camera.x + camera.viewportWidth / zoom) / cellPixels - pad + 2;
  const viewBottom = (camera.y + camera.viewportHeight / zoom) / cellPixels - pad + 2;
  const mapLeft = Math.max(0, Math.floor(camera.x / cellPixels) - pad);
  const mapTop = Math.max(0, Math.floor(camera.y / cellPixels) - pad);
  const mapRight = Math.min(width, Math.ceil((camera.x + camera.viewportWidth / zoom) / cellPixels) - pad);
  const mapBottom = Math.min(height, Math.ceil((camera.y + camera.viewportHeight / zoom) / cellPixels) - pad);

  ctx.save();
  ctx.clearRect(0, 0, camera.viewportWidth, camera.viewportHeight);
  ctx.fillStyle = options.background ?? COLORS.outside;
  ctx.fillRect(0, 0, camera.viewportWidth, camera.viewportHeight);

  // Query only buildings intersecting the visible area. Their cached order keeps
  // the original painter's order, so the rendered image does not change.
  const backgroundList = district.backgroundBuildings ?? [];
  const backgroundCache = cachedRecords(backgroundList, backgroundList);
  const visibleBackground = visibleRecords(backgroundCache, viewLeft, viewTop, viewRight, viewBottom);
  for (const record of visibleBackground) drawBuilding(ctx, record, district, camera, zoom, 0.42);

  // Base map remains rendered with the original cell runs and exact palette.
  if (mapRight > mapLeft && mapBottom > mapTop) {
    for (let y = mapTop; y < mapBottom; y++) {
      let x = mapLeft;
      while (x < mapRight) {
        const value = surface[y * width + x];
        let end = x + 1;
        while (end < mapRight && surface[y * width + end] === value) end++;
        ctx.fillStyle = value === 1 ? COLORS.water :
          value === 2 ? COLORS.park :
          value === 3 ? COLORS.road :
          value === 5 ? COLORS.bridge : COLORS.land;
        ctx.fillRect(
          ((x + pad) * cellPixels - camera.x) * zoom,
          ((y + pad) * cellPixels - camera.y) * zoom,
          (end - x) * cellPixels * zoom,
          cellPixels * zoom
        );
        x = end;
      }
    }
  }

  const buildings = district.buildings ?? [];
  const buildingCache = cachedRecords(buildings, buildings);
  const visibleBuildings = visibleRecords(buildingCache, viewLeft, viewTop, viewRight, viewBottom);
  for (const record of visibleBuildings) drawBuilding(ctx, record, district, camera, zoom);

  if (options.grid) {
    ctx.strokeStyle = 'rgba(255,255,255,.08)';
    ctx.lineWidth = 1;
    const sx0 = Math.floor(camera.x / cellPixels / 32) * 32;
    const sy0 = Math.floor(camera.y / cellPixels / 32) * 32;
    ctx.beginPath();
    for (let x = sx0; x <= Math.ceil((camera.x + camera.viewportWidth / zoom) / cellPixels); x += 32) {
      const sx = (x * cellPixels - camera.x) * zoom;
      ctx.moveTo(sx, 0); ctx.lineTo(sx, camera.viewportHeight);
    }
    for (let y = sy0; y <= Math.ceil((camera.y + camera.viewportHeight / zoom) / cellPixels); y += 32) {
      const sy = (y * cellPixels - camera.y) * zoom;
      ctx.moveTo(0, sy); ctx.lineTo(camera.viewportWidth, sy);
    }
    ctx.stroke();
  }
  ctx.restore();
}

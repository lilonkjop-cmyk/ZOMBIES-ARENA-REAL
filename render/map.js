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

function recordsFor(list) {
  return (list ?? []).map(building => {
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
}

function cachedRecords(district, key, list) {
  let cache = BUILDING_CACHE.get(key);
  if (!cache) {
    cache = recordsFor(list);
    BUILDING_CACHE.set(key, cache);
  }
  return cache;
}

function screenPoint(point, pad, cellPixels, camera, zoom, lift = 0) {
  return {
    x: ((point[0] + pad) * cellPixels - camera.x) * zoom,
    y: ((point[1] + pad) * cellPixels - camera.y) * zoom - lift
  };
}

function pathForPoints(ctx, points, pad, cellPixels, camera, zoom, lift = 0) {
  const first = screenPoint(points[0], pad, cellPixels, camera, zoom, lift);
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < points.length; i++) {
    const p = screenPoint(points[i], pad, cellPixels, camera, zoom, lift);
    ctx.lineTo(p.x, p.y);
  }
  ctx.closePath();
}

function drawBuilding(ctx, record, district, camera, zoom, alpha = 1) {
  const { building, points } = record;
  const pad = district.visualPaddingCells ?? 0;
  const cellPixels = district.cellPixels ?? 8;
  const lift = Math.min(18, Math.max(2, (Number(building.floors) || 2) * 2)) * zoom;
  const roofIndex = Math.abs(Number(building.id) || 0) % ROOFS.length;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.65, Math.min(1.35, zoom));
  // Dark side faces give each OSM footprint a separate, restrained 2.5D volume.
  for (let i = 0; i < points.length; i++) {
    const a = screenPoint(points[i], pad, cellPixels, camera, zoom);
    const b = screenPoint(points[(i + 1) % points.length], pad, cellPixels, camera, zoom);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x, b.y - lift);
    ctx.lineTo(a.x, a.y - lift);
    ctx.closePath();
    ctx.fillStyle = '#303941';
    ctx.fill();
  }
  pathForPoints(ctx, points, pad, cellPixels, camera, zoom, lift);
  ctx.fillStyle = ROOFS[roofIndex];
  ctx.fill();
  ctx.strokeStyle = '#252c32';
  ctx.stroke();
  // A subtle inner roof edge prevents neighbouring roofs from reading as one solid slab.
  if (zoom >= 0.72) {
    ctx.beginPath();
    const p = screenPoint(points[0], pad, cellPixels, camera, zoom, lift + 0.6 * zoom);
    ctx.moveTo(p.x, p.y);
    for (let i = 1; i < points.length; i++) {
      const q = screenPoint(points[i], pad, cellPixels, camera, zoom, lift + 0.6 * zoom);
      ctx.lineTo(q.x, q.y);
    }
    ctx.closePath();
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
  const mapLeft = Math.max(0, Math.floor(camera.x / cellPixels) - pad);
  const mapTop = Math.max(0, Math.floor(camera.y / cellPixels) - pad);
  const mapRight = Math.min(width, Math.ceil((camera.x + camera.viewportWidth / zoom) / cellPixels) - pad);
  const mapBottom = Math.min(height, Math.ceil((camera.y + camera.viewportHeight / zoom) / cellPixels) - pad);

  ctx.save();
  ctx.clearRect(0, 0, camera.viewportWidth, camera.viewportHeight);
  ctx.fillStyle = options.background ?? COLORS.outside;
  ctx.fillRect(0, 0, camera.viewportWidth, camera.viewportHeight);

  // Buildings outside the playable polygon form a quiet continuation of the city.
  const backgroundList = district.backgroundBuildings ?? [];
  const backgroundKey = backgroundList;
  const backgroundRecords = cachedRecords(district, backgroundKey, backgroundList);
  for (const record of backgroundRecords) {
    if (record.maxX < camera.x / cellPixels - pad - 2 ||
        record.minX > (camera.x + camera.viewportWidth / zoom) / cellPixels - pad + 2 ||
        record.maxY < camera.y / cellPixels - pad - 2 ||
        record.minY > (camera.y + camera.viewportHeight / zoom) / cellPixels - pad + 2) continue;
    drawBuilding(ctx, record, district, camera, zoom, 0.42);
  }

  // Base map: continuous land, clearly separated roads, green spaces and blue water.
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

  // Individual OSM building polygons are drawn separately; no merging into solid blocks.
  const buildings = district.buildings ?? [];
  const buildingRecords = cachedRecords(district, buildings, buildings);
  const viewLeft = camera.x / cellPixels - pad - 2;
  const viewTop = camera.y / cellPixels - pad - 2;
  const viewRight = (camera.x + camera.viewportWidth / zoom) / cellPixels - pad + 2;
  const viewBottom = (camera.y + camera.viewportHeight / zoom) / cellPixels - pad + 2;
  for (const record of buildingRecords) {
    if (record.maxX < viewLeft || record.minX > viewRight ||
        record.maxY < viewTop || record.minY > viewBottom) continue;
    drawBuilding(ctx, record, district, camera, zoom);
  }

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

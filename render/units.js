import { UNIT_KIND, UNIT_STATE } from '../config/balance.js';

export function drawUnits(ctx, units, camera, options = {}) {
  const cellPixels = options.cellPixels ?? 8;
  const padding = options.paddingCells ?? 0;
  const alpha = Math.max(0, Math.min(1, options.interpolation ?? 1));
  const zoom = camera.zoom ?? 1;
  const residentSize = Math.max(1.5, 3 * zoom);
  const zombieSize = Math.max(1.5, 3 * zoom);
  const soldierSize = Math.max(2.5, 5 * zoom);

  function drawBatch(color, size, include) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < units.count; i++) {
      if (!include(i)) continue;
      const x = units.prevX[i] + (units.x[i] - units.prevX[i]) * alpha;
      const y = units.prevY[i] + (units.y[i] - units.prevY[i]) * alpha;
      const sx = ((x + padding) * cellPixels - camera.x) * zoom;
      const sy = ((y + padding) * cellPixels - camera.y) * zoom;
      ctx.rect(sx - size / 2, sy - size / 2, size, size);
    }
    ctx.fill();
  }

  ctx.save();
  drawBatch('#FFFFFF', residentSize, i =>
    units.state[i] <= UNIT_STATE.BITTEN && units.kind[i] !== UNIT_KIND.SOLDIER);
  drawBatch('#66E04A', zombieSize, i => units.state[i] === UNIT_STATE.ZOMBIE);
  drawBatch('#3AA0FF', soldierSize, i => units.kind[i] === UNIT_KIND.SOLDIER &&
    units.state[i] !== UNIT_STATE.DEAD && units.state[i] !== UNIT_STATE.EVACUATED);
  ctx.restore();
}

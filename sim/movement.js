import { TICK_RATE, UNIT_KIND, UNIT_STATE } from '../config/balance.js';
import { createRng } from './rng.js';
import { createNavField, rebuildNavFieldFromTargets, nextCellOnField } from './nav.js';
import { forEachNearby } from './grid.js';

const DT = 1 / TICK_RATE;
const CALM_CHECK_TICKS = 4;
const ZOMBIE_FIELD_TICKS = 10;

function lineIsClear(blocked, width, height, x0, y0, x1, y1) {
  let x = Math.floor(x0), y = Math.floor(y0);
  const endX = Math.floor(x1), endY = Math.floor(y1);
  const dx = Math.abs(endX - x), dy = Math.abs(endY - y);
  const sx = x < endX ? 1 : -1, sy = y < endY ? 1 : -1;
  let error = dx - dy;
  for (;;) {
    if (x < 0 || y < 0 || x >= width || y >= height || blocked[y * width + x]) return false;
    if (x === endX && y === endY) return true;
    const twice = error * 2;
    if (twice > -dy) { error -= dy; x += sx; }
    if (twice < dx) { error += dx; y += sy; }
  }
}

function nearestVisibleHuman(grid, units, x, y, radius = 12) {
  let nearest = -1, best = radius * radius;
  forEachNearby(grid, units, x, y, radius, index => {
    const state = units.state[index];
    if (state > UNIT_STATE.BITTEN) return;
    const dx = units.x[index] - x, dy = units.y[index] - y, distance = dx * dx + dy * dy;
    if (distance < best || (distance === best && (nearest < 0 || index < nearest))) {
      best = distance;
      nearest = index;
    }
  }, 'human');
  return nearest;
}

function moveToward(index, units, targetX, targetY, speed, blocked, width, height, occupancy) {
  const dx = targetX - units.x[index], dy = targetY - units.y[index];
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance < 0.0001) return true;
  const step = Math.min(distance, speed * DT);
  const nx = units.x[index] + dx / distance * step;
  const ny = units.y[index] + dy / distance * step;
  const cellX = Math.floor(nx), cellY = Math.floor(ny);
  if (cellX < 0 || cellY < 0 || cellX >= width || cellY >= height) return false;
  const nextCell = cellY * width + cellX;
  if (blocked[nextCell] || occupancy[nextCell] >= 4) return false;
  units.x[index] = nx;
  units.y[index] = ny;
  occupancy[nextCell]++;
  return true;
}

function targetFromField(field, x, y) {
  const next = nextCellOnField(field, Math.floor(x), Math.floor(y));
  if (next < 0) return null;
  return { x: next % field.width + 0.5, y: Math.floor(next / field.width) + 0.5 };
}

function nearestThreat(grid, units, x, y, radius = 20) {
  let nearest = -1, best = radius * radius;
  forEachNearby(grid, units, x, y, radius, index => {
    const dx = units.x[index] - x, dy = units.y[index] - y, distance = dx * dx + dy * dy;
    if (distance < best || (distance === best && (nearest < 0 || index < nearest))) {
      best = distance;
      nearest = index;
    }
  }, 'zombie');
  return nearest;
}

export function createMovementSystem(district, units, blocked, entries = [], seed = 1) {
  const { width, height } = district;
  const residentField = createNavField(width, height);
  const zombieField = createNavField(width, height);
  const occupancy = new Uint8Array(width * height);
  const fastThreatCheck = new Uint8Array(units.count);
  const rng = createRng(seed ^ 0x51f15e);
  const gateCells = [];
  for (const entry of entries) {
    for (const point of entry.cells ?? [entry]) {
      if (Number.isInteger(point.x) && Number.isInteger(point.y)) gateCells.push(point);
    }
  }
  const uniqueGates = [...new Map(gateCells.map(point => [point.y * width + point.x, point])).values()];
  if (uniqueGates.length) rebuildNavFieldFromTargets(residentField, blocked, uniqueGates);

  for (let i = 0; i < units.count; i++) {
    if (units.state[i] === UNIT_STATE.ZOMBIE && units.speed[i] <= 0) {
      const kind = units.kind[i];
      units.speed[i] = kind === UNIT_KIND.RUNNER ? 2.6 :
        kind === UNIT_KIND.BRUTE ? 1.2 : 1.6 + rng.next() * 0.4;
    } else if (units.state[i] <= UNIT_STATE.IN_ZONE && units.speed[i] <= 0) {
      units.speed[i] = 1.2;
    }
  }

  function refreshZombieField() {
    const targets = [];
    for (let i = 0; i < units.count; i++) {
      if (units.state[i] <= UNIT_STATE.BITTEN) {
        const x = Math.floor(units.x[i]), y = Math.floor(units.y[i]);
        if (x >= 0 && y >= 0 && x < width && y < height) targets.push({ x, y });
      }
    }
    if (targets.length) rebuildNavFieldFromTargets(zombieField, blocked, targets);
  }

  function checkResidentThreat(index, tick, grid) {
    if (!fastThreatCheck[index] && tick % CALM_CHECK_TICKS !== index % CALM_CHECK_TICKS) return;
    const x = units.x[index], y = units.y[index];
    const threat = nearestThreat(grid, units, x, y, 20);
    fastThreatCheck[index] = threat >= 0 ? 1 : 0;
    let danger = false;
    if (threat >= 0) {
      forEachNearby(grid, units, x, y, 8, () => { danger = true; }, 'zombie');
    }
    if (!danger) {
      forEachNearby(grid, units, x, y, 3, other => {
        if (other !== index && units.state[other] === UNIT_STATE.PANIC) danger = true;
      }, 'human');
    }
    if (danger && units.state[index] === UNIT_STATE.CALM) {
      units.state[index] = UNIT_STATE.PANIC;
      units.timer[index] = 0;
      units.speed[index] = 1.5 + rng.next() * 0.9;
    } else if (units.state[index] === UNIT_STATE.PANIC) {
      if (danger) units.timer[index] = 0;
      else {
        units.timer[index] += DT;
        if (units.timer[index] >= 10) {
          units.state[index] = UNIT_STATE.CALM;
          units.timer[index] = 0;
          units.speed[index] = 1.2;
        }
      }
    }
  }

  function flee(index, grid) {
    const threat = nearestThreat(grid, units, units.x[index], units.y[index], 20);
    if (threat < 0) return null;
    const x = Math.floor(units.x[index]), y = Math.floor(units.y[index]);
    const tx = units.x[threat], ty = units.y[threat];
    const options = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    let best = null, bestDistance = -1;
    for (const [dx, dy] of options) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || blocked[ny * width + nx]) continue;
      const distance = (nx + 0.5 - tx) ** 2 + (ny + 0.5 - ty) ** 2;
      if (distance > bestDistance) { bestDistance = distance; best = { x: nx + 0.5, y: ny + 0.5 }; }
    }
    return best;
  }

  function update(tick, timeSeconds, grid) {
    occupancy.fill(0);
    if (tick === 1 || tick % ZOMBIE_FIELD_TICKS === 0) refreshZombieField();

    for (let i = 0; i < units.count; i++) {
      const state = units.state[i];
      if (state === UNIT_STATE.CALM || state === UNIT_STATE.PANIC) checkResidentThreat(i, tick, grid);

      let target = null, speed = units.speed[i];
      if (state === UNIT_STATE.CALM && timeSeconds >= 15 && uniqueGates.length) {
        target = targetFromField(residentField, units.x[i], units.y[i]);
        speed = 1.2;
      } else if (state === UNIT_STATE.PANIC) {
        target = uniqueGates.length ? targetFromField(residentField, units.x[i], units.y[i]) : flee(i, grid);
        speed = units.speed[i];
      } else if (state === UNIT_STATE.ZOMBIE) {
        const visible = nearestVisibleHuman(grid, units, units.x[i], units.y[i], 12);
        if (visible >= 0 && lineIsClear(blocked, width, height, units.x[i], units.y[i], units.x[visible], units.y[visible])) {
          target = { x: units.x[visible], y: units.y[visible] };
        } else {
          target = targetFromField(zombieField, units.x[i], units.y[i]);
        }
        if (units.kind[i] === UNIT_KIND.RUNNER) speed = 2.6;
        else if (units.kind[i] === UNIT_KIND.BRUTE) speed = 1.2;
      }

      if (target) {
        const moved = moveToward(i, units, target.x, target.y, speed, blocked, width, height, occupancy);
        if (moved) units.stuckTicks[i] = 0;
        else if (Math.abs(target.x - units.x[i]) + Math.abs(target.y - units.y[i]) > 0.1) {
          if (units.stuckTicks[i] < 65535) units.stuckTicks[i]++;
        }
      } else {
        units.stuckTicks[i] = 0;
      }

      // The design requires a deterministic recovery after three seconds without progress.
      if (units.stuckTicks[i] >= TICK_RATE * 3) {
        const x = Math.floor(units.x[i]), y = Math.floor(units.y[i]);
        const options = [];
        if (y > 0 && !blocked[(y - 1) * width + x]) options.push([x, y - 1]);
        if (x + 1 < width && !blocked[y * width + x + 1]) options.push([x + 1, y]);
        if (y + 1 < height && !blocked[(y + 1) * width + x]) options.push([x, y + 1]);
        if (x > 0 && !blocked[y * width + x - 1]) options.push([x - 1, y]);
        if (options.length) {
          const [nextX, nextY] = options[Math.floor(rng.next() * options.length)];
          const cell = nextY * width + nextX;
          if (occupancy[cell] < 4) {
            units.x[i] = nextX + 0.5;
            units.y[i] = nextY + 0.5;
            occupancy[cell]++;
            units.stuckTicks[i] = 0;
          }
        }
      }
    }
  }

  return { update, residentField, zombieField, gateCount: uniqueGates.length };
}

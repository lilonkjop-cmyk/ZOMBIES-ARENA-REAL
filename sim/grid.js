import { GRID_CELL_SIZE, UNIT_STATE } from '../config/balance.js';

/** Reusable spatial hash with separate resident and zombie chains. */
export function createSpatialGrid(width, height, cellSize = GRID_CELL_SIZE) {
  if (![width, height, cellSize].every(Number.isFinite) || width <= 0 || height <= 0 || cellSize <= 0) {
    throw new RangeError('Grid dimensions and cell size must be positive numbers');
  }
  const columns = Math.ceil(width / cellSize);
  const rows = Math.ceil(height / cellSize);
  const cellCount = columns * rows;
  const grid = {
    width, height, cellSize, columns, rows, cellCount,
    humanHead: new Int32Array(cellCount), zombieHead: new Int32Array(cellCount),
    humanNext: new Int32Array(0), zombieNext: new Int32Array(0), unitCell: new Int32Array(0)
  };
  grid.humanHead.fill(-1);
  grid.zombieHead.fill(-1);
  return grid;
}

export function rebuildSpatialGrid(grid, units) {
  const count = units.count;
  if (grid.humanNext.length !== count) {
    grid.humanNext = new Int32Array(count);
    grid.zombieNext = new Int32Array(count);
    grid.unitCell = new Int32Array(count);
  }
  grid.humanHead.fill(-1);
  grid.zombieHead.fill(-1);
  for (let i = 0; i < count; i++) {
    const state = units.state[i];
    const cell = cellAt(grid, units.x[i], units.y[i]);
    grid.unitCell[i] = cell;
    if (cell < 0) {
      grid.humanNext[i] = -1;
      grid.zombieNext[i] = -1;
    } else if (state === UNIT_STATE.ZOMBIE) {
      grid.zombieNext[i] = grid.zombieHead[cell];
      grid.zombieHead[cell] = i;
      grid.humanNext[i] = -1;
    } else if (state <= UNIT_STATE.BITTEN) {
      grid.humanNext[i] = grid.humanHead[cell];
      grid.humanHead[cell] = i;
      grid.zombieNext[i] = -1;
    } else {
      grid.humanNext[i] = -1;
      grid.zombieNext[i] = -1;
    }
  }
  return grid;
}

export function cellAt(grid, x, y) {
  if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return -1;
  return Math.floor(y / grid.cellSize) * grid.columns + Math.floor(x / grid.cellSize);
}

/** Visits matching units inside a circular radius, using neighbouring grid cells. */
export function forEachNearby(grid, units, x, y, radius, visit, type = 'human') {
  if (!Number.isFinite(radius) || radius < 0) throw new RangeError('Radius must be a non-negative number');
  if (x + radius < 0 || y + radius < 0 || x - radius >= grid.width || y - radius >= grid.height) return;
  const minX = Math.max(0, Math.floor((x - radius) / grid.cellSize));
  const maxX = Math.min(grid.columns - 1, Math.floor((x + radius) / grid.cellSize));
  const minY = Math.max(0, Math.floor((y - radius) / grid.cellSize));
  const maxY = Math.min(grid.rows - 1, Math.floor((y + radius) / grid.cellSize));
  const isZombie = type === 'zombie';
  const heads = isZombie ? grid.zombieHead : grid.humanHead;
  const links = isZombie ? grid.zombieNext : grid.humanNext;
  for (let cy = minY; cy <= maxY; cy++) {
    for (let cx = minX; cx <= maxX; cx++) {
      let index = heads[cy * grid.columns + cx];
      while (index !== -1) {
        const dx = units.x[index] - x;
        const dy = units.y[index] - y;
        if (dx * dx + dy * dy <= radius * radius) visit(index);
        index = links[index];
      }
    }
  }
}

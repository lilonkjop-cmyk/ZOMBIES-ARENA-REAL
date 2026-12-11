/** Four-way breadth-first distance field. Blocked cells are never entered. */
export function createNavField(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Navigation dimensions must be positive integers');
  }
  const size = width * height;
  return {
    width, height, distance: new Int32Array(size),
    direction: new Int8Array(size), queue: new Int32Array(size), revision: 0
  };
}

export function rebuildNavField(field, blocked, targetX, targetY) {
  const { width, height, distance, direction, queue } = field;
  if (blocked.length !== width * height) throw new RangeError('Blocked grid size mismatch');
  const tx = Math.floor(targetX);
  const ty = Math.floor(targetY);
  if (tx < 0 || ty < 0 || tx >= width || ty >= height) return false;
  const target = ty * width + tx;
  if (blocked[target]) return false;

  distance.fill(-1);
  direction.fill(-1);
  let read = 0;
  let write = 0;
  queue[write++] = target;
  distance[target] = 0;
  while (read < write) {
    const current = queue[read++];
    const x = current % width;
    const y = (current / width) | 0;
    const nextDistance = distance[current] + 1;
    if (y > 0) {
      const next = current - width;
      if (!blocked[next] && distance[next] === -1) {
        distance[next] = nextDistance; direction[next] = 2; queue[write++] = next;
      }
    }
    if (x + 1 < width) {
      const next = current + 1;
      if (!blocked[next] && distance[next] === -1) {
        distance[next] = nextDistance; direction[next] = 3; queue[write++] = next;
      }
    }
    if (y + 1 < height) {
      const next = current + width;
      if (!blocked[next] && distance[next] === -1) {
        distance[next] = nextDistance; direction[next] = 0; queue[write++] = next;
      }
    }
    if (x > 0) {
      const next = current - 1;
      if (!blocked[next] && distance[next] === -1) {
        distance[next] = nextDistance; direction[next] = 1; queue[write++] = next;
      }
    }
  }
  field.revision++;
  return true;
}

export function nextCellOnField(field, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= field.width || y >= field.height) return -1;
  const cell = y * field.width + x;
  const direction = field.direction[cell];
  if (direction === 0) return cell - field.width;
  if (direction === 1) return cell + 1;
  if (direction === 2) return cell + field.width;
  if (direction === 3) return cell - 1;
  return -1;
}

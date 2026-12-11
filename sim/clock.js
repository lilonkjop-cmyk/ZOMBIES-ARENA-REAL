import { TICK_RATE } from '../config/balance.js';

const STEP_MS = 1000 / TICK_RATE;
const MAX_TICKS_PER_FRAME = 4;

/** Accumulates real frame time but advances simulation in fixed-size ticks. */
export function createFixedClock() {
  let accumulator = 0;
  let totalTicks = 0;
  return {
    stepMs: STEP_MS,
    maxTicksPerFrame: MAX_TICKS_PER_FRAME,
    get totalTicks() { return totalTicks; },
    get backlogMs() { return accumulator; },
    advance(frameDeltaMs, onTick) {
      if (!Number.isFinite(frameDeltaMs) || frameDeltaMs < 0) {
        throw new RangeError('Frame delta must be a non-negative finite number');
      }
      if (typeof onTick !== 'function') throw new TypeError('onTick must be a function');
      accumulator += frameDeltaMs;
      let processed = 0;
      while (accumulator >= STEP_MS && processed < MAX_TICKS_PER_FRAME) {
        onTick();
        accumulator -= STEP_MS;
        processed++;
        totalTicks++;
      }
      return processed;
    },
    reset() {
      accumulator = 0;
      totalTicks = 0;
    }
  };
}

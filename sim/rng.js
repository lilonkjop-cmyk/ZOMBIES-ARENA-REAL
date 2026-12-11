/** Small deterministic PRNG. No device time or Math.random is used. */
export function createRng(seed) {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return {
    nextUint32() {
      state = (state + 0x6d2b79f5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return (value ^ (value >>> 14)) >>> 0;
    },
    next() { return this.nextUint32() / 0x100000000; },
    getState() { return state >>> 0; }
  };
}

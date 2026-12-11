export const TICK_RATE = 20;
export const MAX_UNITS = 6000;
export const NAV_RECALC_TICKS = 10;
export const GRID_CELL_SIZE = 4;

export const UNIT_STATE = Object.freeze({
  CALM: 0, PANIC: 1, IN_ZONE: 2, BITTEN: 3, ZOMBIE: 4, DEAD: 5, EVACUATED: 6
});
export const UNIT_KIND = Object.freeze({
  RESIDENT: 0, NORMAL: 1, RUNNER: 2, BRUTE: 3, BOMBER: 4, SOLDIER: 5
});
export const COHORT = Object.freeze({
  NEW_DISTRICT: 0, OLD_RESIDENT: 1, WAVE: 2, SUPPORT: 3
});
export const TERRAIN = Object.freeze({ LAND: 0, BLOCKED: 1 });

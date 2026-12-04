/** Exact conversion factor from millimeters to mils (1 inch = 25.4 mm = 1000 mil). */
export const MM_TO_MIL = 1000 / 25.4;

/** One EasyEDA Pro schematic/symbol coordinate unit equals 10 mil (0.01 inch). */
export const SCH_UNIT_TO_MIL = 10;

/** Convert millimeters to mils. */
export function mmToMil(mm: number): number {
  return mm * MM_TO_MIL;
}

/** Convert mils to millimeters. */
export function milToMm(mil: number): number {
  return mil / MM_TO_MIL;
}

/** Convert EasyEDA Pro schematic coordinate units (10 mil) to mils. */
export function schUnitToMil(schUnits: number): number {
  return schUnits * SCH_UNIT_TO_MIL;
}

/** Convert mils to EasyEDA Pro schematic coordinate units (10 mil). */
export function milToSchUnit(mil: number): number {
  return mil / SCH_UNIT_TO_MIL;
}

/** Snap a scalar value to the nearest multiple of a positive grid step. */
export function snapToGrid(value: number, gridSize: number): number {
  if (!Number.isFinite(gridSize) || gridSize <= 0) {
    throw new RangeError(`gridSize must be a positive finite number, got ${gridSize}`);
  }
  const snapped = Math.round(value / gridSize) * gridSize;
  return snapped === 0 ? 0 : snapped;
}

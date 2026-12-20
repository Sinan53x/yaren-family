export const DEVICE_PIXEL_WRITE_THRESHOLD = 0.62;
export const OPACITY_WRITE_THRESHOLD = 0.02;

export function shouldWriteDevicePixels(
  lastWrittenValue: number,
  nextValue: number,
  pxPerUnit: number,
  threshold = DEVICE_PIXEL_WRITE_THRESHOLD,
): boolean {
  return Math.abs((nextValue - lastWrittenValue) * pxPerUnit) > threshold;
}

export function snapToDevicePixels(value: number, pxPerUnit: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return value;
  return Math.round(value * pxPerUnit) / pxPerUnit;
}

export function shouldWriteOpacity(lastWrittenValue: number, nextValue: number, threshold = OPACITY_WRITE_THRESHOLD): boolean {
  return (
    Math.abs(nextValue - lastWrittenValue) >= threshold - 1e-12 ||
    (nextValue === 0 && lastWrittenValue !== 0) ||
    (nextValue === 1 && lastWrittenValue !== 1)
  );
}

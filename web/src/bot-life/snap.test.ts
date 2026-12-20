import { describe, expect, it } from "vitest";
import { shouldWriteDevicePixels, shouldWriteOpacity, snapToDevicePixels } from "./snap";

describe("shouldWriteDevicePixels", () => {
  it("does not write movement of 0.6 device px or less", () => {
    expect(shouldWriteDevicePixels(10, 10.2, 3)).toBe(false);
    expect(shouldWriteDevicePixels(10, 10.206, 3)).toBe(false);
  });

  it("writes once movement crosses about 0.6 device px", () => {
    expect(shouldWriteDevicePixels(10, 10.207, 3)).toBe(true);
    expect(shouldWriteDevicePixels(10, 9.793, 3)).toBe(true);
  });

  it("uses the rendered px scale rather than viewBox units", () => {
    expect(shouldWriteDevicePixels(4, 4.4, 1)).toBe(false);
    expect(shouldWriteDevicePixels(4, 4.4, 2)).toBe(true);
  });
});

describe("snapToDevicePixels", () => {
  it("rounds a viewBox value onto the device pixel grid", () => {
    expect(snapToDevicePixels(10.2, 2)).toBe(10);
    expect(snapToDevicePixels(10.26, 2)).toBe(10.5);
  });

  it("leaves values alone when no useful scale exists", () => {
    expect(snapToDevicePixels(10.2, 0)).toBe(10.2);
  });
});

describe("shouldWriteOpacity", () => {
  it("ignores opacity movement below 0.02", () => {
    expect(shouldWriteOpacity(0.4, 0.419)).toBe(false);
    expect(shouldWriteOpacity(0.4, 0.42)).toBe(true);
  });

  it("writes exact zero and one even inside the threshold", () => {
    expect(shouldWriteOpacity(0.005, 0)).toBe(true);
    expect(shouldWriteOpacity(0.995, 1)).toBe(true);
    expect(shouldWriteOpacity(0, 0)).toBe(false);
    expect(shouldWriteOpacity(1, 1)).toBe(false);
  });
});

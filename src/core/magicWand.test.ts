import { describe, it, expect } from "vitest";
import { edgeMask, magicWand, mooreTrace, simplifyClosed, type WandOptions } from "./magicWand";

const opts: WandOptions = { threshold: 130, ignoreHatch: true, cleanEdges: true, gap: 2, smoothMm: 0.1, pxPerMm: 2 };

function fixture(gap = false) {
  const w = 240, h = 160, g = new Uint8Array(w * h).fill(255);
  for (let y = 20; y <= 140; y++) for (let x = 20; x <= 220; x++) {
    if (x <= 22 || x >= 218 || y <= 22 || y >= 138) {
      if (!(gap && y <= 22 && x >= 100 && x <= 120)) g[y * w + x] = 0;
    } else if ((x + y) % 16 === 0) g[y * w + x] = 185;
    if (x === 120 && y > 22 && y < 138) g[y * w + x] = 0;
  }
  return { w, h, g };
}

describe("Varita mágica", () => {
  it("extrae un contorno cerrado y suma zonas", () => {
    const im = fixture(), e = edgeMask(im, opts);
    const a = magicWand(im, e, { x: 60, y: 80 }, opts);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.contour.length).toBeGreaterThanOrEqual(4);
    expect(a.contour.length).toBeLessThan(20);
    const b = magicWand(im, e, { x: 170, y: 80 }, opts, a.mask);
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    const xs = b.contour.map(p => p.x);
    expect(Math.min(...xs)).toBeLessThan(24);
    expect(Math.max(...xs)).toBeGreaterThan(217);
  });
  it("detecta fugas", () => {
    const im = fixture(true), e = edgeMask(im, opts);
    const a = magicWand(im, e, { x: 60, y: 80 }, opts);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.leak).toBe(true);
  });
  it("recorre formas cóncavas y bordes", () => {
    const w = 40, h = 40, m = new Uint8Array(w * h);
    for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) if (x < 10 || y >= 20) m[y * w + x] = 1;
    const c = mooreTrace(m, w, h);
    expect(c.length).toBeGreaterThan(50);
    expect(c.length).toBeLessThan(150);
    const s = simplifyClosed(c, 1.5);
    expect(s.length).toBeGreaterThanOrEqual(5);
    expect(s.length).toBeLessThanOrEqual(8);
  });
});

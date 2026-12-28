// Varita mágica local: máscaras tipadas y recorridos iterativos (sin recursión).
import type { Gray, IP } from "./imgdxf";

export interface WandOptions {
  threshold: number;
  ignoreHatch: boolean;
  cleanEdges: boolean;
  gap: number;
  smoothMm: number;
  pxPerMm: number;
}
export interface WandResult { ok: true; mask: Uint8Array; raw: IP[]; contour: IP[] }
export interface WandError { ok: false; error: string; leak?: boolean }

export const LEAK_MSG = "El relleno se escapó por una brecha abierta — sube 'Cerrar brechas' o tapa el hueco con 🧱 Muro";

function pass(src: Uint8Array, dst: Uint8Array, len: number, lines: number, stride: number, lineStride: number, r: number, dilate: boolean) {
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    let count = 0;
    for (let j = 0; j <= Math.min(len - 1, r); j++) count += src[base + j * stride];
    for (let i = 0; i < len; i++) {
      if (dilate) dst[base + i * stride] = count > 0 ? 1 : 0;
      else {
        const lo = i - r > 0 ? i - r : 0;
        const hi = i + r < len - 1 ? i + r : len - 1;
        dst[base + i * stride] = count === hi - lo + 1 ? 1 : 0;
      }
      const add = i + r + 1, rem = i - r;
      if (add < len) count += src[base + add * stride];
      if (rem >= 0) count -= src[base + rem * stride];
    }
  }
}

/** Morfología separable en tiempo lineal, independiente del radio. */
export function morph(src: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array {
  if (r <= 0) return src.slice();
  const tmp = new Uint8Array(src.length), out = new Uint8Array(src.length);
  pass(src, tmp, w, h, 1, w, r, dilate);
  pass(tmp, out, h, w, w, 1, r, dilate);
  return out;
}

export function closeMask(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return src.slice();
  return morph(morph(src, w, h, r, true), w, h, r, false);
}
function openMask(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  return morph(morph(src, w, h, r, false), w, h, r, true);
}

export function edgeMask(im: Gray, o: WandOptions): Uint8Array {
  const th = o.ignoreHatch ? Math.min(o.threshold, 145) : o.threshold;
  const b = new Uint8Array(im.w * im.h);
  for (let i = 0; i < b.length; i++) b[i] = im.g[i] <= th ? 1 : 0;
  return closeMask(b, im.w, im.h, Math.max(1, Math.min(15, Math.round(o.gap))));
}

/** Rellena los huecos internos marcando el exterior desde los bordes. */
export function fillHoles(mask: Uint8Array, w: number, h: number): Uint8Array {
  const n = w * h;
  const outside = new Uint8Array(n);
  const q = new Int32Array(n);
  let head = 0, tail = 0;
  const seed = (i: number) => { if (!mask[i] && !outside[i]) { outside[i] = 1; q[tail++] = i; } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (head < tail) {
    const i = q[head++], x = i % w;
    if (x > 0) seed(i - 1);
    if (x + 1 < w) seed(i + 1);
    if (i >= w) seed(i - w);
    if (i + w < n) seed(i + w);
  }
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = outside[i] ? 0 : 1;
  return out;
}

export function largestComponent(mask: Uint8Array, w: number, h: number): { mask: Uint8Array; count: number } {
  const n = w * h;
  const seen = new Uint8Array(n), q = new Int32Array(n);
  let bestStart = -1, bestCount = 0, components = 0;
  // Guardar solo la mejor componente para no mantener etiquetas de 32 bits.
  const best = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (!mask[s] || seen[s]) continue;
    components++;
    let head = 0, tail = 1;
    q[0] = s; seen[s] = 1;
    while (head < tail) {
      const i = q[head++], x = i % w, y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (mask[j] && !seen[j]) { seen[j] = 1; q[tail++] = j; }
        }
      }
    }
    if (tail > bestCount) {
      if (bestStart >= 0) best.fill(0);
      bestStart = s; bestCount = tail;
      for (let k = 0; k < tail; k++) best[q[k]] = 1;
    }
  }
  return { mask: best, count: components };
}

const DX = [-1, -1, 0, 1, 1, 1, 0, -1];
const DY = [0, -1, -1, -1, 0, 1, 1, 1];

/** Seguimiento de Moore en sentido horario con criterio de parada de Jacob. */
export function mooreTrace(mask: Uint8Array, w: number, h: number): IP[] {
  let start = -1;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { start = i; break; }
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] !== 0;
  const out: IP[] = [];
  let x = sx, y = sy;
  let bx = sx - 1, by = sy; // píxel blanco anterior al inicio
  let firstDir = -1;
  const limit = Math.max(100, w * h * 4);
  for (let step = 0; step < limit; step++) {
    let d0 = 0;
    for (let d = 0; d < 8; d++) if (x + DX[d] === bx && y + DY[d] === by) { d0 = d; break; }
    let found = -1;
    for (let k = 0; k < 8; k++) {
      const d = (d0 + k) % 8;
      if (inside(x + DX[d], y + DY[d])) { found = d; break; }
    }
    if (found < 0) { out.push({ x: x + 0.5, y: y + 0.5 }); break; }
    if (firstDir < 0) firstDir = found;
    else if (x === sx && y === sy && found === firstDir) break;
    out.push({ x: x + 0.5, y: y + 0.5 });
    const prev = (found + 7) % 8;
    const px = x + DX[prev], py = y + DY[prev];
    x += DX[found]; y += DY[found];
    // El vecino blanco anterior siempre es adyacente al nuevo píxel.
    if (px === x && py === y) { bx = x - DX[found]; by = y - DY[found]; }
    else { bx = px; by = py; }
  }
  return out;
}

function segDist(p: IP, a: IP, b: IP): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function simplifyClosed(points: IP[], epsilon: number): IP[] {
  const n = points.length;
  if (n <= 3) return points.map((p) => ({ ...p }));
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) {
    const d = (points[i].x - points[0].x) ** 2 + (points[i].y - points[0].y) ** 2;
    if (d > fd) { fd = d; far = i; }
  }
  const keep = new Uint8Array(n + 1);
  keep[0] = 1; keep[far] = 1; keep[n] = 1;
  const at = (i: number) => points[i % n];
  const stack: number[] = [0, far, far, n];
  while (stack.length) {
    const b = stack.pop()!, a = stack.pop()!;
    let max = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist(at(i), at(a), at(b));
      if (d > max) { max = d; idx = i; }
    }
    if (idx >= 0 && max > epsilon) {
      keep[idx] = 1;
      stack.push(a, idx, idx, b);
    }
  }
  const out: IP[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push({ ...points[i] });
  return out;
}

export function smoothContour(raw: IP[], smoothMm: number, pxPerMm: number): IP[] {
  if (!raw.length) return [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of raw) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  let eps = Math.max(1.5, (Number.isFinite(smoothMm) ? smoothMm : 0) * Math.max(0, pxPerMm));
  eps = Math.min(eps, Math.max(1.5, Math.min(x1 - x0, y1 - y0) * 0.03));
  let out = simplifyClosed(raw, eps);
  if (out.length < 3) out = simplifyClosed(raw, 0.5);
  return out.length >= 3 ? out : raw.map((p) => ({ ...p }));
}

function bbox(mask: Uint8Array, w: number, h: number) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) if (mask[row + x]) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return { x0, y0, x1, y1 };
}

/** Aplica una operación solo alrededor de la pieza para ahorrar memoria y tiempo. */
function localOp(mask: Uint8Array, w: number, h: number, pad: number, fn: (m: Uint8Array, w: number, h: number) => Uint8Array): Uint8Array {
  const b = bbox(mask, w, h);
  if (b.x1 < 0) return mask.slice();
  const x0 = Math.max(0, b.x0 - pad), y0 = Math.max(0, b.y0 - pad);
  const x1 = Math.min(w - 1, b.x1 + pad), y1 = Math.min(h - 1, b.y1 + pad);
  const lw = x1 - x0 + 1, lh = y1 - y0 + 1;
  const sub = new Uint8Array(lw * lh);
  for (let y = 0; y < lh; y++) sub.set(mask.subarray((y + y0) * w + x0, (y + y0) * w + x1 + 1), y * lw);
  const res = fn(sub, lw, lh);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < lh; y++) out.set(res.subarray(y * lw, (y + 1) * lw), (y + y0) * w + x0);
  return out;
}

function area(mask: Uint8Array): number { let n = 0; for (let i = 0; i < mask.length; i++) n += mask[i]; return n; }

export function magicWand(im: Gray, edges: Uint8Array, seed: IP, o: WandOptions, previous: Uint8Array | null = null): WandResult | WandError {
  const { w, h } = im, n = w * h;
  let sx = Math.floor(seed.x), sy = Math.floor(seed.y);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return { ok: false, error: "Toca dentro de la pieza, sobre el plano." };

  if (edges[sy * w + sx]) {
    let best = Infinity, bx = -1, by = -1;
    for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
      const d = dx * dx + dy * dy, x = sx + dx, y = sy + dy;
      if (d <= 49 && d < best && x >= 0 && y >= 0 && x < w && y < h && !edges[y * w + x]) {
        best = d; bx = x; by = y;
      }
    }
    if (bx < 0) return { ok: false, error: "Tocaste una zona oscura. Toca dentro de la pieza o ajusta la sensibilidad." };
    sx = bx; sy = by;
  }

  let filled: Uint8Array = new Uint8Array(n);
  let q = new Int32Array(n);
  let head = 0, tail = 1;
  const s = sy * w + sx;
  filled[s] = 1; q[0] = s;
  let borders = 0;
  let leaked = false;
  while (head < tail) {
    const i = q[head++], x = i % w, y = (i / w) | 0;
    if (x === 0) borders |= 1;
    if (x === w - 1) borders |= 2;
    if (y === 0) borders |= 4;
    if (y === h - 1) borders |= 8;
    if (tail > n * 0.85 || borders === 15) { leaked = true; break; }
    if (x > 0 && !filled[i - 1] && !edges[i - 1]) { filled[i - 1] = 1; q[tail++] = i - 1; }
    if (x + 1 < w && !filled[i + 1] && !edges[i + 1]) { filled[i + 1] = 1; q[tail++] = i + 1; }
    if (y > 0 && !filled[i - w] && !edges[i - w]) { filled[i - w] = 1; q[tail++] = i - w; }
    if (y + 1 < h && !filled[i + w] && !edges[i + w]) { filled[i + w] = 1; q[tail++] = i + w; }
  }
  q = new Int32Array(0);
  if (leaked) return { ok: false, error: LEAK_MSG, leak: true };
  if (tail < 12) return { ok: false, error: "La zona es demasiado pequeña. Toca dentro de la pieza o ajusta la sensibilidad." };

  // Llevar el contorno desde el borde interior hasta el centro aproximado del trazo.
  // Solo se avanza sobre píxeles oscuros, sin invadir el fondo exterior.
  const th = o.ignoreHatch ? Math.min(o.threshold, 145) : o.threshold;
  const expand = Math.min(3, Math.max(1, Math.ceil(o.gap / 2)));
  filled = localOp(filled, w, h, expand + 2, (m, lw, lh) => {
    const b = bbox(filled, w, h);
    const ox = Math.max(0, b.x0 - expand - 2), oy = Math.max(0, b.y0 - expand - 2);
    let cur = m;
    for (let k = 0; k < expand; k++) {
      const next = cur.slice();
      for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
        const i = y * lw + x;
        if (cur[i]) continue;
        const gi = (y + oy) * w + x + ox;
        if (!edges[gi]) continue;
        // En la última iteración solo avanzar si el píxel original es oscuro.
        if (k === expand - 1 && im.g[gi] > Math.max(th, 200)) continue;
        if ((x > 0 && cur[i - 1]) || (x + 1 < lw && cur[i + 1]) || (y > 0 && cur[i - lw]) || (y + 1 < lh && cur[i + lw])) next[i] = 1;
      }
      cur = next;
    }
    return cur;
  });

  if (o.ignoreHatch) {
    filled = localOp(filled, w, h, 5, (m, lw, lh) => fillHoles(closeMask(m, lw, lh, 2), lw, lh));
  }

  if (previous && previous.length === n) {
    const union = new Uint8Array(n);
    for (let i = 0; i < n; i++) union[i] = previous[i] | filled[i];
    const r = Math.max(3, Math.min(15, Math.round(o.gap) + 1));
    filled = localOp(union, w, h, r + 2, (m, lw, lh) => fillHoles(closeMask(m, lw, lh, r), lw, lh));
  }

  const accum = filled;
  let contourMask = filled;
  if (o.cleanEdges) {
    const cleaned = localOp(filled, w, h, 3, (m, lw, lh) => openMask(closeMask(m, lw, lh, 1), lw, lh, 1));
    const a = area(filled), b = area(cleaned);
    if (b > 0 && Math.abs(b - a) <= 0.05 * a) contourMask = cleaned;
  }
  const main = localOp(contourMask, w, h, 1, (m, lw, lh) => largestComponent(m, lw, lh).mask);
  const b = bbox(main, w, h);
  if (b.x1 < 0) return { ok: false, error: "No se detectó un contorno cerrado." };
  const lw = b.x1 - b.x0 + 1, lh = b.y1 - b.y0 + 1;
  const sub = new Uint8Array(lw * lh);
  for (let y = 0; y < lh; y++) sub.set(main.subarray((y + b.y0) * w + b.x0, (y + b.y0) * w + b.x1 + 1), y * lw);
  const raw = mooreTrace(sub, lw, lh).map((p) => ({ x: p.x + b.x0, y: p.y + b.y0 }));
  const contour = smoothContour(raw, o.smoothMm, o.pxPerMm);
  if (contour.length < 3) return { ok: false, error: "No se detectó un contorno cerrado." };
  return { ok: true, mask: accum, raw, contour };
}


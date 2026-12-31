// Plano (imagen) → DXF 1:1: calibración imagen→máquina y pegado a líneas (imán).
// Coordenadas de imagen: píxeles (x derecha, y abajo). Coordenadas máquina: Z axial (mm), r radial (mm).

export interface IP { x: number; y: number }
export interface ZR { z: number; r: number }

export interface Calib {
  pxPerMm: number;      // escala axial Z (y radial si no hay 2.ª cota en Ø)
  pxPerMmR?: number;    // escala radial Ø independiente (2.ª cota opcional)
  origin: IP;           // punto sobre la línea de centro donde Z = 0
  rot: number;          // 0..3 cuartos de vuelta (0: +Z a la derecha, +r hacia arriba en la imagen)
  flipZ: boolean;       // invierte el sentido de +Z
  flipR: boolean;       // invierte el lado del eje donde está el perfil (+r)
}

/** Dirección en la imagen (vector unitario) de +Z y de +r según rotación e inversiones. */
export function calibDirs(c: Pick<Calib, "rot" | "flipZ" | "flipR">): { zd: IP; rd: IP } {
  const k = ((c.rot % 4) + 4) % 4;
  // rotación de 90° en pantalla (y hacia abajo): (x, y) → (−y, x)
  const rotv = (v: IP): IP => { let w = { ...v }; for (let i = 0; i < k; i++) w = { x: -w.y, y: w.x }; return w; };
  const zd = rotv({ x: 1, y: 0 });
  const rd = rotv({ x: 0, y: -1 });
  if (c.flipZ) { zd.x = -zd.x; zd.y = -zd.y; }
  if (c.flipR) { rd.x = -rd.x; rd.y = -rd.y; }
  return { zd, rd };
}

export function imgToZR(p: IP, c: Calib): ZR {
  const { zd, rd } = calibDirs(c);
  const kz = c.pxPerMm;
  const kr = c.pxPerMmR && c.pxPerMmR > 0 ? c.pxPerMmR : c.pxPerMm;
  const dx = p.x - c.origin.x, dy = p.y - c.origin.y;
  return { z: (dx * zd.x + dy * zd.y) / kz, r: (dx * rd.x + dy * rd.y) / kr };
}

export function zrToImg(q: ZR, c: Calib): IP {
  const { zd, rd } = calibDirs(c);
  const kz = c.pxPerMm;
  const kr = c.pxPerMmR && c.pxPerMmR > 0 ? c.pxPerMmR : c.pxPerMm;
  const a = q.z * kz, b = q.r * kr;
  return { x: c.origin.x + a * zd.x + b * rd.x, y: c.origin.y + a * zd.y + b * rd.y };
}

export function pxPerMmFrom(a: IP, b: IP, mm: number): number | null {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(mm > 0) || !(d > 0.5)) return null;
  return d / mm;
}

/** Proyección de la cota sobre un eje unitario (evita error por toque ligeramente diagonal). */
export function pxPerMmAxis(a: IP, b: IP, mm: number, dir: IP): number | null {
  const d = Math.abs((b.x - a.x) * dir.x + (b.y - a.y) * dir.y);
  if (!(mm > 0) || !(d > 0.5)) return null;
  return d / mm;
}

/** true si el segmento a→b está a menos de 20° del eje dado. */
export function isNearlyAxis(a: IP, b: IP, dir: IP): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len <= 0.5) return false;
  const proj = Math.abs((b.x - a.x) * dir.x + (b.y - a.y) * dir.y);
  return proj / len >= Math.cos((20 * Math.PI) / 180);
}

export interface Gray { w: number; h: number; g: Uint8Array }

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const g = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    const a = rgba[j + 3] / 255;
    const lum = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
    g[i] = Math.round(lum * a + 255 * (1 - a)); // transparente = blanco
  }
  return { w, h, g };
}

const at = (im: Gray, x: number, y: number) => im.g[Math.min(im.h - 1, Math.max(0, y)) * im.w + Math.min(im.w - 1, Math.max(0, x))];

export interface SnapResult { x: number; y: number; snapped: boolean }

/**
 * Imán a líneas: busca dentro de un radio (px de imagen) la línea oscura más cercana
 * y devuelve el centro de su trazo (punto medio entre los dos bordes, perpendicular a la línea).
 * Si no hay línea oscura cerca, devuelve el punto original.
 */
export function snapToLine(im: Gray, px: number, py: number, radius = 14): SnapResult {
  const { w, h } = im;
  const R = Math.max(3, radius);
  const x0 = Math.max(0, Math.floor(px - R - 2)), x1 = Math.min(w - 1, Math.ceil(px + R + 2));
  const y0 = Math.max(0, Math.floor(py - R - 2)), y1 = Math.min(h - 1, Math.ceil(py + R + 2));
  if (x1 - x0 < 3 || y1 - y0 < 3) return { x: px, y: py, snapped: false };
  // fondo = percentil alto de luminancia en la ventana
  const vals: number[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) vals.push(at(im, x, y));
  vals.sort((a, b) => a - b);
  const bg = vals[Math.floor(vals.length * 0.85)];
  const darkest = vals[0];
  if (bg - darkest < 60) return { x: px, y: py, snapped: false };
  const thr = darkest + 0.5 * (bg - darkest);
  const dark = (x: number, y: number) => at(im, Math.round(x), Math.round(y)) <= thr;

  // píxel oscuro más cercano al punto (dentro del radio)
  let bx = -1, by = -1, bd = Infinity;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (at(im, x, y) > thr) continue;
    const d = Math.hypot(x - px, y - py);
    if (d <= R && d < bd) { bd = d; bx = x; by = y; }
  }
  if (bx < 0) return { x: px, y: py, snapped: false };

  // dirección de la línea: tensor de estructura sobre los píxeles oscuros cercanos al encontrado
  let sxx = 0, syy = 0, sxy = 0, n = 0;
  const Rr = Math.min(R, 10);
  for (let y = by - Rr; y <= by + Rr; y++) for (let x = bx - Rr; x <= bx + Rr; x++) {
    if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
    if (at(im, x, y) > thr) continue;
    if (Math.hypot(x - bx, y - by) > Rr) continue;
    const gx = at(im, x + 1, y) - at(im, x - 1, y);
    const gy = at(im, x, y + 1) - at(im, x, y - 1);
    sxx += gx * gx; syy += gy * gy; sxy += gx * gy; n++;
  }
  // el gradiente es perpendicular a la línea → la normal es la dirección dominante del gradiente
  let nx: number, ny: number;
  if (n >= 3 && (sxx + syy) > 0) {
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy); // dirección del gradiente
    nx = Math.cos(ang); ny = Math.sin(ang);
  } else { nx = 0; ny = 1; }

  // perfil de oscuridad a lo largo de la normal (bilineal) y centroide ponderado = centro del trazo.
  // Las coordenadas continuas de imagen tienen el centro del píxel i en i + 0.5.
  const bilin = (x: number, y: number) => {
    const fx = x - 0.5, fy = y - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy;
    const a = at(im, ix, iy), b = at(im, ix + 1, iy), c = at(im, ix, iy + 1), d = at(im, ix + 1, iy + 1);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
  const cx = bx + 0.5, cy = by + 0.5;
  const lim = 12, step = 0.2;
  const prof: { t: number; dk: number }[] = [];
  for (let t = -lim; t <= lim + 1e-9; t += step) prof.push({ t, dk: Math.max(0, bg - bilin(cx + nx * t, cy + ny * t)) });
  const i0 = Math.round(lim / step);
  const peak = Math.max(...prof.map((q) => q.dk));
  if (peak <= 0) return { x: cx, y: cy, snapped: true };
  const cut = 0.25 * peak;
  let lo = i0, hi = i0;
  while (lo > 0 && prof[lo - 1].dk >= cut) lo--;
  while (hi < prof.length - 1 && prof[hi + 1].dk >= cut) hi++;
  if ((hi - lo) * step > 14) return { x: cx, y: cy, snapped: true }; // relleno grande: quedarse en el píxel oscuro
  let sw = 0, st = 0;
  for (let i = lo; i <= hi; i++) { sw += prof[i].dk; st += prof[i].dk * prof[i].t; }
  const mid = sw > 0 ? st / sw : 0;
  return { x: cx + nx * mid, y: cy + ny * mid, snapped: true };
}

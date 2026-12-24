// Geometría 2D básica en el plano (z axial, r radial), mm.
export interface P2 { z: number; r: number }

export function dist(a: P2, b: P2): number { return Math.hypot(a.z - b.z, a.r - b.r); }

export function polyLength(p: P2[]): number {
  let t = 0;
  for (let i = 1; i < p.length; i++) t += dist(p[i - 1], p[i]);
  return t;
}

export function densify(p: P2[], step: number): P2[] {
  if (p.length < 2) return p.slice();
  const out: P2[] = [p[0]];
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i];
    const L = dist(a, b);
    const n = Math.max(1, Math.ceil(L / step));
    for (let k = 1; k <= n; k++) out.push({ z: a.z + (b.z - a.z) * k / n, r: a.r + (b.r - a.r) * k / n });
  }
  return out;
}

/** Normal izquierda (girada +90°) unitaria por punto. */
export function leftNormals(p: P2[]): P2[] {
  const n = p.length;
  const out: P2[] = [];
  for (let i = 0; i < n; i++) {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)];
    let tz = b.z - a.z, tr = b.r - a.r;
    const L = Math.hypot(tz, tr) || 1;
    tz /= L; tr /= L;
    out.push({ z: -tr, r: tz });
  }
  return out;
}

export function signedArea(p: P2[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a.z * b.r - b.z * a.r;
  }
  return s / 2;
}

export function pointInPoly(q: P2, poly: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.r > q.r) !== (b.r > q.r)) {
      const zi = a.z + (q.r - a.r) * (b.z - a.z) / (b.r - a.r);
      if (q.z < zi) inside = !inside;
    }
  }
  return inside;
}

/** Intersecciones del rayo o + s*d (s>0) con la polilínea; devuelve s ordenados. */
export function rayHits(o: P2, d: P2, poly: P2[]): number[] {
  const hits: number[] = [];
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const ez = b.z - a.z, er = b.r - a.r;
    const den = d.z * er - d.r * ez;
    if (Math.abs(den) < 1e-12) continue;
    const fz = a.z - o.z, fr = a.r - o.r;
    const s = (fz * er - fr * ez) / den;
    const u = (fz * d.r - fr * d.z) / den;
    if (s > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9) hits.push(s);
  }
  hits.sort((x, y) => x - y);
  return hits;
}

export function bounds(polys: P2[][]): { zMin: number; zMax: number; rMin: number; rMax: number } {
  let zMin = Infinity, zMax = -Infinity, rMin = Infinity, rMax = -Infinity;
  for (const p of polys) for (const q of p) {
    if (q.z < zMin) zMin = q.z; if (q.z > zMax) zMax = q.z;
    if (q.r < rMin) rMin = q.r; if (q.r > rMax) rMax = q.r;
  }
  return { zMin, zMax, rMin, rMax };
}

/** Rejilla espacial simple para consultas de cercanía. */
export class Grid {
  cell: number;
  map = new Map<string, number[]>();
  pts: P2[];
  constructor(pts: P2[], cell = 4) {
    this.pts = pts; this.cell = cell;
    pts.forEach((p, i) => {
      const k = this.key(Math.floor(p.z / cell), Math.floor(p.r / cell));
      const arr = this.map.get(k); if (arr) arr.push(i); else this.map.set(k, [i]);
    });
  }
  key(a: number, b: number) { return a + "," + b; }
  /** índices de puntos a distancia <= rad de q */
  near(q: P2, rad: number): number[] {
    const out: number[] = [];
    const a0 = Math.floor((q.z - rad) / this.cell), a1 = Math.floor((q.z + rad) / this.cell);
    const b0 = Math.floor((q.r - rad) / this.cell), b1 = Math.floor((q.r + rad) / this.cell);
    const r2 = rad * rad;
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) {
      const arr = this.map.get(this.key(a, b)); if (!arr) continue;
      for (const i of arr) { const p = this.pts[i]; const dz = p.z - q.z, dr = p.r - q.r; if (dz * dz + dr * dr <= r2) out.push(i); }
    }
    return out;
  }
  nearestDist(q: P2, maxRad: number): number {
    let best = Infinity;
    for (let rad = this.cell; rad <= maxRad * 2 + this.cell; rad *= 2) {
      const ids = this.near(q, rad);
      for (const i of ids) { const d = dist(this.pts[i], q); if (d < best) best = d; }
      if (best <= rad) break;
      if (rad > maxRad) break;
    }
    return best;
  }
}

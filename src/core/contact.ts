// Contacto real del rodillo: envolvente de los círculos de rodillo (unión de discos).
import { type P2, Grid, leftNormals, pointInPoly, densify } from "./geom";
import type { Disk } from "./ncsim";

export class DiskField {
  disks: Disk[];
  grid: Grid;
  private Z: Float64Array; private Rr: Float64Array; private RD: Float64Array;
  private sub: { Z: Float64Array; Rr: Float64Array; RD: Float64Array } | null = null;
  maxR: number;
  maxDiskR: number;
  zMin: number; zMax: number;
  constructor(disks: Disk[]) {
    this.disks = disks;
    this.grid = new Grid(disks.map((d) => ({ z: d.z, r: d.r })), 6);
    this.maxDiskR = disks.reduce((m, d) => Math.max(m, d.R), 0);
    this.maxR = disks.reduce((m, d) => Math.max(m, d.r + d.R), -Infinity);
    this.zMin = disks.reduce((m, d) => Math.min(m, d.z - d.R), Infinity);
    this.zMax = disks.reduce((m, d) => Math.max(m, d.z + d.R), -Infinity);
    this.Z = Float64Array.from(disks.map((d) => d.z));
    this.Rr = Float64Array.from(disks.map((d) => d.r));
    this.RD = Float64Array.from(disks.map((d) => d.R));
  }
  /** subconjunto de discos separados ~sep mm (para alineación rápida) */
  private subset(sep: number) {
    if (this.sub) return this.sub;
    const idx: number[] = [];
    let lz = NaN, lr = NaN, lR = NaN;
    for (let i = 0; i < this.Z.length; i++) {
      if (idx.length && this.RD[i] === lR && Math.hypot(this.Z[i] - lz, this.Rr[i] - lr) < sep) continue;
      idx.push(i); lz = this.Z[i]; lr = this.Rr[i]; lR = this.RD[i];
    }
    if (idx.length && idx[idx.length - 1] !== this.Z.length - 1) idx.push(this.Z.length - 1);
    this.sub = { Z: Float64Array.from(idx.map((i) => this.Z[i])), Rr: Float64Array.from(idx.map((i) => this.Rr[i])), RD: Float64Array.from(idx.map((i) => this.RD[i])) };
    return this.sub;
  }
  /** distancia con signo aproximada usando discos submuestreados (error <= sep/2) */
  exposureApprox(z: number, r: number, sep = 1.0): number {
    const { Z, Rr, RD } = this.subset(sep);
    const n = Z.length;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const dz = Z[i] - z, dr = Rr[i] - r;
      const v = Math.sqrt(dz * dz + dr * dr) - RD[i];
      if (v < best) best = v;
    }
    return best;
  }
  /** distancia con signo exacta por fuerza bruta (rápida para miles de discos) */
  exposureFast(z: number, r: number): number {
    const Z = this.Z, Rr = this.Rr, RD = this.RD, n = Z.length;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const dz = Z[i] - z, dr = Rr[i] - r;
      const v = Math.sqrt(dz * dz + dr * dr) - RD[i];
      if (v < best) best = v;
    }
    return best;
  }
  /** distancia con signo a la unión de discos (<0 dentro de algún rodillo) */
  exposure(q: P2): number {
    let best = Infinity;
    let bestD = Infinity;
    // 1) disco con centro más cercano (cota superior de la distancia)
    for (let rad = 6; rad < 2000; rad *= 2) {
      const ids = this.grid.near(q, rad);
      for (const i of ids) { const d = this.disks[i]; const v = Math.hypot(d.z - q.z, d.r - q.r); if (v < bestD) { bestD = v; best = v - d.R; } }
      if (bestD <= rad) break;
    }
    if (!Number.isFinite(best)) return Infinity;
    // 2) revisar discos cuyo círculo podría dar menor distancia
    const ids = this.grid.near(q, Math.max(0, best) + 2 * this.maxDiskR + 1e-6);
    for (const i of ids) { const d = this.disks[i]; const v = Math.hypot(d.z - q.z, d.r - q.r) - d.R; if (v < best) best = v; }
    return best;
  }
  rayEntry(o: P2, d: P2, maxd: number): number {
    if (this.Z.length <= 20000) return this.rayEntryFast(o, d, maxd);
    if (this.inside(o)) return 0;
    const mid = { z: o.z + d.z * maxd / 2, r: o.r + d.r * maxd / 2 };
    const ids = this.grid.near(mid, maxd / 2 + this.maxDiskR + 0.5);
    let best = NaN;
    for (const i of ids) {
      const c = this.disks[i];
      const fz = o.z - c.z, fr = o.r - c.r;
      const b = fz * d.z + fr * d.r;
      const cc = fz * fz + fr * fr - c.R * c.R;
      const disc = b * b - cc;
      if (disc < 0) continue;
      const sq = Math.sqrt(disc);
      const t1 = -b - sq;
      if (t1 > 1e-9 && t1 <= maxd && (!Number.isFinite(best) || t1 < best)) best = t1;
    }
    return best;
  }
  /** primera entrada del rayo o + t*d (d unitario) a la unión de discos; 0 si o está dentro; NaN si no entra */
  rayEntryFast(o: P2, d: P2, maxd: number): number {
    const Z = this.Z, Rr = this.Rr, RD = this.RD, n = Z.length;
    let best = Infinity;
    let insideAny = false;
    for (let i = 0; i < n; i++) {
      const fz = o.z - Z[i], fr = o.r - Rr[i];
      const cc = fz * fz + fr * fr - RD[i] * RD[i];
      if (cc <= 0) { insideAny = true; break; }
      const b = fz * d.z + fr * d.r;
      if (b >= 0) continue; // disco detrás
      const disc = b * b - cc;
      if (disc < 0) continue;
      const t1 = -b - Math.sqrt(disc);
      if (t1 > 1e-9 && t1 <= maxd && t1 < best) best = t1;
    }
    if (insideAny) return 0;
    return Number.isFinite(best) ? best : NaN;
  }
  inside(q: P2): boolean { return this.exposure(q) <= 0; }
}

export interface InnerSample { p: P2; n: P2; s: number }

/** Normales del perfil interior orientadas hacia el material (hacia el exterior del rin). */
export function innerSamples(inner: P2[], loop: P2[], step = 0.25): InnerSample[] {
  const pts = densify(inner, step);
  const ns = leftNormals(pts);
  const out: InnerSample[] = [];
  let s = 0;
  // orientación global: si el lazo es antihorario, la normal izquierda apunta hacia adentro del lazo? se decide por mayoría
  let votes = 0;
  const probe = Math.max(1, Math.floor(pts.length / 60));
  for (let i = 0; i < pts.length; i += probe) {
    const n = ns[i];
    const tst = { z: pts[i].z + n.z * 0.15, r: pts[i].r + n.r * 0.15 };
    votes += pointInPoly(tst, loop) ? 1 : -1;
  }
  const flip = votes < 0;
  for (let i = 0; i < pts.length; i++) {
    if (i) s += Math.hypot(pts[i].z - pts[i - 1].z, pts[i].r - pts[i - 1].r);
    let n = ns[i];
    if (flip) n = { z: -n.z, r: -n.r };
    out.push({ p: pts[i], n, s });
  }
  return out;
}

export interface FormedPoint { p: P2; n: P2; tStp: number; tFormed: number; contact: P2 | null; s: number }

function march(start: P2, n: P2, insideFn: (q: P2) => boolean, maxd: number, step: number): number {
  if (insideFn(start)) return 0;
  let prev = 0;
  for (let d = step; d <= maxd; d += step) {
    const q = { z: start.z + n.z * d, r: start.r + n.r * d };
    if (insideFn(q)) {
      let a = prev, b = d;
      for (let k = 0; k < 18; k++) { const m = (a + b) / 2; const qm = { z: start.z + n.z * m, r: start.r + n.r * m }; if (insideFn(qm)) b = m; else a = m; }
      return b;
    }
    prev = d;
  }
  return NaN;
}

/** Índice de segmentos para rayos rápidos. */
class SegIndex {
  cell = 4;
  map = new Map<number, number[]>();
  az: Float64Array; ar: Float64Array; bz: Float64Array; br: Float64Array;
  constructor(poly: P2[]) {
    const n = Math.max(0, poly.length - 1);
    this.az = new Float64Array(n); this.ar = new Float64Array(n); this.bz = new Float64Array(n); this.br = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[i + 1];
      this.az[i] = a.z; this.ar[i] = a.r; this.bz[i] = b.z; this.br[i] = b.r;
      const z0 = Math.floor(Math.min(a.z, b.z) / this.cell), z1 = Math.floor(Math.max(a.z, b.z) / this.cell);
      const r0 = Math.floor(Math.min(a.r, b.r) / this.cell), r1 = Math.floor(Math.max(a.r, b.r) / this.cell);
      for (let z = z0; z <= z1; z++) for (let r = r0; r <= r1; r++) {
        const k = (z + 100000) * 1000000 + (r + 100000);
        const arr = this.map.get(k); if (arr) arr.push(i); else this.map.set(k, [i]);
      }
    }
  }
  /** primera intersección del rayo o + s*d, s>0 */
  rayFirst(o: P2, d: P2, maxd = 80): number {
    let best = NaN;
    const seen = new Set<number>();
    const step = this.cell * 0.5;
    for (let t = 0; t <= maxd + step; t += step) {
      const qz = o.z + d.z * t, qr = o.r + d.r * t;
      const cz = Math.floor(qz / this.cell), cr = Math.floor(qr / this.cell);
      for (let a = cz - 1; a <= cz + 1; a++) for (let b = cr - 1; b <= cr + 1; b++) {
        const arr = this.map.get((a + 100000) * 1000000 + (b + 100000));
        if (!arr) continue;
        for (const i of arr) {
          if (seen.has(i)) continue;
          seen.add(i);
          const ez = this.bz[i] - this.az[i], er = this.br[i] - this.ar[i];
          const den = d.z * er - d.r * ez;
          if (Math.abs(den) < 1e-12) continue;
          const fz = this.az[i] - o.z, fr = this.ar[i] - o.r;
          const s = (fz * er - fr * ez) / den;
          const u = (fz * d.r - fr * d.z) / den;
          if (s > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9) { if (!Number.isFinite(best) || s < best) best = s; }
        }
      }
      if (Number.isFinite(best) && best < t - this.cell) break;
    }
    return best;
  }
}

/** Espesor objetivo STP y espesor formado (hasta el contacto del rodillo) a lo largo del perfil interior. mapZ lleva z del STP a z de máquina. */
export function formedThickness(samples: InnerSample[], outer: P2[], field: DiskField | null, mapZ: (z: number) => number, maxd = 40): FormedPoint[] {
  const outerM = outer.map((p) => ({ z: mapZ(p.z), r: p.r }));
  const idx = new SegIndex(outerM);
  return samples.map((sm) => {
    const p = { z: mapZ(sm.p.z), r: sm.p.r };
    const n = sm.n;
    const tStp = idx.rayFirst(p, n, 80);
    let tFormed = NaN; let contact: P2 | null = null;
    if (field) {
      tFormed = field.rayEntry(p, n, maxd);
      if (Number.isFinite(tFormed)) contact = { z: p.z + n.z * tFormed, r: p.r + n.r * tFormed };
    }
    return { p, n, tStp, tFormed, contact, s: sm.s };
  });
}

/**
 * Curva de contacto real (frontera de la unión de discos del lado del material).
 * Rejilla + marching squares sobre la distancia con signo.
 */
export function contactContour(field: DiskField, rFloor: number, cell = 0.2): P2[][] {
  if (!field.disks.length) return [];
  const z0 = field.zMin - 1, z1 = field.zMax + 1;
  const r1 = field.maxR + 1;
  const r0 = Math.min(rFloor, field.disks.reduce((m, d) => Math.min(m, d.r - d.R), Infinity)) - 1;
  const nx = Math.ceil((z1 - z0) / cell), ny = Math.ceil((r1 - r0) / cell);
  if (nx * ny > 4_000_000) cell = cell * Math.sqrt((nx * ny) / 4_000_000);
  const NX = Math.ceil((z1 - z0) / cell) + 1, NY = Math.ceil((r1 - r0) / cell) + 1;
  const val = new Float32Array(NX * NY);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) val[j * NX + i] = field.exposureFast(z0 + i * cell, r0 + j * cell);
  const segs: [P2, P2][] = [];
  const ip = (pa: P2, va: number, pb: P2, vb: number): P2 => { const t = va / (va - vb); return { z: pa.z + (pb.z - pa.z) * t, r: pa.r + (pb.r - pa.r) * t }; };
  for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) {
    const za = z0 + i * cell, zb = za + cell, ra = r0 + j * cell, rb = ra + cell;
    const v00 = val[j * NX + i], v10 = val[j * NX + i + 1], v11 = val[(j + 1) * NX + i + 1], v01 = val[(j + 1) * NX + i];
    const p00 = { z: za, r: ra }, p10 = { z: zb, r: ra }, p11 = { z: zb, r: rb }, p01 = { z: za, r: rb };
    const pts: P2[] = [];
    if ((v00 < 0) !== (v10 < 0)) pts.push(ip(p00, v00, p10, v10));
    if ((v10 < 0) !== (v11 < 0)) pts.push(ip(p10, v10, p11, v11));
    if ((v11 < 0) !== (v01 < 0)) pts.push(ip(p11, v11, p01, v01));
    if ((v01 < 0) !== (v00 < 0)) pts.push(ip(p01, v01, p00, v00));
    if (pts.length === 2) segs.push([pts[0], pts[1]]);
    else if (pts.length === 4) { segs.push([pts[0], pts[1]]); segs.push([pts[2], pts[3]]); }
  }
  // unir segmentos en polilíneas
  const key = (p: P2) => Math.round(p.z * 1e4) + "," + Math.round(p.r * 1e4);
  const adj = new Map<string, number[]>();
  segs.forEach((s, i) => { for (const p of s) { const k = key(p); const a = adj.get(k) || []; a.push(i); adj.set(k, a); } });
  const used = new Uint8Array(segs.length);
  const lines: P2[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line: P2[] = [segs[i][0], segs[i][1]];
    for (const dir of [1, 0]) {
      let grew = true;
      while (grew) {
        grew = false;
        const end = dir ? line[line.length - 1] : line[0];
        for (const j of adj.get(key(end)) || []) {
          if (used[j]) continue;
          const s = segs[j];
          const other = key(s[0]) === key(end) ? s[1] : s[0];
          used[j] = 1;
          if (dir) line.push(other); else line.unshift(other);
          grew = true; break;
        }
      }
    }
    lines.push(line);
  }
  return lines;
}

export interface AlignResult { dz: number; flip: boolean; std: number; median: number; count: number; score: number; method?: string }

function pctOf(a: number[], f: number): number {
  if (!a.length) return NaN;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(f * (s.length - 1))))];
}

/**
 * Auto-ajuste axial: busca ΔZ (y volteo) que asienta la envolvente de contacto del rodillo
 * sobre el perfil exterior del STP sin meterse en el material.
 * Criterio: se evalúa el percentil 10 de la distancia con signo (holgura) entre los puntos
 * exteriores del barril (r > 0.8·rMax) y la unión de discos del rodillo. Al desplazar el STP
 * en +Z esa holgura baja y cruza cero cuando el rodillo empieza a invadir el perfil objetivo;
 * se toma ese cruce (último ΔZ donde la holgura p10 ≥ 0), que corresponde a la posición
 * "formada justo por encima del mínimo". Si no hay cruce, se usa el ajuste de forma (MAD).
 * Rápido: ~150–200 puntos, búsqueda gruesa 1.0 mm y fina 0.05 mm, distancia exacta por fuerza bruta.
 */
export function autoAlignZ(outer: P2[], field: DiskField, opts: { flip?: boolean; both?: boolean } = {}): AlignResult {
  if (!field.disks.length || outer.length < 2) return { dz: 0, flip: !!opts.flip, std: NaN, median: NaN, count: 0, score: NaN };
  let rMax = -Infinity; for (const p of outer) rMax = Math.max(rMax, p.r);
  // submuestreo ~2 mm -> ~150–200 puntos del barril
  let od = resampleMax(outer, 2.0).filter((p) => p.r > 0.8 * rMax);
  if (od.length < 30) od = resampleMax(outer, 1.0).filter((p) => p.r > 0.72 * rMax);
  if (od.length > 220) od = resampleMax(od, (2.0 * od.length) / 200);
  interface Ev { dz: number; flip: boolean; p10: number; med: number; mad: number; count: number; cov: number }
  const evalAt = (dz: number, flip: boolean): Ev => {
    const ex: number[] = [];
    for (const p of od) {
      const z = (flip ? -p.z : p.z) + dz;
      const e = field.exposureApprox(z, p.r, 1.0);
      if (!Number.isFinite(e) || Math.abs(e) > 15) continue;
      ex.push(e);
    }
    const cov = ex.length / Math.max(1, od.length);
    if (ex.length < 10) return { dz, flip, p10: NaN, med: NaN, mad: Infinity, count: ex.length, cov };
    const med = pctOf(ex, 0.5);
    const mad = pctOf(ex.map((e) => Math.abs(e - med)), 0.5);
    return { dz, flip, p10: pctOf(ex, 0.1), med, mad, count: ex.length, cov };
  };
  const flips = opts.both ? [false, true] : [!!opts.flip];
  interface Cand { res: AlignResult; quality: number }
  const cands: Cand[] = [];
  for (const flip of flips) {
    const zs = od.map((p) => (flip ? -p.z : p.z));
    const lo = field.zMin - Math.max(...zs) - 5, hi = field.zMax - Math.min(...zs) + 5;
    const coarse: Ev[] = [];
    for (let dz = lo; dz <= hi; dz += 1.0) coarse.push(evalAt(dz, flip));
    // ventanas donde p10 >= 0 con cobertura suficiente
    const good = (e: Ev) => Number.isFinite(e.p10) && e.cov >= 0.5;
    let cross: { a: Ev; b: Ev } | null = null;
    for (let i = 0; i + 1 < coarse.length; i++) {
      const a = coarse[i], b = coarse[i + 1];
      if (good(a) && good(b) && a.p10 >= 0 && b.p10 < 0) cross = { a, b };
    }
    if (cross) {
      // búsqueda fina 0.05 mm
      let prev = evalAt(cross.a.dz, flip);
      let found: { a: Ev; b: Ev } | null = null;
      for (let dz = cross.a.dz + 0.05; dz <= cross.b.dz + 1.0 + 1e-9; dz += 0.05) {
        const e = evalAt(dz, flip);
        if (good(prev) && prev.p10 >= 0 && good(e) && e.p10 < 0) { found = { a: prev, b: e }; break; }
        prev = e;
      }
      const f = found || cross;
      const t = f.a.p10 / (f.a.p10 - f.b.p10 || 1);
      const dz = f.a.dz + Math.max(0, Math.min(1, t)) * (f.b.dz - f.a.dz);
      const at = evalAt(dz, flip);
      const devs: number[] = [];
      cands.push({ res: { dz: Math.round(dz * 1000) / 1000, flip, std: at.mad, median: at.med, count: at.count, score: at.mad, method: "contacto" }, quality: 10 + (Number.isFinite(at.med) ? Math.max(0, 5 - Math.abs(at.med)) : 0) });
      void devs;
      continue;
    }
    // sin cruce: mejor ajuste de forma (MAD mínimo) con refinamiento fino
    const valid = coarse.filter(good);
    if (!valid.length) continue;
    valid.sort((x, y) => x.mad + 0.5 * (1 - x.cov) - (y.mad + 0.5 * (1 - y.cov)));
    let best = valid[0];
    for (let dz = best.dz - 1.0; dz <= best.dz + 1.0 + 1e-9; dz += 0.05) {
      const e = evalAt(dz, flip);
      if (good(e) && e.mad + 0.5 * (1 - e.cov) < best.mad + 0.5 * (1 - best.cov)) best = e;
    }
    cands.push({ res: { dz: Math.round(best.dz * 1000) / 1000, flip, std: best.mad, median: best.med, count: best.count, score: best.mad, method: "forma" }, quality: 5 - best.mad });
  }
  if (!cands.length) return { dz: 0, flip: !!opts.flip, std: NaN, median: NaN, count: 0, score: NaN };
  cands.sort((a, b) => b.quality - a.quality);
  return cands[0].res;
}

/** Submuestrea una polilínea para que los puntos queden separados ~step (mantiene extremos). */
export function resampleMax(p: P2[], step: number): P2[] {
  if (p.length < 2) return p.slice();
  const out: P2[] = [p[0]];
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    acc += Math.hypot(p[i].z - p[i - 1].z, p[i].r - p[i - 1].r);
    if (acc >= step) { out.push(p[i]); acc = 0; }
  }
  const last = p[p.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/**
 * Campo de distancia con signo a la unión de discos, precalculado en rejilla.
 * exactBelow: por debajo de este valor la distancia es exacta (sirve para extraer el contorno 0);
 * por encima es aproximada por rejilla (suficiente para alinear).
 */
export class DistanceGrid {
  z0: number; r0: number; cell: number; nx: number; ny: number;
  val: Float32Array;
  field: DiskField;
  exactBelow: number;
  constructor(field: DiskField, cell = 0.25, exactBelow = 1.0, margin = 30) {
    this.field = field; this.cell = cell; this.exactBelow = exactBelow;
    this.z0 = field.zMin - margin; this.r0 = field.disks.reduce((m, d) => Math.min(m, d.r - d.R), Infinity) - margin;
    const z1 = field.zMax + margin, r1 = field.maxR + margin;
    this.nx = Math.ceil((z1 - this.z0) / cell) + 1;
    this.ny = Math.ceil((r1 - this.r0) / cell) + 1;
    const nx = this.nx, ny = this.ny;
    const val = new Float32Array(nx * ny).fill(Infinity);
    // fase 1: interior y banda exacta alrededor de cada disco
    for (const d of field.disks) {
      const R = d.R + exactBelow + cell * 1.5;
      const i0 = Math.max(0, Math.floor((d.z - R - this.z0) / cell)), i1 = Math.min(nx - 1, Math.ceil((d.z + R - this.z0) / cell));
      const j0 = Math.max(0, Math.floor((d.r - R - this.r0) / cell)), j1 = Math.min(ny - 1, Math.ceil((d.r + R - this.r0) / cell));
      for (let j = j0; j <= j1; j++) {
        const rr = this.r0 + j * cell;
        for (let i = i0; i <= i1; i++) {
          const zz = this.z0 + i * cell;
          const v = Math.hypot(zz - d.z, rr - d.r) - d.R;
          const k = j * nx + i;
          if (v < val[k]) val[k] = v;
        }
      }
    }
    // fase 2: propagación chamfer para el exterior
    const a = 1, b = Math.SQRT2;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i; let v = val[k];
      if (v <= exactBelow) continue;
      if (i > 0) v = Math.min(v, val[k - 1] + a);
      if (j > 0) v = Math.min(v, val[k - nx] + a);
      if (i > 0 && j > 0) v = Math.min(v, val[k - nx - 1] + b);
      if (i < nx - 1 && j > 0) v = Math.min(v, val[k - nx + 1] + b);
      val[k] = v;
    }
    for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i; let v = val[k];
      if (v <= exactBelow) continue;
      if (i < nx - 1) v = Math.min(v, val[k + 1] + a);
      if (j < ny - 1) v = Math.min(v, val[k + nx] + a);
      if (i < nx - 1 && j < ny - 1) v = Math.min(v, val[k + nx + 1] + b);
      if (i > 0 && j < ny - 1) v = Math.min(v, val[k + nx - 1] + b);
      val[k] = v;
    }
    for (let k = 0; k < val.length; k++) if (val[k] > exactBelow && Number.isFinite(val[k])) val[k] *= cell;
    this.val = val;
  }
  at(q: P2): number {
    const x = (q.z - this.z0) / this.cell, y = (q.r - this.r0) / this.cell;
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || j < 0 || i >= this.nx - 1 || j >= this.ny - 1) return Infinity;
    const fx = x - i, fy = y - j;
    const v00 = this.val[j * this.nx + i], v10 = this.val[j * this.nx + i + 1], v01 = this.val[(j + 1) * this.nx + i], v11 = this.val[(j + 1) * this.nx + i + 1];
    const v = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
    if (v <= this.exactBelow) return v;
    return v;
  }
}

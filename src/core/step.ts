// Lector STEP (ISO 10303-21, AP203/AP214) 100% en el navegador.
// Extrae el corte meridiano 2D (z axial, r radial) de un rin de revolución.
import { type P2, dist, signedArea, densify } from "./geom";

type Ref = { ref: number };
type Val = number | string | null | Ref | Val[] | { kw: string } | { en: string };
interface Ent { name: string; args: Val[]; parts?: { name: string; args: Val[] }[] }

export interface StepProfile {
  loop: P2[];          // sección cerrada completa (z, r) en coordenadas propias del STP
  inner: P2[];         // perfil interior (lado mandril) del barril / cono / labio
  outer: P2[];         // perfil exterior (lado rodillo)
  axisDir: [number, number, number];
  unitScale: number;   // a mm
  stats: { entities: number; faces: number; sectionEdges: number; loops: number; zMin: number; zMax: number; rMax: number; odMax: number };
  warnings: string[];
}

// ---------- Parser ----------
function tokenize(s: string): Val[] {
  const toks: Val[] = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
    if (c === "(" || c === ")" || c === ",") { toks.push(c); i++; continue; }
    if (c === "'") {
      let j = i + 1; let str = "";
      while (j < n) {
        if (s[j] === "'") { if (s[j + 1] === "'") { str += "'"; j += 2; continue; } break; }
        str += s[j]; j++;
      }
      toks.push(str); i = j + 1; continue;
    }
    let j = i;
    while (j < n && !" \t\n\r(),'".includes(s[j])) j++;
    const w = s.slice(i, j);
    i = j;
    if (w[0] === "#") toks.push({ ref: parseInt(w.slice(1), 10) });
    else if (w === "$") toks.push(null);
    else if (w === "*") toks.push("*");
    else if (w[0] === ".") toks.push({ en: w });
    else if (/^[+\-]?(\d+\.?\d*|\.\d+)(E[+\-]?\d+)?$/i.test(w)) toks.push(parseFloat(w));
    else toks.push({ kw: w });
  }
  return toks;
}

function parseList(toks: Val[], pos: number): [Val[], number] {
  const out: Val[] = [];
  while (pos < toks.length) {
    const t = toks[pos];
    if (t === ")") return [out, pos + 1];
    if (t === "(") { const [sub, p2] = parseList(toks, pos + 1); out.push(sub); pos = p2; continue; }
    if (t === ",") { pos++; continue; }
    out.push(t);
    pos++;
    // entidad compleja o tipada: KW ( ... )
    if (t && typeof t === "object" && "kw" in t && toks[pos] === "(") {
      const [sub, p2] = parseList(toks, pos + 1); out.push(sub); pos = p2;
    }
  }
  return [out, pos];
}

export function parseStepEntities(text: string): Map<number, Ent> {
  const di = text.indexOf("DATA;");
  const data = di >= 0 ? text.slice(di + 5) : text;
  const ents = new Map<number, Ent>();
  // separar sentencias respetando cadenas
  let cur = ""; let inStr = false;
  const stmts: string[] = [];
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === "'") inStr = !inStr;
    if (c === ";" && !inStr) { stmts.push(cur); cur = ""; if (data.startsWith("ENDSEC", i + 1) ) break; continue; }
    cur += c;
  }
  for (const raw of stmts) {
    const s = raw.trim();
    const m = /^#(\d+)\s*=\s*([\s\S]*)$/.exec(s);
    if (!m) continue;
    const id = parseInt(m[1], 10);
    const body = m[2].trim();
    const toks = tokenize(body);
    if (body[0] === "(") {
      const [lst] = parseList(toks, 1);
      const parts: { name: string; args: Val[] }[] = [];
      for (let k = 0; k < lst.length; k++) {
        const t = lst[k];
        if (t && typeof t === "object" && "kw" in t) parts.push({ name: t.kw, args: Array.isArray(lst[k + 1]) ? (lst[k + 1] as Val[]) : [] });
      }
      ents.set(id, { name: "COMPLEX", args: [], parts });
    } else {
      const nm = toks[0] && typeof toks[0] === "object" && "kw" in toks[0] ? toks[0].kw : "";
      const open = toks.indexOf("(");
      const [args] = open >= 0 ? parseList(toks, open + 1) : [[] as Val[]];
      ents.set(id, { name: nm, args });
    }
  }
  return ents;
}

// ---------- utilidades ----------
type V3 = [number, number, number];
const isRef = (v: Val): v is Ref => !!v && typeof v === "object" && "ref" in v;
const rid = (v: Val): number => (isRef(v) ? v.ref : -1);
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const L = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / L, a[1] / L, a[2] / L]; };

class Model {
  E: Map<number, Ent>;
  scale = 1;
  constructor(E: Map<number, Ent>) { this.E = E; }
  get(id: number): Ent | undefined { return this.E.get(id); }
  point(id: number): V3 { const e = this.E.get(id); const a = (e?.args[1] as Val[]) || [0, 0, 0]; return [Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0]; }
  dir(id: number): V3 { const e = this.E.get(id); const a = (e?.args[1] as Val[]) || [0, 0, 1]; return norm([Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0]); }
  vertex(id: number): V3 { const e = this.E.get(id); return e ? this.point(rid(e.args[1])) : [0, 0, 0]; }
  placement(id: number): { loc: V3; axis: V3; refd: V3 | null } {
    const e = this.E.get(id);
    if (!e) return { loc: [0, 0, 0], axis: [0, 0, 1], refd: null };
    const loc = isRef(e.args[1]) ? this.point(e.args[1].ref) : ([0, 0, 0] as V3);
    const axis = isRef(e.args[2]) ? this.dir(e.args[2].ref) : ([0, 0, 1] as V3);
    const refd = isRef(e.args[3]) ? this.dir(e.args[3].ref) : null;
    return { loc, axis, refd };
  }
  detectUnits(): number {
    for (const e of this.E.values()) {
      const parts = e.parts || (e.name === "SI_UNIT" ? [{ name: "SI_UNIT", args: e.args }] : []);
      for (const p of parts) {
        if (p.name === "SI_UNIT") {
          const pre = p.args[0], unit = p.args[1];
          if (unit && typeof unit === "object" && "en" in unit && unit.en === ".METRE.") {
            if (pre && typeof pre === "object" && "en" in pre) {
              if (pre.en === ".MILLI.") return 1;
              if (pre.en === ".CENTI.") return 10;
              if (pre.en === ".MICRO.") return 0.001;
              return 1000;
            }
            return 1000;
          }
        }
        if (p.name === "CONVERSION_BASED_UNIT") {
          const nm = String(p.args[0] || "").toUpperCase();
          if (nm.includes("INCH")) return 25.4;
        }
      }
    }
    return 1;
  }
}

// ---------- B-spline ----------
function findSpan(n: number, p: number, u: number, U: number[]): number {
  if (u >= U[n + 1]) return n;
  if (u <= U[p]) return p;
  let lo = p, hi = n + 1, mid = (lo + hi) >> 1;
  while (u < U[mid] || u >= U[mid + 1]) { if (u < U[mid]) hi = mid; else lo = mid; mid = (lo + hi) >> 1; }
  return mid;
}
function bsplinePoint(p: number, U: number[], P: V3[], w: number[] | null, u: number): V3 {
  const n = P.length - 1;
  const span = findSpan(n, p, u, U);
  const d: number[][] = [];
  for (let j = 0; j <= p; j++) { const q = P[span - p + j]; const wj = w ? w[span - p + j] : 1; d.push([q[0] * wj, q[1] * wj, q[2] * wj, wj]); }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = span - p + j;
      const den = U[i + p - r + 1] - U[i];
      const a = den !== 0 ? (u - U[i]) / den : 0;
      for (let k = 0; k < 4; k++) d[j][k] = (1 - a) * d[j - 1][k] + a * d[j][k];
    }
  }
  const W = d[p][3] || 1;
  return [d[p][0] / W, d[p][1] / W, d[p][2] / W];
}

interface CurveSampler { (n: number): V3[]; closed: boolean }

function curveSampler(M: Model, id: number, p1: V3, p2: V3): ((n: number) => V3[]) | null {
  const e = M.get(id);
  if (!e) return null;
  let name = e.name; let args = e.args; let weights: number[] | null = null;
  if (name === "COMPLEX" && e.parts) {
    const b = e.parts.find((p) => p.name === "B_SPLINE_CURVE_WITH_KNOTS") || e.parts.find((p) => p.name === "B_SPLINE_CURVE");
    const base = e.parts.find((p) => p.name === "B_SPLINE_CURVE");
    const rt = e.parts.find((p) => p.name === "RATIONAL_B_SPLINE_CURVE");
    if (b && base) { name = "B_SPLINE_CURVE_WITH_KNOTS"; args = [base.args[0], base.args[1], base.args[2], base.args[3], base.args[4], base.args[5], b.args[0], b.args[1], b.args[2]]; }
    if (rt && Array.isArray(rt.args[0])) weights = (rt.args[0] as Val[]).map(Number);
    if (!b) {
      const c = e.parts.find((p) => p.name === "CIRCLE" || p.name === "LINE");
      if (c) { name = c.name; args = c.args; }
    }
  }
  if (name === "LINE") return () => [p1, p2];
  if (name === "CIRCLE") {
    const pl = M.placement(rid(args[1]));
    const R = Number(args[2]);
    const z = pl.axis;
    let x = pl.refd;
    if (!x) { x = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; }
    x = norm(sub(x, [z[0] * dot(x, z), z[1] * dot(x, z), z[2] * dot(x, z)]));
    const y = cross(z, x);
    const ang = (p: V3) => { const d = sub(p, pl.loc); return Math.atan2(dot(d, y), dot(d, x)); };
    return (n: number) => {
      const same = Math.hypot(...sub(p1, p2)) < 1e-7;
      const a1 = ang(p1);
      let dA: number;
      if (same) dA = 2 * Math.PI;
      else { dA = (ang(p2) - a1) % (2 * Math.PI); if (dA < 0) dA += 2 * Math.PI; if (dA > Math.PI) dA -= 2 * Math.PI; }
      const out: V3[] = [];
      const steps = Math.max(8, n);
      for (let i = 0; i <= steps; i++) {
        const t = a1 + dA * i / steps;
        out.push([pl.loc[0] + R * (Math.cos(t) * x![0] + Math.sin(t) * y[0]), pl.loc[1] + R * (Math.cos(t) * x![1] + Math.sin(t) * y[1]), pl.loc[2] + R * (Math.cos(t) * x![2] + Math.sin(t) * y[2])]);
      }
      out[0] = p1; if (!same) out[out.length - 1] = p2;
      return out;
    };
  }
  if (name === "B_SPLINE_CURVE_WITH_KNOTS" || name === "B_SPLINE_CURVE") {
    const deg = Number(args[1]);
    const cps = (args[2] as Val[]).map((r) => M.point(rid(r)));
    let knots: number[] = [];
    if (name === "B_SPLINE_CURVE_WITH_KNOTS") {
      const mult = (args[6] as Val[]).map(Number); const kv = (args[7] as Val[]).map(Number);
      mult.forEach((m, i) => { for (let k = 0; k < m; k++) knots.push(kv[i]); });
    } else {
      for (let i = 0; i <= deg; i++) knots.push(0);
      const inner = cps.length - deg - 1;
      for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1));
      for (let i = 0; i <= deg; i++) knots.push(1);
    }
    if (!weights && Array.isArray((e as Ent & { weights?: number[] }).weights)) weights = null;
    return (n: number) => {
      const u0 = knots[deg], u1 = knots[knots.length - deg - 1];
      const steps = Math.max(24, n);
      const out: V3[] = [];
      for (let i = 0; i <= steps; i++) out.push(bsplinePoint(deg, knots, cps, weights, u0 + (u1 - u0) * i / steps));
      // orientar de p1 a p2
      const d0 = Math.hypot(...sub(out[0], p1)), d1 = Math.hypot(...sub(out[out.length - 1], p1));
      if (d1 < d0) out.reverse();
      out[0] = p1;
      if (Math.hypot(...sub(p1, p2)) > 1e-7) out[out.length - 1] = p2;
      return out;
    };
  }
  if (name === "POLYLINE") {
    const pts = (args[1] as Val[]).map((r) => M.point(rid(r)));
    return () => pts;
  }
  if (name === "TRIMMED_CURVE" || name === "SURFACE_CURVE" || name === "SEAM_CURVE") {
    const basis = rid(args[1]);
    return curveSampler(M, basis, p1, p2);
  }
  return null;
}

// ---------- Topología ----------
interface FaceInfo { surf: number; stype: string; loops: { ec: number; a: number; b: number; curve: number }[][] }

function readFaces(M: Model): FaceInfo[] {
  const faces: FaceInfo[] = [];
  for (const e of M.E.values()) {
    if (e.name !== "ADVANCED_FACE" && e.name !== "FACE_SURFACE") continue;
    const surf = rid(e.args[2]);
    const se = M.get(surf);
    let stype = se?.name || "";
    if (se?.name === "COMPLEX" && se.parts) stype = se.parts.map((p) => p.name).join("+");
    const loops: FaceInfo["loops"] = [];
    for (const b of (e.args[1] as Val[]) || []) {
      const bound = M.get(rid(b)); if (!bound) continue;
      const loop = M.get(rid(bound.args[1])); if (!loop || loop.name !== "EDGE_LOOP") continue;
      const oes: FaceInfo["loops"][0] = [];
      for (const oe of (loop.args[1] as Val[]) || []) {
        const o = M.get(rid(oe)); if (!o) continue;
        const ecId = rid(o.args[3]); const ec = M.get(ecId); if (!ec) continue;
        let v1 = rid(ec.args[1]), v2 = rid(ec.args[2]);
        const orient = o.args[4] && typeof o.args[4] === "object" && "en" in o.args[4] ? o.args[4].en : ".T.";
        if (orient === ".F.") [v1, v2] = [v2, v1];
        oes.push({ ec: ecId, a: v1, b: v2, curve: rid(ec.args[3]) });
      }
      loops.push(oes);
    }
    faces.push({ surf, stype, loops });
  }
  return faces;
}

// ---------- Eje de revolución ----------
function detectAxis(M: Model): { dir: V3; pt: V3 } {
  const cands: { dir: V3; loc: V3; w: number }[] = [];
  for (const e of M.E.values()) {
    let plId = -1; let w = 0;
    if (e.name === "CIRCLE") { plId = rid(e.args[1]); w = 1; }
    else if (["CYLINDRICAL_SURFACE", "CONICAL_SURFACE", "TOROIDAL_SURFACE", "DEGENERATE_TOROIDAL_SURFACE"].includes(e.name)) { plId = rid(e.args[1]); w = 2; }
    else if (e.name === "SURFACE_OF_REVOLUTION") { const a1 = M.get(rid(e.args[2])); if (a1) { cands.push({ dir: M.dir(rid(a1.args[2])), loc: M.point(rid(a1.args[1])), w: 2 }); } continue; }
    if (plId < 0) continue;
    const pl = M.placement(plId);
    cands.push({ dir: pl.axis, loc: pl.loc, w });
  }
  if (!cands.length) return { dir: [0, 0, 1], pt: [0, 0, 0] };
  // agrupar direcciones (paralelas o antiparalelas)
  const groups: { dir: V3; items: typeof cands; w: number }[] = [];
  for (const c of cands) {
    let g = groups.find((g) => Math.abs(dot(g.dir, c.dir)) > 0.9999);
    if (!g) { g = { dir: c.dir, items: [], w: 0 }; groups.push(g); }
    g.items.push(c); g.w += c.w;
  }
  groups.sort((a, b) => b.w - a.w);
  const g = groups[0];
  const dir = g.dir;
  // eje: recta paralela a dir que contiene más centros -> agrupar por posición perpendicular
  let tmp: V3 = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(sub(tmp, [dir[0] * dot(tmp, dir), dir[1] * dot(tmp, dir), dir[2] * dot(tmp, dir)]));
  const v = cross(dir, u);
  const lines: { a: number; b: number; w: number; loc: V3 }[] = [];
  for (const c of g.items) {
    const a = dot(c.loc, u), b = dot(c.loc, v);
    const l = lines.find((l) => Math.hypot(l.a - a, l.b - b) < 1e-3 * Math.max(1, M.scale));
    if (l) l.w += c.w; else lines.push({ a, b, w: c.w, loc: c.loc });
  }
  lines.sort((x, y) => y.w - x.w);
  return { dir, pt: lines[0].loc };
}

// ---------- Extracción principal ----------
export const DBG: any = {};
export function extractStepProfile(text: string): StepProfile {
  const warnings: string[] = [];
  const E = parseStepEntities(text);
  if (!E.size) throw new Error("El archivo no parece un STEP válido (sin entidades).");
  const M = new Model(E);
  M.scale = M.detectUnits();
  const axis = detectAxis(M);
  const A = axis.dir;
  let tmp: V3 = Math.abs(A[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(sub(tmp, [A[0] * dot(tmp, A), A[1] * dot(tmp, A), A[2] * dot(tmp, A)]));
  const v = cross(A, u);
  const S = M.scale;
  const zr = (p: V3): P2 & { th: number; rho: number } => {
    const d = p; // origen global proyectado sobre el eje
    const a = dot(d, u), b = dot(d, v);
    return { z: dot(d, A) * S, r: Math.hypot(a, b) * S, th: Math.atan2(b, a), rho: Math.hypot(a, b) };
  };
  const faces = readFaces(M);
  const edgeFaces = new Map<number, FaceInfo[]>();
  for (const f of faces) for (const lp of f.loops) for (const oe of lp) { const arr = edgeFaces.get(oe.ec) || []; arr.push(f); edgeFaces.set(oe.ec, arr); }

  // aristas meridiano: puntos con azimut constante (módulo pi) y no sobre el eje
  interface Seg { ec: number; v1: number; v2: number; pts: P2[]; th: number }
  const segs: Seg[] = [];
  const tolAxis = 1e-6 * Math.max(1, 1 / S) + 1e-9;
  for (const [ecId] of edgeFaces) {
    const ec = E.get(ecId)!;
    const v1 = rid(ec.args[1]), v2 = rid(ec.args[2]), cid = rid(ec.args[3]);
    const p1 = M.vertex(v1), p2 = M.vertex(v2);
    const sampler = curveSampler(M, cid, p1, p2);
    if (!sampler) { continue; }
    const pts3 = sampler(96);
    const q = pts3.map(zr);
    const off = q.filter((p) => p.rho > tolAxis * 10 + 1e-7);
    if (off.length < 2) continue;
    // dirección radial media con ángulo doble (módulo pi)
    let sx = 0, sy = 0;
    for (const p of off) { sx += Math.cos(2 * p.th); sy += Math.sin(2 * p.th); }
    const spread = Math.hypot(sx, sy) / off.length;
    if (spread < 0.9995) continue; // varía el azimut => circunferencial u oblicua
    let th = Math.atan2(sy, sx) / 2;
    // signo: el lado donde están la mayoría de los puntos
    let side = 0;
    for (const p of off) side += Math.cos(p.th - th);
    if (side < 0) th += Math.PI;
    th = Math.atan2(Math.sin(th), Math.cos(th));
    segs.push({ ec: ecId, v1, v2, pts: q.map((p) => ({ z: p.z, r: p.r })), th });
  }
  if (!segs.length) throw new Error("No se encontraron aristas de perfil (meridianas). ¿Es un modelo de revolución?");

  // elegir el semiplano meridiano con más longitud
  const groups: { th: number; segs: Seg[]; len: number }[] = [];
  // azimut con signo: cada semiplano (+lado / -lado) forma su propio grupo
  const angDiff = (a: number, b: number) => { let d = Math.abs(a - b) % (2 * Math.PI); if (d > Math.PI) d = 2 * Math.PI - d; return d; };
  for (const s of segs) {
    let g = groups.find((g) => angDiff(g.th, s.th) < 0.01);
    if (!g) { g = { th: s.th, segs: [], len: 0 }; groups.push(g); }
    g.segs.push(s);
    for (let i = 1; i < s.pts.length; i++) g.len += dist(s.pts[i - 1], s.pts[i]);
  }
  DBG.groups = groups.map((g) => [g.th, g.segs.length, g.len]); DBG.segs = segs.length;
  groups.sort((a, b) => b.len - a.len);
  const chosen = groups[0].segs;

  // conectores planos: caras PLANE perpendiculares al eje cuyos vértices abiertos están en este meridiano
  interface Poly { v1: number; v2: number; pts: P2[]; planar: boolean }
  const polys: Poly[] = chosen.map((s) => ({ v1: s.v1, v2: s.v2, pts: s.pts, planar: false }));
  const deg = new Map<number, number>();
  for (const p of polys) { deg.set(p.v1, (deg.get(p.v1) || 0) + 1); deg.set(p.v2, (deg.get(p.v2) || 0) + 1); }
  const openV = [...deg.entries()].filter(([, d]) => d === 1).map(([vv]) => vv);
  const usedConn = new Set<string>();
  for (const f of faces) {
    if (!f.stype.includes("PLANE")) continue;
    const pl = M.placement(rid(E.get(f.surf)!.args[1]));
    if (Math.abs(Math.abs(dot(pl.axis, A)) - 1) > 1e-4) continue;
    const vs = new Set<number>();
    for (const lp of f.loops) for (const oe of lp) { vs.add(oe.a); vs.add(oe.b); }
    const cand = openV.filter((vv) => vs.has(vv));
    if (cand.length < 2) continue;
    // emparejar por cercanía radial en el mismo semiplano
    const left = cand.slice();
    while (left.length >= 2) {
      const a = left.shift()!;
      let bi = 0, bd = Infinity;
      left.forEach((b, i) => { const d = Math.hypot(...sub(M.vertex(a), M.vertex(b))); if (d < bd) { bd = d; bi = i; } });
      const b = left.splice(bi, 1)[0];
      const key = [a, b].sort((x, y) => x - y).join("-");
      if (usedConn.has(key)) continue;
      usedConn.add(key);
      polys.push({ v1: a, v2: b, pts: [zr(M.vertex(a)), zr(M.vertex(b))].map((p) => ({ z: p.z, r: p.r })), planar: true });
    }
  }

  // encadenar lazos
  const adj = new Map<number, number[]>();
  polys.forEach((p, i) => { for (const vv of [p.v1, p.v2]) { const a = adj.get(vv) || []; a.push(i); adj.set(vv, a); } });
  const used = new Set<number>();
  const loops: P2[][] = [];
  for (let i0 = 0; i0 < polys.length; i0++) {
    if (used.has(i0)) continue;
    const pts: P2[] = [];
    let i = i0; let vtx = polys[i].v1;
    let guard = 0;
    while (!used.has(i) && guard++ < polys.length + 2) {
      used.add(i);
      const p = polys[i];
      const seq = p.v1 === vtx ? p.pts : p.pts.slice().reverse();
      for (let k = pts.length ? 1 : 0; k < seq.length; k++) pts.push(seq[k]);
      vtx = p.v1 === vtx ? p.v2 : p.v1;
      const nxt = (adj.get(vtx) || []).filter((j) => !used.has(j));
      if (!nxt.length) break;
      i = nxt[0];
    }
    if (pts.length > 3) loops.push(pts);
  }
  DBG.polys = polys.length; DBG.loops = loops.map(l=>l.length); DBG.openV = openV.length;
  if (!loops.length) throw new Error("No se pudo cerrar la sección del perfil.");
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  let loop = loops[0];
  if (dist(loop[0], loop[loop.length - 1]) > 1e-4) warnings.push("La sección principal no cerró exactamente; se cerró con una recta.");
  loop = densify(loop, 0.05);
  if (dist(loop[0], loop[loop.length - 1]) > 1e-6) loop.push({ ...loop[0] });

  const { inner, outer } = splitInnerOuter(loop, warnings);
  let zMin = Infinity, zMax = -Infinity, rMax = -Infinity;
  for (const p of loop) { zMin = Math.min(zMin, p.z); zMax = Math.max(zMax, p.z); rMax = Math.max(rMax, p.r); }
  return {
    loop, inner, outer, axisDir: A, unitScale: S,
    stats: { entities: E.size, faces: faces.length, sectionEdges: chosen.length, loops: loops.length, zMin, zMax, rMax, odMax: 2 * rMax },
    warnings,
  };
}

/**
 * Separa la sección en perfil interior (lado mandril) y exterior (lado rodillo).
 * La zona de interés es el barril/cono/labio: desde el radio máximo hacia radios grandes.
 * Los extremos donde interior y exterior se unen son las caras de los labios (conectores planos radiales).
 */
export function splitInnerOuter(loop: P2[], warnings: string[] = []): { inner: P2[]; outer: P2[] } {
  const n = loop.length - 1; // loop cerrado
  let rMax = -Infinity; for (const p of loop) rMax = Math.max(rMax, p.r);
  // umbral: región de trabajo = r > 0.62 * rMax (barril). Buscar tramos radiales (dz≈0) en esa zona que conecten interior/exterior
  const thr = 0.62 * rMax;
  // candidatos a "tapa" de labio: tramos a z constante (radiales) con radios altos, que unen interior y exterior
  const caps: { i: number; j: number; z: number }[] = [];
  {
    let i = 0;
    while (i < n) {
      let j = i;
      while (j < n && Math.abs(loop[j + 1].z - loop[i].z) < 1e-5) j++;
      if (j > i && Math.abs(loop[j].r - loop[i].r) > 0.5 && Math.min(loop[i].r, loop[j].r) > thr) caps.push({ i, j, z: loop[i].z });
      i = j + 1;
    }
    if (caps.length >= 2) {
      const f = caps[0], l = caps[caps.length - 1];
      if (f.i === 0 && l.j === n && Math.abs(loop[0].z - l.z) < 1e-5) { caps.shift(); caps[caps.length - 1] = { i: l.i, j: f.j, z: l.z }; }
    }
  }
  if (caps.length < 2) {
    warnings.push("No se detectaron caras de labio; se usa toda la sección.");
    return { inner: loop.slice(), outer: loop.slice() };
  }
  caps.sort((a, b) => a.z - b.z);
  const rear = caps[0], front = caps[caps.length - 1];
  // dos caminos entre rear y front
  const pathA: P2[] = [];
  for (let k = rear.j; ; k = (k + 1) % n) { pathA.push(loop[k]); if (k === front.i) break; if (pathA.length > n) break; }
  const pathB: P2[] = [];
  for (let k = rear.i; ; k = (k - 1 + n) % n) { pathB.push(loop[k]); if (k === front.j) break; if (pathB.length > n) break; }
  const meanR = (p: P2[]) => p.reduce((s, q) => s + q.r, 0) / Math.max(1, p.length);
  const minR = (p: P2[]) => p.reduce((s, q) => Math.min(s, q.r), Infinity);
  // el camino exterior es el que se mantiene en radios altos; el interior baja hacia el disco/centro
  let outer = pathA, inner = pathB;
  if (minR(pathA) < minR(pathB) - 1e-6 || (Math.abs(minR(pathA) - minR(pathB)) < 1e-6 && meanR(pathA) < meanR(pathB))) { outer = pathB; inner = pathA; }
  return { inner: inner.slice(), outer: outer.slice() };
}

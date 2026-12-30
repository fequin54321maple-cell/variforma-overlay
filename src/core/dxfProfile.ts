// DXF 1:1 → perfil de sección (z, r) para Overlay CAD. DXF: X = Z, Y = Ø (o radio).
import type { P2 } from "./geom";
import { parseDxf, type DxfEntity } from "./dxf";
import { splitInnerOuter, type StepProfile } from "./step";

export interface DxfRaw { yMin: number; yMax: number; xMin: number; xMax: number; n: number }

export function dxfRawInfo(text: string): DxfRaw | null {
  let ents: DxfEntity[];
  try { ents = parseDxf(text); } catch { return null; }
  let yMin = Infinity, yMax = -Infinity, xMin = Infinity, xMax = -Infinity, n = 0;
  for (const e of ents) for (const p of e.pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    n++; yMin = Math.min(yMin, p.y); yMax = Math.max(yMax, p.y); xMin = Math.min(xMin, p.x); xMax = Math.max(xMax, p.x);
  }
  return n ? { yMin, yMax, xMin, xMax, n } : null;
}

export function isBelowAxis(raw: DxfRaw | null): boolean {
  if (!raw) return false;
  return (raw.yMax <= 5 && raw.yMin < -10) || (Math.abs(raw.yMin) > 2 * Math.max(0, raw.yMax) && raw.yMin < -10);
}

/** Convierte un DXF en StepProfile. yMode: cómo interpretar Y. dr: desplazamiento radial (mm de radio). */
export function profileFromDxf(text: string, yMode: "diameter" | "radius", dr = 0): StepProfile {
  const ents = parseDxf(text).filter((e) => e.pts.length >= 2);
  if (!ents.length) throw new Error("El DXF no contiene líneas, arcos o polilíneas legibles.");
  const k = yMode === "radius" ? 1 : 0.5;
  const chains = ents.map((e) => ({
    closed: !!e.closed || Math.hypot(e.pts[0].x - e.pts[e.pts.length - 1].x, e.pts[0].y - e.pts[e.pts.length - 1].y) < 1e-6,
    pts: e.pts.map((p) => ({ z: p.x, r: Math.abs(p.y) * k + dr })),
  }));
  const warnings: string[] = [];
  // Lazo: la polilínea cerrada más larga; si no hay, se encadenan los tramos por extremos.
  let loop: P2[] | null = null;
  const closed = chains.filter((c) => c.closed && c.pts.length >= 4).sort((a, b) => b.pts.length - a.pts.length);
  if (closed.length) loop = closed[0].pts.slice();
  else {
    const joined = chainOpen(chains.map((c) => c.pts));
    loop = joined;
    if (loop.length >= 3) { loop = loop.concat([{ ...loop[0] }]); warnings.push("DXF sin contorno cerrado: se cerró uniendo los tramos."); }
  }
  if (!loop || loop.length < 3) throw new Error("El DXF no tiene un perfil utilizable.");
  const a = loop[0], b = loop[loop.length - 1];
  if (Math.hypot(a.z - b.z, a.r - b.r) > 1e-6) loop = loop.concat([{ ...a }]);
  let zMin = Infinity, zMax = -Infinity, rMax = -Infinity;
  for (const p of loop) { zMin = Math.min(zMin, p.z); zMax = Math.max(zMax, p.z); rMax = Math.max(rMax, p.r); }
  if (!(zMax - zMin > 1)) throw new Error("El DXF no tiene longitud axial válida (¿X del DXF es Z?).");
  const sp = splitInnerOuter(loop, warnings);
  return {
    loop, inner: sp.inner, outer: sp.outer, axisDir: [1, 0, 0], unitScale: 1,
    stats: { entities: ents.length, faces: 0, sectionEdges: loop.length, loops: 1, zMin, zMax, rMax, odMax: 2 * rMax },
    warnings,
  };
}

function chainOpen(parts: P2[][]): P2[] {
  const rest = parts.map((p) => p.slice());
  if (!rest.length) return [];
  let out = rest.shift()!;
  const d = (a: P2, b: P2) => Math.hypot(a.z - b.z, a.r - b.r);
  let guard = 0;
  while (rest.length && guard++ < 5000) {
    let bi = -1, mode = 0, bd = Infinity;
    rest.forEach((p, i) => {
      const cands = [d(out[out.length - 1], p[0]), d(out[out.length - 1], p[p.length - 1]), d(out[0], p[p.length - 1]), d(out[0], p[0])];
      cands.forEach((v, m) => { if (v < bd) { bd = v; bi = i; mode = m; } });
    });
    if (bi < 0 || bd > 2) break;
    const p = rest.splice(bi, 1)[0];
    if (mode === 0) out = out.concat(p.slice(1));
    else if (mode === 1) out = out.concat(p.slice().reverse().slice(1));
    else if (mode === 2) out = p.slice(0, -1).concat(out);
    else out = p.slice().reverse().slice(0, -1).concat(out);
  }
  return out;
}

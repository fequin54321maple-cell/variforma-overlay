// Demo genérica 100% inventada (sin datos reales) para probar la app con 1 clic.
import type { P2 } from "./geom";
import { leftNormals, pointInPoly } from "./geom";
import type { StepProfile } from "./step";
import type { SpinSpec } from "./xls";

const D = Math.PI / 180;

function line(out: P2[], b: P2, step = 0.25) {
  const a = out[out.length - 1];
  if (!a) { out.push(b); return; }
  const L = Math.hypot(b.z - a.z, b.r - a.r);
  const n = Math.max(1, Math.ceil(L / step));
  for (let k = 1; k <= n; k++) out.push({ z: a.z + (b.z - a.z) * k / n, r: a.r + (b.r - a.r) * k / n });
}
/** Arco de centro c, radio R, de ángulo a0 a a1 (grados), ángulos medidos como (cos, sin) en (z, r). */
function arc(out: P2[], c: P2, R: number, a0: number, a1: number, step = 0.25) {
  const A0 = a0 * D, A1 = a1 * D;
  const L = Math.abs(A1 - A0) * R;
  const n = Math.max(2, Math.ceil(L / step));
  if (!out.length) out.push({ z: c.z + R * Math.cos(A0), r: c.r + R * Math.sin(A0) });
  for (let k = 1; k <= n; k++) {
    const a = A0 + (A1 - A0) * k / n;
    out.push({ z: c.z + R * Math.cos(a), r: c.r + R * Math.sin(a) });
  }
}

/** Perfil exterior genérico (lado rodillo), del labio trasero (−Z) al labio delantero (+Z). */
function outerProfile(): P2[] {
  const o: P2[] = [{ z: -110, r: 236 }];
  line(o, { z: -110, r: 251 });            // cara trasera del labio
  arc(o, { z: -107, r: 251 }, 3, 180, 90); // redondeo
  line(o, { z: -96, r: 254 });             // Ø exterior labio trasero 508
  arc(o, { z: -96, r: 250 }, 4, 90, 0);
  line(o, { z: -92, r: 236 });             // cara interior del labio trasero
  arc(o, { z: -88, r: 236 }, 4, 180, 270);
  line(o, { z: -60, r: 226 });             // cono
  line(o, { z: -20, r: 222.5 });
  line(o, { z: 40, r: 221.5 });            // barril
  line(o, { z: 62, r: 224 });
  line(o, { z: 74, r: 238 });             // cono hacia labio delantero
  arc(o, { z: 78, r: 238 }, 4, 180, 90);
  line(o, { z: 86, r: 242 });             // Ø labio delantero 484
  arc(o, { z: 86, r: 239 }, 3, 90, 0);
  line(o, { z: 89, r: 226 });             // cara delantera
  return o;
}

/** Normal exterior (hacia fuera del material) en cada punto de una polilínea que forma parte del lazo. */
function outwardNormals(pts: P2[], loop: P2[]): P2[] {
  const ns = leftNormals(pts);
  return ns.map((n, i) => {
    const t1 = { z: pts[i].z + n.z * 0.2, r: pts[i].r + n.r * 0.2 };
    return pointInPoly(t1, loop) ? { z: -n.z, r: -n.r } : n;
  });
}

/**
 * Perfil genérico de rin (sección meridiana), coordenadas STP inventadas. Frente del rin en +Z.
 * inner se obtiene desplazando el exterior hacia el material un espesor inventado y variable.
 */
export function demoProfile(): StepProfile {
  const outer = outerProfile();
  const thick = (p: P2) => {
    if (p.z < -92) return 12.5;              // labio trasero
    if (p.z < -60) return 12.5 - (p.z + 92) * (12.5 - 11) / 32;
    if (p.z < 40) return 11 - (p.z + 60) * (11 - 8.0) / 100;
    if (p.z < 62) return 8.0 + (p.z - 40) * 1.5 / 22;
    return 9.5;
  };
  const roughInner = outer.map((p) => ({ z: p.z, r: p.r - 8 }));
  const tmpLoop = outer.concat(roughInner.reverse());
  const nsOut = outwardNormals(outer, tmpLoop);
  const raw = outer.map((p, i) => ({ z: p.z - nsOut[i].z * thick(p), r: p.r - nsOut[i].r * thick(p) }));
  const inner = cleanOffset(raw);
  const loop: P2[] = outer.concat(inner.slice().reverse());
  loop.push({ ...outer[0] });
  let zMin = Infinity, zMax = -Infinity, rMax = -Infinity;
  for (const p of loop) { zMin = Math.min(zMin, p.z); zMax = Math.max(zMax, p.z); rMax = Math.max(rMax, p.r); }
  return {
    loop, inner, outer, axisDir: [0, 0, 1], unitScale: 1,
    stats: { entities: 0, faces: 0, sectionEdges: 0, loops: 1, zMin, zMax, rMax, odMax: 2 * rMax },
    warnings: [],
  };
}

/** Elimina puntos del offset que retroceden respecto a la dirección local (lazos en esquinas cóncavas). */
function cleanOffset(pts: P2[]): P2[] {
  let out = pts.slice();
  for (let iter = 0; iter < 6; iter++) {
    const keep: P2[] = [];
    let removed = 0;
    for (let i = 0; i < out.length; i++) {
      if (keep.length >= 2) {
        const a = keep[keep.length - 2], b = keep[keep.length - 1], c = out[i];
        const d1 = { z: b.z - a.z, r: b.r - a.r }, d2 = { z: c.z - b.z, r: c.r - b.r };
        if (d1.z * d2.z + d1.r * d2.r < 0) { keep.pop(); removed++; }
      }
      keep.push(out[i]);
    }
    out = keep;
    if (!removed) break;
  }
  return out;
}

const DEMO_DZ = 120; // desplazamiento inventado entre Z del STP y Z de máquina

function fmt(v: number) { return (Math.round(v * 1000) / 1000).toFixed(3); }

/** Programa NC sintético genérico (inventado), derivado del perfil demo con sobrematerial. */
export function demoNc(): string {
  const prof = demoProfile();
  const outer = prof.outer;
  const ns = outwardNormals(outer, prof.loop);
  const R1 = 12, R2 = 5;
  const cen = (i: number, R: number, stock: number): P2 => ({ z: outer[i].z + DEMO_DZ + ns[i].z * (R + stock), r: outer[i].r + ns[i].r * (R + stock) });
  const idxRange = (z0: number, z1: number) => outer.map((p, i) => ({ p, i })).filter((o) => o.p.z >= z0 && o.p.z <= z1).map((o) => o.i);
  const path = (ids: number[], R: number, stock: number) => {
    // de adelante hacia atrás
    const seq = ids.slice().sort((a, b) => outer[b].z - outer[a].z).map((i) => cen(i, R, stock));
    const out: P2[] = [];
    for (const p of seq) { const l = out[out.length - 1]; if (!l || Math.hypot(l.z - p.z, l.r - p.r) > 0.6) out.push(p); }
    return out;
  };
  const L: string[] = ["%", "O9000", "(DEMO GENERICA VARIFORMA OVERLAY)", "N0010 M98 P9001", "N0020 M02", "O9001", "N0100 M03 S200", "N0110 G00 X600.0 Z260.0"];
  let n = 120;
  const emit = (s: string) => { L.push("N" + String(n).padStart(4, "0") + " " + s); n += 10; };
  const cut = (pts: P2[], f: number) => {
    emit("G00 X" + fmt(2 * pts[0].r + 20) + " Z" + fmt(pts[0].z));
    emit("G01 X" + fmt(2 * pts[0].r) + " F300");
    for (let k = 1; k < pts.length; k++) emit("G01 X" + fmt(2 * pts[k].r) + " Z" + fmt(pts[k].z) + (k === 1 ? " F" + f : ""));
    emit("G00 U20.0");
  };
  // P1 desbaste T0101 (sobrematerial 4.0)
  emit("T0101");
  cut(path(idxRange(-90, 84), R1, 4.0), 600);
  // P2 acabado T0101 (sobrematerial 2.0) desde el frente hasta el cono trasero
  cut(path(idxRange(-88, 84), R1, 2.0), 500);
  // P3 T0205 labio trasero (sobrematerial 2.0)
  emit("T0205");
  cut(path(idxRange(-110, -90), R2, 2.0), 400);
  // P4 acabado final T0101 (sobrematerial 1.6)
  emit("T0101");
  cut(path(idxRange(-88, 60), R1, 1.6), 450);
  emit("M05");
  emit("M99");
  L.push("%", "");
  return L.join("\n");
}

export function demoSpec(): SpinSpec {
  return { od: 508, thick: [8.2, 8.6, 9.3, 10.2, 11.0, null, null, null, null], faceDepth: null, sheet: "Demo genérica", found: 7 };
}

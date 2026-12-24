// Tabla comparativa ①–⑪: cotas de Spinning vs espesor STP y espesor formado.
import type { P2 } from "./geom";
import type { FormedPoint } from "./contact";
import type { SpinSpec } from "./xls";

export const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪"];

export interface StationRow {
  no: number;            // 1..11
  label: string;         // ①..⑪
  kind: "od" | "thick" | "depth";
  name: string;
  spec: number | null;   // cota de la hoja (mínimo)
  stp: number | null;    // valor medido en el STP
  formed: number | null; // valor formado (envolvente del rodillo)
  surplus: number | null;// formado − STP
  status: "ok" | "warn" | "bad" | "na";
  note: string;
  at: P2 | null;         // punto interior (coords máquina) para dibujar
  n: P2 | null;
}

export interface StationOptions {
  /** posiciones manuales: no -> z en coordenadas del STP (opcional) */
  manualZ?: Record<number, number>;
}

/** Diámetros exteriores de los labios: máximo 2·r en el 20% trasero y delantero del perfil exterior. */
export function flangeODs(outer: P2[]): { rear: number; front: number; zRear: number; zFront: number; max: number } {
  let zMin = Infinity, zMax = -Infinity, max = -Infinity;
  for (const p of outer) { zMin = Math.min(zMin, p.z); zMax = Math.max(zMax, p.z); max = Math.max(max, p.r); }
  const span = zMax - zMin;
  let rear = -Infinity, front = -Infinity, zRear = NaN, zFront = NaN;
  for (const p of outer) {
    if (p.z <= zMin + 0.2 * span && p.r > rear) { rear = p.r; zRear = p.z; }
    if (p.z >= zMax - 0.2 * span && p.r > front) { front = p.r; zFront = p.z; }
  }
  return { rear: 2 * rear, front: 2 * front, zRear, zFront, max: 2 * max };
}

/**
 * Localiza las estaciones ②–⑩: recorre el perfil interior desde el frente (mayor Z del STP) hacia atrás,
 * en la zona de radios altos, y busca para cada cota el punto más cercano a esa cota donde el espesor
 * coincide con el STP (±0.1), respetando el orden. Si no hay coincidencia, usa el más parecido.
 */
export function locateStations(ft: FormedPoint[], samplesStpZ: number[], spec: SpinSpec, rMax: number, manual?: Record<number, number>): (number | null)[] {
  // ft[i] corresponde a samples[i]; samplesStpZ es z en coordenadas STP
  const idx: number[] = [];
  let zLo = Infinity, zHi = -Infinity;
  for (const z of samplesStpZ) { zLo = Math.min(zLo, z); zHi = Math.max(zHi, z); }
  const zMid = (zLo + zHi) / 2;
  for (let i = 0; i < ft.length; i++) {
    const f = ft[i];
    if (!Number.isFinite(f.tStp) || f.tStp > 30) continue;
    if (f.p.r < 0.72 * rMax) continue;
    if (f.p.r > 0.92 * rMax && samplesStpZ[i] > zMid) continue; // cara del labio delantero
    if (f.n.r < 0.3) continue;
    idx.push(i);
  }
  // ordenar por z STP descendente (frente -> atrás)
  idx.sort((a, b) => samplesStpZ[b] - samplesStpZ[a]);
  const out: (number | null)[] = Array(9).fill(null);
  let cursor = 0;
  for (let k = 0; k < 9; k++) {
    const target = spec.thick[k];
    const no = k + 2;
    if (manual && Number.isFinite(manual[no])) {
      let bi = -1, bd = Infinity;
      for (const i of idx) { const d = Math.abs(samplesStpZ[i] - manual[no]); if (d < bd) { bd = d; bi = i; } }
      out[k] = bi >= 0 ? bi : null;
      continue;
    }
    if (target == null) continue;
    let best = -1, bestD = Infinity, bestPos = -1;
    for (let j = cursor; j < idx.length; j++) {
      const d = Math.abs(ft[idx[j]].tStp - target);
      if (d < bestD - 1e-9) { bestD = d; best = idx[j]; bestPos = j; }
      // si ya encontramos coincidencia y nos alejamos, parar para no saltar a otra zona igual
      if (bestD <= 0.1 && d > 0.6) break;
    }
    if (best >= 0 && bestD > 0.1) {
      const z0 = samplesStpZ[best];
      for (let j = bestPos + 1; j < idx.length; j++) {
        if (samplesStpZ[idx[j]] < z0 - 12) break;
        const d = Math.abs(ft[idx[j]].tStp - target);
        if (d < bestD - 1e-9) { bestD = d; best = idx[j]; bestPos = j; }
      }
    }
    if (best >= 0) { out[k] = best; cursor = bestPos + 1; }
  }
  return out;
}

export function buildStationRows(args: {
  spec: SpinSpec; ft: FormedPoint[]; samplesStpZ: number[]; outerStp: P2[]; rMax: number;
  formedOD: number | null; faceDepth: { stp: number | null; formed: number | null } | null; manualZ?: Record<number, number>;
}): StationRow[] {
  const { spec, ft } = args;
  const rows: StationRow[] = [];
  // ① OD
  {
    const fl = flangeODs(args.outerStp);
    const cands = [fl.rear, fl.front].filter((v) => Number.isFinite(v));
    let stp: number | null = null;
    if (cands.length) {
      if (spec.od != null) stp = cands.reduce((a, b) => (Math.abs(b - spec.od!) < Math.abs(a - spec.od!) ? b : a));
      else stp = Math.min(...cands);
    }
    const formed = args.formedOD;
    let status: StationRow["status"] = "na";
    const ref = formed ?? stp;
    if (spec.od != null && ref != null) status = ref >= spec.od - 0.01 ? "ok" : "bad";
    rows.push({ no: 1, label: CIRCLED[0], kind: "od", name: "Diámetro exterior", spec: spec.od, stp, formed, surplus: formed != null && stp != null ? formed - stp : null, status, note: "mínimo ≥", at: null, n: null });
  }
  const loc = locateStations(ft, args.samplesStpZ, spec, args.rMax, args.manualZ);
  for (let k = 0; k < 9; k++) {
    const i = loc[k];
    const target = spec.thick[k];
    let stp: number | null = null, formed: number | null = null, at: P2 | null = null, n: P2 | null = null;
    if (i != null) { const f = ft[i]; stp = Number.isFinite(f.tStp) ? f.tStp : null; formed = Number.isFinite(f.tFormed) ? f.tFormed : null; at = f.p; n = f.n; }
    let status: StationRow["status"] = "na";
    let note = "";
    if (target != null && stp != null) {
      const d = Math.abs(stp - target);
      note = d <= 0.1 ? "STP = cota" : "STP difiere " + (stp - target).toFixed(2);
      status = d <= 0.1 ? "ok" : "warn";
    }
    if (target != null && formed != null) {
      if (formed < target - 0.01) { status = "bad"; note += (note ? " · " : "") + "formado bajo mínimo"; }
      else if (formed < target + 0.3 && (status as string) !== "bad") { status = "warn"; note += (note ? " · " : "") + "formado cerca del mínimo"; }
    }
    rows.push({ no: k + 2, label: CIRCLED[k + 1], kind: "thick", name: "Espesor " + (k + 2), spec: target, stp, formed, surplus: formed != null && stp != null ? formed - stp : null, status, note, at, n });
  }
  // ⑪ profundidad de cara
  {
    const fd = args.faceDepth;
    rows.push({ no: 11, label: CIRCLED[10], kind: "depth", name: "Profundidad de cara", spec: spec.faceDepth, stp: fd?.stp ?? null, formed: fd?.formed ?? null, surplus: null, status: "na", note: "referencia", at: null, n: null });
  }
  return rows;
}

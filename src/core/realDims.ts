// Ajuste de piezas (mandril, preforma/casting, rin) a partir de medidas reales del plano.
// Nunca modifica el programa NC: solo calcula escala independiente en Z y en Ø + desplazamiento radial.

export interface ZRPoint { z: number; r: number }

export interface DimSummary {
  zMin: number;
  zMax: number;
  length: number;
  diaMin: number;
  diaMax: number;
}

export interface DimAdjust {
  scaleZ: number;   // multiplicador axial (1 = sin cambio)
  scaleR: number;   // multiplicador radial/Ø (1 = sin cambio)
  shiftR: number;   // desplazamiento radial en mm (se aplica tras scaleR)
  anchorZ: number;  // pivote axial Z
}

export const IDENTITY_ADJUST: DimAdjust = { scaleZ: 1, scaleR: 1, shiftR: 0, anchorZ: 0 };

export function isIdentityAdjust(a: DimAdjust | null | undefined): boolean {
  if (!a) return true;
  return Math.abs(a.scaleZ - 1) < 1e-6 && Math.abs(a.scaleR - 1) < 1e-6 && Math.abs(a.shiftR) < 1e-6;
}

export function measureZR(pts: readonly ZRPoint[]): DimSummary {
  let zMin = Infinity, zMax = -Infinity, rMin = Infinity, rMax = 0;
  for (const p of pts) {
    if (!Number.isFinite(p.z) || !Number.isFinite(p.r)) continue;
    if (p.z < zMin) zMin = p.z;
    if (p.z > zMax) zMax = p.z;
    const ar = Math.abs(p.r);
    if (ar > 0.05 && ar < rMin) rMin = ar;
    if (ar > rMax) rMax = ar;
  }
  if (!Number.isFinite(zMin)) return { zMin: 0, zMax: 0, length: 0, diaMin: 0, diaMax: 0 };
  if (!Number.isFinite(rMin)) rMin = 0;
  return {
    zMin,
    zMax,
    length: Math.max(0, zMax - zMin),
    diaMin: 2 * rMin,
    diaMax: 2 * rMax,
  };
}

export function applyDimAdjust<T extends ZRPoint>(pts: readonly T[], adj: DimAdjust): T[] {
  if (isIdentityAdjust(adj)) return pts.slice();
  return pts.map((p) => ({
    ...p,
    z: adj.anchorZ + (p.z - adj.anchorZ) * adj.scaleZ,
    r: Math.max(0, p.r * adj.scaleR + adj.shiftR),
  }));
}

export interface TwoPtInput {
  a: ZRPoint;
  b: ZRPoint;
  realMm: number;
  axis: "z" | "dia" | "both";
}

export interface ComputeAdjustInput {
  prev: DimAdjust;
  current: DimSummary;
  targetLength?: number;
  targetDiaMax?: number;
  targetDiaMin?: number;
  twoPt?: TwoPtInput;
}

export interface ComputeAdjustResult {
  ok: boolean;
  adj: DimAdjust;
  mulZ: number;
  mulR: number;
  addR: number;
  summary: string;
  warning?: string;
}

export function parseMm(s: string | number | null | undefined): number | undefined {
  if (typeof s === "number") return Number.isFinite(s) && s > 0 ? s : undefined;
  if (!s) return undefined;
  const v = parseFloat(String(s).trim().replace(",", "."));
  return Number.isFinite(v) && v > 0 ? v : undefined;
}

export function computeDimAdjust(inp: ComputeAdjustInput): ComputeAdjustResult {
  const { prev, current } = inp;
  let mulZ = 1;
  let mulR = 1;
  let addR = 0;
  let changed = false;

  if (inp.twoPt && inp.twoPt.realMm > 0) {
    const { a, b, realMm, axis } = inp.twoPt;
    const dz = Math.abs(b.z - a.z);
    const dr = Math.abs(b.r - a.r);
    const dDia = 2 * dr;
    const diag = Math.hypot(dz, dr);
    if (axis === "z") {
      if (dz <= 0.05) return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "Los 2 puntos están casi en el mismo Z (ΔZ ≈ 0)." };
      mulZ = realMm / dz;
      changed = true;
    } else if (axis === "dia") {
      if (dDia <= 0.05) return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "Los 2 puntos están casi en el mismo Ø (ΔØ ≈ 0)." };
      mulR = realMm / dDia;
      changed = true;
    } else {
      if (diag <= 0.05) return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "Los 2 puntos están demasiado juntos." };
      const k = realMm / diag;
      mulZ = k;
      mulR = k;
      changed = true;
    }
  }

  if (inp.targetLength && inp.targetLength > 0) {
    if (current.length <= 0.05) {
      return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "La pieza actual no tiene largo Z medible." };
    }
    mulZ = inp.targetLength / current.length;
    changed = true;
  }

  const tMax = inp.targetDiaMax && inp.targetDiaMax > 0 ? inp.targetDiaMax : undefined;
  const tMin = inp.targetDiaMin && inp.targetDiaMin > 0 ? inp.targetDiaMin : undefined;

  if (tMax && tMin) {
    if (tMax <= tMin) {
      return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "Ø máximo debe ser mayor que el 2.º Ø (mínimo)." };
    }
    const span = current.diaMax - current.diaMin;
    if (span <= 0.1) {
      return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "La pieza no tiene rango suficiente entre Ø mín y Ø máx." };
    }
    mulR = (tMax - tMin) / span;
    addR = (tMin - current.diaMin * mulR) / 2;
    changed = true;
  } else if (tMax) {
    if (current.diaMax <= 0.1) {
      return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "La pieza actual no tiene Ø máximo medible." };
    }
    mulR = tMax / current.diaMax;
    addR = 0;
    changed = true;
  } else if (tMin) {
    if (current.diaMin <= 0.1) {
      return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "La pieza actual no tiene Ø mínimo > 0 medible." };
    }
    mulR = tMin / current.diaMin;
    addR = 0;
    changed = true;
  }

  if (!changed) {
    return { ok: false, adj: prev, mulZ: 1, mulR: 1, addR: 0, summary: "Escribe al menos una medida real (Largo Z, Ø máx o cota de 2 puntos)." };
  }

  const anchorZ = isIdentityAdjust(prev) ? current.zMin : prev.anchorZ;
  const next: DimAdjust = {
    scaleZ: prev.scaleZ * mulZ,
    scaleR: prev.scaleR * mulR,
    shiftR: prev.shiftR * mulR + addR,
    anchorZ,
  };

  const parts: string[] = [];
  if (Math.abs(next.scaleZ - 1) > 1e-4) {
    const pct = (next.scaleZ - 1) * 100;
    parts.push("Escala Z ×" + next.scaleZ.toFixed(4) + " (" + (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%)");
  }
  if (Math.abs(next.scaleR - 1) > 1e-4) {
    const pct = (next.scaleR - 1) * 100;
    parts.push("Escala Ø ×" + next.scaleR.toFixed(4) + " (" + (pct >= 0 ? "+" : "") + pct.toFixed(1) + "%)");
  }
  if (Math.abs(next.shiftR) > 0.01) {
    parts.push("Despl. Ø " + (next.shiftR >= 0 ? "+" : "") + (2 * next.shiftR).toFixed(2) + " mm");
  }
  const summary = parts.length ? "Aplicado: " + parts.join(" · ") : "Sin cambios (ya coincide con las medidas).";

  let warning: string | undefined;
  const ratioDiff = Math.abs(next.scaleZ / Math.max(next.scaleR, 1e-6) - 1);
  if (ratioDiff > 0.01) {
    warning = "⚠ Escala Z y Ø difieren " + (ratioDiff * 100).toFixed(1) + "% (se aplican por separado).";
  }
  return { ok: true, adj: next, mulZ, mulR, addR, summary, warning };
}

export function diffDimsWarning(
  cur: DimSummary,
  targetL?: number,
  targetDMax?: number,
  targetDMin?: number,
): string | null {
  const issues: string[] = [];
  if (targetL && cur.length > 0.05) {
    const d = cur.length - targetL;
    if (Math.abs(d) > Math.max(0.5, targetL * 0.01)) {
      issues.push("Largo Z: " + cur.length.toFixed(1) + " vs plano " + targetL.toFixed(1) + " mm (" + (d >= 0 ? "+" : "") + d.toFixed(1) + ")");
    }
  }
  if (targetDMax && cur.diaMax > 0.1) {
    const d = cur.diaMax - targetDMax;
    if (Math.abs(d) > Math.max(0.5, targetDMax * 0.01)) {
      issues.push("Ø máx: " + cur.diaMax.toFixed(1) + " vs plano " + targetDMax.toFixed(1) + " mm (" + (d >= 0 ? "+" : "") + d.toFixed(1) + ")");
    }
  }
  if (targetDMin && cur.diaMin > 0.1) {
    const d = cur.diaMin - targetDMin;
    if (Math.abs(d) > Math.max(0.5, targetDMin * 0.01)) {
      issues.push("2.º Ø: " + cur.diaMin.toFixed(1) + " vs plano " + targetDMin.toFixed(1) + " mm (" + (d >= 0 ? "+" : "") + d.toFixed(1) + ")");
    }
  }
  return issues.length ? "⚠ No coincide con el plano — " + issues.join(" · ") : null;
}

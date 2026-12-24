/** Centro de arco en el plano Z–radio. R es el radio real (mm), no el diámetro. */
export function arcCenter(
  z0: number,
  x0: number,
  z1: number,
  x1: number,
  R: number,
  clockwise: boolean,
): [number, number] | null {
  const dz = z1 - z0;
  const dx = x1 - x0;
  const L = Math.hypot(dz, dx);
  if (L < 1e-12 || L > 2 * Math.abs(R) + 1e-9) return null;
  const h = Math.sqrt(Math.max(0, R * R - (L / 2) * (L / 2)));
  const mz = (z0 + z1) / 2;
  const mx = (x0 + x1) / 2;
  const uz = dz / L;
  const ux = dx / L;
  const pz = clockwise ? ux : -ux;
  const px = clockwise ? -uz : uz;
  return [mz + h * pz, mx + h * px];
}

export function sampleLinear(z0: number, x0: number, z1: number, x1: number): Array<[number, number]> {
  return [
    [z0, x0],
    [z1, x1],
  ];
}

export interface ArcSample {
  pts: Array<[number, number]>;
  note: string | null;
}

/** Arcos en modo diámetro: X de programa se convierte a radio (X/2) para la geometría. */
export function sampleArcDia(
  z0: number,
  x0d: number,
  z1: number,
  x1d: number,
  rWord: number | null,
  clockwise: boolean,
  iWord: number | null,
  kWord: number | null,
  n = 24,
): ArcSample {
  const x0 = x0d / 2;
  const x1 = x1d / 2;
  let center: [number, number] | null = null;
  let radius: number | null = null;
  let major = false;
  if (rWord != null && Math.abs(rWord) > 1e-12) {
    major = rWord < 0;
    radius = Math.abs(rWord);
    center = arcCenter(z0, x0, z1, x1, radius, clockwise);
    if (center && major) {
      const mz = (z0 + z1) / 2;
      const mx = (x0 + x1) / 2;
      center = [2 * mz - center[0], 2 * mx - center[1]];
    }
    if (!center) {
      return { pts: sampleLinear(z0, x0d, z1, x1d), note: "Arco R inválido (cuerda > 2R); se traza como recta" };
    }
  } else if (iWord != null || kWord != null) {
    const I = iWord || 0;
    const K = kWord || 0;
    center = [z0 + K, x0 + I];
    radius = Math.hypot(I, K);
    if (radius < 1e-12) {
      return { pts: sampleLinear(z0, x0d, z1, x1d), note: "Arco I/K con radio ≈ 0; se traza como recta" };
    }
  } else {
    return { pts: sampleLinear(z0, x0d, z1, x1d), note: "Arco sin R ni I/K; se traza como recta" };
  }
  const cz = center[0];
  const cx = center[1];
  const a0 = Math.atan2(x0 - cx, z0 - cz);
  const a1 = Math.atan2(x1 - cx, z1 - cz);
  let da = a1 - a0;
  if (clockwise) {
    if (da > 0) da -= 2 * Math.PI;
  } else if (da < 0) {
    da += 2 * Math.PI;
  }
  const steps = Math.max(n, Math.floor(Math.abs(da) / (Math.PI / 24)) + 1);
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    const ang = a0 + da * (i / steps);
    pts.push([cz + radius * Math.cos(ang), 2 * (cx + radius * Math.sin(ang))]);
  }
  return { pts, note: null };
}

export interface ArcGeometry {
  cz: number;
  cx: number;
  radius: number;
  a0: number;
  a1: number;
  da: number;
  clockwise: boolean;
  major: boolean;
}

export function arcGeometry(
  z0: number,
  x0d: number,
  z1: number,
  x1d: number,
  rWord: number | null,
  clockwise: boolean,
  iWord: number | null = null,
  kWord: number | null = null,
): ArcGeometry | null {
  if (z0 == null || x0d == null || z1 == null || x1d == null) return null;
  const x0 = x0d / 2;
  const x1 = x1d / 2;
  let center: [number, number] | null = null;
  let radius: number | null = null;
  let major = false;
  if (rWord != null && Math.abs(rWord) > 1e-12) {
    major = rWord < 0;
    radius = Math.abs(rWord);
    center = arcCenter(z0, x0, z1, x1, radius, !!clockwise);
    if (center && major) {
      const mz = (z0 + z1) / 2;
      const mx = (x0 + x1) / 2;
      center = [2 * mz - center[0], 2 * mx - center[1]];
    }
    if (!center) return null;
  } else if (iWord != null || kWord != null) {
    const I = iWord || 0;
    const K = kWord || 0;
    center = [z0 + K, x0 + I];
    radius = Math.hypot(I, K);
    if (radius < 1e-12) return null;
  } else {
    return null;
  }
  const cz = center[0];
  const cx = center[1];
  const a0 = Math.atan2(x0 - cx, z0 - cz);
  const a1 = Math.atan2(x1 - cx, z1 - cz);
  let da = a1 - a0;
  if (clockwise) {
    if (da > 0) da -= 2 * Math.PI;
  } else if (da < 0) {
    da += 2 * Math.PI;
  }
  return { cz, cx, radius, a0, a1, da, clockwise: !!clockwise, major };
}

/** Distancia de cuerda en mm reales (X en diámetro). */
export function chordMm(z0: number, x0d: number, z1: number, x1d: number): number {
  return Math.hypot(z1 - z0, (x1d - x0d) / 2);
}

export function minArcRadius(z0: number, x0d: number, z1: number, x1d: number): number {
  return chordMm(z0, x0d, z1, x1d) / 2;
}

export function pathLength(pts: Array<[number, number]>): number {
  let t = 0;
  for (let i = 1; i < pts.length; i++) {
    t += Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) / 2);
  }
  return t;
}

export function rapidTime(z0: number, x0: number, z1: number, x1: number, rx: number, rz: number): number {
  const dz = Math.abs(z1 - z0);
  const dx = Math.abs((x1 - x0) / 2);
  const tx = rx > 0 ? dx / rx : 0;
  const tz = rz > 0 ? dz / rz : 0;
  return 60 * Math.max(tx, tz);
}

export function feedTime(len: number, f: number | null): number {
  if (!f || f <= 0 || len <= 0) return 0;
  return 60 * (len / f);
}

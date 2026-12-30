export interface DxfPt {
  x: number;
  y: number;
}

export interface DxfEntity {
  closed?: boolean;
  layer?: string;
  kind: "line" | "arc" | "circle" | "poly";
  pts: DxfPt[];
}

export interface DxfMap {
  zAxis: "x" | "y";
  flipZ: boolean;
  flipX: boolean;
  xIsRadius: boolean;
}

export const DEFAULT_DXF_MAP: DxfMap = {
  zAxis: "x",
  flipZ: false,
  flipX: false,
  xIsRadius: false,
};

interface Pair {
  code: number;
  value: string;
}

function pairs(text: string): Pair[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isFinite(code)) continue;
    out.push({ code, value: lines[i + 1].trim() });
  }
  return out;
}

function num(v: string): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function sampleArc(cx: number, cy: number, r: number, a0: number, a1: number, ccw: boolean): DxfPt[] {
  let start = (a0 * Math.PI) / 180;
  let end = (a1 * Math.PI) / 180;
  let sweep = end - start;
  if (ccw) {
    while (sweep <= 0) sweep += Math.PI * 2;
  } else {
    while (sweep >= 0) sweep -= Math.PI * 2;
  }
  const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
  const pts: DxfPt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = start + sweep * (i / steps);
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function bulgeArc(a: DxfPt, b: DxfPt, bulge: number): DxfPt[] {
  if (Math.abs(bulge) < 1e-9) return [a, b];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return [a, b];
  const angle = 4 * Math.atan(bulge);
  const radius = chord / (2 * Math.sin(Math.abs(angle) / 2));
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  const h = Math.sqrt(Math.max(0, radius * radius - (chord / 2) * (chord / 2)));
  const sign = bulge >= 0 ? 1 : -1;
  const cx = mx + nx * h * sign * (Math.abs(angle) > Math.PI ? -1 : 1);
  const cy = my + ny * h * sign * (Math.abs(angle) > Math.PI ? -1 : 1);
  const a0 = (Math.atan2(a.y - cy, a.x - cx) * 180) / Math.PI;
  const a1 = (Math.atan2(b.y - cy, b.x - cx) * 180) / Math.PI;
  return sampleArc(cx, cy, Math.abs(radius), a0, a1, bulge >= 0);
}

export function parseDxf(text: string): DxfEntity[] {
  const rows = pairs(text);
  const entities: DxfEntity[] = [];
  let i = 0;
  const readEntity = (start: number): { entity: DxfEntity | null; next: number } => {
    const type = rows[start]?.value.toUpperCase();
    let j = start + 1;
    const fields: Record<number, string[]> = {};
    while (j < rows.length && rows[j].code !== 0) {
      (fields[rows[j].code] ||= []).push(rows[j].value);
      j++;
    }
    const first = (code: number) => num(fields[code]?.[0] || "0");
    if (type === "LINE") {
      return {
        entity: { kind: "line", pts: [{ x: first(10), y: first(20) }, { x: first(11), y: first(21) }] },
        next: j,
      };
    }
    if (type === "ARC") {
      return {
        entity: { kind: "arc", pts: sampleArc(first(10), first(20), Math.abs(first(40)), first(50), first(51), true) },
        next: j,
      };
    }
    if (type === "CIRCLE") {
      return {
        entity: { kind: "circle", closed: true, pts: sampleArc(first(10), first(20), Math.abs(first(40)), 0, 360, true) },
        next: j,
      };
    }
    if (type === "LWPOLYLINE") {
      const xs = fields[10] || [];
      const ys = fields[20] || [];
      const bulges = fields[42] || [];
      const verts: Array<DxfPt & { bulge: number }> = xs.map((x, idx) => ({
        x: num(x),
        y: num(ys[idx] || "0"),
        bulge: num(bulges[idx] || "0"),
      }));
      const closed = (first(70) & 1) === 1;
      const pts: DxfPt[] = [];
      const count = closed ? verts.length : Math.max(0, verts.length - 1);
      for (let k = 0; k < count; k++) {
        const a = verts[k];
        const b = verts[(k + 1) % verts.length];
        const seg = bulgeArc(a, b, a.bulge);
        if (pts.length) seg.shift();
        pts.push(...seg);
      }
      return { entity: pts.length ? { kind: "poly", pts, closed, layer: fields[8]?.[0] } : null, next: j };
    }
    if (type === "POLYLINE") {
      const verts: DxfPt[] = [];
      let k = j;
      while (k < rows.length) {
        if (rows[k].code === 0 && rows[k].value.toUpperCase() === "SEQEND") {
          k++;
          break;
        }
        if (rows[k].code === 0 && rows[k].value.toUpperCase() === "VERTEX") {
          let x = 0;
          let y = 0;
          k++;
          while (k < rows.length && rows[k].code !== 0) {
            if (rows[k].code === 10) x = num(rows[k].value);
            if (rows[k].code === 20) y = num(rows[k].value);
            k++;
          }
          verts.push({ x, y });
          continue;
        }
        k++;
      }
      return { entity: verts.length ? { kind: "poly", pts: verts, closed: (first(70) & 1) === 1, layer: fields[8]?.[0] } : null, next: k };
    }
    return { entity: null, next: j };
  };

  while (i < rows.length) {
    if (rows[i].code === 0 && rows[i].value.toUpperCase() === "SECTION") {
      i++;
      continue;
    }
    if (rows[i].code === 0) {
      const got = readEntity(i);
      if (got.entity) entities.push(got.entity);
      i = Math.max(i + 1, got.next);
      continue;
    }
    i++;
  }
  return entities;
}

export function dxfToMachine(pt: DxfPt, map: DxfMap): { z: number; x: number } {
  const zRaw = map.zAxis === "x" ? pt.x : pt.y;
  const xRaw = map.zAxis === "x" ? pt.y : pt.x;
  const z = map.flipZ ? -zRaw : zRaw;
  const across = map.flipX ? -xRaw : xRaw;
  return { z, x: map.xIsRadius ? across * 2 : across };
}

export function dxfBounds(entities: DxfEntity[], map: DxfMap): { zMin: number; zMax: number; xMin: number; xMax: number } | null {
  let zMin = Infinity;
  let zMax = -Infinity;
  let xMin = Infinity;
  let xMax = -Infinity;
  for (const ent of entities) {
    for (const pt of ent.pts) {
      const m = dxfToMachine(pt, map);
      zMin = Math.min(zMin, m.z);
      zMax = Math.max(zMax, m.z);
      xMin = Math.min(xMin, m.x);
      xMax = Math.max(xMax, m.x);
    }
  }
  if (!isFinite(zMin)) return null;
  return { zMin, zMax, xMin, xMax };
}

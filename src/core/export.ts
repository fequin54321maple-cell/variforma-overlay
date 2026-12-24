// Exportación DXF 1:1 (mm) para Variforma Studio v2.
import type { P2 } from "./geom";

export interface DxfLayerPoly { layer: string; pts: P2[]; closed?: boolean }

/**
 * DXF R12 ASCII. Coordenadas: X_dxf = Z máquina (mm), Y_dxf = ØX = 2·r (mm),
 * igual que el mapeo por defecto de Variforma Studio v2 (X del DXF = diámetro).
 */
export function buildDxf(polys: DxfLayerPoly[], opts: { diameter?: boolean } = {}): string {
  const dia = opts.diameter !== false;
  const L: string[] = [];
  const push = (...v: (string | number)[]) => { for (const x of v) L.push(typeof x === "number" ? String(x) : x); };
  const layers = [...new Set(polys.map((p) => p.layer))];
  push(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 9, "$MEASUREMENT", 70, 1, 0, "ENDSEC");
  push(0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER", 70, layers.length);
  const colors = [7, 5, 1, 3, 2, 6, 4, 8];
  layers.forEach((l, i) => push(0, "LAYER", 2, l, 70, 0, 62, colors[i % colors.length], 6, "CONTINUOUS"));
  push(0, "ENDTAB", 0, "ENDSEC");
  push(0, "SECTION", 2, "ENTITIES");
  const f = (v: number) => (Math.round(v * 10000) / 10000).toFixed(4);
  for (const p of polys) {
    if (p.pts.length < 2) continue;
    push(0, "POLYLINE", 8, p.layer, 66, 1, 70, p.closed ? 1 : 0);
    for (const q of p.pts) push(0, "VERTEX", 8, p.layer, 10, f(q.z), 20, f(dia ? 2 * q.r : q.r), 30, "0.0");
    push(0, "SEQEND", 8, p.layer);
  }
  push(0, "ENDSEC", 0, "EOF");
  return L.join("\r\n") + "\r\n";
}

export function downloadBlob(data: Blob | string, filename: string, mime = "application/octet-stream") {
  const blob = typeof data === "string" ? new Blob([data], { type: mime }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

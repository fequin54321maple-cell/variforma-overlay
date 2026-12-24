// Lectura de hoja de control dimensional de Spinning (.xls / .xlsx) 100% en el navegador.
import * as XLSX from "xlsx";

export interface SpinSpec {
  /** ① diámetro exterior mínimo (mm) */
  od: number | null;
  /** ②–⑩ espesores mínimos (mm), índice 0 = ② */
  thick: (number | null)[];
  /** ⑪ profundidad de cara (mm, referencia) */
  faceDepth: number | null;
  sheet: string;
  found: number;
}

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪";

function toNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = /-?\d+(?:\.\d+)?/.exec(v.replace(",", "."));
    if (m) return parseFloat(m[0]);
  }
  return null;
}

/** Busca en todas las hojas las filas 1..11 (No., área, estándar). */
export function parseSpinWorkbook(data: ArrayBuffer | Uint8Array): SpinSpec {
  const wb = XLSX.read(data, { type: "array" });
  let best: SpinSpec | null = null;
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: "" });
    const spec: SpinSpec = { od: null, thick: Array(9).fill(null), faceDepth: null, sheet: name, found: 0 };
    for (const row of rows) {
      if (!row || !row.length) continue;
      // localizar número de renglón (1..11) y texto del área
      let no: number | null = null; let noIdx = -1;
      for (let i = 0; i < Math.min(row.length, 4); i++) {
        const c = row[i];
        if (typeof c === "number" && c >= 1 && c <= 11 && Number.isInteger(c)) { no = c; noIdx = i; break; }
        if (typeof c === "string") {
          const t = c.trim();
          const ci = t ? CIRCLED.indexOf(t) : -1;
          if (ci >= 0) { no = ci + 1; noIdx = i; break; }
          if (/^\d{1,2}$/.test(t) && +t >= 1 && +t <= 11) { no = +t; noIdx = i; break; }
        }
      }
      if (no == null) continue;
      const text = row.slice(noIdx + 1).filter((c) => typeof c === "string").join(" ").toLowerCase();
      // estándar: primer número después del texto del área (saltando "φ")
      let std: number | null = null;
      let seenText = false;
      for (let i = noIdx + 1; i < row.length; i++) {
        const c = row[i];
        if (typeof c === "string" && /[a-záéíóú]/i.test(c) && !seenText) { seenText = true; continue; }
        if (seenText || typeof c === "number") {
          const v = toNum(c);
          if (v != null && !(typeof c === "string" && /^[φΦ]/.test(c.trim()) && v > 0 && false)) { std = v; break; }
        }
      }
      if (std == null) continue;
      if (no === 1 && /outer|diameter|diametro|diámetro|\bod\b/.test(text)) { if (spec.od == null) { spec.od = std; spec.found++; } }
      else if (no >= 2 && no <= 10 && /thick|espesor/.test(text)) { if (spec.thick[no - 2] == null) { spec.thick[no - 2] = std; spec.found++; } }
      else if (no === 11 && /face|depth|profundidad/.test(text)) { if (spec.faceDepth == null) { spec.faceDepth = std; spec.found++; } }
      else if (no >= 2 && no <= 10 && spec.thick[no - 2] == null && std < 60) { spec.thick[no - 2] = std; spec.found++; }
    }
    if (!best || spec.found > best.found) best = spec;
  }
  return best || { od: null, thick: Array(9).fill(null), faceDepth: null, sheet: "", found: 0 };
}

/** Etiquetas de códigos M de Julio. M03 es husillo ON. */
export const M_LABELS: Record<number, string> = {
  2: "gira mandril (no es fin)",
  3: "husillo ON",
  5: "fin de programa",
  9: "spray/diecoat ON",
  10: "spray OFF",
  15: "botador",
  16: "botador a casa",
  17: "cierra contrapunto",
  18: "abre contrapunto",
  30: "fin de programa",
  34: "quemador ON",
  35: "quemador OFF",
  36: "contador de rines",
  70: "señal robot/PCD",
  71: "señal robot/PCD",
  72: "señal robot/PCD",
  73: "mandril gira / ir a lugar seguro (?)",
  74: "señal robot/PCD",
  75: "señal robot/PCD",
  78: "señal robot/PCD",
  98: "llamar subprograma",
  99: "cierre de programa",
  23: "mandril gira / ir a lugar seguro (?)",
  24: "mandril gira / ir a lugar seguro (?)",
};

export function mCodeLabel(m: number): string {
  if (Object.prototype.hasOwnProperty.call(M_LABELS, m)) return M_LABELS[m];
  if (m >= 100 && m <= 199) return "espera entre cabezas";
  return "";
}

export function formatMEvent(m: number): string {
  const lb = mCodeLabel(m);
  const code = "M" + String(m).padStart(2, "0");
  return lb ? `${code} ${lb}` : code;
}

export const MACRO_NOTES: Record<number, string> = {
  535: "número de pasadas (los programas se escriben de 6 y luego se editan a 5 o 4)",
};

export function g04Seconds(body: string): number {
  const w = (L: string) => {
    const r = body.match(new RegExp("\\b" + L + "\\s*([-+]?\\d*\\.?\\d+)", "i"));
    return r ? parseFloat(r[1]) : null;
  };
  const x = w("X");
  const p = w("P");
  const u = w("U");
  return x != null ? x : p != null ? p / 1000 : u != null ? u : 0;
}

export interface LineHint {
  kind: "m" | "dwell" | "macro";
  code: string;
  text: string;
}

export function lineCodeHints(line: string): LineHint[] {
  const body = stripForHints(line);
  const out: LineHint[] = [];
  const hm = body.match(/#(\d+)\s*=\s*([+\-]?(?:\d+\.?\d*|\.\d+))/);
  if (hm && MACRO_NOTES[parseInt(hm[1], 10)]) {
    out.push({ kind: "macro", code: "#" + hm[1], text: "#" + hm[1] + " = " + MACRO_NOTES[parseInt(hm[1], 10)] });
  }
  if (/\bG\s*0*4(?![\d.])/i.test(body)) {
    const d = g04Seconds(body.replace(/^[\s\S]*?\bG\s*0*4(?![\d.])/i, ""));
    out.push({ kind: "dwell", code: "G04", text: "pausa " + +d.toFixed(3) + " s" });
  }
  const re = /\bM\s*(\d+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const c = parseInt(m[1], 10);
    const lb = mCodeLabel(c);
    if (c === 98) {
      const pm = body.match(/\bP\s*(\d+)/i);
      if (pm) {
        out.push({ kind: "m", code: "M98", text: "M98 P" + pm[1] + " llamar subprograma" });
        continue;
      }
    }
    out.push({
      kind: "m",
      code: "M" + String(c).padStart(2, "0"),
      text: lb ? "M" + String(c).padStart(2, "0") + " " + lb : "M" + c,
    });
  }
  return out;
}

function stripForHints(line: string): string {
  return String(line || "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/;.*$/, "")
    .replace(/^\s*\//, "")
    .replace(/^\s*N\d+/i, "");
}

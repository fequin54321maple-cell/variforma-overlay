import { stripComments } from "./comments";

export const KNOWN = new Set("NGXYZUWRIKFTMSOPLQ".split(""));
export const ADDRESS_RE = /([A-Z])\s*([+\-]?(?:\d+\.?\d*|\.\d+))/gi;
export const O_WORD = /^\s*\/?\s*O(\d+)/i;
export const N_WORD = /^\s*\/?\s*N(\d+)/i;
export const HASH_ASSIGN = /#(\d+)\s*=\s*([+\-]?(?:\d+\.?\d*|\.\d+))/;

export type WordMap = Record<string, number[]>;

export function parseWords(body: string): WordMap {
  const out: WordMap = {};
  ADDRESS_RE.lastIndex = 0;
  const s = body || "";
  let m: RegExpExecArray | null;
  while ((m = ADDRESS_RE.exec(s))) {
    const letter = m[1].toUpperCase();
    if (!KNOWN.has(letter)) continue;
    const val = parseFloat(m[2]);
    if (Number.isNaN(val)) continue;
    (out[letter] || (out[letter] = [])).push(val);
  }
  return out;
}

export function lastWord(words: WordMap, letter: string): number | null {
  const v = words[letter];
  return v && v.length ? v[v.length - 1] : null;
}

export function intWords(words: WordMap, letter: string): number[] {
  return (words[letter] || []).map((v) => Math.trunc(v));
}

export function isBlockDelete(raw: string): boolean {
  return /^\s*\//.test(raw || "");
}

export function extractN(raw: string, body: string): string | null {
  const m = (raw || "").match(N_WORD) || (body || "").match(N_WORD);
  if (!m) return null;
  const n = m[1];
  return n.length <= 4 ? "N" + String(parseInt(n, 10)).padStart(4, "0") : "N" + n;
}

export function looksLikeName(body: string): boolean {
  const s = (body || "").trim();
  if (!s || s === "%") return true;
  const words = parseWords(s);
  const useful = Object.keys(words).filter((k) => "GXYZUWRIKFTMSPLQ".includes(k));
  if (useful.length) return false;
  if (words.O || words.N) return false;
  if (HASH_ASSIGN.test(s)) return false;
  return true;
}

export interface ProgramLine {
  line: number;
  raw: string;
  body: string;
  blockDelete: boolean;
  oNumber: number | null;
}

export interface NcProgram {
  oNumber: number | null;
  name: string | null;
  startLine: number;
  lines: ProgramLine[];
}

export function splitPrograms(text: string): NcProgram[] {
  const programs: NcProgram[] = [];
  let current: NcProgram | null = null;
  let pendingName = false;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const body = stripComments(raw);
    const lineno = i + 1;
    const om = body.match(O_WORD) || raw.match(O_WORD);
    if (om) {
      current = { oNumber: parseInt(om[1], 10), name: null, startLine: lineno, lines: [] };
      programs.push(current);
      pendingName = true;
      current.lines.push({ line: lineno, raw, body, blockDelete: isBlockDelete(raw), oNumber: current.oNumber });
      const rest = body.slice(om[0].length).trim();
      if (rest && looksLikeName(rest)) {
        current.name = rest.split(/\s+/)[0];
        pendingName = false;
      }
      continue;
    }
    if (!current) {
      if (!body || body.trim() === "" || body.trim() === "%") continue;
      current = { oNumber: null, name: null, startLine: lineno, lines: [] };
      programs.push(current);
      pendingName = true;
    }
    if (pendingName && body && looksLikeName(body) && body.trim() !== "%") {
      current.name = body.trim().split(/\s+/)[0];
      pendingName = false;
      current.lines.push({ line: lineno, raw, body, blockDelete: isBlockDelete(raw), oNumber: current.oNumber });
      continue;
    }
    if (pendingName && body && body.trim() !== "%") pendingName = false;
    current.lines.push({ line: lineno, raw, body, blockDelete: isBlockDelete(raw), oNumber: current.oNumber });
  }
  return programs;
}

export function prettyTool(tnum: number): string {
  if (tnum === 1 || tnum === 101) return "T0101";
  if (tnum === 5 || tnum === 205) return "T0205";
  if (tnum === 6) return "T0006";
  return "T" + String(tnum).padStart(4, "0");
}

export function toolRole(name: string | null): "forming" | "flanging" | "other" {
  if (!name) return "other";
  const key = name.toUpperCase().replace(/\s+/g, "");
  if (key === "T0101" || key === "T01" || key === "T1" || key === "T0006") return "forming";
  if (key === "T0205" || key === "T05" || key === "T5") return "flanging";
  const digits = key.replace(/\D/g, "");
  if (digits) {
    const n = parseInt(digits, 10);
    if (n === 1 || n === 101 || n === 6) return "forming";
    if (n === 5 || n === 205) return "flanging";
  }
  return "other";
}

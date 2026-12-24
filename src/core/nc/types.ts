export type LintLevel = "error" | "warning" | "info";

export interface LintIssue {
  level: LintLevel;
  code: string;
  message: string;
  line: number | null;
}

export interface Point {
  z: number;
  x: number;
}

export interface SimBlock {
  id: number;
  line: number;
  oNumber: number | null;
  n: string | null;
  text: string;
  raw: string;
  blockDelete: boolean;
  kind: string;
  g: number | null;
  r: number | null;
  comment: string | null;
  startX: number | null;
  startZ: number | null;
  endX: number | null;
  endZ: number | null;
  points: Array<[number, number]>;
  dt: number;
  t0: number;
  t1: number;
  events: string[];
  skipped: boolean;
  unknown: boolean;
  f: number | null;
  s: number | null;
  tool: string | null;
  g50X: number | null;
  g50Z: number | null;
  burner: boolean;
  diecoat: boolean;
  spindle: boolean;
}

export interface SimCycle {
  feedS: number;
  rapidS: number;
  zrnS: number;
  dwellS: number;
  totalS: number;
}

export interface SimResult {
  filename: string;
  text: string;
  blocks: SimBlock[];
  cycle: SimCycle;
  notes: string[];
  programs: Array<{ o: number | null; name: string | null; startLine: number; nLines: number }>;
  skipBlockDelete: boolean;
}

export interface SimulateOptions {
  filename?: string;
  skipBlockDelete?: boolean;
  rapidX?: number;
  rapidZ?: number;
  zrnX?: number;
  zrnZ?: number;
  externalSubs?: number[];
  subTimes?: Record<number, number>;
}

export type HeadIndex = 0 | 1;

export interface VisualAlign {
  preset: "real" | "compact" | "overlay";
  sepX: number;
  dz: number;
}

export const DEFAULT_ALIGN: VisualAlign = { preset: "real", sepX: 0, dz: 0 };

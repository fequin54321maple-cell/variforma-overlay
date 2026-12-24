// Simulación del programa NC Variforma: pasadas, herramientas, offsets F2 y círculos de rodillo.
import { simulate } from "./nc/simulate";
import { type P2, densify } from "./geom";

export interface ToolSetup { nose: number; f2x: number; f2z: number } // f2x en diámetro (mm), f2z axial (mm)
export type ToolTable = Record<string, ToolSetup>;

export interface NcMove {
  n: string | null;
  g: number;
  tool: string;
  pts: P2[]; // centro de nariz (z, r) SIN offsets
  rapid: boolean;
  pass: number;
}

export interface NcPass { id: number; tool: string; moves: NcMove[]; centers: P2[] }

export interface NcProgramSim {
  moves: NcMove[];
  tools: string[];
  programs: { o: number | null; nLines: number }[];
  notes: string[];
  cuttingCount: number;
}

export function defaultTool(tool: string): ToolSetup {
  const d = tool.replace(/\D/g, "");
  const n = parseInt(d || "0", 10);
  if (n === 205 || n === 5 || n === 2) return { nose: 5, f2x: 0, f2z: 0 };
  return { nose: 12, f2x: 0, f2z: 0 };
}

export function simulateNc(text: string): NcProgramSim {
  const sim = simulate(text, { skipBlockDelete: false });
  const moves: NcMove[] = [];
  const tools: string[] = [];
  let tool = "T0101";
  let pass = 0;
  let inCut = false;
  const collect = (blocks: typeof sim.blocks) => {
    for (const b of blocks) {
      if (b.tool) tool = b.tool;
      if (b.kind !== "move" || !b.points || b.points.length < 2) continue;
      const g = b.g ?? 0;
      const rapid = g === 0;
      if (!rapid && !inCut) { pass++; inCut = true; }
      if (rapid) inCut = false;
      const t = b.tool || tool;
      if (!tools.includes(t)) tools.push(t);
      moves.push({ n: b.n, g, tool: t, rapid, pass: rapid ? 0 : pass, pts: b.points.map(([z, x]) => ({ z, r: x / 2 })) });
    }
  };
  collect(sim.blocks);
  let cuttingCount = moves.filter((m) => !m.rapid).length;
  const notes = sim.notes.slice();
  if (!cuttingCount && sim.programs.length > 1) {
    // ningún subprograma llamado: simular cada programa por separado
    moves.length = 0; tools.length = 0; pass = 0;
    for (const p of sim.programs) {
      if (p.o == null) continue;
      const sub = simulate("O" + p.o + "\nM98 P" + p.o + "\n" + text, { skipBlockDelete: true });
      inCut = false;
      collect(sub.blocks.filter((b) => b.oNumber === p.o));
    }
    cuttingCount = moves.filter((m) => !m.rapid).length;
  }
  return { moves, tools, programs: sim.programs.map((p) => ({ o: p.o, nLines: p.nLines })), notes, cuttingCount };
}

export function buildPasses(sim: NcProgramSim, table: ToolTable, step = 0.1): NcPass[] {
  const map = new Map<number, NcPass>();
  for (const m of sim.moves) {
    if (m.rapid) continue;
    const ts = table[m.tool] || defaultTool(m.tool);
    const pts = m.pts.map((p) => ({ z: p.z + ts.f2z, r: p.r + ts.f2x / 2 }));
    let ps = map.get(m.pass);
    if (!ps) { ps = { id: m.pass, tool: m.tool, moves: [], centers: [] }; map.set(m.pass, ps); }
    ps.moves.push({ ...m, pts });
    for (const p of pts) { const last = ps.centers[ps.centers.length - 1]; if (!last || Math.hypot(last.z - p.z, last.r - p.r) > 1e-9) ps.centers.push(p); }
  }
  const out = [...map.values()];
  for (const p of out) p.centers = densify(p.centers, step);
  return out;
}

export interface Disk { z: number; r: number; R: number; pass: number; tool: string }

export function rollerDisks(passes: NcPass[], table: ToolTable, include: (p: NcPass) => boolean = () => true): Disk[] {
  const out: Disk[] = [];
  for (const p of passes) {
    if (!include(p)) continue;
    const R = (table[p.tool] || defaultTool(p.tool)).nose;
    for (const c of p.centers) out.push({ z: c.z, r: c.r, R, pass: p.id, tool: p.tool });
  }
  return out;
}

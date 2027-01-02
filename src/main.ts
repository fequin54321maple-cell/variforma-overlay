import "./style.css";
import type { P2 } from "./core/geom";
import { extractStepProfile, type StepProfile } from "./core/step";
import { simulateNc, buildPasses, rollerDisks, defaultTool, type NcProgramSim, type NcPass, type ToolTable } from "./core/ncsim";
import { DiskField, autoAlignZ, innerSamples, formedThickness, type FormedPoint, type InnerSample } from "./core/contact";
import { parseSpinWorkbook, type SpinSpec } from "./core/xls";
import { buildStationRows, flangeODs, type StationRow } from "./core/stations";
import { buildDxf, type DxfLayerPoly } from "./core/export";
import { saveFile } from "./core/saveFile";
import { demoProfile, demoNc, demoSpec } from "./core/demo";
import { parseDxf } from "./core/dxf";
import { dxfRawInfo, isBelowAxis, profileFromDxf, type DxfRaw } from "./core/dxfProfile";
import { IDENTITY_ADJUST, isIdentityAdjust, measureZR, applyDimAdjust, computeDimAdjust, diffDimsWarning, parseMm, type DimAdjust } from "./core/realDims";
import { renderImgMode, setStpGetter, imgModeResize, imgModeDebug } from "./imgMode";

const LS_KEY = "variforma-overlay-v1";
const PASS_COLORS = ["#60a5fa", "#f59e0b", "#a78bfa", "#34d399", "#f472b6", "#facc15", "#22d3ee", "#fb7185"];

interface Prefs {
  tools: ToolTable;
  light: boolean;
  showCenters: boolean;
  showRollers: boolean;
  showStations: boolean;
  dia: boolean;
  photoOpacity: number;
}
function loadPrefs(): Prefs {
  const def: Prefs = { tools: {}, light: false, showCenters: true, showRollers: false, showStations: true, dia: true, photoOpacity: 0.45 };
  try { const s = localStorage.getItem(LS_KEY); if (s) return { ...def, ...JSON.parse(s) }; } catch { /* ignore */ }
  return def;
}
const prefs = loadPrefs();
function savePrefs() { try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } }

interface PhotoState { img: HTMLImageElement; opacity: number; scale: number; dx: number; dy: number; rot: number; mirror: boolean }

const S = {
  profile: null as StepProfile | null,
  profileName: "",
  sim: null as NcProgramSim | null,
  ncName: "",
  spec: { od: null, thick: Array(9).fill(null), faceDepth: null, sheet: "", found: 0 } as SpinSpec,
  specName: "",
  passOn: {} as Record<number, boolean>,
  dzAuto: 0,
  dzFine: 0,
  flip: false,
  alignInfo: "",
  // DXF cargado como perfil (además de STP)
  dxfText: null as string | null,
  dxfRaw: null as DxfRaw | null,
  profileKind: "stp" as "stp" | "dxf" | "demo",
  baseProfile: null as StepProfile | null,
  yMode: "diameter" as "diameter" | "radius",
  dr: 0,
  dimAdj: { ...IDENTITY_ADJUST } as DimAdjust,
  dimTargetL: "",
  dimTargetDMax: "",
  dimTargetDMin: "",
  dimTwoPts: [] as P2[],
  dimTwoMm: "",
  dimTwoAxis: "z" as "z" | "dia" | "both",
  dimStatus: "",
  role: "rin" as "rin" | "casting" | "mandril",
  roleManual: false,
  acStatus: "",
  photo: null as PhotoState | null,
  messages: [] as { kind: "err" | "info"; text: string }[],
  // resultados
  passes: [] as NcPass[],
  field: null as DiskField | null,
  samples: [] as InnerSample[],
  ft: [] as FormedPoint[],
  rows: [] as StationRow[],
  formedOD: null as number | null,
  cursor: null as { z: number; r: number } | null,
};

const dzTotal = () => S.dzAuto + S.dzFine;
const mapZ = (z: number) => (S.flip ? -z : z) + dzTotal();
const mapR = (r: number) => r; // dr ya va incluido en S.profile (copia desplazada de S.baseProfile)
const toolOf = (t: string) => prefs.tools[t] || defaultTool(t);

// ---------------- cálculo ----------------
function toolTable(): ToolTable {
  const t: ToolTable = {};
  for (const k of S.sim?.tools || []) t[k] = toolOf(k);
  return t;
}

function recomputePasses() {
  if (!S.sim) { S.passes = []; return; }
  S.passes = buildPasses(S.sim, toolTable(), 0.5);
  for (const p of S.passes) if (!(p.id in S.passOn)) S.passOn[p.id] = true;
}

function activeField(): DiskField | null {
  if (!S.passes.length) return null;
  const disks = rollerDisks(S.passes, toolTable(), (p) => S.passOn[p.id] !== false);
  return disks.length ? new DiskField(disks) : null;
}

// ---------------- Acomodo rápido (perfil ↔ trayectoria NC) ----------------
const r2 = (v: number) => Math.round(v * 100) / 100;
const sg = (v: number) => (v >= 0 ? "+" : "") + v.toFixed(2);

/** Reconstruye S.profile desde la base aplicando dr (desplazamiento radial). */
function rebuildProfile() {
  if (!S.baseProfile) return;
  const b = S.baseProfile;
  const tr = (arr: P2[]) => {
    const sc = applyDimAdjust(arr, S.dimAdj);
    return S.dr === 0 ? sc : sc.map((p) => ({ z: p.z, r: Math.max(0, p.r + S.dr) }));
  };
  if (S.dr === 0 && isIdentityAdjust(S.dimAdj)) { S.profile = b; return; }
  const loop = tr(b.loop), inner = tr(b.inner), outer = tr(b.outer);
  const d = measureZR(loop);
  S.profile = { ...b, loop, inner, outer, stats: { ...b.stats, zMin: d.zMin, zMax: d.zMax, odMax: d.diaMax } };
}

function setProfileBase(p: StepProfile, kind: "stp" | "dxf" | "demo") {
  S.baseProfile = p; S.profileKind = kind; S.dr = 0;
  S.dimAdj = { ...IDENTITY_ADJUST }; S.dimTwoPts = []; S.dimTwoMm = ""; S.dimStatus = "";
  rebuildProfile();
}

/** Ø máximo de los centros de nariz del NC (referencia para detectar radio/diámetro). */
function ncDiaMax(): number {
  let d = 0;
  for (const p of S.passes) for (const c of p.centers) d = Math.max(d, 2 * Math.abs(c.r));
  return d;
}

interface OvDiag { issues: string[]; below: boolean; radius: boolean | null; flipWant: boolean | null }
function diagnoseOverlay(): OvDiag {
  const out: OvDiag = { issues: [], below: false, radius: null, flipWant: null };
  if (!S.profile) return out;
  if (S.profileKind === "dxf" && S.dxfRaw) {
    out.below = isBelowAxis(S.dxfRaw);
    const ref = ncDiaMax();
    const maxAbs = out.below ? Math.abs(S.dxfRaw.yMin) : Math.max(0, S.dxfRaw.yMax);
    if (ref > 50 && maxAbs > 5) {
      const errDia = Math.abs(maxAbs - ref) / ref, errRad = Math.abs(2 * maxAbs - ref) / ref;
      out.radius = errRad < errDia * 0.65;
    }
    // Debajo del eje: el DXF se sube solo con |Y|, no requiere corrección.
    if (out.radius !== null && out.radius !== (S.yMode === "radius")) out.issues.push(out.radius ? "Y en radio (se ve a media altura)" : "Y en diámetro");
  }
  const field = activeField();
  if (S.sim && S.role === "mandril") {
    const f = fitMandrelOverlay();
    if (f.ok) {
      out.flipWant = f.flip;
      if (f.flip !== S.flip) out.issues.push("volteado en Z");
      else if (Math.abs(f.dz - dzTotal()) > 3) out.issues.push("lejos de la trayectoria en Z (" + sg(f.dz - dzTotal()) + " mm)");
    }
  } else if (S.sim && S.role === "casting") {
    const f = fitCastingOverlay();
    if (f.ok) {
      out.flipWant = f.flip;
      if (f.flip !== S.flip) out.issues.push("volteado en Z");
      else if (Math.abs(f.dz - dzTotal()) > 3) out.issues.push("lejos de la trayectoria en Z (" + sg(f.dz - dzTotal()) + " mm)");
    }
  } else if (field && S.sim) {
    const al = autoAlignZ(S.profile.outer, field, { both: true });
    if (Number.isFinite(al.dz)) {
      out.flipWant = al.flip;
      if (al.flip !== S.flip) out.issues.push("volteado en Z");
      else if (Math.abs(al.dz - dzTotal()) > 3) out.issues.push("lejos de la trayectoria en Z (" + sg(al.dz - dzTotal()) + " mm)");
    }
  }
  return out;
}

/** Envolvente de contacto del rodillo: por mm de Z, el radio más bajo del borde del disco (centro − nariz). */
function contactBins(): Map<number, number> {
  const bins = new Map<number, number>();
  for (const p of S.passes) {
    if (S.passOn[p.id] === false) continue;
    const R = toolOf(p.tool).nose;
    for (const m of p.moves) {
      if (m.pts.length < 2) continue;
      // Omitir entradas/salidas verticales puras sin avance en Z
      if (Math.abs(m.pts[m.pts.length - 1].z - m.pts[0].z) < 0.5) continue;
      for (let i = 0; i < m.pts.length - 1; i++) {
        const a = m.pts[i], b = m.pts[i + 1];
        const steps = Math.max(1, Math.ceil(Math.abs(b.z - a.z)));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps, z = a.z + (b.z - a.z) * t, r = a.r + (b.r - a.r) * t - R;
          const kk = Math.round(z), prev = bins.get(kk);
          if (prev === undefined || r < prev) bins.set(kk, r);
        }
      }
    }
  }
  return bins;
}

interface LoopEnv { lo: Map<number, number>; hi: Map<number, number>; zMin: number; zMax: number; rMax: number }

/** Envolventes inferior/superior en radio por mm de Z recorriendo las aristas reales del contorno (sin ordenar vértices). */
function loopEnvelope(pts: P2[], closed = true): LoopEnv {
  const lo = new Map<number, number>(), hi = new Map<number, number>();
  let zMin = Infinity, zMax = -Infinity, rMax = -Infinity;
  const n = pts.length, lim = closed ? n : n - 1;
  const put = (k: number, r: number) => {
    const c0 = lo.get(k); if (c0 === undefined || r < c0) lo.set(k, r);
    const c1 = hi.get(k); if (c1 === undefined || r > c1) hi.set(k, r);
  };
  for (let i = 0; i < lim; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    zMin = Math.min(zMin, a.z, b.z); zMax = Math.max(zMax, a.z, b.z);
    rMax = Math.max(rMax, a.r, b.r);
    const k0 = Math.ceil(Math.min(a.z, b.z)), k1 = Math.floor(Math.max(a.z, b.z));
    if (k0 > k1) { put(Math.round((a.z + b.z) / 2), (a.r + b.r) / 2); continue; }
    for (let k = k0; k <= k1; k++) {
      const t = Math.abs(b.z - a.z) < 1e-9 ? 0.5 : (k - a.z) / (b.z - a.z);
      put(k, a.r + t * (b.r - a.r));
    }
  }
  return { lo, hi, zMin, zMax, rMax };
}

/** Tramo contiguo más largo del barril (donde la pared interior está alta, fuera del disco/maza). */
function findBarrel(env: LoopEnv): [number, number, number][] {
  const ks = [...env.lo.keys()].sort((a, b) => a - b);
  const pick = (frac: number) => {
    const runs: [number, number, number][][] = [];
    let cur: [number, number, number][] = [];
    for (const k of ks) {
      const rlo = env.lo.get(k)!;
      if (rlo > env.rMax * frac) cur.push([k, rlo, env.hi.get(k)!]);
      else if (cur.length) { runs.push(cur); cur = []; }
    }
    if (cur.length) runs.push(cur);
    runs.sort((a, b) => b.length - a.length);
    return runs[0] || [];
  };
  const b = pick(0.55);
  return b.length >= 8 ? b : pick(0.35);
}

/** Distingue automáticamente si un DXF sin palabra clave en el nombre parece casting/preforma o rin terminado. */
function guessDxfRole(prof: StepProfile, bins: Map<number, number> | null): "rin" | "casting" {
  const env = loopEnvelope(prof.loop, true);
  const barrel = findBarrel(env);
  if (barrel.length < 6) return "rin";
  const thicks = barrel.map(([, lo, hi]) => hi - lo).sort((a, b) => a - b);
  const medT = thicks[Math.floor(thicks.length / 2)];
  if (medT >= 15) return "casting";
  if (bins && bins.size >= 20 && barrel.length < bins.size * 0.65 && medT >= 12) return "casting";
  return "rin";
}

/** Acomoda un perfil de MANDRIL bajo la trayectoria: pared uniforme y sin penetrar. */
function fitMandrelOverlay(): { ok: boolean; dz: number; flip: boolean; meanW: number; minW: number } {
  const bins = contactBins();
  const keys = [...bins.keys()].sort((a, b) => a - b);
  if (!S.profile || keys.length < 10) return { ok: false, dz: 0, flip: false, meanW: 0, minW: 0 };
  const prof = S.profile.loop;
  let best: { dz: number; flip: boolean; score: number; meanW: number; minW: number } | null = null;
  for (const flip of [false, true]) {
    const pts = prof.map((p) => ({ z: flip ? -p.z : p.z, r: p.r }));
    const env = loopEnvelope(pts, true);
    if (!Number.isFinite(env.zMin)) continue;
    const ev = (dz: number) => {
      const w: number[] = [];
      for (const k of keys) {
        const rm = env.hi.get(Math.round(k - dz));
        if (rm === undefined || rm < env.rMax * 0.35) continue;
        w.push(bins.get(k)! - rm);
      }
      if (w.length < Math.max(15, keys.length * 0.42)) return null;
      const mean = w.reduce((a, b) => a + b, 0) / w.length;
      const std = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / w.length);
      const minW = Math.min(...w);
      const pen = (minW < 1 ? (1 - minW) * 25 : 0) + (mean < 2 ? (2 - mean) * 5 : 0) + (mean > 14 ? (mean - 14) * 2 : 0);
      return { score: std + pen, meanW: mean, minW };
    };
    let lDz = 0, lScore = Infinity;
    for (let dz = Math.floor(keys[0] - env.zMax) - 2; dz <= Math.ceil(keys[keys.length - 1] - env.zMin) + 2; dz += 2) { const r = ev(dz); if (r && r.score < lScore) { lScore = r.score; lDz = dz; } }
    if (!Number.isFinite(lScore)) continue;
    for (let dz = lDz - 3; dz <= lDz + 3 + 1e-9; dz += 0.25) { const r = ev(dz); if (r && (!best || r.score < best.score - 1e-9)) best = { dz: r2(dz), flip, ...r }; }
  }
  return best ? { ok: true, dz: best.dz, flip: best.flip, meanW: best.meanW, minW: best.minW } : { ok: false, dz: 0, flip: false, meanW: 0, minW: 0 };
}

/**
 * Acomoda un CASTING / PREFORMA de flow forming frente a la trayectoria NC:
 * el casting es más corto y grueso que el rin terminado; su pared interior del barril asienta
 * sobre el mandril (bajo la envolvente del rodillo con pared formada uniforme y sin penetración)
 * y la raíz del barril queda en el inicio de las pasadas sin que el rodillo invada el disco.
 */
function fitCastingOverlay(): { ok: boolean; dz: number; flip: boolean; meanW: number; minW: number } {
  const bins = contactBins();
  const keys = [...bins.keys()].sort((a, b) => a - b);
  if (!S.profile || keys.length < 10) return { ok: false, dz: 0, flip: false, meanW: 0, minW: 0 };
  const ncZ0 = keys[0], ncZ1 = keys[keys.length - 1];
  const prof = S.profile.loop;
  let best: { dz: number; flip: boolean; score: number; meanW: number; minW: number } | null = null;
  for (const flip of [false, true]) {
    const pts = prof.map((p) => ({ z: flip ? -p.z : p.z, r: p.r }));
    const env = loopEnvelope(pts, true);
    const barrel = findBarrel(env);
    if (barrel.length < 8) continue;
    const bz0 = barrel[0][0], bz1 = barrel[barrel.length - 1][0];
    let hasDiscRight = false, hasDiscLeft = false;
    env.lo.forEach((r, k) => {
      if (r < env.rMax * 0.45) {
        if (k > bz1) hasDiscRight = true;
        if (k < bz0) hasDiscLeft = true;
      }
    });
    const discOnRight = hasDiscRight && !hasDiscLeft;
    const discOnLeft = hasDiscLeft && !hasDiscRight;
    const rootLocal = discOnRight ? bz1 : (discOnLeft ? bz0 : null);
    const ev = (dz: number) => {
      const w: number[] = [];
      for (const [zc, rIn] of barrel) {
        const rc = bins.get(Math.round(zc + dz));
        if (rc === undefined) continue;
        w.push(rc - rIn);
      }
      if (w.length < Math.max(8, barrel.length * 0.55)) return null;
      const meanW = w.reduce((a, b) => a + b, 0) / w.length;
      const stdW = Math.sqrt(w.reduce((a, b) => a + (b - meanW) ** 2, 0) / w.length);
      const minW = Math.min(...w);
      let pen = (minW < 1.5 ? (1.5 - minW) * 25 : 0) + (meanW < 3 ? (3 - meanW) * 5 : 0) + (meanW > 12 ? (meanW - 12) * 2 : 0);
      if (rootLocal !== null) {
        const rootWorld = rootLocal + dz;
        const tipWorld = (discOnRight ? bz0 : bz1) + dz;
        if (discOnRight) {
          const discInv = Math.max(0, ncZ1 - rootWorld);
          const gapStart = Math.max(0, rootWorld - ncZ1);
          pen += discInv * 3.0 + gapStart * 0.8 + Math.max(0, ncZ0 - tipWorld) * 2.0;
        } else {
          const discInv = Math.max(0, rootWorld - ncZ0);
          const gapStart = Math.max(0, ncZ0 - rootWorld);
          pen += discInv * 3.0 + gapStart * 0.8 + Math.max(0, tipWorld - ncZ1) * 2.0;
        }
      }
      return { score: stdW + pen, meanW, minW };
    };
    let lDz = 0, lScore = Infinity;
    for (let dz = Math.floor(ncZ0 - bz1) - 5; dz <= Math.ceil(ncZ1 - bz0) + 5; dz += 2) {
      const r = ev(dz); if (r && r.score < lScore) { lScore = r.score; lDz = dz; }
    }
    if (!Number.isFinite(lScore)) continue;
    for (let dz = lDz - 3; dz <= lDz + 3 + 1e-9; dz += 0.25) {
      const r = ev(dz); if (r && (!best || r.score < best.score - 1e-9)) best = { dz: r2(dz), flip, ...r };
    }
  }
  return best ? { ok: true, dz: best.dz, flip: best.flip, meanW: best.meanW, minW: best.minW } : { ok: false, dz: 0, flip: false, meanW: 0, minW: 0 };
}

function acomodarOverlay() {
  if (!S.profile) { S.acStatus = "Carga un perfil STP o DXF primero."; renderAll(); return; }
  if (!S.sim) { S.acStatus = "Carga un programa NC primero."; renderAll(); return; }
  const notes: string[] = [];
  if (S.profileKind === "dxf" && S.dxfText) {
    const d = diagnoseOverlay();
    if (d.below) notes.push("perfil subido arriba del eje");
    if (d.radius !== null) { S.yMode = d.radius ? "radius" : "diameter"; if (d.radius) notes.push("Y leído como radio"); }
    try { S.baseProfile = profileFromDxf(S.dxfText, S.yMode, 0); } catch { /* conserva */ }
    S.dr = 0; rebuildProfile();
    if (!S.roleManual && !/mandril|mandrel|casting|preforma|preform|ascast|bruto|blank/i.test(S.profileName)) {
      S.role = guessDxfRole(S.profile, contactBins());
    }
  }
  if (S.role === "mandril") {
    const f = fitMandrelOverlay();
    if (f.ok) {
      S.flip = f.flip; S.dzAuto = f.dz; S.dzFine = 0;
      S.alignInfo = "Mandril: ΔZ " + f.dz.toFixed(2) + " mm" + (f.flip ? " (Z volteada)" : "");
      S.acStatus = "Mandril ΔZ " + sg(f.dz) + " mm (pared ~" + f.meanW.toFixed(1) + " mm, mín " + f.minW.toFixed(1) + " mm)" + (f.flip ? " · Z volteada" : "") + (notes.length ? " · " + notes.join(", ") : "");
    } else S.acStatus = "No hay suficiente traslape entre el mandril y la trayectoria.";
  } else if (S.role === "casting") {
    const f = fitCastingOverlay();
    if (f.ok) {
      S.flip = f.flip; S.dzAuto = f.dz; S.dzFine = 0;
      S.alignInfo = "Casting: ΔZ " + f.dz.toFixed(2) + " mm" + (f.flip ? " (Z volteada)" : "");
      S.acStatus = "Casting ΔZ " + sg(f.dz) + " mm (pared formada ~" + f.meanW.toFixed(1) + " mm, mín " + f.minW.toFixed(1) + " mm)" + (f.flip ? " · Z volteada" : "") + (notes.length ? " · " + notes.join(", ") : "");
    } else S.acStatus = "No se encontró traslape válido entre el casting y la trayectoria.";
  } else {
    autoAlign();
    S.acStatus = "Rin terminado " + S.alignInfo.replace(/^Auto-alineado: /, "") + (notes.length ? " · " + notes.join(", ") : "");
  }
  recompute(false); view.fitted = false; renderAll();
}

function nudgeOverlayLive(dz: number, dr: number) {
  S.dzFine = r2(S.dzFine + dz);
  if (dr) { S.dr = r2(S.dr + dr); rebuildProfile(); }
  recompute(false); draw(); updateReadout(); updateOvHud();
}
function nudgeOverlay(dz: number, dr: number) {
  S.dzFine = r2(S.dzFine + dz);
  if (dr) { S.dr = r2(S.dr + dr); rebuildProfile(); }
  recompute(false); renderAll(); updateOvHud();
}

let ovMode: null | { kind: "drag" | "two" | "measure"; step: 1 | 2; p1: { z: number; r: number } | null; lockX: boolean; includeX: boolean } = null;
let ovHud: HTMLElement | null = null;
function updateOvHud() {
  if (!ovHud || !ovMode) return;
  const t = ovHud.querySelector(".ac-hud-title"); if (!t) return;
  const pos = "ΔZ " + sg(dzTotal()) + " · ΔR " + sg(S.dr);
  t.textContent = ovMode.kind === "drag"
    ? "✋ Modo mover pieza activo (" + pos + ") · 2 dedos = zoom"
    : ovMode.kind === "measure"
      ? (ovMode.step === 1 ? "📏 Medir 1/2: toca el primer punto de la cota (arrastra para mover vista, 2 dedos = zoom)" : "📏 Medir 2/2: toca el segundo punto de la cota")
      : ovMode.step === 1
        ? "📍 Paso 1/2: toca un punto en el perfil (arrastra para mover vista, 2 dedos = zoom)"
        : "📍 Paso 2/2: toca dónde debe quedar en la trayectoria";
}
function mountOvHud() {
  if (!canvas || !canvas.isConnected) return;
  if (!ovHud) { ovHud = document.createElement("div"); ovHud.className = "ac-hud"; ovHud.id = "acHud"; }
  const parent = canvas.parentElement || document.body;
  if (ovHud.parentElement !== parent || ovHud.nextSibling !== canvas) {
    parent.insertBefore(ovHud, canvas);
  }
}
function stopOvMode() {
  ovMode = null;
  if (canvas) canvas.classList.remove("ac-drag", "ac-tap");
  if (ovHud) ovHud.hidden = true;
  for (const id of ["btnAcDrag", "btnAcTwo", "btnOvDimTwo"]) { const b = document.getElementById(id); if (b) { b.classList.remove("on"); b.setAttribute("aria-pressed", "false"); } }
}
function startOvMode(kind: "drag" | "two" | "measure") {
  if (ovMode && ovMode.kind === kind) { stopOvMode(); return; }
  stopOvMode();
  ovMode = { kind, step: 1, p1: null, lockX: false, includeX: false };
  canvas.classList.add(kind === "drag" ? "ac-drag" : "ac-tap");
  const btnId = kind === "drag" ? "btnAcDrag" : kind === "measure" ? "btnOvDimTwo" : "btnAcTwo";
  const b = document.getElementById(btnId); if (b) { b.classList.add("on"); b.setAttribute("aria-pressed", "true"); }
  mountOvHud();
  if (!ovHud) return;
  ovHud.innerHTML = '<div class="ac-hud-title"></div><div class="ac-hud-btns">' +
    (kind === "drag" ? '<label class="chk"><input type="checkbox" id="acHudLockX" /> Solo Z (bloquear X)</label>' : kind === "two" ? '<label class="chk"><input type="checkbox" id="acHudIncX" /> También mover X</label>' : "") +
    (kind === "measure" ? "" : '<button type="button" class="btn small" id="acHudFlipZ">↔ Invertir Z</button>') +
    '<button type="button" class="btn small primary" id="acHudDone">' + (kind === "drag" ? "✓ Listo" : "✕ Salir") + "</button></div>";
  ovHud.hidden = false;
  const lock = ovHud.querySelector<HTMLInputElement>("#acHudLockX"); if (lock) lock.onchange = () => { if (ovMode) ovMode.lockX = lock.checked; };
  const inc = ovHud.querySelector<HTMLInputElement>("#acHudIncX"); if (inc) inc.onchange = () => { if (ovMode) ovMode.includeX = inc.checked; };
  const flipBtn = ovHud.querySelector<HTMLButtonElement>("#acHudFlipZ");
  if (flipBtn) flipBtn.onclick = () => { S.flip = !S.flip; recompute(false); renderAll(); updateOvHud(); };
  ovHud.querySelector<HTMLButtonElement>("#acHudDone")!.onclick = () => stopOvMode();
  updateOvHud();
}

function autoAlign() {
  const field = activeField();
  if (!S.profile || !field) { S.messages.push({ kind: "info", text: "Carga un perfil STP y un programa NC para auto-alinear." }); return; }
  const t0 = performance.now();
  const al = autoAlignZ(S.profile.outer, field, { both: true });
  if (Number.isFinite(al.dz)) {
    S.dzAuto = al.dz; S.flip = al.flip; S.dzFine = 0;
    S.alignInfo = "Auto-alineado: ΔZ " + al.dz.toFixed(2) + " mm" + (al.flip ? " (Z invertida)" : "") + " · " + (performance.now() - t0).toFixed(0) + " ms";
  } else S.alignInfo = "No se pudo auto-alinear; ajusta ΔZ manualmente.";
}

/** OD formado: diámetro mínimo de la envolvente en la zona del labio cuyo OD coincide con ①. */
function computeFormedOD(): number | null {
  const f = S.field; const prof = S.profile;
  if (!f || !prof) return null;
  const fl = flangeODs(prof.outer);
  const stpOD = S.rows[0]?.stp ?? Math.min(fl.rear, fl.front);
  const rearIsTarget = Math.abs(fl.rear - stpOD) <= Math.abs(fl.front - stpOD);
  const zEdge = mapZ(rearIsTarget ? fl.zRear : fl.zFront);
  // desde dentro del material hacia afuera: primera entrada a la unión de discos = superficie formada del Ø exterior
  let best = Infinity;
  const dir = rearIsTarget === !S.flip ? 1 : -1; // hacia adentro del rin desde el borde
  const rIn = stpOD / 2 - 25;
  for (let d = -2; d <= 16; d += 0.25) {
    const z = zEdge + dir * d;
    let prev = f.exposureFast(z, rIn);
    if (prev <= 0) continue;
    for (let r = rIn + 0.1; r < rIn + 60; r += 0.1) {
      const e = f.exposureFast(z, r);
      if (e <= 0 && prev > 0) {
        const rr = r - 0.1 * (e / (e - prev));
        // solo la zona del Ø exterior del labio (descarta el barril, de radio mucho menor)
        if (Math.abs(2 * rr - stpOD) <= 12 && rr < best) best = rr;
        break;
      }
      prev = e;
    }
  }
  return Number.isFinite(best) ? 2 * best : null;
}

function recompute(full = true) {
  if (full) recomputePasses();
  S.field = activeField();
  if (S.profile && S.role === "mandril") {
    S.samples = []; S.ft = []; S.rows = []; S.formedOD = null;
  } else if (S.profile && S.role === "casting") {
    S.samples = innerSamples(S.profile.inner, S.profile.loop, 0.25);
    S.ft = formedThickness(S.samples, S.profile.outer, S.field, mapZ);
    S.rows = []; S.formedOD = null;
  } else if (S.profile) {
    S.samples = innerSamples(S.profile.inner, S.profile.loop, 0.25);
    S.ft = formedThickness(S.samples, S.profile.outer, S.field, mapZ);
    S.rows = buildStationRows({ spec: S.spec, ft: S.ft, samplesStpZ: S.samples.map((s) => s.p.z), outerStp: S.profile.outer, rMax: S.profile.stats.rMax, formedOD: null, faceDepth: null });
    S.formedOD = computeFormedOD();
    if (S.rows[0]) {
      const r0 = S.rows[0];
      r0.formed = S.formedOD;
      r0.surplus = S.formedOD != null && r0.stp != null ? S.formedOD - r0.stp : null;
      const ref = S.formedOD ?? r0.stp;
      r0.status = r0.spec != null && ref != null ? (ref >= r0.spec - 0.01 ? "ok" : "bad") : "na";
    }
  } else { S.samples = []; S.ft = []; S.rows = []; S.formedOD = null; }
}

// ---------------- vista ----------------
const view = { scale: 3, ox: 0, oy: 0, fitted: false };
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;

interface Palette { bg: string; grid: string; gridMajor: string; text: string; section: string; fill: string; inner: string; outer: string; env: string; axis: string; station: string }
const DARK: Palette = { bg: "#0a1020", grid: "#16213a", gridMajor: "#22304f", text: "#9fb0cc", section: "#64748b", fill: "rgba(100,116,139,0.18)", inner: "#22c55e", outer: "#e2e8f0", env: "#f43f5e", axis: "#475569", station: "#fde047" };
const LIGHT: Palette = { bg: "#ffffff", grid: "#e5e7eb", gridMajor: "#cbd5e1", text: "#334155", section: "#1e293b", fill: "rgba(59,130,246,0.08)", inner: "#047857", outer: "#111827", env: "#dc2626", axis: "#64748b", station: "#1d4ed8" };

const X = (z: number) => view.ox + z * view.scale;
const Y = (r: number) => view.oy - r * view.scale;
const invX = (x: number) => (x - view.ox) / view.scale;
const invY = (y: number) => (view.oy - y) / view.scale;

function dataBounds() {
  let zMin = Infinity, zMax = -Infinity, rMin = Infinity, rMax = -Infinity;
  const add = (p: P2) => { zMin = Math.min(zMin, p.z); zMax = Math.max(zMax, p.z); rMin = Math.min(rMin, p.r); rMax = Math.max(rMax, p.r); };
  if (S.profile) for (const p of S.profile.loop) add({ z: mapZ(p.z), r: mapR(p.r) });
  for (const p of S.passes) if (S.passOn[p.id] !== false) for (const c of p.centers) { const R = toolOf(p.tool).nose; add({ z: c.z, r: c.r + R }); add({ z: c.z, r: c.r - R }); }
  if (!Number.isFinite(zMin)) return { zMin: -50, zMax: 250, rMin: 150, rMax: 280 };
  return { zMin, zMax, rMin, rMax };
}

function fitView() {
  const b = dataBounds();
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const mz = (b.zMax - b.zMin) || 1, mr = (b.rMax - b.rMin) || 1;
  const pad = 36;
  view.scale = Math.min((W - 2 * pad) / mz, (H - 2 * pad) / mr);
  view.ox = pad - b.zMin * view.scale + ((W - 2 * pad) - mz * view.scale) / 2;
  view.oy = H - pad + b.rMin * view.scale - ((H - 2 * pad) - mr * view.scale) / 2;
  view.fitted = true;
}

function niceStep(px: number) {
  const target = 70 / px;
  const steps = [0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200];
  return steps.find((s) => s >= target) || 500;
}

function drawPoly(c: CanvasRenderingContext2D, pts: P2[], map: (p: P2) => P2 = (p) => p) {
  if (pts.length < 2) return;
  c.beginPath();
  pts.forEach((p0, i) => { const p = map(p0); if (i) c.lineTo(X(p.z), Y(p.r)); else c.moveTo(X(p.z), Y(p.r)); });
  c.stroke();
}

interface RenderOpts { light: boolean; scaleMul?: number }
function render(c: CanvasRenderingContext2D, W: number, H: number, o: RenderOpts) {
  const P = o.light ? LIGHT : DARK;
  c.save();
  c.fillStyle = P.bg; c.fillRect(0, 0, W, H);
  // foto de plantilla
  if (S.photo) {
    const ph = S.photo;
    c.save();
    c.globalAlpha = ph.opacity;
    c.translate(W / 2 + ph.dx, H / 2 + ph.dy);
    c.rotate((ph.rot * Math.PI) / 180);
    if (ph.mirror) c.scale(-1, 1);
    const w = ph.img.naturalWidth * ph.scale * (view.scale / 3) ** 0 * 1, h = ph.img.naturalHeight * ph.scale;
    c.drawImage(ph.img, -w / 2, -h / 2, w, h);
    c.restore();
  }
  // rejilla
  const st = niceStep(view.scale);
  const z0 = invX(0), z1 = invX(W), r0 = invY(H), r1 = invY(0);
  c.lineWidth = 1;
  c.font = "11px system-ui, sans-serif";
  for (let z = Math.ceil(z0 / st) * st; z <= z1; z += st) {
    const major = Math.abs(z / st - Math.round(z / st / 5) * 5) < 1e-6;
    c.strokeStyle = major ? P.gridMajor : P.grid;
    c.beginPath(); c.moveTo(X(z), 0); c.lineTo(X(z), H); c.stroke();
    c.fillStyle = P.text; c.fillText("Z " + (+z.toFixed(2)), X(z) + 2, H - 6);
  }
  for (let r = Math.ceil(r0 / st) * st; r <= r1; r += st) {
    c.strokeStyle = P.grid;
    c.beginPath(); c.moveTo(0, Y(r)); c.lineTo(W, Y(r)); c.stroke();
    c.fillStyle = P.text; c.fillText(prefs.dia ? "Ø" + (+(2 * r).toFixed(2)) : "R" + (+r.toFixed(2)), 4, Y(r) - 3);
  }
  // perfil STP
  if (S.profile) {
    const m = (p: P2) => ({ z: mapZ(p.z), r: mapR(p.r) });
    c.beginPath();
    S.profile.loop.forEach((p0, i) => { const p = m(p0); if (i) c.lineTo(X(p.z), Y(p.r)); else c.moveTo(X(p.z), Y(p.r)); });
    c.closePath(); c.fillStyle = P.fill; c.fill();
    c.strokeStyle = P.section; c.lineWidth = o.light ? 1.2 : 1; drawPoly(c, S.profile.loop, m);
    c.strokeStyle = P.inner; c.lineWidth = 1.8; drawPoly(c, S.profile.inner, m);
    c.strokeStyle = P.outer; c.lineWidth = 1.8; drawPoly(c, S.profile.outer, m);
  }
  // trayectorias de centro y rodillos
  S.passes.forEach((p, k) => {
    if (S.passOn[p.id] === false) return;
    const col = PASS_COLORS[k % PASS_COLORS.length];
    if (prefs.showRollers) {
      const R = toolOf(p.tool).nose;
      c.strokeStyle = col; c.globalAlpha = 0.25; c.lineWidth = 1;
      for (let i = 0; i < p.centers.length; i += Math.max(1, Math.round(6 / 0.5))) {
        const q = p.centers[i];
        c.beginPath(); c.arc(X(q.z), Y(q.r), R * view.scale, 0, Math.PI * 2); c.stroke();
      }
      c.globalAlpha = 1;
    }
    if (prefs.showCenters) {
      c.strokeStyle = col; c.lineWidth = 1.3; c.setLineDash([6, 4]);
      drawPoly(c, p.centers);
      c.setLineDash([]);
    }
  });
  // envolvente formada: puntos de contacto
  if (S.field && S.ft.length) {
    c.strokeStyle = P.env; c.lineWidth = 2.2;
    c.beginPath();
    let pen = false;
    for (const f of S.ft) {
      if (f.contact && f.p.r > 0.6 * (S.profile?.stats.rMax || 0)) {
        if (!pen) { c.moveTo(X(f.contact.z), Y(f.contact.r)); pen = true; } else c.lineTo(X(f.contact.z), Y(f.contact.r));
      } else pen = false;
    }
    c.stroke();
  }
  // estaciones
  if (prefs.showStations) {
    c.font = "bold 12px system-ui, sans-serif";
    for (const r of S.rows) {
      if (!r.at || !r.n || r.stp == null) continue;
      const a = r.at;
      const b = { z: a.z + r.n.z * r.stp, r: a.r + r.n.r * r.stp };
      c.strokeStyle = P.station; c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(X(a.z), Y(a.r)); c.lineTo(X(b.z), Y(b.r)); c.stroke();
      if (r.formed != null) {
        const fpt = { z: a.z + r.n.z * r.formed, r: a.r + r.n.r * r.formed };
        c.strokeStyle = P.env; c.beginPath(); c.moveTo(X(b.z), Y(b.r)); c.lineTo(X(fpt.z), Y(fpt.r)); c.stroke();
      }
      c.fillStyle = P.station;
      c.fillText(r.label, X(a.z) - 6, Y(a.r) + 16);
    }
  }
  // cursor
  if (S.cursor && !o.scaleMul) {
    const q = S.cursor;
    c.strokeStyle = o.light ? "#0ea5e9" : "#38bdf8"; c.lineWidth = 1; c.setLineDash([3, 3]);
    c.beginPath(); c.moveTo(X(q.z), 0); c.lineTo(X(q.z), H); c.moveTo(0, Y(q.r)); c.lineTo(W, Y(q.r)); c.stroke();
    c.setLineDash([]);
  }
  // título en export
  if (o.scaleMul) {
    c.fillStyle = P.text; c.font = "bold " + Math.round(13 * o.scaleMul) + "px system-ui, sans-serif";
    c.fillText("Variforma Overlay CAD" + (S.dzAuto || S.dzFine ? "  ·  ΔZ " + dzTotal().toFixed(2) + " mm" + (S.flip ? " · Z invertida" : "") : ""), 12 * o.scaleMul, 20 * o.scaleMul);
  }
  c.restore();
}

function draw() {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!view.fitted) fitView();
  render(ctx, W, H, { light: prefs.light });
}

// lectura del cursor: punto interior más cercano
function cursorReadout(): string {
  if (!S.cursor) return "Mueve el cursor o el dedo sobre el plano para leer Z, ØX y espesores.";
  const q = S.cursor;
  let s = "Z " + q.z.toFixed(2) + " mm · ØX " + (2 * q.r).toFixed(2) + " mm";
  if (S.ft.length) {
    let bi = -1, bd = Infinity;
    for (let i = 0; i < S.ft.length; i++) { const f = S.ft[i]; const d = Math.hypot(f.p.z - q.z, f.p.r - q.r); if (d < bd) { bd = d; bi = i; } }
    if (bi >= 0 && bd < 25 / Math.max(1, view.scale) + 6) {
      const f = S.ft[bi];
      if (S.role === "casting") {
        s += " · Pared casting " + (Number.isFinite(f.tStp) ? f.tStp.toFixed(2) : "—");
        s += " · Pared formada " + (Number.isFinite(f.tFormed) ? f.tFormed.toFixed(2) : "—");
        if (Number.isFinite(f.tStp) && Number.isFinite(f.tFormed)) {
          const red = f.tStp - f.tFormed;
          s += red >= 0 ? " · Reducción " + red.toFixed(2) + " mm" : " · Dif +" + (-red).toFixed(2) + " mm";
        }
      } else {
        s += " · Espesor CAD " + (Number.isFinite(f.tStp) ? f.tStp.toFixed(2) : "—");
        s += " · Formado " + (Number.isFinite(f.tFormed) ? f.tFormed.toFixed(2) : "—");
        if (Number.isFinite(f.tStp) && Number.isFinite(f.tFormed)) { const d = f.tFormed - f.tStp; s += " · Sobrante " + (d >= 0 ? "+" : "") + d.toFixed(2) + " mm"; }
      }
    }
  }
  return s;
}

// ---------------- interacción canvas ----------------
const pointers = new Map<number, { x: number; y: number }>();
let pinchDist = 0;
let pinchMid: { x: number; y: number } | null = null;
let lastCanvasW = 0;
let lastCanvasH = 0;
function setupCanvas() {
  pointers.clear(); pinchDist = 0; pinchMid = null;
  lastCanvasW = canvas.clientWidth; lastCanvasH = canvas.clientHeight;
  const pos = (e: PointerEvent | WheelEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  let ovDragPrev: { z: number; r: number } | null = null;
  let ovDragDirty = false;
  let ovTap: { x: number; y: number; clientX: number; clientY: number; moved: boolean } | null = null;
  let multiTouch = false;

  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* */ }
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      multiTouch = true;
      ovDragPrev = null;
      ovTap = null;
      return;
    }
    multiTouch = false;
    if (ovMode) {
      if (ovMode.kind === "drag") { ovDragPrev = { z: invX(p.x), r: invY(p.y) }; ovDragDirty = false; }
      else ovTap = { x: p.x, y: p.y, clientX: e.clientX, clientY: e.clientY, moved: false };
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const p = pos(e);
    if (pointers.has(e.pointerId)) {
      const prev = pointers.get(e.pointerId)!;
      pointers.set(e.pointerId, p);
      if (pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (pinchDist > 0) zoomAt(mid.x, mid.y, d / pinchDist);
        if (pinchMid) { view.ox += mid.x - pinchMid.x; view.oy += mid.y - pinchMid.y; }
        pinchDist = d; pinchMid = mid;
        draw(); updateReadout();
        return;
      }
      if (multiTouch) return;
      if (ovMode) {
        if (ovMode.kind === "drag" && ovDragPrev) {
          const w = { z: invX(p.x), r: invY(p.y) };
          nudgeOverlayLive(w.z - ovDragPrev.z, ovMode.lockX ? 0 : w.r - ovDragPrev.r);
          ovDragPrev = w;
          ovDragDirty = true;
          return;
        }
        if ((ovMode.kind === "two" || ovMode.kind === "measure") && ovTap) {
          const thresh = e.pointerType === "touch" ? 9 : 5;
          if (!ovTap.moved && Math.hypot(e.clientX - ovTap.clientX, e.clientY - ovTap.clientY) > thresh) ovTap.moved = true;
          if (ovTap.moved) {
            view.ox += p.x - prev.x; view.oy += p.y - prev.y;
            S.cursor = { z: invX(p.x), r: invY(p.y) };
            draw(); updateReadout();
          }
          return;
        }
      } else {
        if (e.shiftKey && S.photo) { S.photo.dx += p.x - prev.x; S.photo.dy += p.y - prev.y; }
        else { view.ox += p.x - prev.x; view.oy += p.y - prev.y; }
      }
    }
    S.cursor = { z: invX(p.x), r: invY(p.y) };
    draw(); updateReadout();
  });

  const end = (e: PointerEvent) => {
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* */ }
    pointers.delete(e.pointerId);
    if (pointers.size < 2) { pinchDist = 0; pinchMid = null; }
    if (multiTouch) {
      if (pointers.size === 0) { multiTouch = false; ovDragPrev = null; ovTap = null; }
      return;
    }
    if (e.type === "pointercancel") {
      ovDragPrev = null; ovTap = null;
      if (ovDragDirty) { ovDragDirty = false; renderAll(); }
      return;
    }
    if (ovMode && ovMode.kind === "drag") {
      ovDragPrev = null;
      if (ovDragDirty) { ovDragDirty = false; renderAll(); }
      return;
    }
    if (ovMode && ovMode.kind === "measure" && ovTap && !ovTap.moved) {
      const w = { z: invX(ovTap.x), r: invY(ovTap.y) };
      if (ovMode.step === 1) { ovMode.p1 = w; ovMode.step = 2; S.dimTwoPts = [w]; updateOvHud(); draw(); }
      else if (ovMode.p1) { S.dimTwoPts = [ovMode.p1, w]; stopOvMode(); renderAll(); }
    } else if (ovMode && ovMode.kind === "two" && ovTap && !ovTap.moved) {
      const w = { z: invX(ovTap.x), r: invY(ovTap.y) };
      if (ovMode.step === 1) { ovMode.p1 = w; ovMode.step = 2; updateOvHud(); draw(); }
      else if (ovMode.p1) {
        const dz = w.z - ovMode.p1.z, dr = ovMode.includeX ? w.r - ovMode.p1.r : 0;
        stopOvMode();
        nudgeOverlay(dz, dr);
      }
    }
    ovTap = null;
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("pointerleave", () => { S.cursor = null; draw(); updateReadout(); });
  for (const type of ["touchstart", "touchmove", "touchend"] as const) {
    canvas.addEventListener(type, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  }
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); draw(); }, { passive: false });
  canvas.addEventListener("dblclick", () => { fitView(); draw(); });
}
function zoomAt(x: number, y: number, k: number) {
  k = Math.max(0.2, Math.min(5, k));
  const ns = Math.max(0.05, Math.min(200, view.scale * k));
  const kk = ns / view.scale;
  view.ox = x - (x - view.ox) * kk;
  view.oy = y - (y - view.oy) * kk;
  view.scale = ns;
}

// ---------------- carga de archivos ----------------
async function loadStep(file: File) {
  try {
    const t0 = performance.now();
    const prof = extractStepProfile(await file.text());
    setProfileBase(prof, "stp"); S.dxfText = null; S.dxfRaw = null; S.role = "rin"; S.roleManual = false; S.acStatus = ""; S.profileName = file.name;
    S.messages = prof.warnings.map((w) => ({ kind: "info" as const, text: w }));
    S.messages.push({ kind: "info", text: "STP leído en " + (performance.now() - t0).toFixed(0) + " ms · Ø máx " + prof.stats.odMax.toFixed(2) });
    if (S.sim) autoAlign();
    recompute(); view.fitted = false; renderAll();
  } catch (e) { S.messages = [{ kind: "err", text: "No se pudo leer el STP: " + (e as Error).message }]; renderAll(); }
}
async function loadDxfProfile(file: File) {
  try {
    const text = await file.text();
    parseDxf(text);
    S.dxfText = text; S.dxfRaw = dxfRawInfo(text);
    S.yMode = "diameter";
    const prof = profileFromDxf(text, S.yMode, 0);
    setProfileBase(prof, "dxf");
    S.profileName = file.name;
    S.roleManual = false;
    S.role = /mandril|mandrel/i.test(file.name) ? "mandril"
      : /casting|preforma|preform|ascast|bruto|blank/i.test(file.name) ? "casting"
      : guessDxfRole(prof, S.sim ? contactBins() : null);
    S.acStatus = "";
    const roleLabel = S.role === "mandril" ? "mandril" : S.role === "casting" ? "casting / preforma" : "rin terminado";
    S.messages = prof.warnings.map((w) => ({ kind: "info" as const, text: w }));
    S.messages.push({ kind: "info", text: "DXF leído · Ø máx " + prof.stats.odMax.toFixed(2) + " · tratado como " + roleLabel + " (puedes cambiarlo en Acomodo rápido)." });
    if (S.sim) acomodarOverlay();
    recompute(); view.fitted = false; renderAll();
  } catch (e) { S.messages = [{ kind: "err", text: "No se pudo leer el DXF: " + (e as Error).message }]; renderAll(); }
}

async function loadNc(file: File) {
  try {
    const sim = simulateNc(await file.text());
    if (!sim.cuttingCount) throw new Error("No se encontraron movimientos de corte (G01/G02/G03).");
    S.sim = sim; S.ncName = file.name; S.passOn = {};
    for (const t of sim.tools) if (!prefs.tools[t]) prefs.tools[t] = defaultTool(t);
    savePrefs();
    recomputePasses();
    S.messages = sim.notes.filter((n) => !/G30 sin G50/.test(n)).map((n) => ({ kind: "info" as const, text: n }));
    if (S.profile && S.profileKind === "dxf") acomodarOverlay(); else if (S.profile) autoAlign();
    recompute(); view.fitted = false; renderAll();
  } catch (e) { S.messages = [{ kind: "err", text: "No se pudo leer el NC: " + (e as Error).message }]; renderAll(); }
}
async function loadXls(file: File) {
  try {
    const spec = parseSpinWorkbook(await file.arrayBuffer());
    if (!spec.found) throw new Error("No se encontraron las cotas ①–⑪ de Spinning en la hoja.");
    S.spec = spec; S.specName = file.name;
    S.messages = [{ kind: "info", text: "Hoja leída: " + spec.found + " cotas encontradas." }];
    recompute(false); renderAll();
  } catch (e) { S.messages = [{ kind: "err", text: "No se pudo leer la hoja: " + (e as Error).message }]; renderAll(); }
}
function loadPhoto(file: File) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const fit = Math.min(canvas.clientWidth / img.naturalWidth, canvas.clientHeight / img.naturalHeight);
    S.photo = { img, opacity: prefs.photoOpacity, scale: fit, dx: 0, dy: 0, rot: 0, mirror: false };
    renderAll();
  };
  img.src = url;
}
function handleFiles(files: FileList | File[]) {
  for (const f of files) {
    const n = f.name.toLowerCase();
    if (/\.(stp|step)$/.test(n)) loadStep(f);
    else if (/\.dxf$/i.test(n)) loadDxfProfile(f);
    else if (/\.(ncd|nc|txt|cnc|tap)$/.test(n)) loadNc(f);
    else if (/\.(xls|xlsx|xlsm)$/.test(n)) loadXls(f);
    else if (f.type.startsWith("image/")) loadPhoto(f);
    else S.messages = [{ kind: "err", text: "Tipo de archivo no reconocido: " + f.name }];
  }
}

function loadDemo() {
  setProfileBase(demoProfile(), "demo"); S.dxfText = null; S.dxfRaw = null; S.role = "rin"; S.roleManual = false; S.acStatus = ""; S.profileName = "Demo genérica (perfil inventado)";
  S.sim = simulateNc(demoNc()); S.ncName = "Demo genérica (NC inventado)"; S.passOn = {};
  for (const t of S.sim.tools) if (!prefs.tools[t]) prefs.tools[t] = { ...defaultTool(t) };
  S.spec = demoSpec(); S.specName = "Demo genérica";
  recomputePasses();
  autoAlign();
  recompute(); view.fitted = false;
  S.messages = [{ kind: "info", text: "Demo genérica cargada (datos inventados). " + S.alignInfo }];
  renderAll();
}

// ---------------- exportación ----------------
function dataUrlToBlob(url: string): Blob {
  const i = url.indexOf(",");
  const mime = /data:([^;]+)/.exec(url.slice(0, i))?.[1] || "application/octet-stream";
  const bin = atob(url.slice(i + 1));
  const arr = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
  return new Blob([arr], { type: mime });
}
function exportPng() {
  const mul = 3;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const off = document.createElement("canvas");
  off.width = W * mul; off.height = H * mul;
  const c = off.getContext("2d")!;
  const sv = { ...view };
  view.scale *= mul; view.ox *= mul; view.oy *= mul;
  const cur = S.cursor; S.cursor = null;
  const ph = S.photo; if (ph) ph.scale *= mul;
  c.setTransform(1, 0, 0, 1, 0, 0);
  render(c, off.width, off.height, { light: prefs.light, scaleMul: mul });
  if (ph) ph.scale /= mul;
  S.cursor = cur;
  Object.assign(view, sv);
  // toDataURL es síncrono: conserva el gesto del clic para abrir "Guardar como" / compartir.
  const blob = dataUrlToBlob(off.toDataURL("image/png"));
  void saveFile(blob, { suggestedName: "variforma_overlay_" + (prefs.light ? "plano_claro" : "oscuro") + ".png", mime: "image/png", ext: ".png", description: "Imagen PNG" });
}

function envelopePolyline(): P2[] {
  const pts: P2[] = [];
  for (const f of S.ft) if (f.contact && f.p.r > 0.6 * (S.profile?.stats.rMax || 0)) pts.push(f.contact);
  return pts;
}

function exportDxf() {
  if (!S.profile) { S.messages = [{ kind: "err", text: "Carga un STP o la demo antes de exportar DXF." }]; renderAll(); return; }
  const m = (p: P2) => ({ z: mapZ(p.z), r: p.r });
  const polys: DxfLayerPoly[] = [];
  polys.push({ layer: "STP_SECCION", pts: S.profile.loop.map(m), closed: true });
  polys.push({ layer: "STP_INTERIOR", pts: S.profile.inner.map(m) });
  polys.push({ layer: "STP_EXTERIOR", pts: S.profile.outer.map(m) });
  const env = envelopePolyline();
  if (env.length > 1) polys.push({ layer: "ENVOLVENTE_FORMADA", pts: env });
  S.passes.forEach((p) => { if (S.passOn[p.id] !== false) polys.push({ layer: "NC_CENTRO_P" + p.id + "_" + p.tool, pts: p.centers }); });
  const b = dataBounds();
  polys.push({ layer: "EJES", pts: [{ z: b.zMin - 10, r: 0 }, { z: b.zMax + 10, r: 0 }] });
  const zc = b.zMin - 5;
  polys.push({ layer: "EJES", pts: [{ z: zc, r: 0 }, { z: zc, r: b.rMax + 5 }] });
  for (const r of S.rows) {
    if (!r.at || !r.n || r.stp == null) continue;
    const a = r.at; const e = { z: a.z + r.n.z * r.stp, r: a.r + r.n.r * r.stp };
    polys.push({ layer: "COTAS_ESTACIONES", pts: [a, e] });
  }
  void saveFile(buildDxf(polys, { diameter: true }), { suggestedName: "variforma_overlay_1a1.dxf", mime: "application/dxf", ext: ".dxf", description: "Dibujo DXF" });
}

// ---------------- UI ----------------
const app = document.getElementById("app")!;
let appMode: "overlay" | "img" = "overlay";
setStpGetter(() => (S.profile ? { name: S.profileName, inner: S.profile.inner.map((p) => ({ z: mapZ(p.z), r: p.r })) } : null));
function modeTabs(): string {
  return '<div class="modetabs" role="tablist"><button class="btn small ' + (appMode === "overlay" ? "on" : "") + '" id="modeOverlay" role="tab">Overlay .STP + .NCD</button>' +
    '<button class="btn small ' + (appMode === "img" ? "on" : "") + '" id="modeImg" role="tab">✏️ Plano (PDF / Imagen) → DXF 1:1</button></div>';
}
function bindModeTabs() {
  const a = document.getElementById("modeOverlay"); if (a) a.onclick = () => { if (appMode !== "overlay") { appMode = "overlay"; renderAll(); } };
  const b = document.getElementById("modeImg"); if (b) b.onclick = () => { if (appMode !== "img") { stopOvMode(); appMode = "img"; renderAll(); } };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const fmt = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const statusTxt = (s: StationRow["status"]) => ({ ok: "OK", warn: "Alerta", bad: "Revisar", na: "—" }[s]);


function acomodoPanelHtml(): string {
  const d = diagnoseOverlay();
  const alert = d.issues.length ? '<div class="ac-alert" id="acAlert">⚠ Detectado: ' + esc(d.issues.join(", ")) + '. <button class="btn small" id="btnAcFix">✨ Corregir y acomodar</button></div>' : "";
  return '<section class="panel acomodo" id="secAcomodo">' +
    '<h2>Acomodo rápido (perfil ↔ trayectoria)</h2>' +
    '<p class="small muted">Overlay tiene un solo perfil (STP o DXF) frente al programa NC; no hay una capa de mandril separada. Estos controles mueven ese perfil. El programa NC nunca se modifica.</p>' +
    alert +
    '<label class="chk">El perfil cargado es <select id="acRole" class="sel"><option value="rin" ' + (S.role === "rin" ? "selected" : "") + '>Rin terminado (perfil exterior)</option><option value="casting" ' + (S.role === "casting" ? "selected" : "") + '>Casting / preforma (sin formar)</option><option value="mandril" ' + (S.role === "mandril" ? "selected" : "") + '>Mandril (debajo de la trayectoria)</option></select></label>' +
    (S.profileKind === "dxf" ? '<label class="chk">DXF Y <select id="acYMode" class="sel"><option value="diameter" ' + (S.yMode === "diameter" ? "selected" : "") + '>Diámetro</option><option value="radius" ' + (S.yMode === "radius" ? "selected" : "") + '>Radio</option></select></label>' : "") +
    '<div class="row" style="margin-top:8px;flex-wrap:wrap;gap:6px">' +
      '<button class="btn primary" id="btnAcAuto">✨ Acomodar automático</button>' +
      '<button class="btn" id="btnAcDrag" aria-pressed="false">✋ Mover con el dedo</button>' +
      '<button class="btn" id="btnAcTwo" aria-pressed="false">📍 Tocar pieza → trayectoria</button>' +
    '</div>' +
    '<div class="row" style="margin-top:6px;flex-wrap:wrap;gap:4px">' +
      '<span class="small">Z</span>' +
      '<button class="btn small" data-acdz="-1">−1</button><button class="btn small" data-acdz="-0.1">−0.1</button><button class="btn small" data-acdz="0.1">+0.1</button><button class="btn small" data-acdz="1">+1</button>' +
      '<span class="small">X (radio)</span>' +
      '<button class="btn small" data-acdr="-1">−1</button><button class="btn small" data-acdr="-0.1">−0.1</button><button class="btn small" data-acdr="0.1">+0.1</button><button class="btn small" data-acdr="1">+1</button>' +
    '</div>' +
    '<div class="small" id="stAcomodo" style="margin-top:6px">' + esc(S.acStatus || ("ΔZ " + sg(dzTotal()) + " mm · ΔR " + sg(S.dr) + " mm" + (S.flip ? " · Z invertida" : ""))) + '</div>' +
    renderOvRealDimsHtml() +
    '<details class="ac-guide"><summary>❓ ¿Dónde va Z0 / X0?</summary><div class="small">' +
      '<p><b>X0</b> es la línea de centro (eje del rin). El perfil debe quedar <b>arriba</b> del eje; si el DXF viene debajo, Overlay lo sube.</p>' +
      '<p><b>Z0</b> es el origen axial del programa NC. El perfil se corre en Z hasta coincidir con la trayectoria del rodillo.</p>' +
      '<p>En el DXF, X = Z y Y = Ø (diámetro). Si Y está en radio, el perfil se ve a media altura: usa «✨ Corregir y acomodar».</p>' +
      '<p>+Z va hacia la derecha en esta vista.</p>' +
    '</div></details>' +
  '</section>';
}

function renderAll() {
  renderAllInner();
  restoreOvHud();
}
function renderAllInner() {
  if (appMode === "img") {
    app.innerHTML = `
  <header class="top">
    <h1>Variforma Overlay CAD</h1>
    <span class="sub">Plano (PDF / Imagen) → DXF 1:1 · todo local en tu navegador</span>
    <span class="spacer"></span>
    ${modeTabs()}
  </header>`;
    bindModeTabs();
    renderImgMode();
    return;
  }
  const tools = S.sim?.tools || [];
  app.innerHTML = `
  <header class="top">
    <h1>Variforma Overlay CAD</h1>
    <span class="sub">STP + NC + hoja de Spinning · todo local en tu navegador</span>
    <span class="spacer"></span>
    ${modeTabs()}
    <button class="btn primary" id="demo">Demo genérica</button>
  </header>
  <div class="layout" id="layout">
    <aside>
      <section class="panel" id="files">
        <h2>1 · Archivos</h2>
        <div class="grid2">
          <label class="file ${S.profile ? "loaded" : ""}"><span class="t">📐 Perfil .stp / .step / .dxf</span><span class="n">${esc(S.profileName || "Toca o arrastra aquí")}</span><input type="file" id="fStep" accept=".stp,.step,.STP,.STEP,.dxf,.DXF" /></label>
          <label class="file ${S.sim ? "loaded" : ""}"><span class="t">⚙ Programa .ncd / .nc</span><span class="n">${esc(S.ncName || "Toca o arrastra aquí")}</span><input type="file" id="fNc" accept=".ncd,.nc,.txt,.NCD,.NC,.TXT" /></label>
          <label class="file ${S.specName ? "loaded" : ""}"><span class="t">📊 Hoja .xls / .xlsx</span><span class="n">${esc(S.specName || "Opcional: cotas ①–⑪")}</span><input type="file" id="fXls" accept=".xls,.xlsx,.xlsm" /></label>
          <label class="file ${S.photo ? "loaded" : ""}"><span class="t">🖼 Foto plantilla</span><span class="n">${S.photo ? "Cargada" : "Opcional"}</span><input type="file" id="fImg" accept="image/*" /></label>
        </div>
        <div id="msgs">${S.messages.map((m) => `<div class="msg ${m.kind}" style="margin-top:8px">${esc(m.text)}</div>`).join("")}</div>
      </section>

      ${acomodoPanelHtml()}
      <section class="panel">
        <h2>2 · Alineación Z (STP ↔ NC)</h2>
        <div class="row">
          <button class="btn primary" id="autoAlign" ${S.profile && S.sim ? "" : "disabled"}>Auto-alinear Z</button>
          <label class="chk"><input type="checkbox" id="flip" ${S.flip ? "checked" : ""}/> Invertir Z</label>
        </div>
        <div class="row" style="margin-top:8px">
          <span>ΔZ auto</span><input type="number" id="dzAuto" step="0.1" value="${S.dzAuto.toFixed(2)}" />
          <span>Ajuste fino</span><input type="number" id="dzFine" step="0.05" value="${S.dzFine.toFixed(2)}" />
        </div>
        <div class="row" style="margin-top:6px">
          <button class="btn small" data-fine="-0.5">−0.5</button><button class="btn small" data-fine="-0.1">−0.1</button><button class="btn small" data-fine="-0.05">−0.05</button>
          <button class="btn small" data-fine="0.05">+0.05</button><button class="btn small" data-fine="0.1">+0.1</button><button class="btn small" data-fine="0.5">+0.5</button>
        </div>
        <div class="small muted" style="margin-top:6px">ΔZ total = <b id="dzTot">${dzTotal().toFixed(2)}</b> mm · Z máquina = ${S.flip ? "−" : ""}Z STP + ΔZ. ${esc(S.alignInfo)}</div>
      </section>

      <section class="panel">
        <h2>3 · Herramientas: radio de nariz y offsets F2</h2>
        ${tools.length ? `<table><thead><tr><th class="l">Herramienta</th><th>Nariz R</th><th>F2 X (Ø)</th><th>F2 Z</th></tr></thead><tbody>
          ${tools.map((t) => { const s = toolOf(t); return `<tr><td class="l">${esc(t)}</td>
            <td><input type="number" step="0.1" data-tool="${esc(t)}" data-k="nose" value="${s.nose}" /></td>
            <td><input type="number" step="0.1" data-tool="${esc(t)}" data-k="f2x" value="${s.f2x}" /></td>
            <td><input type="number" step="0.1" data-tool="${esc(t)}" data-k="f2z" value="${s.f2z}" /></td></tr>`; }).join("")}
        </tbody></table><div class="small muted">F2 X en diámetro (mm). Se guardan en este navegador.</div>`
        : `<div class="muted small">Carga un programa NC para ver sus herramientas.</div>`}
      </section>

      <section class="panel">
        <h2>4 · Pasadas</h2>
        <div class="row">
          ${S.passes.length ? S.passes.map((p, k) => `<label class="chk"><input type="checkbox" data-pass="${p.id}" ${S.passOn[p.id] !== false ? "checked" : ""}/><span class="pass-dot" style="background:${PASS_COLORS[k % PASS_COLORS.length]}"></span>P${p.id} · ${esc(p.tool)}</label>`).join("") : `<span class="muted small">Sin pasadas.</span>`}
        </div>
        <div class="row" style="margin-top:8px">
          <label class="chk"><input type="checkbox" id="showCenters" ${prefs.showCenters ? "checked" : ""}/> Centros NC</label>
          <label class="chk"><input type="checkbox" id="showRollers" ${prefs.showRollers ? "checked" : ""}/> Rodillos</label>
          <label class="chk"><input type="checkbox" id="showStations" ${prefs.showStations ? "checked" : ""}/> Estaciones</label>
        </div>
      </section>

      ${S.photo ? `<section class="panel"><h2>Foto de plantilla</h2>
        <div class="row"><span class="small">Opacidad</span><input type="range" id="phOp" min="0" max="1" step="0.05" value="${S.photo.opacity}" /></div>
        <div class="row"><span class="small">Tamaño</span><input type="range" id="phSc" min="0.05" max="4" step="0.01" value="${S.photo.scale}" /></div>
        <div class="row"><span class="small">Giro °</span><input type="number" id="phRot" step="0.5" value="${S.photo.rot}" />
          <button class="btn small" id="phMirror">Espejo</button><button class="btn small" data-mv="dx-" >←</button><button class="btn small" data-mv="dx+">→</button><button class="btn small" data-mv="dy-">↑</button><button class="btn small" data-mv="dy+">↓</button>
          <button class="btn small" id="phDel">Quitar</button></div>
        <div class="small muted">Tip: mantén Shift y arrastra para mover la foto.</div></section>` : ""}

      <section class="panel">
        <h2>Cotas de Spinning ①–⑪ (editables)</h2>
        <div class="scroll"><table><thead><tr><th class="l">Cota</th><th>Mínimo / ref.</th></tr></thead><tbody>
          <tr><td class="l">① Diámetro exterior ≥</td><td><input type="number" step="0.1" data-spec="od" value="${S.spec.od ?? ""}" /></td></tr>
          ${S.spec.thick.map((v, k) => `<tr><td class="l">${["②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩"][k]} Espesor ${k + 2} ≥</td><td><input type="number" step="0.1" data-spec="t${k}" value="${v ?? ""}" /></td></tr>`).join("")}
          <tr><td class="l">⑪ Profundidad de cara (ref.)</td><td><input type="number" step="0.1" data-spec="fd" value="${S.spec.faceDepth ?? ""}" /></td></tr>
        </tbody></table></div>
      </section>
    </aside>

    <main>
      <div class="viewer ${prefs.light ? "light" : ""}" id="viewer">
        <div class="toolbar">
          <button class="btn small ${prefs.light ? "on" : ""}" id="light">Plano claro (CAD)</button>
          <button class="btn small" id="fit">Ajustar vista</button>
          <button class="btn small" id="zin">＋</button><button class="btn small" id="zout">－</button>
          <label class="chk"><input type="checkbox" id="dia" ${prefs.dia ? "checked" : ""}/> Mostrar Ø</label>
          <span class="spacer" style="flex:1"></span>
          <button class="btn small" id="png">Exportar PNG</button>
          <button class="btn small primary" id="dxf">Exportar DXF 1:1 para v2</button>
        </div>
        <canvas id="view"></canvas>
        <div class="readout" id="readout"></div>
        <div class="legend">
          <span style="--c:${prefs.light ? LIGHT.outer : DARK.outer}">${S.role === "mandril" ? "Mandril" : S.role === "casting" ? "Casting exterior" : "STP exterior"}</span>
          ${S.role === "mandril" ? "" : `<span style="--c:${prefs.light ? LIGHT.inner : DARK.inner}">${S.role === "casting" ? "Casting interior (lado mandril)" : "STP interior (mandril)"}</span>`}
          ${S.role === "mandril" ? "" : `<span style="--c:${prefs.light ? LIGHT.env : DARK.env}">Envolvente formada (rodillo)</span>`}
          <span style="--c:#60a5fa">Centros NC (punteado)</span>
        </div>
      </div>
      <section class="panel" style="margin-top:10px">
        <h2>Comparativa ①–⑪ · STP vs formado vs mínimo</h2>
        <div class="scroll"><table id="cmp"><thead><tr><th class="l">Cota</th><th>Mínimo</th><th>STP</th><th>Formado</th><th>Sobrante</th><th>Estado</th><th class="l">Nota</th></tr></thead><tbody>
        ${S.rows.length ? S.rows.map((r) => `<tr><td class="l">${r.label} ${esc(r.name)}</td><td>${r.spec == null ? "—" : (r.kind === "od" ? "≥ Ø" : r.kind === "thick" ? "≥ " : "") + fmt(r.spec)}</td><td>${r.kind === "od" && r.stp != null ? "Ø" : ""}${fmt(r.stp)}</td><td>${r.kind === "od" && r.formed != null ? "Ø" : ""}${fmt(r.formed)}</td><td>${r.surplus == null ? "—" : (r.surplus >= 0 ? "+" : "") + fmt(r.surplus)}</td><td><span class="st ${r.status}">${statusTxt(r.status)}</span></td><td class="l small muted">${esc(r.note)}</td></tr>`).join("") : `<tr><td colspan="7" class="l muted">${S.role === "casting" ? "Perfil en modo Casting / preforma (sin formar): la comparativa ①–⑪ y el sobrante aplican a un rin terminado (STP/DXF). En el plano puedes ver la pared del casting y la pared formada por el rodillo." : S.role === "mandril" ? "Perfil en modo Mandril: la comparativa de espesores ①–⑪ aplica a un rin terminado (STP/DXF)." : "Carga un STP (o la demo) para calcular la tabla."}</td></tr>`}
        </tbody></table></div>
        <div class="small muted" style="margin-top:6px">Espesores en mm medidos sobre la normal del perfil interior. Sobrante = formado − STP. Las estaciones ②–⑩ se ubican donde el espesor STP coincide con la cota, del frente hacia atrás.</div>
      </section>
    </main>
  </div>
  <footer>Variforma Overlay CAD · procesamiento 100% local (ningún archivo sale de tu dispositivo) · DXF: X = Z, Y = ØX (diámetro), mm 1:1</footer>`;
  canvas = document.getElementById("view") as HTMLCanvasElement;
  ctx = canvas.getContext("2d")!;
  bindUI(); setupCanvas(); draw(); updateReadout();
}

function updateReadout() { const el = document.getElementById("readout"); if (el) el.textContent = cursorReadout(); }

function bindUI() {
  bindModeTabs();
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  $("demo").onclick = () => loadDemo();
  ($("fStep") as HTMLInputElement).onchange = (e) => handleFiles((e.target as HTMLInputElement).files || []);
  ($("fNc") as HTMLInputElement).onchange = (e) => handleFiles((e.target as HTMLInputElement).files || []);
  ($("fXls") as HTMLInputElement).onchange = (e) => handleFiles((e.target as HTMLInputElement).files || []);
  ($("fImg") as HTMLInputElement).onchange = (e) => handleFiles((e.target as HTMLInputElement).files || []);
  $("autoAlign").onclick = () => { if (S.role === "rin") { autoAlign(); recompute(false); renderAll(); } else acomodarOverlay(); };
  bindAcomodoOverlay();
  ($("flip") as HTMLInputElement).onchange = (e) => { S.flip = (e.target as HTMLInputElement).checked; recompute(false); view.fitted = false; renderAll(); };
  ($("dzAuto") as HTMLInputElement).onchange = (e) => { S.dzAuto = parseFloat((e.target as HTMLInputElement).value) || 0; recompute(false); renderAll(); };
  ($("dzFine") as HTMLInputElement).onchange = (e) => { S.dzFine = parseFloat((e.target as HTMLInputElement).value) || 0; recompute(false); renderAll(); };
  document.querySelectorAll<HTMLButtonElement>("[data-fine]").forEach((b) => b.onclick = () => { S.dzFine = Math.round((S.dzFine + parseFloat(b.dataset.fine!)) * 1000) / 1000; recompute(false); renderAll(); });
  document.querySelectorAll<HTMLInputElement>("input[data-tool]").forEach((inp) => inp.onchange = () => {
    const t = inp.dataset.tool!; const k = inp.dataset.k as "nose" | "f2x" | "f2z";
    const cur = { ...toolOf(t) }; cur[k] = parseFloat(inp.value) || 0; prefs.tools[t] = cur; savePrefs();
    recompute(); renderAll();
  });
  document.querySelectorAll<HTMLInputElement>("input[data-pass]").forEach((inp) => inp.onchange = () => { S.passOn[+inp.dataset.pass!] = inp.checked; recompute(false); renderAll(); });
  ($("showCenters") as HTMLInputElement).onchange = (e) => { prefs.showCenters = (e.target as HTMLInputElement).checked; savePrefs(); draw(); };
  ($("showRollers") as HTMLInputElement).onchange = (e) => { prefs.showRollers = (e.target as HTMLInputElement).checked; savePrefs(); draw(); };
  ($("showStations") as HTMLInputElement).onchange = (e) => { prefs.showStations = (e.target as HTMLInputElement).checked; savePrefs(); draw(); };
  document.querySelectorAll<HTMLInputElement>("input[data-spec]").forEach((inp) => inp.onchange = () => {
    const k = inp.dataset.spec!; const v = inp.value.trim() === "" ? null : parseFloat(inp.value);
    if (k === "od") S.spec.od = v; else if (k === "fd") S.spec.faceDepth = v; else S.spec.thick[+k.slice(1)] = v;
    if (!S.specName) S.specName = "Manual";
    recompute(false); renderAll();
  });
  $("light").onclick = () => { prefs.light = !prefs.light; savePrefs(); renderAll(); };
  $("fit").onclick = () => { fitView(); draw(); };
  $("zin").onclick = () => { zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1.3); draw(); };
  $("zout").onclick = () => { zoomAt(canvas.clientWidth / 2, canvas.clientHeight / 2, 1 / 1.3); draw(); };
  ($("dia") as HTMLInputElement).onchange = (e) => { prefs.dia = (e.target as HTMLInputElement).checked; savePrefs(); draw(); };
  $("png").onclick = () => exportPng();
  $("dxf").onclick = () => exportDxf();
  if (S.photo) {
    ($("phOp") as HTMLInputElement).oninput = (e) => { S.photo!.opacity = parseFloat((e.target as HTMLInputElement).value); prefs.photoOpacity = S.photo!.opacity; savePrefs(); draw(); };
    ($("phSc") as HTMLInputElement).oninput = (e) => { S.photo!.scale = parseFloat((e.target as HTMLInputElement).value); draw(); };
    ($("phRot") as HTMLInputElement).onchange = (e) => { S.photo!.rot = parseFloat((e.target as HTMLInputElement).value) || 0; draw(); };
    $("phMirror").onclick = () => { S.photo!.mirror = !S.photo!.mirror; draw(); };
    $("phDel").onclick = () => { S.photo = null; renderAll(); };
    document.querySelectorAll<HTMLButtonElement>("[data-mv]").forEach((b) => b.onclick = () => { const m = b.dataset.mv!; const d = m.endsWith("+") ? 10 : -10; if (m.startsWith("dx")) S.photo!.dx += d; else S.photo!.dy += d; draw(); });
  }
}

window.addEventListener("dragover", (e) => { if (appMode === "overlay") { e.preventDefault(); document.getElementById("layout")?.classList.add("drop-hint"); } });
window.addEventListener("dragleave", () => { document.getElementById("layout")?.classList.remove("drop-hint"); });
window.addEventListener("drop", (e) => {
  if (appMode !== "overlay") return;
  e.preventDefault();
  document.getElementById("layout")?.classList.remove("drop-hint");
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});
window.addEventListener("resize", () => {
  if (appMode === "img") { imgModeResize(); return; }
  if (!canvas || !canvas.isConnected) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (view.fitted && lastCanvasW && lastCanvasH && w > 0 && h > 0) {
    view.ox += (w - lastCanvasW) / 2;
    view.oy += (h - lastCanvasH) / 2;
  } else if (!view.fitted) {
    fitView();
  }
  lastCanvasW = w; lastCanvasH = h;
  draw();
});
renderAll();

// API de prueba (solo lectura de estado)
(window as unknown as { __ovl: unknown }).__ovl = {
  state: () => ({ dzAuto: S.dzAuto, dzFine: S.dzFine, flip: S.flip, rows: S.rows.map((r) => ({ no: r.no, spec: r.spec, stp: r.stp, formed: r.formed, status: r.status })), passes: S.passes.map((p) => ({ id: p.id, tool: p.tool })), alignInfo: S.alignInfo }),
  setTools: (t: ToolTable) => { prefs.tools = { ...prefs.tools, ...t }; savePrefs(); recompute(); renderAll(); },
  setDz: (dz: number) => { S.dzAuto = dz; S.dzFine = 0; recompute(false); renderAll(); },
  setPasses: (ids: number[]) => { for (const p of S.passes) S.passOn[p.id] = ids.includes(p.id); recompute(false); renderAll(); },
  img: imgModeDebug,
  mode: () => appMode,
  view: () => ({ ...view }),
  ovMode: () => ovMode ? { ...ovMode } : null,
};

function renderOvRealDimsHtml(): string {
  if (!S.profile) return "";
  const cur = measureZR(S.profile.loop);
  const tL = parseMm(S.dimTargetL), tMax = parseMm(S.dimTargetDMax), tMin = parseMm(S.dimTargetDMin);
  const warn = diffDimsWarning(cur, tL, tMax, tMin);
  const twoInfo = S.dimTwoPts.length === 2
    ? "Medido: ΔZ=" + Math.abs(S.dimTwoPts[1].z - S.dimTwoPts[0].z).toFixed(2) + " mm · ΔØ=" + (2 * Math.abs(S.dimTwoPts[1].r - S.dimTwoPts[0].r)).toFixed(2) + " mm"
    : "";
  return '<div class="ac-realdims" style="margin-top:10px;padding:8px;border:1px solid #334155;border-radius:8px">' +
    '<div class="small"><b>📐 Ajustar con medidas reales</b> <span style="opacity:.75">(no modifica el NC)</span></div>' +
    '<div class="small" id="stOvDims" style="margin:4px 0">Actual: L = <b>' + cur.length.toFixed(2) + '</b> mm · Ø máx = <b>' + cur.diaMax.toFixed(2) + '</b> mm · Ø mín = <b>' + cur.diaMin.toFixed(2) + '</b> mm</div>' +
    '<div class="row" style="flex-wrap:wrap;gap:6px;margin-top:4px">' +
      '<label class="small">Largo Z (mm) <input type="text" inputmode="decimal" id="ovDimL" style="width:78px" placeholder="' + cur.length.toFixed(1) + '" value="' + esc(S.dimTargetL) + '"></label>' +
      '<label class="small">Ø máx (mm) <input type="text" inputmode="decimal" id="ovDimDMax" style="width:78px" placeholder="' + cur.diaMax.toFixed(1) + '" value="' + esc(S.dimTargetDMax) + '"></label>' +
      '<label class="small">2.º Ø (mm) <input type="text" inputmode="decimal" id="ovDimDMin" style="width:74px" placeholder="opcional" value="' + esc(S.dimTargetDMin) + '"></label>' +
    '</div>' +
    '<div class="row" style="flex-wrap:wrap;gap:6px;margin-top:6px">' +
      '<button class="btn small" id="btnOvDimTwo" aria-pressed="false">📏 Medir 2 puntos ' + (S.dimTwoPts.length === 2 ? "✓" : S.dimTwoPts.length + "/2") + '</button>' +
      '<select id="ovDimAxis" class="sel"><option value="z" ' + (S.dimTwoAxis === "z" ? "selected" : "") + '>Cota en Z</option><option value="dia" ' + (S.dimTwoAxis === "dia" ? "selected" : "") + '>Cota en Ø</option><option value="both" ' + (S.dimTwoAxis === "both" ? "selected" : "") + '>Ambos</option></select>' +
      (S.dimTwoPts.length === 2 ? '<input type="text" inputmode="decimal" id="ovDimTwoMm" style="width:74px" placeholder="mm reales" value="' + esc(S.dimTwoMm) + '">' : '') +
    '</div>' +
    (twoInfo ? '<div class="small" style="margin-top:4px;opacity:.85">' + esc(twoInfo) + '</div>' : '') +
    (warn ? '<div class="small" style="margin-top:4px;color:#f59e0b">' + esc(warn) + '</div>' : '') +
    (S.dimStatus ? '<div class="small" id="stOvDimApply" style="margin-top:4px;color:#4ade80">' + esc(S.dimStatus) + '</div>' : '') +
    '<div class="row" style="gap:6px;margin-top:6px">' +
      '<button class="btn primary small" id="btnOvDimApply">✓ Aplicar medidas</button>' +
      '<button class="btn small" id="btnOvDimReset" ' + (isIdentityAdjust(S.dimAdj) ? "disabled" : "") + '>↺ Restablecer medidas</button>' +
    '</div>' +
  '</div>';
}

function bindAcomodoOverlay() {
  const on = (id: string, fn: () => void) => { const b = document.getElementById(id); if (b) (b as HTMLButtonElement).onclick = fn; };
  on("btnAcAuto", () => acomodarOverlay());
  on("btnAcFix", () => acomodarOverlay());
  on("btnAcDrag", () => startOvMode("drag"));
  on("btnAcTwo", () => startOvMode("two"));
  on("btnOvDimTwo", () => startOvMode("measure"));
  const iL = document.getElementById("ovDimL") as HTMLInputElement | null; if (iL) iL.oninput = () => { S.dimTargetL = iL.value; };
  const iMax = document.getElementById("ovDimDMax") as HTMLInputElement | null; if (iMax) iMax.oninput = () => { S.dimTargetDMax = iMax.value; };
  const iMin = document.getElementById("ovDimDMin") as HTMLInputElement | null; if (iMin) iMin.oninput = () => { S.dimTargetDMin = iMin.value; };
  const iTwo = document.getElementById("ovDimTwoMm") as HTMLInputElement | null; if (iTwo) iTwo.oninput = () => { S.dimTwoMm = iTwo.value; };
  const iAx = document.getElementById("ovDimAxis") as HTMLSelectElement | null; if (iAx) iAx.onchange = () => { S.dimTwoAxis = iAx.value as "z" | "dia" | "both"; };
  on("btnOvDimApply", () => {
    if (!S.profile) return;
    const cur = measureZR(S.profile.loop);
    const tTwo = parseMm(S.dimTwoMm);
    const twoPt = S.dimTwoPts.length === 2 && tTwo ? { a: S.dimTwoPts[0], b: S.dimTwoPts[1], realMm: tTwo, axis: S.dimTwoAxis } : undefined;
    const res = computeDimAdjust({ prev: S.dimAdj, current: cur, targetLength: parseMm(S.dimTargetL), targetDiaMax: parseMm(S.dimTargetDMax), targetDiaMin: parseMm(S.dimTargetDMin), twoPt });
    if (!res.ok) { S.dimStatus = res.summary; renderAll(); return; }
    S.dimAdj = res.adj;
    S.dimStatus = res.summary + (res.warning ? " " + res.warning : "");
    S.dimTwoPts = []; S.dimTwoMm = "";
    rebuildProfile(); recompute(false); view.fitted = false; renderAll();
  });
  on("btnOvDimReset", () => {
    S.dimAdj = { ...IDENTITY_ADJUST }; S.dimTwoPts = []; S.dimTwoMm = "";
    S.dimStatus = "Medidas restablecidas al DXF/STP original.";
    rebuildProfile(); recompute(false); view.fitted = false; renderAll();
  });
  const role = document.getElementById("acRole") as HTMLSelectElement | null;
  if (role) role.onchange = () => { S.role = (role.value === "mandril" || role.value === "casting") ? role.value : "rin"; S.roleManual = true; if (S.profile && S.sim) acomodarOverlay(); else { recompute(false); renderAll(); } };
  const ym = document.getElementById("acYMode") as HTMLSelectElement | null;
  if (ym) ym.onchange = () => {
    S.yMode = ym.value === "radius" ? "radius" : "diameter";
    if (S.dxfText) { try { S.baseProfile = profileFromDxf(S.dxfText, S.yMode, 0); rebuildProfile(); } catch { /* */ } }
    recompute(false); view.fitted = false; renderAll();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-acdz]").forEach((b) => b.onclick = () => nudgeOverlay(parseFloat(b.dataset.acdz!), 0));
  document.querySelectorAll<HTMLButtonElement>("[data-acdr]").forEach((b) => b.onclick = () => nudgeOverlay(0, parseFloat(b.dataset.acdr!)));
}

function restoreOvHud() {
  if (!ovMode || !ovHud || !canvas || !canvas.isConnected) return;
  mountOvHud();
  ovHud.hidden = false;
  canvas.classList.add(ovMode.kind === "drag" ? "ac-drag" : "ac-tap");
  const btnId = ovMode.kind === "drag" ? "btnAcDrag" : ovMode.kind === "measure" ? "btnOvDimTwo" : "btnAcTwo";
  const b = document.getElementById(btnId);
  if (b) { b.classList.add("on"); b.setAttribute("aria-pressed", "true"); }
  updateOvHud();
}

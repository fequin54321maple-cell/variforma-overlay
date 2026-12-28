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
  if (S.profile) {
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
  } else { S.samples = []; S.ft = []; S.rows = []; }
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
  if (S.profile) for (const p of S.profile.loop) add({ z: mapZ(p.z), r: p.r });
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
    const m = (p: P2) => ({ z: mapZ(p.z), r: p.r });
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
      s += " · Espesor CAD " + (Number.isFinite(f.tStp) ? f.tStp.toFixed(2) : "—");
      s += " · Formado " + (Number.isFinite(f.tFormed) ? f.tFormed.toFixed(2) : "—");
      if (Number.isFinite(f.tStp) && Number.isFinite(f.tFormed)) { const d = f.tFormed - f.tStp; s += " · Sobrante " + (d >= 0 ? "+" : "") + d.toFixed(2) + " mm"; }
    }
  }
  return s;
}

// ---------------- interacción canvas ----------------
const pointers = new Map<number, { x: number; y: number }>();
let pinchDist = 0;
function setupCanvas() {
  const pos = (e: PointerEvent | WheelEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, pos(e)); if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y); } });
  canvas.addEventListener("pointermove", (e) => {
    const p = pos(e);
    if (pointers.has(e.pointerId)) {
      const prev = pointers.get(e.pointerId)!;
      if (pointers.size === 1) {
        if (e.shiftKey && S.photo) { S.photo.dx += p.x - prev.x; S.photo.dy += p.y - prev.y; }
        else { view.ox += p.x - prev.x; view.oy += p.y - prev.y; }
      }
      pointers.set(e.pointerId, p);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchDist);
        pinchDist = d;
      }
    }
    S.cursor = { z: invX(p.x), r: invY(p.y) };
    draw(); updateReadout();
  });
  const end = (e: PointerEvent) => { pointers.delete(e.pointerId); pinchDist = 0; };
  canvas.addEventListener("pointerup", end); canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("pointerleave", () => { S.cursor = null; draw(); updateReadout(); });
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); draw(); }, { passive: false });
  canvas.addEventListener("dblclick", () => { fitView(); draw(); });
}
function zoomAt(x: number, y: number, k: number) {
  k = Math.max(0.2, Math.min(5, k));
  const z = invX(x), r = invY(y);
  view.scale *= k;
  view.ox = x - z * view.scale; view.oy = y + r * view.scale;
}

// ---------------- carga de archivos ----------------
async function loadStep(file: File) {
  try {
    const t0 = performance.now();
    const prof = extractStepProfile(await file.text());
    S.profile = prof; S.profileName = file.name;
    S.messages = prof.warnings.map((w) => ({ kind: "info" as const, text: w }));
    S.messages.push({ kind: "info", text: "STP leído en " + (performance.now() - t0).toFixed(0) + " ms · Ø máx " + prof.stats.odMax.toFixed(2) });
    if (S.sim) autoAlign();
    recompute(); view.fitted = false; renderAll();
  } catch (e) { S.messages = [{ kind: "err", text: "No se pudo leer el STP: " + (e as Error).message }]; renderAll(); }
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
    if (S.profile) autoAlign();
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
    else if (/\.(ncd|nc|txt|cnc|tap)$/.test(n)) loadNc(f);
    else if (/\.(xls|xlsx|xlsm)$/.test(n)) loadXls(f);
    else if (f.type.startsWith("image/")) loadPhoto(f);
    else S.messages = [{ kind: "err", text: "Tipo de archivo no reconocido: " + f.name }];
  }
}

function loadDemo() {
  S.profile = demoProfile(); S.profileName = "Demo genérica (perfil inventado)";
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
  const b = document.getElementById("modeImg"); if (b) b.onclick = () => { if (appMode !== "img") { appMode = "img"; renderAll(); } };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const fmt = (v: number | null | undefined, d = 2) => (v == null || !Number.isFinite(v) ? "—" : v.toFixed(d));
const statusTxt = (s: StationRow["status"]) => ({ ok: "OK", warn: "Alerta", bad: "Revisar", na: "—" }[s]);

function renderAll() {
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
          <label class="file ${S.profile ? "loaded" : ""}"><span class="t">📐 Perfil .stp / .step</span><span class="n">${esc(S.profileName || "Toca o arrastra aquí")}</span><input type="file" id="fStep" accept=".stp,.step,.STP,.STEP" /></label>
          <label class="file ${S.sim ? "loaded" : ""}"><span class="t">⚙ Programa .ncd / .nc</span><span class="n">${esc(S.ncName || "Toca o arrastra aquí")}</span><input type="file" id="fNc" accept=".ncd,.nc,.txt,.NCD,.NC,.TXT" /></label>
          <label class="file ${S.specName ? "loaded" : ""}"><span class="t">📊 Hoja .xls / .xlsx</span><span class="n">${esc(S.specName || "Opcional: cotas ①–⑪")}</span><input type="file" id="fXls" accept=".xls,.xlsx,.xlsm" /></label>
          <label class="file ${S.photo ? "loaded" : ""}"><span class="t">🖼 Foto plantilla</span><span class="n">${S.photo ? "Cargada" : "Opcional"}</span><input type="file" id="fImg" accept="image/*" /></label>
        </div>
        <div id="msgs">${S.messages.map((m) => `<div class="msg ${m.kind}" style="margin-top:8px">${esc(m.text)}</div>`).join("")}</div>
      </section>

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
          <span style="--c:${prefs.light ? LIGHT.outer : DARK.outer}">STP exterior</span>
          <span style="--c:${prefs.light ? LIGHT.inner : DARK.inner}">STP interior (mandril)</span>
          <span style="--c:${prefs.light ? LIGHT.env : DARK.env}">Envolvente formada (rodillo)</span>
          <span style="--c:#60a5fa">Centros NC (punteado)</span>
        </div>
      </div>
      <section class="panel" style="margin-top:10px">
        <h2>Comparativa ①–⑪ · STP vs formado vs mínimo</h2>
        <div class="scroll"><table id="cmp"><thead><tr><th class="l">Cota</th><th>Mínimo</th><th>STP</th><th>Formado</th><th>Sobrante</th><th>Estado</th><th class="l">Nota</th></tr></thead><tbody>
        ${S.rows.length ? S.rows.map((r) => `<tr><td class="l">${r.label} ${esc(r.name)}</td><td>${r.spec == null ? "—" : (r.kind === "od" ? "≥ Ø" : r.kind === "thick" ? "≥ " : "") + fmt(r.spec)}</td><td>${r.kind === "od" && r.stp != null ? "Ø" : ""}${fmt(r.stp)}</td><td>${r.kind === "od" && r.formed != null ? "Ø" : ""}${fmt(r.formed)}</td><td>${r.surplus == null ? "—" : (r.surplus >= 0 ? "+" : "") + fmt(r.surplus)}</td><td><span class="st ${r.status}">${statusTxt(r.status)}</span></td><td class="l small muted">${esc(r.note)}</td></tr>`).join("") : `<tr><td colspan="7" class="l muted">Carga un STP (o la demo) para calcular la tabla.</td></tr>`}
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
  $("autoAlign").onclick = () => { autoAlign(); recompute(false); renderAll(); };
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
  // arrastrar y soltar
  const lay = $("layout");
  window.addEventListener("dragover", (e) => { e.preventDefault(); lay.classList.add("drop-hint"); });
  window.addEventListener("dragleave", () => lay.classList.remove("drop-hint"));
  window.addEventListener("drop", (e) => { e.preventDefault(); lay.classList.remove("drop-hint"); if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files); });
}

window.addEventListener("resize", () => { if (appMode === "img") { imgModeResize(); return; } view.fitted = false; draw(); });
renderAll();

// API de prueba (solo lectura de estado)
(window as unknown as { __ovl: unknown }).__ovl = {
  state: () => ({ dzAuto: S.dzAuto, dzFine: S.dzFine, flip: S.flip, rows: S.rows.map((r) => ({ no: r.no, spec: r.spec, stp: r.stp, formed: r.formed, status: r.status })), passes: S.passes.map((p) => ({ id: p.id, tool: p.tool })), alignInfo: S.alignInfo }),
  setTools: (t: ToolTable) => { prefs.tools = { ...prefs.tools, ...t }; savePrefs(); recompute(); renderAll(); },
  setDz: (dz: number) => { S.dzAuto = dz; S.dzFine = 0; recompute(false); renderAll(); },
  setPasses: (ids: number[]) => { for (const p of S.passes) S.passOn[p.id] = ids.includes(p.id); recompute(false); renderAll(); },
  img: imgModeDebug,
  mode: () => appMode,
};

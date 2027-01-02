// Asistente "✏️ Plano (PDF / Imagen) → DXF 1:1". Todo se procesa localmente.
import { buildDxf } from "./core/export";
import { saveFile } from "./core/saveFile";
import { imgToZR, zrToImg, pxPerMmFrom, pxPerMmAxis, isNearlyAxis, toGray, snapToLine, calibDirs, type IP, type ZR, type Calib, type Gray } from "./core/imgdxf";
import { IDENTITY_ADJUST, isIdentityAdjust, measureZR, applyDimAdjust, computeDimAdjust, diffDimsWarning, parseMm, type DimAdjust } from "./core/realDims";
import { edgeMask, magicWand, smoothContour, type WandOptions } from "./core/magicWand";
import { makeCanvas, openImage, openPdf, releaseCanvas, renderPdfPage, type LocalPdf } from "./pdfLoader";
import "./imgMode.css";

export interface StpSource { name: string; inner: ZR[] }
interface TracePt { img?: IP; mm?: ZR }
type Closed = "no" | "inicio" | "eje";
type Tool = "crop" | "scale" | "scaleR" | "origin" | "measure2" | "magic" | "wall" | "erase" | "manual" | "pan";
interface Rect { x: number; y: number; w: number; h: number }
interface Stroke { kind: "wall" | "erase"; pts: IP[]; width: number }
interface Snapshot {
  pts: TracePt[]; closed: Closed; strokes: Stroke[]; mask: Uint8Array | null;
  raw: IP[] | null; seeds: IP[];
}

const M = {
  step: 1 as 1 | 2 | 3 | 4,
  tool: "pan" as Tool,
  full: null as HTMLCanvasElement | null,
  work: null as HTMLCanvasElement | null,
  crop: { x: 0, y: 0, w: 1, h: 1 } as Rect,
  imgName: "",
  gray: null as Gray | null,
  scalePts: [] as IP[],
  knownMm: "",
  halfDia: false,
  scalePtsR: [] as IP[],
  knownMmR: "",
  halfDiaR: true,
  dimAdj: { ...IDENTITY_ADJUST } as DimAdjust,
  dimTargetL: "",
  dimTargetDMax: "",
  dimTargetDMin: "",
  dimTwoPts: [] as IP[],
  dimTwoMm: "",
  dimTwoAxis: "z" as "z" | "dia" | "both",
  dimStatus: "",
  origin: null as IP | null,
  rot: 0, flipZ: false, flipR: false,
  piece: "mandril" as "mandril" | "preforma",
  magnet: true,
  pts: [] as TracePt[],
  undo: [] as Snapshot[],
  closed: "no" as Closed,
  cadOnly: false,
  msg: "",
  msgKind: "info" as "info" | "err",
  view: { s: 1, ox: 0, oy: 0, fitted: false },
  threshold: 130,
  ignoreHatch: true,
  cleanEdges: true,
  gap: 2,
  smoothMm: 0.1,
  eraseSize: 14,
  addZone: false,
  mask: null as Uint8Array | null,
  raw: null as IP[] | null,
  seeds: [] as IP[],
  strokes: [] as Stroke[],
  busy: false,
  pdfPage: 1,
};

let pdf: LocalPdf | null = null;
let loadSeq = 0;
let cache: { key: string; edges: Uint8Array } | null = null;
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let stpGetter: () => StpSource | null = () => null;
let observer: ResizeObserver | null = null;
let frame = 0;
let loupe: { at: IP; mark: IP | null } | null = null;
let preview: { a: IP; b: IP; pts: IP[] } | null = null;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const f2 = (v: number) => Number.isFinite(v) ? v.toFixed(2) : "—";
const copy = (p: IP): IP => ({ x: p.x, y: p.y });

function knownMmNum(): number { return parseFloat(M.knownMm.replace(",", ".")); }
function knownMmRNum(): number { return parseFloat(M.knownMmR.replace(",", ".")); }
function pxPerMm(): number | null {
  if (M.scalePts.length < 2) return null;
  const mm = M.halfDia ? knownMmNum() / 2 : knownMmNum();
  const { zd, rd } = calibDirs(M);
  const a = M.scalePts[0], b = M.scalePts[1];
  // Proyecta al eje Z u Ø si el trazo está dentro de 20° para evitar error por toque diagonal.
  let k: number | null;
  if (isNearlyAxis(a, b, zd)) k = pxPerMmAxis(a, b, mm, zd);
  else if (isNearlyAxis(a, b, rd)) k = pxPerMmAxis(a, b, mm, rd);
  else k = pxPerMmFrom(a, b, mm);
  return k && Number.isFinite(k) ? k : null;
}
function pxPerMmR(): number | null {
  if (M.scalePtsR.length < 2) return null;
  const mm = M.halfDiaR ? knownMmRNum() / 2 : knownMmRNum();
  const { rd } = calibDirs(M);
  const k = pxPerMmAxis(M.scalePtsR[0], M.scalePtsR[1], mm, rd);
  return k && Number.isFinite(k) ? k : null;
}
function scaleDiffPct(): number | null {
  const kz = pxPerMm(), kr = pxPerMmR();
  if (!kz || !kr) return null;
  return Math.abs(kz / kr - 1) * 100;
}
function scale1DiagonalWarn(): boolean {
  if (M.scalePts.length < 2) return false;
  const { zd, rd } = calibDirs(M);
  return !isNearlyAxis(M.scalePts[0], M.scalePts[1], zd) && !isNearlyAxis(M.scalePts[0], M.scalePts[1], rd);
}
function calib(): Calib | null {
  const k = pxPerMm();
  const kr = pxPerMmR();
  return k && M.origin ? { pxPerMm: k, pxPerMmR: kr || undefined, origin: M.origin, rot: M.rot, flipZ: M.flipZ, flipR: M.flipR } : null;
}
function ptZR(p: TracePt): ZR | null {
  if (p.mm) return p.mm;
  const c = calib();
  return c && p.img ? imgToZR(p.img, c) : null;
}
function ptImg(p: TracePt): IP | null {
  if (p.img) return p.img;
  const c = calib();
  return c && p.mm ? zrToImg(p.mm, c) : null;
}
function setMsg(text: string, kind: "info" | "err" = "info") { M.msg = text; M.msgKind = kind; }

/** true si la mayoría del contorno quedó debajo del eje (r < 0). */
export function contourBelowAxis(): boolean {
  let neg = 0, pos = 0;
  for (const p of M.pts) { const q = ptZR(p); if (!q) continue; if (q.r < -0.5) neg++; else if (q.r > 0.5) pos++; }
  return neg > pos;
}
export function contourCrossesAxis(): boolean {
  let rMin = Infinity, rMax = -Infinity;
  for (const p of M.pts) { const q = ptZR(p); if (!q) continue; if (q.r < rMin) rMin = q.r; if (q.r > rMax) rMax = q.r; }
  return rMin < -15 && rMax > 15;
}
export function contourZR(): ZR[] {
  const raw: ZR[] = [];
  const up = contourBelowAxis() ? -1 : 1; // el perfil sale siempre arriba del eje
  for (const p of M.pts) { const q = ptZR(p); if (q) raw.push({ z: q.z, r: up * q.r }); }
  const out = applyDimAdjust(raw, M.dimAdj);
  if (out.length >= 2 && M.closed === "inicio") out.push({ ...out[0] });
  if (out.length >= 2 && M.closed === "eje") {
    const a = out[0], b = out[out.length - 1];
    out.push({ z: b.z, r: 0 }, { z: a.z, r: 0 }, { ...a });
  }
  return out;
}
export function contourDxf(): string {
  const layer = M.piece === "mandril" ? "MANDRIL" : "PREFORMA";
  return buildDxf([{ layer, pts: contourZR(), closed: M.closed !== "no" }], { diameter: true });
}
function dimensions() {
  const d = measureZR(contourZR());
  return { zMin: d.zMin, zMax: d.zMax, length: d.length, diameter: d.diaMax, diaMin: d.diaMin };
}
function summary(): string {
  if (!M.pts.length) return "0 vértices · Z: — · Ø máx: —";
  if (!contourZR().length) return M.pts.length + " vértices · falta calibrar para ver mm";
  const d = dimensions();
  let t = M.pts.length + " vértices · L=" + f2(d.length) + " mm (Z " + f2(d.zMin) + "→" + f2(d.zMax) + ") · Ø máx " + f2(d.diameter) + " mm · Ø mín " + f2(d.diaMin) + " mm";
  if (!isIdentityAdjust(M.dimAdj)) t += " · [Ajustado: Z×" + M.dimAdj.scaleZ.toFixed(3) + " Ø×" + M.dimAdj.scaleR.toFixed(3) + "]";
  if (contourCrossesAxis()) t += " · ⚠ El contorno cruza ambos lados del eje (sección completa): traza solo una mitad desde la línea de centro";
  else if (contourBelowAxis()) t += " · perfil debajo del eje: se guardará arriba";
  if (d.diameter < 80 || d.diameter > 900) t += " · ⚠ Ø improbable: revisa la cota o usa Ajustar con medidas reales";
  return t;
}

function snapshot(): Snapshot {
  return {
    pts: M.pts.map(p => ({ ...p })), closed: M.closed, strokes: M.strokes.slice(),
    mask: M.mask, raw: M.raw, seeds: M.seeds.map(copy),
  };
}
function pushUndo() {
  M.undo.push(snapshot());
  const pixels = M.crop.w * M.crop.h;
  const limit = pixels > 4_000_000 ? 4 : pixels > 1_500_000 ? 8 : 20;
  while (M.undo.length > limit) M.undo.shift();
}

// ---------------- imagen y recorte ----------------
function fullRect(): Rect { return { x: 0, y: 0, w: M.full?.width || 1, h: M.full?.height || 1 }; }
function visibleRect(): Rect { return M.tool === "crop" ? fullRect() : M.crop; }
function isCropped(): boolean {
  return !!M.full && (M.crop.x !== 0 || M.crop.y !== 0 || M.crop.w !== M.full.width || M.crop.h !== M.full.height);
}
function paintStroke(c: CanvasRenderingContext2D, s: Stroke, color: string) {
  if (!s.pts.length) return;
  c.save();
  c.strokeStyle = color; c.fillStyle = color; c.lineWidth = s.width;
  c.lineCap = "round"; c.lineJoin = "round";
  if (s.pts.length === 1) {
    c.beginPath(); c.arc(s.pts[0].x, s.pts[0].y, s.width / 2, 0, Math.PI * 2); c.fill();
  } else {
    c.beginPath(); c.moveTo(s.pts[0].x, s.pts[0].y);
    for (let i = 1; i < s.pts.length; i++) c.lineTo(s.pts[i].x, s.pts[i].y);
    c.stroke();
  }
  c.restore();
}
function rebuildWorking() {
  if (!M.full) return;
  const r = M.crop;
  if (!M.work || M.work.width !== r.w || M.work.height !== r.h) {
    releaseCanvas(M.work);
    M.work = makeCanvas(r.w, r.h);
  }
  const c = M.work.getContext("2d", { willReadFrequently: true })!;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.drawImage(M.full, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  c.save(); c.translate(-r.x, -r.y);
  for (const s of M.strokes) paintStroke(c, s, s.kind === "wall" ? "#000" : "#fff");
  c.restore();
  const d = c.getImageData(0, 0, r.w, r.h);
  M.gray = toGray(d.data, r.w, r.h);
  cache = null;
}
function clearTrace() {
  M.pts = []; M.closed = "no"; M.mask = null; M.raw = null; M.seeds = [];
}
function useCanvas(c: HTMLCanvasElement, name: string, demo = false) {
  releaseCanvas(M.work); releaseCanvas(M.full);
  M.work = null; M.full = c; M.imgName = name;
  M.crop = fullRect();
  M.scalePts = []; M.origin = null; M.knownMm = "";
  M.rot = 0; M.flipZ = false; M.flipR = false;
  clearTrace(); M.strokes = []; M.undo = []; M.addZone = false; M.cadOnly = false;
  preview = null; loupe = null; lastTap = null;
  rebuildWorking();
  M.step = 1; M.tool = "crop";
  setMsg("Arrastra un recuadro alrededor del Mandril o la Sección A-A, o pulsa «Usar imagen completa».");
  if (demo) {
    M.scalePts = [{ x: DEMO.x, y: DEMO.dimY }, { x: DEMO.x + 235 * DEMO.k, y: DEMO.dimY }];
    M.knownMm = "235";
    M.origin = { x: DEMO.x, y: DEMO.axis };
    M.step = 3; M.tool = "magic";
    setMsg("Plano de práctica ya calibrado a 235 mm. Toca una vez dentro del mandril con la 🪄 Varita Mágica.");
  }
  M.view.fitted = false;
  renderAllLocal();
}

async function destroyPdf(p: LocalPdf | null) {
  if (p) { try { await p.task.destroy(); } catch { /* ya cerrado */ } }
}
async function loadFile(file: File) {
  const seq = ++loadSeq;
  M.busy = true; setMsg("Abriendo " + file.name + "…"); renderAllLocal();
  let nextPdf: LocalPdf | null = null;
  try {
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    const signature = new TextDecoder("latin1").decode(head).includes("%PDF-");
    const isPdf = signature || file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    let c: HTMLCanvasElement;
    if (isPdf) {
      nextPdf = await openPdf(file);
      c = await renderPdfPage(nextPdf, 1);
    } else c = await openImage(file);
    if (seq !== loadSeq) { releaseCanvas(c); await destroyPdf(nextPdf); return; }
    const old = pdf; pdf = nextPdf; nextPdf = null;
    M.pdfPage = 1;
    useCanvas(c, file.name);
    void destroyPdf(old);
  } catch (e) {
    await destroyPdf(nextPdf);
    if (seq === loadSeq) {
      const err = e as Error;
      const password = err?.name === "PasswordException";
      setMsg(password ? "Este PDF tiene contraseña. Abre una copia sin contraseña." : "No se pudo abrir el archivo: " + (err?.message || String(e)), "err");
    }
  } finally {
    if (seq === loadSeq) { M.busy = false; renderAllLocal(); }
  }
}
async function changePage(n: number) {
  if (!pdf || n < 1 || n > pdf.doc.numPages || M.busy) return;
  const seq = ++loadSeq;
  M.busy = true; setMsg("Renderizando página " + n + "…"); renderAllLocal();
  try {
    const c = await renderPdfPage(pdf, n);
    if (seq !== loadSeq) { releaseCanvas(c); return; }
    M.pdfPage = n;
    useCanvas(c, M.imgName);
  } catch (e) {
    if (seq === loadSeq) setMsg("No se pudo renderizar la página: " + (e as Error).message, "err");
  } finally {
    if (seq === loadSeq) { M.busy = false; renderAllLocal(); }
  }
}

function applyCrop(r: Rect) {
  if (!M.full) return;
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  const x2 = Math.min(M.full.width, Math.ceil(r.x + r.w));
  const y2 = Math.min(M.full.height, Math.ceil(r.y + r.h));
  if (x2 - x < 10 || y2 - y < 10) {
    setMsg("El recorte es demasiado pequeño. Arrastra un recuadro que rodee toda la pieza.", "err");
    renderAllLocal(); return;
  }
  const changed = x !== M.crop.x || y !== M.crop.y || x2 - x !== M.crop.w || y2 - y !== M.crop.h;
  M.crop = { x, y, w: x2 - x, h: y2 - y };
  if (changed) {
    clearTrace(); M.strokes = []; M.undo = []; M.addZone = false;
    rebuildWorking();
  }
  M.cadOnly = false;
  if (calib()) {
    M.step = 3; M.tool = "magic";
    setMsg("Sección lista. La calibración se conserva. Toca dentro de la pieza con la Varita Mágica.");
  } else {
    M.step = 2; M.tool = M.scalePts.length === 2 ? "origin" : "scale";
    setMsg(M.tool === "scale" ? "Marca con un toque los 2 extremos de una cota conocida." : "Marca el origen Z=0, X=0 sobre la línea de centro.");
  }
  M.view.fitted = false;
  renderAllLocal();
}

// ---------------- varita ----------------
function options(): WandOptions {
  return {
    threshold: M.threshold, ignoreHatch: M.ignoreHatch, cleanEdges: M.cleanEdges,
    gap: M.gap, smoothMm: M.smoothMm, pxPerMm: pxPerMm() || 1,
  };
}
function runWand(p: IP, add: boolean) {
  if (!M.gray || !M.full) return;
  if (!calib()) {
    M.step = 2; M.tool = M.scalePts.length === 2 ? "origin" : "scale";
    setMsg("Primero calibra la cota y marca el origen Z=0, X=0.", "err");
    renderAllLocal(); return;
  }
  const local = { x: p.x - M.crop.x, y: p.y - M.crop.y };
  try {
    const o = options();
    const key = [o.threshold, o.ignoreHatch, o.gap].join("|");
    if (!cache || cache.key !== key) cache = { key, edges: edgeMask(M.gray, o) };
    const previous = add ? M.mask : null;
    const res = magicWand(M.gray, cache.edges, local, o, previous);
    if (!res.ok) { setMsg(res.error, "err"); renderAllLocal(); return; }
    pushUndo();
    const shift = (q: IP): IP => ({ x: q.x + M.crop.x, y: q.y + M.crop.y });
    M.mask = res.mask;
    M.raw = res.raw.map(shift);
    M.pts = res.contour.map(q => ({ img: shift(q) }));
    M.seeds = previous ? [...M.seeds, copy(p)] : [copy(p)];
    M.closed = "inicio";
    M.addZone = false;
    setMsg(previous ? "Zona sumada al contorno." : "Contorno cerrado detectado. Revisa las medidas y guarda el DXF.");
  } catch (e) {
    setMsg("No se pudo extraer el contorno: " + (e as Error).message + ". Prueba recortando una sección más pequeña.", "err");
  }
  renderAllLocal();
}

function reapplyDetection() {
  cache = null;
  if (!M.mask || !M.seeds.length || !M.gray) { renderAllLocal(); return; }
  const o = options();
  try {
    const edges = edgeMask(M.gray, o);
    cache = { key: [o.threshold, o.ignoreHatch, o.gap].join("|"), edges };
    let mask: Uint8Array | null = null;
    let last: ReturnType<typeof magicWand> | null = null;
    for (const p of M.seeds) {
      last = magicWand(M.gray, edges, { x: p.x - M.crop.x, y: p.y - M.crop.y }, o, mask);
      if (!last.ok) { setMsg(last.error + ". Se conserva el contorno anterior.", "err"); renderAllLocal(); return; }
      mask = last.mask;
    }
    if (last && last.ok) {
      pushUndo();
      M.mask = last.mask;
      M.raw = last.raw.map(q => ({ x: q.x + M.crop.x, y: q.y + M.crop.y }));
      M.pts = last.contour.map(q => ({ img: { x: q.x + M.crop.x, y: q.y + M.crop.y } }));
      M.closed = "inicio";
      setMsg("Contorno actualizado con los nuevos ajustes.");
    }
  } catch (e) { setMsg("No se pudo actualizar: " + (e as Error).message, "err"); }
  renderAllLocal();
}

// ---------------- práctica ----------------
const DEMO = { x: 130, axis: 700, k: 4, dimY: 90 };
const DEMO_PROFILE: [number, number][] = [
  [0, 45], [0, 95], [18, 95], [18, 110], [65, 110], [65, 130],
  [125, 130], [140, 140], [180, 140], [180, 115], [215, 115],
  [235, 100], [235, 45], [185, 45], [185, 55], [50, 55], [50, 45],
];
function demoCanvas(): HTMLCanvasElement {
  const cv = makeCanvas(1200, 760);
  const c = cv.getContext("2d")!;
  const { x: X, axis: A, k } = DEMO;
  const P = ([z, r]: [number, number]): IP => ({ x: X + z * k, y: A - r * k });
  c.fillStyle = "#111"; c.font = "bold 25px sans-serif";
  c.fillText("PLANO DE PRÁCTICA · MANDRIL ESCALONADO", 60, 42);

  const path = () => {
    c.beginPath();
    DEMO_PROFILE.forEach((q, i) => { const p = P(q); if (i) c.lineTo(p.x, p.y); else c.moveTo(p.x, p.y); });
    c.closePath();
  };
  c.save(); path(); c.clip();
  c.strokeStyle = "#b4b4b4"; c.lineWidth = 2;
  for (let x = -800; x < 1400; x += 24) {
    c.beginPath(); c.moveTo(x, 760); c.lineTo(x + 760, 0); c.stroke();
  }
  c.restore();
  path(); c.strokeStyle = "#111"; c.lineWidth = 4; c.lineJoin = "miter"; c.stroke();

  c.save(); c.strokeStyle = "#555"; c.lineWidth = 1.5; c.setLineDash([28, 8, 5, 8]);
  c.beginPath(); c.moveTo(65, A); c.lineTo(1135, A); c.stroke(); c.restore();
  c.fillStyle = "#333"; c.font = "18px sans-serif"; c.fillText("LÍNEA DE CENTRO", 70, A + 30);

  const y = DEMO.dimY, x1 = X, x2 = X + 235 * k;
  c.strokeStyle = "#333"; c.fillStyle = "#111"; c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(x1, y); c.lineTo(x2, y);
  c.moveTo(x1, y - 15); c.lineTo(x1, A - 95 * k - 12);
  c.moveTo(x2, y - 15); c.lineTo(x2, A - 100 * k - 12);
  c.stroke();
  for (const [x, dir] of [[x1, 1], [x2, -1]]) {
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + dir * 14, y - 5); c.lineTo(x + dir * 14, y + 5); c.closePath(); c.fill();
  }
  c.fillStyle = "#fff"; c.fillRect(535, y - 17, 130, 30);
  c.fillStyle = "#111"; c.font = "bold 23px sans-serif"; c.textAlign = "center";
  c.fillText("235 mm", 600, y + 7);
  c.textAlign = "start";

  const dx = 1110;
  c.beginPath(); c.moveTo(dx, A); c.lineTo(dx, A - 140 * k);
  c.moveTo(X + 180 * k + 12, A - 140 * k); c.lineTo(dx + 12, A - 140 * k); c.stroke();
  c.save(); c.translate(dx - 10, A - 70 * k); c.rotate(-Math.PI / 2);
  c.font = "bold 21px sans-serif"; c.textAlign = "center"; c.fillText("Ø 280 mm", 0, 0); c.restore();
  return cv;
}


// ---------------- vista ----------------
const W = () => canvas?.clientWidth || 1;
const H = () => canvas?.clientHeight || 1;
const toScreen = (p: IP): IP => ({ x: M.view.ox + p.x * M.view.s, y: M.view.oy + p.y * M.view.s });
const toImg = (p: IP): IP => ({ x: (p.x - M.view.ox) / M.view.s, y: (p.y - M.view.oy) / M.view.s });

function fitView() {
  if (!M.full || !canvas) return;
  const r = visibleRect(), pad = 12;
  const s = Math.min((W() - 2 * pad) / r.w, (H() - 2 * pad) / r.h);
  M.view.s = s > 0 ? s : 1;
  M.view.ox = (W() - r.w * M.view.s) / 2 - r.x * M.view.s;
  M.view.oy = (H() - r.h * M.view.s) / 2 - r.y * M.view.s;
  M.view.fitted = true;
}
function zoomAt(x: number, y: number, k: number) {
  const ns = Math.max(0.015, Math.min(40, M.view.s * k));
  const kk = ns / M.view.s;
  M.view.ox = x - (x - M.view.ox) * kk;
  M.view.oy = y - (y - M.view.oy) * kk;
  M.view.s = ns;
}
function scheduleDraw() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; draw(); });
}
function marker(p: IP, color: string, label = "", radius = 6) {
  ctx.save();
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 4.5;
  ctx.beginPath(); ctx.arc(p.x, p.y, radius, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(p.x, p.y, radius, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2); ctx.fill();
  if (label) textLabel(label, p.x + radius + 4, p.y - radius - 3, color);
  ctx.restore();
}
function textLabel(t: string, x: number, y: number, color: string) {
  ctx.save(); ctx.font = "bold 12px system-ui"; ctx.textAlign = "start";
  ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.92)"; ctx.strokeText(t, x, y);
  ctx.fillStyle = color; ctx.fillText(t, x, y); ctx.restore();
}
function arrow(o: IP, d: IP, color: string, label: string) {
  const len = 55, e = { x: o.x + d.x * len, y: o.y + d.y * len };
  ctx.save(); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(e.x, e.y); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(e.x, e.y);
  ctx.lineTo(e.x - d.x * 12 - d.y * 6, e.y - d.y * 12 + d.x * 6);
  ctx.lineTo(e.x - d.x * 12 + d.y * 6, e.y - d.y * 12 - d.x * 6);
  ctx.closePath(); ctx.fill();
  textLabel(label, e.x + d.x * 12 - (d.x < 0 ? 22 : 0), e.y + d.y * 12 + 4, color);
  ctx.restore();
}

function draw() {
  if (!canvas || !canvas.isConnected) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = Math.round(W() * dpr), ch = Math.round(H() * dpr);
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = M.cadOnly ? "#ffffff" : "#0a1020";
  ctx.fillRect(0, 0, W(), H());
  if (!M.full || !M.work) {
    ctx.fillStyle = "#cbd5e1"; ctx.font = "15px system-ui"; ctx.textAlign = "center";
    ctx.fillText(M.busy ? "Abriendo plano…" : "Abre un PDF o una imagen", W() / 2, H() / 2);
    ctx.textAlign = "start"; return;
  }
  if (!M.view.fitted) fitView();
  const r = visibleRect();
  const src = M.tool === "crop" ? M.full : M.work;
  const a = toScreen({ x: r.x, y: r.y });
  if (!M.cadOnly) {
    ctx.save(); ctx.imageSmoothingEnabled = M.view.s < 1.5;
    ctx.drawImage(src, a.x, a.y, r.w * M.view.s, r.h * M.view.s);
    ctx.restore();
  }

  ctx.save();
  ctx.setTransform(dpr * M.view.s, 0, 0, dpr * M.view.s, dpr * M.view.ox, dpr * M.view.oy);
  if (M.tool !== "crop" && !M.cadOnly) {
    for (const s of M.strokes) if (s.kind === "wall") paintStroke(ctx, s, "rgba(168,85,247,.85)");
  }
  ctx.restore();

  if (M.tool !== "crop") {
    if (M.scalePts.length) {
      const p = toScreen(M.scalePts[0]);
      if (M.scalePts.length === 2) {
        const q = toScreen(M.scalePts[1]);
        ctx.save(); ctx.strokeStyle = "#f97316"; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.restore();
        marker(q, "#f97316", "E2");
        if (pxPerMm()) textLabel(f2(knownMmNum()) + " mm", (p.x + q.x) / 2 - 25, (p.y + q.y) / 2 + 17, "#c2410c");
      }
      marker(p, "#f97316", "E1");
    }
    if (M.scalePtsR.length) {
      const p = toScreen(M.scalePtsR[0]);
      if (M.scalePtsR.length === 2) {
        const q = toScreen(M.scalePtsR[1]);
        ctx.save(); ctx.strokeStyle = "#0ea5e9"; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.restore();
        marker(q, "#0ea5e9", "Ø2");
        if (pxPerMmR()) textLabel("Ø " + f2(knownMmRNum()) + " mm", (p.x + q.x) / 2 + 6, (p.y + q.y) / 2, "#0369a1");
      }
      marker(p, "#0ea5e9", "Ø1");
    }
    if (M.dimTwoPts.length) {
      const p = toScreen(M.dimTwoPts[0]);
      if (M.dimTwoPts.length === 2) {
        const q = toScreen(M.dimTwoPts[1]);
        ctx.save(); ctx.strokeStyle = "#a855f7"; ctx.lineWidth = 2.5; ctx.setLineDash([5, 3]);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); ctx.restore();
        marker(q, "#a855f7", "M2");
      }
      marker(p, "#a855f7", "M1");
    }
    if (M.origin) {
      const o = toScreen(M.origin);
      const { zd, rd } = calibDirs(M);
      ctx.save(); ctx.strokeStyle = "rgba(22,163,74,.65)"; ctx.lineWidth = 1; ctx.setLineDash([9, 5]);
      const L = Math.max(W(), H()) * 2;
      ctx.beginPath(); ctx.moveTo(o.x - zd.x * L, o.y - zd.y * L); ctx.lineTo(o.x + zd.x * L, o.y + zd.y * L); ctx.stroke();
      ctx.restore();
      arrow(o, zd, "#16a34a", "+Z");
      arrow(o, rd, "#2563eb", "+Ø");
      marker(o, "#ef4444", "", 4);
    }

    const scr = M.pts.map(p => { const q = ptImg(p); return q ? toScreen(q) : null; }).filter((p): p is IP => !!p);
    if (scr.length) {
      const c = calib();
      const czr = contourZR();
      ctx.save();
      ctx.beginPath();
      scr.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
      if (M.closed === "eje" && c) {
        for (let i = M.pts.length; i < czr.length; i++) {
          const p = toScreen(zrToImg(czr[i], c)); ctx.lineTo(p.x, p.y);
        }
      }
      if (M.closed !== "no") ctx.closePath();
      ctx.lineJoin = "round";
      if (M.closed !== "no") { ctx.fillStyle = "rgba(57,255,20,.16)"; ctx.fill(); }
      ctx.strokeStyle = "rgba(5,46,22,.8)"; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = M.cadOnly ? "#16a34a" : "#39ff14"; ctx.lineWidth = 2.7; ctx.stroke();
      if (M.tool === "manual") {
        scr.forEach((p, i) => {
          ctx.fillStyle = i === 0 ? "#facc15" : "#fff"; ctx.strokeStyle = "#15803d"; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        });
      }
      ctx.restore();
    }
  }

  if (preview) {
    const p = toScreen(preview.a), q = toScreen(preview.b);
    ctx.save();
    if (M.tool === "crop") {
      const x = Math.min(p.x, q.x), y = Math.min(p.y, q.y), w = Math.abs(q.x - p.x), h = Math.abs(q.y - p.y);
      ctx.fillStyle = "rgba(2,6,23,.45)";
      ctx.beginPath(); ctx.rect(0, 0, W(), H()); ctx.rect(x, y, w, h); ctx.fill("evenodd");
      ctx.strokeStyle = "#0ea5e9"; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.strokeRect(x, y, w, h);
    } else {
      ctx.setTransform(dpr * M.view.s, 0, 0, dpr * M.view.s, dpr * M.view.ox, dpr * M.view.oy);
      const kind = M.tool === "erase" ? "erase" : "wall";
      paintStroke(ctx, { kind, pts: preview.pts, width: strokeWidth(kind) }, kind === "wall" ? "rgba(168,85,247,.9)" : "rgba(244,63,94,.65)");
    }
    ctx.restore();
  }
  if (loupe) drawLoupe(loupe.at, loupe.mark);
}

function drawLoupe(at: IP, mark: IP | null) {
  if (!M.full) return;
  const R = 48;
  let cx = at.x + 65, cy = at.y - 75;
  if (cx + R > W()) cx = at.x - 65;
  if (cy - R < 0) cy = at.y + 75;
  cx = Math.max(R + 2, Math.min(W() - R - 2, cx));
  cy = Math.max(R + 2, Math.min(H() - R - 2, cy));
  const mag = Math.max(2, M.view.s * 3);
  const src = mark || toImg(at);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = "#fff"; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  ctx.drawImage(M.full, src.x - R / mag, src.y - R / mag, 2 * R / mag, 2 * R / mag, cx - R, cy - R, 2 * R, 2 * R);
  ctx.strokeStyle = "#e11d48"; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(cx - 10, cy); ctx.lineTo(cx + 10, cy); ctx.moveTo(cx, cy - 10); ctx.lineTo(cx, cy + 10); ctx.stroke();
  ctx.restore();
  ctx.save(); ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
}

function strokeWidth(kind: "wall" | "erase"): number {
  return kind === "wall" ? Math.max(4, 3 / M.view.s) : Math.max(6, M.eraseSize / M.view.s);
}
function clampTo(p: IP, r: Rect): IP {
  return { x: Math.max(r.x, Math.min(r.x + r.w - 0.01, p.x)), y: Math.max(r.y, Math.min(r.y + r.h - 0.01, p.y)) };
}
function inside(p: IP, r: Rect): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h;
}
function applyMagnet(ip: IP): { p: IP; snapped: boolean } {
  if (!M.magnet || !M.gray) return { p: ip, snapped: false };
  const radius = Math.min(28, Math.max(14, 9 / Math.max(M.view.s, 1e-6)));
  const r = snapToLine(M.gray, ip.x - M.crop.x, ip.y - M.crop.y, radius);
  return { p: { x: r.x + M.crop.x, y: r.y + M.crop.y }, snapped: r.snapped };
}
function hitPoint(sp: IP): number {
  let best = -1, bd = 18;
  M.pts.forEach((p, i) => {
    const q = ptImg(p); if (!q) return;
    const s = toScreen(q), d = Math.hypot(s.x - sp.x, s.y - sp.y);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

// ---------------- interacción ----------------
const pointers = new Map<number, IP>();
let pinchDist = 0;
let pinchMid: IP | null = null;
let down: {
  id: number; p: IP; last: IP; moved: boolean; multi: boolean;
  action: "tap" | "pan" | "crop" | "wall" | "erase" | "vertex" | "cal";
  idx: number; snapshot: boolean; width: number;
} | null = null;
let lastTap: { p: IP; t: number } | null = null;
let spaceDown = false;

function calibrationHit(sp: IP): number {
  if (M.tool !== "scale" && M.tool !== "scaleR" && M.tool !== "origin") return -1;
  const candidates: { p: IP | null; id: number }[] = [
    { p: M.scalePts[0] || null, id: 0 }, { p: M.scalePts[1] || null, id: 1 }, { p: M.origin, id: 2 },
    { p: M.scalePtsR[0] || null, id: 3 }, { p: M.scalePtsR[1] || null, id: 4 },
  ];
  let best = -1, bd = 15;
  for (const c of candidates) {
    if (!c.p) continue;
    const s = toScreen(c.p), d = Math.hypot(s.x - sp.x, s.y - sp.y);
    if (d < bd) { bd = d; best = c.id; }
  }
  return best;
}

function tap(sp: IP, shift: boolean) {
  if (!M.full || M.busy) return;
  const ip = toImg(sp);
  if (!inside(ip, M.crop)) return;
  if (M.tool === "scale") {
    if (M.scalePts.length >= 2) M.scalePts = [];
    M.scalePts.push(ip);
    if (M.scalePts.length === 2) {
      if (Math.hypot(M.scalePts[1].x - M.scalePts[0].x, M.scalePts[1].y - M.scalePts[0].y) <= 0.5) {
        M.scalePts.pop(); setMsg("Los dos extremos de la cota deben estar separados.", "err");
      } else {
        if (!M.origin) M.tool = "origin";
        setMsg("Cota marcada. Escribe el valor real (mm)" + (M.origin ? "." : " y toca el origen Z=0, X=0 sobre la línea de centro."));
      }
    } else setMsg("Primer extremo marcado. Toca el otro extremo de la cota.");
    renderAllLocal(); return;
  }
  if (M.tool === "scaleR") {
    if (M.scalePtsR.length >= 2) M.scalePtsR = [];
    M.scalePtsR.push(ip);
    if (M.scalePtsR.length === 2) {
      if (Math.hypot(M.scalePtsR[1].x - M.scalePtsR[0].x, M.scalePtsR[1].y - M.scalePtsR[0].y) <= 0.5) {
        M.scalePtsR.pop(); setMsg("Los dos extremos de la cota Ø deben estar separados.", "err");
      } else {
        M.tool = M.origin ? "pan" : "origin";
        setMsg("Cota Ø marcada. Escribe el Ø real (mm) para calibrar Z y Ø por separado.");
      }
    } else setMsg("Primer extremo de la cota Ø marcado. Toca el otro extremo.");
    renderAllLocal(); return;
  }
  if (M.tool === "measure2") {
    if (M.dimTwoPts.length >= 2) M.dimTwoPts = [];
    M.dimTwoPts.push(ip);
    if (M.dimTwoPts.length === 2) {
      M.tool = "pan";
      setMsg("2 puntos marcados en la pieza. Escribe la medida real del plano (mm) y pulsa Aplicar medidas.");
    } else setMsg("Punto 1 marcado. Toca el segundo punto de la cota en el contorno.");
    renderAllLocal(); return;
  }
  if (M.tool === "origin") {
    M.origin = ip;
    if (calib()) {
      M.step = 3; M.tool = "magic";
      setMsg("Origen marcado. Revisa las flechas +Z y +Ø; toca dentro de la pieza para extraer el contorno.");
    } else setMsg("Origen marcado. Completa la cota y escribe su valor real (mm).");
    renderAllLocal(); return;
  }
  if (M.tool === "magic") { runWand(ip, shift || M.addZone); return; }
  if (M.tool === "manual") {
    const now = performance.now();
    if (lastTap && now - lastTap.t < 450 && Math.hypot(sp.x - lastTap.p.x, sp.y - lastTap.p.y) < 30) {
      const mid = { x: (sp.x + lastTap.p.x) / 2, y: (sp.y + lastTap.p.y) / 2 };
      lastTap = null;
      const hit = hitPoint(mid);
      if (hit === 0 && M.pts.length >= 3 && M.closed === "no") {
        pushUndo(); M.closed = "inicio"; setMsg("Contorno cerrado.");
      } else if (hit < 0) {
        const m = applyMagnet(toImg(mid));
        pushUndo();
        if (M.closed !== "no" && M.mask) clearTrace();
        if (M.closed !== "no") M.closed = "no";
        M.pts.push({ img: m.p });
        setMsg(m.snapped ? "Punto agregado y pegado a la línea 🧲." : "Punto agregado.");
      }
      renderAllLocal();
    } else lastTap = { p: sp, t: now };
  }
}

function setupCanvas() {
  pointers.clear(); down = null;
  const pos = (e: PointerEvent | WheelEvent): IP => {
    const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener("pointerdown", e => {
    e.preventDefault();
    if (!M.full || M.busy) return;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (down) {
        // Cancelar un arrastre de vértice si comienza un pellizco.
        if (down.snapshot) restoreLast();
        down.multi = true;
      }
      preview = null; loupe = null; lastTap = null; scheduleDraw(); return;
    }
    let action: NonNullable<typeof down>["action"] = "tap";
    let idx = -1;
    if (e.button === 1 || e.button === 2 || spaceDown || M.tool === "pan") action = "pan";
    else if (M.tool === "crop" || M.tool === "wall" || M.tool === "erase") action = M.tool;
    else if (M.tool === "manual") {
      idx = hitPoint(p);
      if (idx >= 0) action = "vertex";
    } else if (M.tool === "scale" || M.tool === "scaleR" || M.tool === "origin") {
      idx = calibrationHit(p);
      if (idx >= 0) action = "cal";
    }
    const width = M.tool === "erase" ? strokeWidth("erase") : strokeWidth("wall");
    down = { id: e.pointerId, p, last: p, moved: false, multi: false, action, idx, snapshot: false, width };
    if (action === "crop" || action === "wall" || action === "erase") {
      const ip = clampTo(toImg(p), visibleRect());
      preview = { a: ip, b: ip, pts: [ip] };
    }
  });

  canvas.addEventListener("pointermove", e => {
    if (!pointers.has(e.pointerId)) return;
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pinchDist > 0) zoomAt(mid.x, mid.y, d / pinchDist);
      if (pinchMid) { M.view.ox += mid.x - pinchMid.x; M.view.oy += mid.y - pinchMid.y; }
      pinchDist = d; pinchMid = mid; scheduleDraw(); return;
    }
    if (!down || down.multi || down.id !== e.pointerId) return;
    if (!down.moved && Math.hypot(p.x - down.p.x, p.y - down.p.y) > (e.pointerType === "touch" ? 9 : 5)) down.moved = true;
    if (!down.moved) return;
    const ip = clampTo(toImg(p), visibleRect());
    switch (down.action) {
      case "crop":
      case "wall":
        if (preview) { preview.b = ip; preview.pts = [preview.a, ip]; }
        break;
      case "erase":
        if (preview) { preview.b = ip; preview.pts.push(ip); }
        break;
      case "vertex": {
        if (!down.snapshot) {
          pushUndo(); down.snapshot = true;
          M.mask = null; M.raw = null; M.seeds = [];
        }
        const m = applyMagnet(ip);
        M.pts[down.idx] = { img: m.p };
        loupe = { at: p, mark: m.p };
        updateLive(); break;
      }
      case "cal": {
        if (down.idx < 2) M.scalePts[down.idx] = ip;
        else if (down.idx === 2) M.origin = ip;
        else M.scalePtsR[down.idx - 3] = ip;
        loupe = { at: p, mark: ip };
        updateLive(); break;
      }
      default:
        M.view.ox += p.x - down.last.x;
        M.view.oy += p.y - down.last.y;
    }
    down.last = p;
    scheduleDraw();
  });

  const end = (e: PointerEvent) => {
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) { pinchDist = 0; pinchMid = null; }
    if (!down) return;
    if (down.multi) {
      if (!pointers.size) { down = null; preview = null; loupe = null; scheduleDraw(); }
      return;
    }
    if (down.id !== e.pointerId) return;
    const d = down; down = null;
    const pr = preview; preview = null; loupe = null;
    if (e.type === "pointercancel") {
      if (d.snapshot) restoreLast();
      renderAllLocal(); return;
    }
    const p = pos(e);
    if (d.action === "crop") {
      if (d.moved && pr) {
        const b = clampTo(toImg(p), visibleRect());
        applyCrop({ x: Math.min(pr.a.x, b.x), y: Math.min(pr.a.y, b.y), w: Math.abs(b.x - pr.a.x), h: Math.abs(b.y - pr.a.y) });
      } else scheduleDraw();
      return;
    }
    if (d.action === "wall" || d.action === "erase") {
      if (pr && (d.moved || d.action === "erase")) {
        pushUndo();
        let pts = pr.pts.slice();
        if (d.action === "wall") pts = [pr.a, clampTo(toImg(p), M.crop)];
        M.strokes = [...M.strokes, { kind: d.action, pts, width: d.width }];
        rebuildWorking();
        M.tool = "magic";
        setMsg((d.action === "wall" ? "Muro agregado." : "Línea borrada.") + " Toca dentro de la pieza con la Varita Mágica.");
        renderAllLocal();
      } else scheduleDraw();
      return;
    }
    if (d.action === "vertex" || d.action === "cal") {
      if (d.moved) { lastTap = null; renderAllLocal(); }
      else tap(p, e.shiftKey);
      scheduleDraw(); return;
    }
    if (d.moved || d.action === "pan") { lastTap = null; scheduleDraw(); return; }
    tap(p, e.shiftKey);
    scheduleDraw();
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("dblclick", e => e.preventDefault());
  // Evitar gestos nativos de Safari y que se pierda el primer toque tras arrastrar.
  for (const type of ["touchstart", "touchmove", "touchend"] as const) {
    canvas.addEventListener(type, e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  }
  canvas.addEventListener("wheel", e => {
    e.preventDefault(); if (!M.full) return;
    const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); scheduleDraw();
  }, { passive: false });
  canvas.addEventListener("contextmenu", e => e.preventDefault());
}

function restoreLast() {
  const u = M.undo.pop();
  if (!u) return;
  const changed = u.strokes.length !== M.strokes.length || u.strokes.some((s, i) => s !== M.strokes[i]);
  M.pts = u.pts; M.closed = u.closed; M.strokes = u.strokes;
  M.mask = u.mask; M.raw = u.raw; M.seeds = u.seeds;
  if (changed) rebuildWorking();
}


// ---------------- panel ----------------
const toolHints: Record<Tool, string> = {
  crop: "Arrastra un recuadro alrededor de la pieza · pellizca para zoom",
  scale: "Toca los 2 extremos de una cota horizontal en Z (o cualquier cota conocida)",
  scaleR: "Toca los 2 extremos de una cota vertical de Ø (diámetro)",
  measure2: "Toca los 2 extremos de una cota conocida sobre la pieza",
  origin: "Toca el origen Z=0, X=0 en la línea de centro",
  magic: "Toca dentro de la pieza · arrastra para mover",
  wall: "Arrastra una línea para tapar la brecha",
  erase: "Arrastra sobre la cota o línea que estorba",
  manual: "Doble toque / doble clic agrega puntos · arrastra vértices",
  pan: "Arrastra para mover · rueda o pellizco para zoom",
};

function toolButton(t: Tool, label: string): string {
  return '<button type="button" class="btn small ' + (M.tool === t ? "on" : "") + '" data-tool="' + t + '" aria-pressed="' + (M.tool === t) + '" ' + (!M.full || M.busy ? "disabled" : "") + ">" + label + "</button>";
}
function check(id: string, label: string, value: boolean): string {
  return '<label class="chk im-check"><input type="checkbox" id="' + id + '" ' + (value ? "checked" : "") + "> <span>" + label + "</span></label>";
}
function slider(id: string, label: string, min: number, max: number, value: number, suffix = ""): string {
  return '<label class="im-slider" for="' + id + '"><span>' + label + ' <output id="' + id + 'Out">' + value + suffix + '</output></span><input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="1" value="' + value + '"></label>';
}
function scaleInfo(): string {
  const k = pxPerMm();
  return k ? "Escala: <b>" + k.toFixed(4) + " px/mm</b> (" + (1 / k).toFixed(4) + " mm/px)" :
    M.scalePts.length === 2 ? "Escribe el valor real en mm para calcular px/mm." : "Escala: —";
}
function pieceSelector(): string {
  return '<label class="im-field"><span>Tipo de pieza</span><select id="imPiece" class="sel"><option value="mandril" ' + (M.piece === "mandril" ? "selected" : "") + '>Mandril</option><option value="preforma" ' + (M.piece === "preforma" ? "selected" : "") + '>Preforma (Casting)</option></select></label>';
}
function editButtons(): string {
  return '<div class="im-grid2">' + toolButton("wall", "🧱 Muro") + toolButton("erase", "🧹 Borrar") +
    '<button type="button" class="btn small" id="imUndo" ' + (M.undo.length ? "" : "disabled") + '>↩ Deshacer</button>' +
    '<button type="button" class="btn small" id="imClear" ' + (M.pts.length || M.strokes.length ? "" : "disabled") + '>🗑 Limpiar</button></div>';
}
function orientationButtons(): string {
  return '<div class="im-grid3"><button type="button" class="btn small" id="imRot">⟳ Rotar 90°</button>' +
    '<button type="button" class="btn small ' + (M.flipZ ? "on" : "") + '" id="imFlipZ" title="Cambia hacia dónde va la cara del rin (+Z)">↔ Inv Z (cara del rin)</button>' +
    '<button type="button" class="btn small ' + (M.flipR ? "on" : "") + '" id="imFlipR">↕ Inv Lado</button></div>';
}

function panelHtml(): string {
  const labels = ["1 · Abrir", "2 · Calibrar", "3 · Extraer", "4 · Guardar"];
  let h = '<div class="im-steps">' + labels.map((l, i) =>
    '<button type="button" class="btn small ' + (M.step === i + 1 ? "on" : "") + '" data-step="' + (i + 1) + '" ' +
    (i > 0 && !M.full ? "disabled" : "") + ">" + l + "</button>").join("") + "</div>";
  if (M.msg) h += '<div class="msg im-msg ' + M.msgKind + '" id="imMessage" role="status">' + esc(M.msg) + "</div>";
  h += '<section class="panel im-section">';

  if (M.step === 1) {
    h += '<h2>1 · Abrir y recortar</h2>' +
      '<label class="file im-file ' + (M.full ? "loaded" : "") + '"><span class="t">📂 Abrir PDF o imagen</span><span class="n">' + esc(M.imgName || "PDF, PNG, JPG o WebP · desde Archivos o Fotos") + '</span>' +
      '<input type="file" id="imFile" accept=".pdf,application/pdf,image/*" ' + (M.busy ? "disabled" : "") + "></label>" +
      '<div class="im-grid2"><button type="button" class="btn small" id="imDemo" ' + (M.busy ? "disabled" : "") + '>🧪 Plano de práctica</button>' +
      (M.full ? '<button type="button" class="btn small" id="imDel" ' + (M.busy ? "disabled" : "") + '>🗑 Quitar plano</button>' : "<span></span>") + "</div>";
    if (pdf) {
      h += '<div class="im-pages"><button type="button" class="btn small" id="imPrev" aria-label="Página anterior" ' + (M.pdfPage <= 1 || M.busy ? "disabled" : "") + '>‹</button>' +
        '<label>Pág <select id="imPage" class="sel" aria-label="Página del PDF" ' + (M.busy ? "disabled" : "") + '>';
      for (let i = 1; i <= pdf.doc.numPages; i++) h += '<option value="' + i + '" ' + (i === M.pdfPage ? "selected" : "") + ">" + i + "</option>";
      h += '</select> / ' + pdf.doc.numPages + '</label><button type="button" class="btn small" id="imNextPage" aria-label="Página siguiente" ' + (M.pdfPage >= pdf.doc.numPages || M.busy ? "disabled" : "") + '>›</button></div>';
    }
    if (M.full) {
      h += '<div class="im-grid2">' + toolButton("crop", "✂️ Recortar sección") +
        '<button type="button" class="btn small" id="imFull">Usar imagen completa</button></div>' +
        '<p class="small muted">Arrastra un recuadro alrededor del Mandril o la Sección A-A, dejando un pequeño margen blanco.</p>' +
        '<div class="small muted">' + (isCropped() ? "Recorte" : "Imagen completa") + ": " + M.crop.w + " × " + M.crop.h + " px</div>" +
        '<button type="button" class="btn primary im-wide" data-step="2">Siguiente: Calibrar →</button>';
    } else h += '<p class="small muted">El archivo se procesa únicamente en este dispositivo. No se sube a ningún servidor.</p>';
  } else if (M.step === 2) {
    const diffP = scaleDiffPct();
    h += '<h2>2 · Calibrar 1:1</h2><div class="im-grid2">' +
      toolButton("scale", "① Cota Z (largo) " + (M.scalePts.length === 2 ? "✓" : M.scalePts.length + "/2")) +
      toolButton("origin", "② Origen Z=0, X=0 " + (M.origin ? "✓" : "")) + "</div>" +
      '<label class="im-field"><span>Valor cota 1 (mm)</span><input type="text" inputmode="decimal" autocomplete="off" id="imMm" placeholder="ej. 259.6" value="' + esc(M.knownMm) + '"></label>' +
      '<label class="chk"><input type="checkbox" id="imHalfDia" ' + (M.halfDia ? "checked" : "") + '> Cota 1 es Ø medido del centro al borde (media sección)</label>' +
      (scale1DiagonalWarn() ? '<div class="msg err small" style="margin:4px 0">⚠ Cota 1 está en diagonal (>20° del eje). Para mayor precisión marca una cota horizontal en Z o vertical en Ø.</div>' : "") +
      '<div class="im-cal2-box">' +
        '<div class="small"><b>2.ª cota independiente en Ø (opcional)</b></div>' +
        '<div class="im-grid2">' +
          toolButton("scaleR", "📏 Cota Ø " + (M.scalePtsR.length === 2 ? "✓" : M.scalePtsR.length + "/2")) +
          (M.scalePtsR.length ? '<button type="button" class="btn small" id="imClearR">✕ Quitar Ø</button>' : '<span></span>') +
        '</div>' +
        '<label class="im-field"><span>Valor Ø real (mm)</span><input type="text" inputmode="decimal" autocomplete="off" id="imMmR" placeholder="ej. 504" value="' + esc(M.knownMmR) + '"></label>' +
        '<label class="chk"><input type="checkbox" id="imHalfDiaR" ' + (M.halfDiaR ? "checked" : "") + '> Media sección (medido del centro al borde = Ø/2)</label>' +
        (diffP !== null && diffP > 1 ? '<div class="msg err small" style="margin-top:4px">⚠ Escala Z y Ø difieren <b>' + diffP.toFixed(1) + '%</b> — se aplicarán por separado. Revisa si marcaste media sección.</div>' : '') +
        (diffP !== null && diffP <= 1 ? '<div class="small muted" style="margin-top:4px">✓ Escalas Z y Ø consistentes (diferencia ' + diffP.toFixed(2) + '%).</div>' : '') +
      '</div>' +
      '<div class="small" id="imScaleInfo">' + scaleInfo() + "</div>" +
      orientationButtons() +
      '<p class="small muted"><b class="im-green">+Z verde</b> · <b class="im-blue">+Ø azul</b> · giro ' + M.rot * 90 + '°. Arrastra un marcador para ajustar su posición con la lupa.</p>' +
      '<div class="im-origin-help small"><b>Origen:</b> X0 va sobre la <b>línea de centro</b> (el eje del rin), en el punto donde Z = 0. La flecha azul +Ø debe apuntar hacia el perfil. El perfil sale siempre arriba del eje aunque el plano lo dibuje abajo.</div>' +
      '<p class="small muted"><b>↔ Inv Z (cara del rin)</b> cambia hacia dónde va la cara del rin a lo largo de Z (sentido de la flecha verde +Z). <b>↕ Inv Lado</b> cambia el lado del eje donde se considera que está el perfil.</p>' +
      '<button type="button" class="btn primary im-wide" id="imNext3" ' + (calib() ? "" : "disabled") + ">Siguiente: Extraer →</button>";
  } else if (M.step === 3) {
    h += '<h2>3 · Extraer contorno</h2><div class="im-grid2">' +
      toolButton("magic", "🪄 Varita Mágica") +
      '<button type="button" class="btn small ' + (M.addZone ? "on" : "") + '" id="imAdd" aria-pressed="' + M.addZone + '" ' + (M.mask ? "" : "disabled") + '>➕ Sumar zona</button></div>' +
      editButtons() +
      '<div class="im-grid2">' + toolButton("manual", "✏️ Manual") +
      check("imMagnet", "🧲 Pegar a línea", M.magnet) + "</div>";
    if (M.tool === "erase") h += slider("imEraseSize", "Ancho del borrador", 4, 40, M.eraseSize, " px");
    if (M.tool === "manual") {
      h += '<p class="small muted">Doble toque o doble clic agrega un punto. Arrastra los vértices para corregirlos. Doble toque en el primer punto cierra el contorno.</p>' +
        '<div class="im-grid2"><button type="button" class="btn small" id="imClose" ' + (M.pts.length >= 2 ? "" : "disabled") + '>' + (M.closed !== "no" ? "🔓 Abrir contorno" : "🔒 Cerrar contorno") + '</button>' +
        '<select id="imCloseMode" class="sel" aria-label="Tipo de cierre"><option value="inicio" ' + (M.closed !== "eje" ? "selected" : "") + '>Al punto inicial</option><option value="eje" ' + (M.closed === "eje" ? "selected" : "") + '>Al eje X=0</option></select></div>' +
        '<button type="button" class="btn small im-wide" id="imManualNew">Nuevo trazo manual</button>';
    }
    h += '<details class="im-settings" ' + (settingsOpen ? "open" : "") + ' id="imSettings"><summary>Ajustes de detección</summary><div class="im-stack">' +
      slider("imThreshold", "Sensibilidad / Umbral", 20, 240, M.threshold) +
      check("imHatch", "Ignorar rayado interno (hatching)", M.ignoreHatch) +
      check("imClean", "Limpiar dientes pequeños del borde", M.cleanEdges) +
      slider("imGap", "Cerrar brechas", 1, 15, M.gap, " px") +
      '<label class="im-field"><span>Suavizado (mm)</span><input type="number" id="imSmooth" min="0" max="20" step="0.05" inputmode="decimal" value="' + M.smoothMm + '"></label>' +
      '<p class="small muted">El suavizado mínimo es de 1.5 px para eliminar escaleras de píxeles.</p>' +
      (M.tool !== "erase" ? slider("imEraseSize", "Ancho del borrador", 4, 40, M.eraseSize, " px") : "") +
      "</div></details>";
    const stp = stpGetter();
    if (stp) h += '<button type="button" class="btn small im-wide" id="imStp" ' + (calib() ? "" : "disabled") + '>⚡ Completar cara interior desde .STP</button>';
    h += '<div class="im-summary" id="imSummary">' + esc(summary()) + "</div>" +
      '<button type="button" class="btn primary im-wide" data-step="4" ' + (M.pts.length >= 2 && calib() ? "" : "disabled") + ">Siguiente: Guardar DXF →</button>";
  } else {
    const d4 = dimensions();
    const tL4 = parseMm(M.dimTargetL), tMax4 = parseMm(M.dimTargetDMax), tMin4 = parseMm(M.dimTargetDMin);
    const w4 = diffDimsWarning({ zMin: d4.zMin, zMax: d4.zMax, length: d4.length, diaMin: d4.diaMin, diaMax: d4.diameter }, tL4, tMax4, tMin4);
    let twoInfo = "";
    if (M.dimTwoPts.length === 2 && calib()) {
      const qa = ptZR({ img: M.dimTwoPts[0] }), qb = ptZR({ img: M.dimTwoPts[1] });
      if (qa && qb) {
        const up = contourBelowAxis() ? -1 : 1;
        const [aAdj, bAdj] = applyDimAdjust([{ z: qa.z, r: up * qa.r }, { z: qb.z, r: up * qb.r }], M.dimAdj);
        twoInfo = "Medido: ΔZ=" + Math.abs(bAdj.z - aAdj.z).toFixed(2) + " · ΔØ=" + (2 * Math.abs(bAdj.r - aAdj.r)).toFixed(2) + " mm";
      }
    }
    h += '<h2>4 · Guardar DXF 1:1</h2>' + pieceSelector() +
      '<div class="im-summary" id="imSummary">' + esc(summary()) + "</div>" +
      '<div class="im-realdims">' +
        '<div class="small"><b>📐 Ajustar con medidas reales (antes de guardar)</b></div>' +
        '<div class="small muted">Actual: L = <b>' + f2(d4.length) + '</b> mm · Ø máx = <b>' + f2(d4.diameter) + '</b> mm · Ø mín = <b>' + f2(d4.diaMin) + '</b> mm</div>' +
        '<div class="im-grid2">' +
          '<label class="im-field"><span>Largo total Z (mm)</span><input type="text" inputmode="decimal" id="imDimL" placeholder="' + f2(d4.length) + '" value="' + esc(M.dimTargetL) + '"></label>' +
          '<label class="im-field"><span>Ø máximo (mm)</span><input type="text" inputmode="decimal" id="imDimDMax" placeholder="' + f2(d4.diameter) + '" value="' + esc(M.dimTargetDMax) + '"></label>' +
        '</div>' +
        '<label class="im-field"><span>2.º Ø / Ø mínimo (mm, opcional)</span><input type="text" inputmode="decimal" id="imDimDMin" placeholder="ej. 40.2" value="' + esc(M.dimTargetDMin) + '"></label>' +
        '<div class="im-grid2" style="margin-top:4px">' +
          toolButton("measure2", "📏 Medir 2 puntos " + (M.dimTwoPts.length === 2 ? "✓" : M.dimTwoPts.length + "/2")) +
          '<select id="imDimAxis" class="sel" aria-label="Eje de la cota"><option value="z" ' + (M.dimTwoAxis === "z" ? "selected" : "") + '>Cota en Z</option><option value="dia" ' + (M.dimTwoAxis === "dia" ? "selected" : "") + '>Cota en Ø</option><option value="both" ' + (M.dimTwoAxis === "both" ? "selected" : "") + '>Ambos (Z y Ø)</option></select>' +
        '</div>' +
        (twoInfo ? '<div class="small muted">' + esc(twoInfo) + '</div>' : '') +
        (M.dimTwoPts.length === 2 ? '<label class="im-field"><span>Medida real 2 puntos (mm)</span><input type="text" inputmode="decimal" id="imDimTwoMm" placeholder="mm del plano" value="' + esc(M.dimTwoMm) + '"></label>' : '') +
        (w4 ? '<div class="msg err small" style="margin:4px 0">' + esc(w4) + '</div>' : '') +
        (M.dimStatus ? '<div class="small" style="color:#15803d;margin:4px 0">' + esc(M.dimStatus) + '</div>' : '') +
        '<div class="im-grid2" style="margin-top:6px">' +
          '<button type="button" class="btn primary small" id="imDimApply">✓ Aplicar medidas</button>' +
          '<button type="button" class="btn small" id="imDimReset" ' + (isIdentityAdjust(M.dimAdj) ? "disabled" : "") + '>↺ Restablecer</button>' +
        '</div>' +
      '</div>' +
      check("imCad", "Ver solo contorno limpio (CAD)", M.cadOnly) +
      '<p class="small muted">DXF R12 (AC1009) · X = Z mm · Y = Ø mm. Compatible con Variforma FEM PC, Variforma Forge y Studio v2.</p>' +
      '<button type="button" class="btn primary im-wide" id="imSave" ' + (contourZR().length >= 2 && calib() ? "" : "disabled") + '>💾 Guardar DXF 1:1</button>' +
      ptsTable();
  }
  return h + "</section>";
}

let settingsOpen = false;

function ptsTable(): string {
  if (!M.pts.length) return "";
  const rows = M.pts.map((p, i) => {
    const q = ptZR(p);
    return "<tr><td>" + (i + 1) + "</td><td>" + (q ? f2(q.z) : "—") + "</td><td>" + (q ? f2(2 * q.r) : "—") + '</td><td><button type="button" class="btn small" data-del="' + i + '" aria-label="Eliminar vértice ' + (i + 1) + '">✕</button></td></tr>';
  }).join("");
  return '<details class="ptlist"><summary>Puntos en mm reales (' + M.pts.length + ')</summary><div class="scroll im-table"><table><thead><tr><th>#</th><th>Z mm</th><th>ØX mm</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div></details>";
}

function updateLive() {
  const el = document.getElementById("imSummary");
  if (el) el.textContent = summary();
  const ro = document.getElementById("imReadout");
  if (ro) ro.textContent = summary();
  const si = document.getElementById("imScaleInfo");
  if (si) si.innerHTML = scaleInfo();
  const nb = document.getElementById("imNext3") as HTMLButtonElement | null;
  if (nb) nb.disabled = !calib();
}

function setTool(t: Tool) {
  if (!M.full) return;
  if (M.tool === t && (t === "scaleR" || t === "measure2" || t === "wall" || t === "erase")) {
    M.tool = "pan";
    preview = null; loupe = null; lastTap = null;
    setMsg(toolHints.pan);
    renderAllLocal(); return;
  }
  const wasCrop = M.tool === "crop";
  M.tool = t;
  preview = null; loupe = null; lastTap = null;
  if (t === "crop") {
    M.step = 1; M.cadOnly = false;
    if (!wasCrop) M.view.fitted = false;
  } else {
    if (wasCrop) M.view.fitted = false;
    if (t === "scale" || t === "scaleR" || t === "origin") M.step = 2;
    else if (t === "magic" || t === "wall" || t === "erase" || t === "manual") M.step = 3;
    else if (t === "measure2") M.step = 4;
  }
  if (t === "scale") M.scalePts = [];
  if (t === "scaleR") M.scalePtsR = [];
  if (t === "measure2") M.dimTwoPts = [];
  if (t !== "magic") M.addZone = false;
  setMsg(toolHints[t]);
  renderAllLocal();
}

function saveDxf() {
  const pts = contourZR();
  if (!calib() || pts.length < 2 || pts.some(p => !Number.isFinite(p.z) || !Number.isFinite(p.r))) {
    setMsg("Calibra el plano y extrae un contorno antes de guardar.", "err"); renderAllLocal(); return;
  }
  const d = dimensions();
  const improbable = d.diameter < 80 || d.diameter > 900 || d.length < 10;
  if (d.length > 1000 || d.diameter > 1000 || improbable) {
    const ok = window.confirm("Revisa la escala antes de guardar.\n\nEl perfil mide " + f2(d.length) + " mm de largo y Ø " + f2(d.diameter) +
      " mm." + (improbable && !(d.length > 1000 || d.diameter > 1000) ? "\nEse Ø o largo es improbable para un rin." : " (supera 1000 mm).") +
      "\nRevisa la cota, si es media sección, y el origen sobre la línea de centro.\n\n¿Guardar de todos modos?");
    if (!ok) { setMsg("Guardado cancelado. Revisa la calibración."); renderAllLocal(); return; }
  }
  const name = (M.piece === "mandril" ? "mandril" : "preforma") + "_plano_1a1.dxf";
  try {
    void saveFile(contourDxf(), { suggestedName: name, mime: "application/dxf", ext: ".dxf", description: "Dibujo DXF" })
      .then(result => {
        if (result === "cancelled") setMsg("Guardado cancelado.");
        else setMsg(result === "shared" ? "DXF compartido correctamente." : "DXF R12 1:1 guardado correctamente.");
        renderAllLocal();
      })
      .catch(e => { setMsg("No se pudo guardar el DXF: " + (e as Error).message, "err"); renderAllLocal(); });
  } catch (e) {
    setMsg("No se pudo guardar el DXF: " + (e as Error).message, "err"); renderAllLocal();
  }
}

function bindPanel(panel: HTMLElement) {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>("#" + id);
  const on = (id: string, fn: () => void) => { const el = $(id); if (el) el.onclick = fn; };

  panel.querySelectorAll<HTMLButtonElement>("[data-step]").forEach(b => b.onclick = () => {
    const n = Number(b.dataset.step) as 1 | 2 | 3 | 4;
    if (n > 1 && !M.full) return;
    if (M.tool === "crop" && n > 1) {
      M.tool = calib() ? "magic" : M.scalePts.length === 2 ? "origin" : "scale";
      M.view.fitted = false;
    }
    M.step = n;
    if (n === 2 && M.tool !== "scale" && M.tool !== "origin") M.tool = M.scalePts.length === 2 ? "origin" : "scale";
    if (n === 3 && !["magic", "manual", "wall", "erase"].includes(M.tool)) M.tool = "magic";
    if (n === 4) { M.tool = "pan"; }
    loupe = null; lastTap = null;
    renderAllLocal();
  });
  panel.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach(b => b.onclick = () => setTool(b.dataset.tool as Tool));

  const fi = $<HTMLInputElement>("imFile");
  if (fi) fi.onchange = () => { const f = fi.files?.[0]; if (f) void loadFile(f); fi.value = ""; };
  on("imDemo", () => {
    ++loadSeq; M.busy = false;
    const old = pdf; pdf = null; void destroyPdf(old);
    useCanvas(demoCanvas(), "Plano de práctica (inventado)", true);
  });
  on("imDel", () => {
    ++loadSeq; M.busy = false;
    const old = pdf; pdf = null; void destroyPdf(old);
    releaseCanvas(M.work); releaseCanvas(M.full);
    M.work = null; M.full = null; M.gray = null; M.imgName = ""; cache = null;
    M.scalePts = []; M.scalePtsR = []; M.origin = null; M.knownMm = ""; M.knownMmR = ""; M.dimAdj = { ...IDENTITY_ADJUST }; M.dimTargetL = ""; M.dimTargetDMax = ""; M.dimTargetDMin = ""; M.dimTwoPts = []; M.dimTwoMm = ""; M.dimStatus = ""; M.strokes = []; M.undo = [];
    clearTrace(); M.step = 1; M.tool = "pan"; M.cadOnly = false; setMsg("");
    renderAllLocal();
  });
  on("imPrev", () => void changePage(M.pdfPage - 1));
  on("imNextPage", () => void changePage(M.pdfPage + 1));
  const pg = $<HTMLSelectElement>("imPage");
  if (pg) pg.onchange = () => void changePage(Number(pg.value));
  on("imFull", () => applyCrop(fullRect()));

  const half = $<HTMLInputElement>("imHalfDia");
  if (half) half.onchange = () => { M.halfDia = half.checked; updateLive(); scheduleDraw(); renderAllLocal(); };
  const mm = $<HTMLInputElement>("imMm");
  if (mm) mm.oninput = () => { M.knownMm = mm.value; updateLive(); scheduleDraw(); };
  const halfR = $<HTMLInputElement>("imHalfDiaR");
  if (halfR) halfR.onchange = () => { M.halfDiaR = halfR.checked; updateLive(); scheduleDraw(); renderAllLocal(); };
  const mmR = $<HTMLInputElement>("imMmR");
  if (mmR) mmR.oninput = () => { M.knownMmR = mmR.value; updateLive(); scheduleDraw(); };
  on("imClearR", () => { M.scalePtsR = []; M.knownMmR = ""; if (M.tool === "scaleR") M.tool = "scale"; renderAllLocal(); });
  const dL = $<HTMLInputElement>("imDimL"); if (dL) dL.oninput = () => { M.dimTargetL = dL.value; };
  const dMax = $<HTMLInputElement>("imDimDMax"); if (dMax) dMax.oninput = () => { M.dimTargetDMax = dMax.value; };
  const dMin = $<HTMLInputElement>("imDimDMin"); if (dMin) dMin.oninput = () => { M.dimTargetDMin = dMin.value; };
  const dTwo = $<HTMLInputElement>("imDimTwoMm"); if (dTwo) dTwo.oninput = () => { M.dimTwoMm = dTwo.value; };
  const dAxis = $<HTMLSelectElement>("imDimAxis"); if (dAxis) dAxis.onchange = () => { M.dimTwoAxis = dAxis.value as "z" | "dia" | "both"; };
  on("imDimApply", () => {
    const cur = measureZR(contourZR());
    let twoPt;
    const tTwo = parseMm(M.dimTwoMm);
    if (M.dimTwoPts.length === 2 && tTwo && calib()) {
      const qa = ptZR({ img: M.dimTwoPts[0] }), qb = ptZR({ img: M.dimTwoPts[1] });
      if (qa && qb) {
        const up = contourBelowAxis() ? -1 : 1;
        const [aAdj, bAdj] = applyDimAdjust([{ z: qa.z, r: up * qa.r }, { z: qb.z, r: up * qb.r }], M.dimAdj);
        twoPt = { a: aAdj, b: bAdj, realMm: tTwo, axis: M.dimTwoAxis };
      }
    }
    const res = computeDimAdjust({
      prev: M.dimAdj, current: cur,
      targetLength: parseMm(M.dimTargetL),
      targetDiaMax: parseMm(M.dimTargetDMax),
      targetDiaMin: parseMm(M.dimTargetDMin),
      twoPt,
    });
    if (!res.ok) { setMsg(res.summary, "err"); renderAllLocal(); return; }
    M.dimAdj = res.adj;
    M.dimStatus = res.summary + (res.warning ? " " + res.warning : "");
    M.dimTwoPts = []; M.dimTwoMm = "";
    if (M.tool === "measure2") M.tool = "pan";
    setMsg(M.dimStatus);
    renderAllLocal();
  });
  on("imDimReset", () => {
    M.dimAdj = { ...IDENTITY_ADJUST };
    M.dimStatus = "Medidas restablecidas a la calibración original.";
    M.dimTwoPts = []; M.dimTwoMm = "";
    setMsg(M.dimStatus);
    renderAllLocal();
  });
  const orient = (fn: () => void) => { fn(); renderAllLocal(); };
  on("imRot", () => orient(() => { M.rot = (M.rot + 1) % 4; }));
  on("imFlipZ", () => orient(() => { M.flipZ = !M.flipZ; }));
  on("imFlipR", () => orient(() => { M.flipR = !M.flipR; }));
  on("imNext3", () => { M.step = 3; M.tool = "magic"; setMsg(toolHints.magic); renderAllLocal(); });

  on("imAdd", () => {
    M.addZone = !M.addZone; M.tool = "magic";
    setMsg(M.addZone ? "Toca otra zona de la pieza para sumarla al contorno." : toolHints.magic);
    renderAllLocal();
  });
  on("imUndo", () => { restoreLast(); setMsg("Último cambio deshecho."); renderAllLocal(); });
  on("imClear", () => {
    pushUndo(); clearTrace(); M.strokes = []; M.addZone = false;
    rebuildWorking(); setMsg("Contorno y retoques limpiados. Puedes usar ↩ Deshacer para recuperarlos.");
    renderAllLocal();
  });
  const mg = $<HTMLInputElement>("imMagnet");
  if (mg) mg.onchange = () => { M.magnet = mg.checked; };
  on("imClose", () => {
    pushUndo();
    if (M.closed !== "no") { M.closed = "no"; setMsg("Contorno abierto."); }
    else { M.closed = $<HTMLSelectElement>("imCloseMode")?.value === "eje" ? "eje" : "inicio"; setMsg("Contorno cerrado."); }
    M.mask = null; M.raw = null; M.seeds = [];
    renderAllLocal();
  });
  on("imManualNew", () => {
    pushUndo(); clearTrace(); M.tool = "manual";
    setMsg("Nuevo trazo manual. Doble toque o doble clic para agregar puntos."); renderAllLocal();
  });
  on("imStp", () => {
    const stp = stpGetter(); if (!stp || !calib()) return;
    pushUndo(); clearTrace();
    M.pts = stp.inner.map(q => ({ mm: { z: q.z, r: q.r } }));
    M.tool = "manual";
    setMsg("Cara interior de " + stp.name + " cargada en sus coordenadas Z.");
    renderAllLocal();
  });

  const settings = $<HTMLDetailsElement>("imSettings");
  if (settings) settings.ontoggle = () => { settingsOpen = settings.open; };
  const range = (id: string, suffix: string, set: (v: number) => void, detect: boolean) => {
    const el = $<HTMLInputElement>(id); if (!el) return;
    el.oninput = () => {
      set(Number(el.value));
      const out = $(id + "Out"); if (out) out.textContent = el.value + suffix;
    };
    if (detect) el.onchange = () => reapplyDetection();
  };
  range("imThreshold", "", v => { M.threshold = v; }, true);
  range("imGap", " px", v => { M.gap = v; }, true);
  range("imEraseSize", " px", v => { M.eraseSize = v; }, false);
  const hatch = $<HTMLInputElement>("imHatch");
  if (hatch) hatch.onchange = () => { M.ignoreHatch = hatch.checked; reapplyDetection(); };
  const clean = $<HTMLInputElement>("imClean");
  if (clean) clean.onchange = () => { M.cleanEdges = clean.checked; reapplyDetection(); };
  const smooth = $<HTMLInputElement>("imSmooth");
  if (smooth) smooth.onchange = () => {
    const v = parseFloat(smooth.value);
    if (!Number.isFinite(v) || v < 0) { smooth.value = String(M.smoothMm); return; }
    M.smoothMm = v;
    if (M.raw) {
      pushUndo();
      M.pts = smoothContour(M.raw, v, pxPerMm() || 1).map(p => ({ img: p }));
      setMsg("Suavizado actualizado.");
    }
    renderAllLocal();
  };

  const piece = $<HTMLSelectElement>("imPiece");
  if (piece) piece.onchange = () => { M.piece = piece.value === "preforma" ? "preforma" : "mandril"; };
  const cad = $<HTMLInputElement>("imCad");
  if (cad) cad.onchange = () => { M.cadOnly = cad.checked; scheduleDraw(); };
  panel.querySelectorAll<HTMLButtonElement>("[data-del]").forEach(b => b.onclick = () => {
    pushUndo(); M.pts.splice(Number(b.dataset.del), 1);
    M.mask = null; M.raw = null; M.seeds = [];
    renderAllLocal();
  });
  on("imSave", saveDxf);
}

function renderAllLocal() {
  const panel = document.getElementById("imPanel");
  if (!panel) return;
  const scroll = panel.scrollTop;
  panel.innerHTML = panelHtml();
  bindPanel(panel);
  panel.scrollTop = scroll;

  const hint = document.getElementById("imToolHint");
  if (hint) hint.textContent = M.addZone ? "➕ Toca otra zona para sumarla" : toolHints[M.tool];
  const quick = document.getElementById("imQuick");
  if (quick) {
    let q = "";
    if (M.full) {
      q = '<button type="button" class="btn small ' + (M.tool === "pan" ? "on" : "") + '" id="imQuickPan" aria-label="Mover vista">✋ Mover</button>';
      if (M.tool === "crop") q += '<button type="button" class="btn small" id="imQuickFull">Imagen completa</button>';
      else if (M.step === 3) {
        q += '<button type="button" class="btn small ' + (M.tool === "magic" ? "on" : "") + '" id="imQuickMagic" aria-label="Varita Mágica">🪄 Varita</button>';
      }
    }
    quick.innerHTML = q;
    const f = document.getElementById("imQuickFull"); if (f) f.onclick = () => applyCrop(fullRect());
    const p = document.getElementById("imQuickPan");
    if (p) p.onclick = () => {
      if (M.tool === "pan") {
        M.tool = M.step === 2 ? (M.scalePts.length === 2 ? "origin" : "scale") : M.step === 3 ? "magic" : "pan";
        renderAllLocal();
      } else { M.tool = "pan"; M.addZone = false; renderAllLocal(); }
    };
    const m = document.getElementById("imQuickMagic"); if (m) m.onclick = () => setTool("magic");
  }
  if (canvas) canvas.style.cursor = M.tool === "pan" ? "grab" : "crosshair";
  updateLive(); scheduleDraw();
}

export function renderImgMode() {
  const app = document.getElementById("app")!;
  observer?.disconnect();
  document.getElementById("imLayout")?.remove();
  app.insertAdjacentHTML("beforeend",
    '<div class="layout imgmode" id="imLayout"><aside id="imPanel"></aside><div class="viewer" id="imViewer">' +
    '<div class="toolbar im-toolbar"><div id="imQuick" class="im-quick"></div><span class="im-spacer"></span>' +
    '<button type="button" class="btn small" id="imZout" aria-label="Alejar">−</button>' +
    '<button type="button" class="btn small" id="imZin" aria-label="Acercar">+</button>' +
    '<button type="button" class="btn small" id="imFit">Encuadrar</button></div>' +
    '<canvas id="imView" aria-label="Plano para extraer contorno"></canvas>' +
    '<div class="im-readout" id="imReadout"></div><div class="im-hint" id="imToolHint"></div>' +
    '</div></div>');
  canvas = document.getElementById("imView") as HTMLCanvasElement;
  ctx = canvas.getContext("2d")!;
  setupCanvas();
  document.getElementById("imFit")!.onclick = () => { fitView(); draw(); };
  document.getElementById("imZin")!.onclick = () => { zoomAt(W() / 2, H() / 2, 1.3); draw(); };
  document.getElementById("imZout")!.onclick = () => { zoomAt(W() / 2, H() / 2, 1 / 1.3); draw(); };
  const lay = document.getElementById("imLayout")!;
  lay.addEventListener("dragover", e => { e.preventDefault(); e.stopPropagation(); });
  lay.addEventListener("drop", e => {
    e.preventDefault(); e.stopPropagation();
    const f = e.dataTransfer?.files?.[0]; if (f) void loadFile(f);
  });
  let lastW = 0, lastH = 0;
  observer = new ResizeObserver(() => {
    if (!canvas.isConnected) { observer?.disconnect(); return; }
    const w = W(), h = H();
    if (lastW && lastH && (w !== lastW || h !== lastH)) {
      M.view.ox += (w - lastW) / 2;
      M.view.oy += (h - lastH) / 2;
    }
    lastW = w; lastH = h;
    scheduleDraw();
  });
  observer.observe(canvas);
  renderAllLocal();
  requestAnimationFrame(() => { if (!M.view.fitted) fitView(); draw(); });
}

export function setStpGetter(fn: () => StpSource | null) { stpGetter = fn; }
export function imgModeResize() { if (canvas && canvas.isConnected) scheduleDraw(); }

export function imgModeDebug() {
  return {
    step: M.step, tool: M.tool, busy: M.busy, hasImage: !!M.full,
    imageSize: M.full ? { w: M.full.width, h: M.full.height } : null,
    pdfPages: pdf?.doc.numPages || 0, pdfPage: M.pdfPage,
    crop: { ...M.crop }, strokes: M.strokes.map(s => ({ kind: s.kind, pts: s.pts.map(copy) })),
    scalePts: M.scalePts.map(copy), knownMm: M.knownMm, pxPerMm: pxPerMm(),
    origin: M.origin ? copy(M.origin) : null, rot: M.rot, flipZ: M.flipZ, flipR: M.flipR,
    axes: calibDirs(M), magnet: M.magnet, closed: M.closed, addZone: M.addZone,
    message: M.msg, messageKind: M.msgKind,
    ptsImg: M.pts.map(p => ptImg(p)), ptsZR: M.pts.map(p => ptZR(p)), contour: contourZR(),
    view: { ...M.view },
    toScreen: (x: number, y: number) => toScreen({ x, y }),
  };
}

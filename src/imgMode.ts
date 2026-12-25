// Modo "✏️ Plano (Imagen) → DXF 1:1": asistente guiado de 3 pasos, 100% local en el navegador.
import { buildDxf } from "./core/export";
import { saveFile } from "./core/saveFile";
import { imgToZR, zrToImg, pxPerMmFrom, toGray, snapToLine, calibDirs, type IP, type ZR, type Calib, type Gray } from "./core/imgdxf";

export interface StpSource { name: string; inner: ZR[] }

interface TracePt { img?: IP; mm?: ZR }
type Closed = "no" | "inicio" | "eje";

const M = {
  step: 1 as 1 | 2 | 3,
  img: null as HTMLImageElement | null,
  imgName: "",
  gray: null as Gray | null,
  pick: "scale" as "scale" | "origin",
  scalePts: [] as IP[],
  knownMm: "",
  origin: null as IP | null,
  rot: 0,
  flipZ: false,
  flipR: false,
  piece: "mandril" as "mandril" | "preforma",
  magnet: true,
  pts: [] as TracePt[],
  undo: [] as { pts: TracePt[]; closed: Closed }[],
  closed: "no" as Closed,
  cadOnly: false,
  msg: "",
  msgKind: "info" as "info" | "err",
  view: { s: 1, ox: 0, oy: 0, fitted: false },
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const f2 = (v: number) => (Number.isFinite(v) ? v.toFixed(2) : "—");

function knownMmNum(): number { return parseFloat(M.knownMm.replace(",", ".")); }
function pxPerMm(): number | null {
  if (M.scalePts.length < 2) return null;
  return pxPerMmFrom(M.scalePts[0], M.scalePts[1], knownMmNum());
}
function calib(): Calib | null {
  const k = pxPerMm();
  if (!k || !M.origin) return null;
  return { pxPerMm: k, origin: M.origin, rot: M.rot, flipZ: M.flipZ, flipR: M.flipR };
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
function pushUndo() {
  M.undo.push({ pts: M.pts.map((p) => ({ ...p })), closed: M.closed });
  if (M.undo.length > 60) M.undo.shift();
}
function setMsg(text: string, kind: "info" | "err" = "info") { M.msg = text; M.msgKind = kind; }

/** Contorno final en mm (Z, r), con cierre opcional. */
export function contourZR(): ZR[] {
  const out: ZR[] = [];
  for (const p of M.pts) { const q = ptZR(p); if (q) out.push(q); }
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
function summary(): string {
  if (!M.pts.length) return "0 puntos";
  const c = contourZR();
  if (!c.length) return M.pts.length + " puntos · falta calibrar (Paso 1) para ver mm";
  let zMin = Infinity, zMax = -Infinity, rMax = -Infinity;
  for (const q of c) { zMin = Math.min(zMin, q.z); zMax = Math.max(zMax, q.z); rMax = Math.max(rMax, Math.abs(q.r)); }
  return M.pts.length + " puntos · Z " + f2(zMin) + " → " + f2(zMax) + " · Largo " + f2(zMax - zMin) + " mm · Ø máx " + f2(2 * rMax) + " mm";
}

// ---------------- DOM ----------------
let canvas: HTMLCanvasElement;
let ctx: CanvasRenderingContext2D;
let stpGetter: () => StpSource | null = () => null;
let loupe: { at: IP; mark: IP | null } | null = null;

const W = () => canvas.clientWidth, H = () => canvas.clientHeight;
const toScreen = (p: IP): IP => ({ x: M.view.ox + p.x * M.view.s, y: M.view.oy + p.y * M.view.s });
const toImg = (p: IP): IP => ({ x: (p.x - M.view.ox) / M.view.s, y: (p.y - M.view.oy) / M.view.s });

function fitView() {
  if (!M.img) return;
  const pad = 12;
  const s = Math.min((W() - 2 * pad) / M.img.naturalWidth, (H() - 2 * pad) / M.img.naturalHeight);
  M.view.s = s > 0 ? s : 1;
  M.view.ox = (W() - M.img.naturalWidth * M.view.s) / 2;
  M.view.oy = (H() - M.img.naturalHeight * M.view.s) / 2;
  M.view.fitted = true;
}
function zoomAt(x: number, y: number, k: number) {
  const ns = Math.max(0.02, Math.min(40, M.view.s * k));
  const kk = ns / M.view.s;
  M.view.ox = x - (x - M.view.ox) * kk;
  M.view.oy = y - (y - M.view.oy) * kk;
  M.view.s = ns;
}

// ---------------- dibujo ----------------
function drawMarker(p: IP, color: string, label: string, r = 7) {
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(p.x - r - 5, p.y); ctx.lineTo(p.x + r + 5, p.y); ctx.moveTo(p.x, p.y - r - 5); ctx.lineTo(p.x, p.y + r + 5); ctx.stroke();
  if (label) { ctx.font = "bold 12px system-ui"; ctx.fillText(label, p.x + r + 4, p.y - r - 3); }
  ctx.restore();
}

function draw() {
  if (!canvas || !canvas.isConnected) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(W() * dpr) || canvas.height !== Math.round(H() * dpr)) { canvas.width = Math.round(W() * dpr); canvas.height = Math.round(H() * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cad = M.step === 3 && M.cadOnly;
  ctx.fillStyle = cad ? "#ffffff" : "#0a1020";
  ctx.fillRect(0, 0, W(), H());
  if (!M.img) {
    ctx.fillStyle = "#93a4c0"; ctx.font = "15px system-ui"; ctx.textAlign = "center";
    ctx.fillText("Carga la imagen de tu plano (Paso 1)", W() / 2, H() / 2);
    ctx.textAlign = "start";
    return;
  }
  if (!M.view.fitted) fitView();
  if (!cad) {
    ctx.save();
    ctx.imageSmoothingEnabled = M.view.s < 1.5;
    ctx.drawImage(M.img, M.view.ox, M.view.oy, M.img.naturalWidth * M.view.s, M.img.naturalHeight * M.view.s);
    ctx.restore();
  } else {
    const c = calib();
    if (c) {
      ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 1;
      const stepPx = 10 * c.pxPerMm * M.view.s;
      if (stepPx > 6) {
        const o = toScreen(c.origin);
        for (let x = ((o.x % stepPx) + stepPx) % stepPx; x < W(); x += stepPx) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H()); ctx.stroke(); }
        for (let y = ((o.y % stepPx) + stepPx) % stepPx; y < H(); y += stepPx) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W(), y); ctx.stroke(); }
      }
    }
  }
  // puntos de escala
  if (M.scalePts.length) {
    const a = toScreen(M.scalePts[0]);
    if (M.scalePts.length === 2) {
      const b = toScreen(M.scalePts[1]);
      ctx.save(); ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.restore();
      drawMarker(b, "#f59e0b", "E2");
    }
    drawMarker(a, "#f59e0b", "E1");
  }
  // origen y ejes
  const c = calib();
  if (M.origin) {
    const o = toScreen(M.origin);
    const { zd, rd } = calibDirs({ rot: M.rot, flipZ: M.flipZ, flipR: M.flipR });
    const L = Math.max(W(), H()) * 2;
    ctx.save();
    ctx.strokeStyle = "rgba(239,68,68,.85)"; ctx.lineWidth = 1.5; ctx.setLineDash([10, 5]);
    ctx.beginPath(); ctx.moveTo(o.x - zd.x * L, o.y - zd.y * L); ctx.lineTo(o.x + zd.x * L, o.y + zd.y * L); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#16a34a"; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + zd.x * 60, o.y + zd.y * 60); ctx.stroke();
    ctx.fillStyle = "#16a34a"; ctx.font = "bold 13px system-ui"; ctx.fillText("+Z", o.x + zd.x * 68 - 6, o.y + zd.y * 68 + 4);
    ctx.strokeStyle = "#2563eb";
    ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + rd.x * 50, o.y + rd.y * 50); ctx.stroke();
    ctx.fillStyle = "#2563eb"; ctx.fillText("+lado", o.x + rd.x * 58 - 12, o.y + rd.y * 58 + 4);
    ctx.restore();
    drawMarker(o, "#ef4444", "Z=0");
  }
  // contorno
  const scr: (IP | null)[] = M.pts.map((p) => { const q = ptImg(p); return q ? toScreen(q) : null; });
  const czr = contourZR();
  ctx.save();
  ctx.strokeStyle = cad ? "#0f172a" : "#e11d48"; ctx.lineWidth = cad ? 1.6 : 2.5;
  ctx.beginPath();
  let started = false;
  for (const s of scr) { if (!s) continue; if (!started) { ctx.moveTo(s.x, s.y); started = true; } else ctx.lineTo(s.x, s.y); }
  if (M.closed !== "no" && c && czr.length > M.pts.length) {
    for (let i = M.pts.length; i < czr.length; i++) { const s = toScreen(zrToImg(czr[i], c)); ctx.lineTo(s.x, s.y); }
  }
  ctx.stroke();
  scr.forEach((s, i) => {
    if (!s) return;
    if (M.pts.length > 30 && i !== 0 && i !== M.pts.length - 1) return;
    ctx.fillStyle = "#ffffff"; ctx.strokeStyle = cad ? "#0f172a" : "#e11d48"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    const q = ptZR(M.pts[i]);
    ctx.font = "bold 11px system-ui";
    if (M.pts.length > 30 && i !== 0 && i !== M.pts.length - 1) return; // muchos puntos (p. ej. desde .STP): solo extremos
    const label = String(i + 1) + (q && M.step !== 1 ? " (" + f2(q.z) + ", Ø" + f2(2 * q.r) + ")" : "");
    ctx.lineWidth = 3; ctx.strokeStyle = cad ? "#ffffff" : "rgba(255,255,255,.85)"; ctx.strokeText(label, s.x + 8, s.y - 7);
    ctx.fillStyle = cad ? "#334155" : "#be123c"; ctx.fillText(label, s.x + 8, s.y - 7);
  });
  ctx.restore();
  if (loupe) drawLoupe(loupe.at, loupe.mark);
}

function drawLoupe(at: IP, mark: IP | null) {
  if (!M.img) return;
  const R = 62;
  let cx = at.x + 85, cy = at.y - 95;
  if (cx + R > W()) cx = at.x - 85;
  if (cy - R < 0) cy = at.y + 95;
  cx = Math.max(R + 2, Math.min(W() - R - 2, cx));
  cy = Math.max(R + 2, Math.min(H() - R - 2, cy));
  const mag = Math.max(3, M.view.s * 3);
  const src = toImg(at);
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = "#fff"; ctx.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  ctx.imageSmoothingEnabled = false;
  const half = R / mag;
  ctx.drawImage(M.img, src.x - half, src.y - half, 2 * half, 2 * half, cx - R, cy - R, 2 * R, 2 * R);
  ctx.strokeStyle = "#e11d48"; ctx.lineWidth = 1.5;
  for (const p of M.pts) { const q = ptImg(p); if (!q) continue; const lx = cx + (q.x - src.x) * mag, ly = cy + (q.y - src.y) * mag; ctx.beginPath(); ctx.arc(lx, ly, 4, 0, Math.PI * 2); ctx.stroke(); }
  if (mark) {
    const lx = cx + (mark.x - src.x) * mag, ly = cy + (mark.y - src.y) * mag;
    ctx.strokeStyle = "#16a34a"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(lx, ly, 7, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.strokeStyle = "rgba(225,29,72,.9)"; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx - 9, cy); ctx.moveTo(cx + 9, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy - 9); ctx.moveTo(cx, cy + 9); ctx.lineTo(cx, cy + R); ctx.stroke();
  ctx.restore();
  ctx.save(); ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
}

// ---------------- interacción ----------------
const pointers = new Map<number, IP>();
let pinchDist = 0;
let down: { p: IP; moved: boolean; dragIdx: number; multi: boolean; snapshot: boolean } | null = null;
let lastTap: { p: IP; t: number } | null = null;

function hitPoint(sp: IP): number {
  let best = -1, bd = 18;
  M.pts.forEach((p, i) => { const q = ptImg(p); if (!q) return; const s = toScreen(q); const d = Math.hypot(s.x - sp.x, s.y - sp.y); if (d < bd) { bd = d; best = i; } });
  return best;
}
function magnetRadiusImg(): number {
  // ~14 px de la imagen; si la imagen está muy alejada, al menos ~9 px de pantalla (máx. 28 px de imagen)
  const byScreen = 9 / Math.max(M.view.s, 1e-6);
  return Math.min(28, Math.max(14, byScreen));
}
function applyMagnet(ip: IP): { p: IP; snapped: boolean } {
  if (!M.magnet || !M.gray) return { p: ip, snapped: false };
  const r = snapToLine(M.gray, ip.x, ip.y, magnetRadiusImg());
  return { p: { x: r.x, y: r.y }, snapped: r.snapped };
}

function onDouble(sp: IP) {
  if (!M.img) { setMsg("Primero carga la imagen del plano.", "err"); renderPanel(); return; }
  const ip = toImg(sp);
  if (M.step === 1) {
    if (M.pick === "scale") {
      if (M.scalePts.length >= 2) M.scalePts = [];
      M.scalePts.push(ip);
      if (M.scalePts.length === 2) {
        if (!M.origin) M.pick = "origin";
        setMsg("Escala marcada. Escribe la medida real (mm) de esa cota" + (M.origin ? "." : " y ahora marca Z=0 sobre la línea de centro."));
      } else setMsg("Primer punto de escala marcado. Doble clic / doble toque en el otro extremo de la cota.");
    } else {
      M.origin = ip;
      setMsg("Z=0 marcado. Revisa las flechas: +Z (verde) y +lado (azul). Si no coinciden usa Rotar 90° / Invertir.");
    }
    renderPanel(); draw();
    return;
  }
  if (hitPoint(sp) >= 0) return; // sobre un punto existente no se duplica
  const m = applyMagnet(ip);
  pushUndo();
  M.pts.push({ img: m.p });
  if (!calib()) setMsg("Punto agregado, pero falta calibrar escala y Z=0 en el Paso 1 para tener mm.", "err");
  else setMsg(m.snapped ? "Punto " + M.pts.length + " agregado y pegado a la línea 🧲." : "Punto " + M.pts.length + " agregado.");
  renderPanel(); draw();
}

function setupCanvas() {
  const pos = (e: PointerEvent | WheelEvent): IP => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const p = pos(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]; pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      if (down) down.multi = true;
      loupe = null;
      return;
    }
    const dragIdx = M.step !== 1 && M.img ? hitPoint(p) : -1;
    down = { p, moved: false, dragIdx, multi: false, snapshot: false };
    if (dragIdx >= 0) { loupe = { at: p, mark: ptImg(M.pts[dragIdx]) }; draw(); }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = pos(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === "mouse" && M.step !== 1) {
        const h = hitPoint(p);
        const nl = h >= 0 ? { at: p, mark: ptImg(M.pts[h]) } : null;
        if (nl || loupe) { loupe = nl; draw(); }
      }
      return;
    }
    const prev = pointers.get(e.pointerId)!;
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchDist);
      pinchDist = d; draw();
      return;
    }
    if (!down) return;
    if (!down.moved && Math.hypot(p.x - down.p.x, p.y - down.p.y) > 7) down.moved = true;
    if (!down.moved) return;
    if (down.dragIdx >= 0) {
      if (!down.snapshot) { pushUndo(); down.snapshot = true; }
      const m = applyMagnet(toImg(p));
      M.pts[down.dragIdx] = { img: m.p };
      loupe = { at: p, mark: m.snapped ? m.p : null };
      updateLive();
    } else {
      M.view.ox += p.x - prev.x; M.view.oy += p.y - prev.y;
    }
    draw();
  });
  const end = (e: PointerEvent) => {
    const p = pos(e);
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (!down) return;
    if (down.multi) { if (pointers.size === 0) { down = null; loupe = null; lastTap = null; draw(); } return; }
    const d = down; down = null;
    if (d.dragIdx >= 0) { loupe = null; renderPanel(); draw(); return; }
    if (d.moved || e.type === "pointercancel") { loupe = null; draw(); return; }
    // clic/toque simple: nunca agrega puntos; solo sirve para detectar el doble clic / doble toque
    const now = performance.now();
    if (lastTap && now - lastTap.t < 450 && Math.hypot(p.x - lastTap.p.x, p.y - lastTap.p.y) < 30) {
      const mid = { x: (p.x + lastTap.p.x) / 2, y: (p.y + lastTap.p.y) / 2 };
      lastTap = null;
      onDouble(mid);
    } else lastTap = { p, t: now };
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  canvas.addEventListener("dblclick", (e) => e.preventDefault());
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); const p = pos(e); zoomAt(p.x, p.y, Math.exp(-e.deltaY * 0.0015)); draw(); }, { passive: false });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
}

// ---------------- carga de imagen ----------------
function useImage(img: HTMLImageElement, name: string) {
  M.img = img; M.imgName = name;
  const off = document.createElement("canvas");
  off.width = img.naturalWidth; off.height = img.naturalHeight;
  const c = off.getContext("2d", { willReadFrequently: true })!;
  c.fillStyle = "#fff"; c.fillRect(0, 0, off.width, off.height);
  c.drawImage(img, 0, 0);
  const d = c.getImageData(0, 0, off.width, off.height);
  M.gray = toGray(d.data, off.width, off.height);
  M.scalePts = []; M.origin = null; M.pick = "scale"; M.rot = 0; M.flipZ = false; M.flipR = false;
  M.pts = []; M.undo = []; M.closed = "no"; M.step = 1;
  M.view.fitted = false;
  setMsg("Imagen cargada. Paso 1: doble clic / doble toque en los 2 extremos de una cota conocida.");
  renderImgMode();
}
function loadImageFile(file: File) {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => useImage(img, file.name);
  img.onerror = () => { setMsg("No se pudo abrir la imagen: " + file.name, "err"); renderImgMode(); };
  img.src = url;
}

/** Plano sintético de práctica (inventado): perfil escalonado con línea de centro y cotas. */
function demoPlanImage(): HTMLImageElement {
  const cv = document.createElement("canvas");
  cv.width = 1200; cv.height = 760;
  const c = cv.getContext("2d")!;
  c.fillStyle = "#fff"; c.fillRect(0, 0, 1200, 760);
  c.strokeStyle = "#111"; c.fillStyle = "#111"; c.lineWidth = 3;
  // línea de centro
  c.save(); c.setLineDash([24, 6, 4, 6]); c.lineWidth = 1.5; c.beginPath(); c.moveTo(60, 640); c.lineTo(1140, 640); c.stroke(); c.restore();
  // perfil (línea de 3 px)
  c.beginPath();
  c.moveTo(200, 640); c.lineTo(200, 300); c.lineTo(520, 300); c.lineTo(520, 220); c.lineTo(860, 220); c.lineTo(860, 380); c.lineTo(1000, 380); c.lineTo(1000, 640);
  c.stroke();
  // cota horizontal 200..860 = 660 px
  c.lineWidth = 1.2;
  c.beginPath(); c.moveTo(200, 120); c.lineTo(860, 120); c.moveTo(200, 100); c.lineTo(200, 290); c.moveTo(860, 100); c.lineTo(860, 210); c.stroke();
  c.font = "22px system-ui"; c.fillText("330.00", 500, 112);
  c.font = "18px system-ui"; c.fillText("PLANO DE PRÁCTICA (inventado) · escala: cota 330 mm", 60, 50);
  const img = new Image();
  img.src = cv.toDataURL("image/png");
  return img;
}

// ---------------- panel ----------------
function stepBtn(n: 1 | 2 | 3, label: string) {
  return '<button class="btn small stepb ' + (M.step === n ? "on" : "") + '" data-step="' + n + '">' + label + "</button>";
}

function panelHtml(): string {
  const k = pxPerMm();
  const stp = stpGetter();
  let h = '<div class="row steps">' + stepBtn(1, "1 · Cargar y calibrar") + stepBtn(2, "2 · Trazar") + stepBtn(3, "3 · Exportar") + "</div>";
  if (M.step === 1) {
    h += '<section class="panel"><h2>Paso 1 · Cargar imagen y calibrar</h2>' +
      '<label class="file ' + (M.img ? "loaded" : "") + '"><span class="t">📂 Cargar imagen de plano</span><span class="n">' + esc(M.imgName || "PNG / JPG / foto del plano · toca aquí") + '</span><input type="file" id="imFile" /></label>' +
      '<div class="row" style="margin-top:8px"><button class="btn small" id="imDemo">🧪 Plano de práctica</button>' + (M.img ? '<button class="btn small" id="imDel">🗑 Quitar imagen</button>' : "") + "</div>" +
      '<p class="small muted hint">Gestos: <b>arrastra = mover</b> · <b>rueda / pellizco = zoom</b> · <b>doble clic (PC) / doble toque (iPhone) = marcar punto</b>. Un clic o un arrastre nunca pone puntos.</p>' +
      '<div class="row" style="margin-top:6px"><button class="btn small ' + (M.pick === "scale" ? "on" : "") + '" id="imPickScale">① Escala (2 puntos) ' + (M.scalePts.length === 2 ? "✓" : M.scalePts.length + "/2") + '</button>' +
      '<button class="btn small ' + (M.pick === "origin" ? "on" : "") + '" id="imPickOrigin">② Eje X=0 y Z=0 (1 punto) ' + (M.origin ? "✓" : "") + "</button></div>";
    if (M.pick === "scale") h += '<p class="small">Marca con doble clic / doble toque los <b>2 extremos de una cota conocida</b> (E1 y E2).</p>';
    else h += '<p class="small">Marca con doble clic / doble toque <b>1 punto sobre la línea de centro</b> donde quieras <b>Z = 0</b>.</p>';
    h += '<div class="row"><span>Medida real de la cota</span><input type="text" inputmode="decimal" id="imMm" placeholder="ej. 235.5" value="' + esc(M.knownMm) + '" /><span>mm</span></div>' +
      '<div class="small" id="imScaleInfo" style="margin-top:6px">' + (k ? "Escala: <b>" + k.toFixed(4) + " px/mm</b> (" + (1 / k).toFixed(4) + " mm/px)" : M.scalePts.length === 2 ? "Escribe la medida real en mm para calcular px/mm." : "Escala: —") + "</div>" +
      '<div class="row" style="margin-top:8px"><button class="btn small" id="imRot">⟳ Rotar 90°</button><button class="btn small ' + (M.flipZ ? "on" : "") + '" id="imFlipZ">↔ Invertir Z</button><button class="btn small ' + (M.flipR ? "on" : "") + '" id="imFlipR">↕ Invertir lado</button></div>' +
      '<p class="small muted">Flecha verde = +Z · flecha azul = lado donde está el perfil (+Ø). Giro actual: ' + (M.rot * 90) + "°.</p>" +
      '<div class="row" style="margin-top:8px"><button class="btn primary" id="imNext2" ' + (calib() ? "" : "disabled") + ">Siguiente: Trazar →</button></div></section>";
  } else if (M.step === 2) {
    h += '<section class="panel"><h2>Paso 2 · Trazar el contorno</h2>' +
      '<div class="row"><span class="small">Pieza:</span><button class="btn small ' + (M.piece === "mandril" ? "on" : "") + '" data-piece="mandril">Mandril</button><button class="btn small ' + (M.piece === "preforma" ? "on" : "") + '" data-piece="preforma">Preforma (Casting)</button></div>' +
      '<div class="row" style="margin-top:8px"><label class="chk"><input type="checkbox" id="imMagnet" ' + (M.magnet ? "checked" : "") + '/> 🧲 Pegar a línea</label></div>' +
      '<p class="small muted hint"><b>Doble clic / doble toque</b> agrega el siguiente punto (se pega solo al centro de la línea negra si 🧲 está activo). <b>Arrastra un punto</b> para reacomodarlo. Arrastrar fuera de un punto mueve la vista.</p>' +
      '<div class="row"><button class="btn small" id="imUndo" ' + (M.undo.length ? "" : "disabled") + '>↩ Deshacer</button><button class="btn small" id="imClear" ' + (M.pts.length ? "" : "disabled") + '>🧹 Limpiar</button>' +
      '<button class="btn small" id="imClose" ' + (M.pts.length >= 2 ? "" : "disabled") + ">🔒 Cerrar contorno" + (M.closed !== "no" ? " ✓" : "") + "</button>" +
      '<select id="imCloseMode" class="sel"><option value="inicio" ' + (M.closed !== "eje" ? "selected" : "") + '>al punto inicial</option><option value="eje" ' + (M.closed === "eje" ? "selected" : "") + '>al eje X=0</option></select></div>';
    if (stp) h += '<div class="row" style="margin-top:8px"><button class="btn small" id="imStp" ' + (calib() ? "" : "disabled") + '>⚡ Completar cara interior desde .STP</button><span class="small muted">' + esc(stp.name) + "</span></div>";
    else h += '<p class="small muted">Tip: si cargas un .STP en la pestaña Overlay, aquí aparece <b>⚡ Completar cara interior desde .STP</b>.</p>';
    h += '<div class="small" id="imSummary" style="margin-top:8px"><b>' + esc(summary()) + "</b></div>" + ptsTable() +
      '<div class="row" style="margin-top:8px"><button class="btn small" data-step="1">← Paso 1</button><button class="btn primary" id="imNext3" ' + (M.pts.length >= 2 && calib() ? "" : "disabled") + ">Siguiente: Exportar →</button></div></section>";
  } else {
    h += '<section class="panel"><h2>Paso 3 · Exportar DXF 1:1</h2>' +
      '<div class="row"><span class="small">Pieza:</span><button class="btn small ' + (M.piece === "mandril" ? "on" : "") + '" data-piece="mandril">Mandril</button><button class="btn small ' + (M.piece === "preforma" ? "on" : "") + '" data-piece="preforma">Preforma (Casting)</button></div>' +
      '<div class="row" style="margin-top:8px"><label class="chk"><input type="checkbox" id="imCad" ' + (M.cadOnly ? "checked" : "") + "/> Ver solo contorno limpio (CAD)</label></div>" +
      '<div class="small" id="imSummary" style="margin-top:8px"><b>' + esc(summary()) + "</b></div>" +
      '<p class="small muted">DXF R12 (AC1009) · 1 POLYLINE · <b>X del DXF = Z mm</b>, <b>Y del DXF = Ø mm</b>. Abre directo en Variforma Studio v2 y Variforma Forge.</p>' +
      ptsTable() +
      '<div class="row" style="margin-top:8px"><button class="btn small" data-step="2">← Paso 2</button><button class="btn primary" id="imSave" ' + (contourZR().length >= 2 ? "" : "disabled") + ">💾 Guardar DXF 1:1</button></div></section>";
  }
  if (M.msg) h += '<div class="msg ' + M.msgKind + '">' + esc(M.msg) + "</div>";
  return h;
}

function ptsTable(): string {
  if (!M.pts.length) return "";
  const rows = M.pts.map((p, i) => { const q = ptZR(p); return "<tr><td>" + (i + 1) + "</td><td>" + (q ? f2(q.z) : "—") + "</td><td>" + (q ? f2(2 * q.r) : "—") + "</td><td><button class=\"btn small\" data-del=\"" + i + "\">✕</button></td></tr>"; }).join("");
  return '<details class="ptlist" ' + (M.pts.length <= 12 ? "open" : "") + '><summary>Puntos en mm reales</summary><div class="scroll"><table><thead><tr><th>#</th><th>Z mm</th><th>ØX mm</th><th></th></tr></thead><tbody>' + rows + "</tbody></table></div></details>";
}

function updateLive() {
  const el = document.getElementById("imSummary");
  if (el) el.innerHTML = "<b>" + esc(summary()) + "</b>";
  const ro = document.getElementById("imReadout");
  if (ro) ro.textContent = readoutText();
}
function readoutText(): string {
  const k = pxPerMm();
  const parts = [M.img ? "Imagen: " + M.imgName : "Sin imagen"];
  parts.push(k ? k.toFixed(3) + " px/mm" : "Sin escala");
  parts.push(calib() ? "Z=0 ✓" : "Z=0 sin marcar o sin escala");
  if (M.step !== 1) parts.push(summary());
  return parts.join(" · ");
}

function renderPanel() {
  const p = document.getElementById("imPanel");
  if (!p) return;
  p.innerHTML = panelHtml();
  bindPanel();
  updateLive();
}

function bindPanel() {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
  document.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((b) => b.onclick = () => { M.step = (+b.dataset.step!) as 1 | 2 | 3; loupe = null; renderPanel(); draw(); });
  const fi = $("imFile") as HTMLInputElement | null;
  if (fi) fi.onchange = () => { const f = fi.files?.[0]; if (f) loadImageFile(f); };
  const demo = $("imDemo");
  if (demo) demo.onclick = () => { const img = demoPlanImage(); if (img.complete && img.naturalWidth) useImage(img, "Plano de práctica (inventado)"); else img.onload = () => useImage(img, "Plano de práctica (inventado)"); };
  const del = $("imDel");
  if (del) del.onclick = () => { M.img = null; M.gray = null; M.imgName = ""; M.scalePts = []; M.origin = null; M.pts = []; M.undo = []; renderImgMode(); };
  const ps = $("imPickScale"); if (ps) ps.onclick = () => { M.pick = "scale"; renderPanel(); };
  const po = $("imPickOrigin"); if (po) po.onclick = () => { M.pick = "origin"; renderPanel(); };
  const mm = $("imMm") as HTMLInputElement | null;
  if (mm) mm.oninput = () => { M.knownMm = mm.value; const k = pxPerMm(); const si = $("imScaleInfo"); if (si) si.innerHTML = k ? "Escala: <b>" + k.toFixed(4) + " px/mm</b> (" + (1 / k).toFixed(4) + " mm/px)" : M.scalePts.length === 2 ? "Escribe la medida real en mm para calcular px/mm." : "Escala: —"; const nb = $("imNext2") as HTMLButtonElement | null; if (nb) nb.disabled = !calib(); updateLive(); draw(); };
  const rot = $("imRot"); if (rot) rot.onclick = () => { M.rot = (M.rot + 1) % 4; renderPanel(); draw(); };
  const fz = $("imFlipZ"); if (fz) fz.onclick = () => { M.flipZ = !M.flipZ; renderPanel(); draw(); };
  const fr = $("imFlipR"); if (fr) fr.onclick = () => { M.flipR = !M.flipR; renderPanel(); draw(); };
  const n2 = $("imNext2"); if (n2) n2.onclick = () => { M.step = 2; renderPanel(); draw(); };
  const n3 = $("imNext3"); if (n3) n3.onclick = () => { M.step = 3; renderPanel(); draw(); };
  document.querySelectorAll<HTMLButtonElement>("[data-piece]").forEach((b) => b.onclick = () => { M.piece = b.dataset.piece as "mandril" | "preforma"; renderPanel(); });
  const mg = $("imMagnet") as HTMLInputElement | null; if (mg) mg.onchange = () => { M.magnet = mg.checked; };
  const un = $("imUndo"); if (un) un.onclick = () => { const u = M.undo.pop(); if (u) { M.pts = u.pts; M.closed = u.closed; } renderPanel(); draw(); };
  const cl = $("imClear"); if (cl) cl.onclick = () => { pushUndo(); M.pts = []; M.closed = "no"; renderPanel(); draw(); };
  const close = $("imClose"); if (close) close.onclick = () => {
    pushUndo();
    if (M.closed !== "no") { M.closed = "no"; setMsg("Contorno abierto."); }
    else { const sel = $("imCloseMode") as HTMLSelectElement | null; M.closed = (sel?.value === "eje" ? "eje" : "inicio"); setMsg(M.closed === "eje" ? "Contorno cerrado bajando al eje X=0." : "Contorno cerrado al punto inicial."); }
    renderPanel(); draw();
  };
  const stpB = $("imStp"); if (stpB) stpB.onclick = () => {
    const stp = stpGetter(); const c = calib();
    if (!stp || !c) return;
    pushUndo();
    M.pts = stp.inner.map((q) => ({ mm: { z: q.z, r: q.r } }));
    M.closed = "no";
    setMsg("Cara interior del .STP cargada (" + stp.inner.length + " puntos, en sus coordenadas Z). Si no coincide con el plano, usa ΔZ en Overlay o arrastra/ajusta.");
    renderPanel(); draw();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-del]").forEach((b) => b.onclick = () => { pushUndo(); M.pts.splice(+b.dataset.del!, 1); renderPanel(); draw(); });
  const cad = $("imCad") as HTMLInputElement | null; if (cad) cad.onchange = () => { M.cadOnly = cad.checked; draw(); };
  const sv = $("imSave"); if (sv) sv.onclick = () => {
    const pts = contourZR();
    if (pts.length < 2) { setMsg("Traza al menos 2 puntos antes de exportar.", "err"); renderPanel(); return; }
    const name = (M.piece === "mandril" ? "mandril" : "preforma") + "_plano_1a1.dxf";
    void saveFile(contourDxf(), { suggestedName: name, mime: "application/dxf", ext: ".dxf", description: "Dibujo DXF" });
  };
}

export function renderImgMode() {
  const app = document.getElementById("app")!;
  document.getElementById("imLayout")?.remove();
  app.insertAdjacentHTML("beforeend",
    '<div class="layout imgmode" id="imLayout"><aside id="imPanel"></aside><div class="viewer" id="imViewer">' +
    '<div class="toolbar"><button class="btn small" id="imFit">Ajustar vista</button><button class="btn small" id="imZin">＋</button><button class="btn small" id="imZout">－</button>' +
    '<span class="small muted">Doble clic / doble toque = marcar punto · arrastrar = mover · rueda / pellizco = zoom</span></div>' +
    '<canvas id="imView"></canvas><div class="readout" id="imReadout"></div></div></div>');
  canvas = document.getElementById("imView") as HTMLCanvasElement;
  ctx = canvas.getContext("2d")!;
  renderPanel();
  setupCanvas();
  document.getElementById("imFit")!.onclick = () => { fitView(); draw(); };
  document.getElementById("imZin")!.onclick = () => { zoomAt(W() / 2, H() / 2, 1.3); draw(); };
  document.getElementById("imZout")!.onclick = () => { zoomAt(W() / 2, H() / 2, 1 / 1.3); draw(); };
  const lay = document.getElementById("imLayout")!;
  lay.addEventListener("dragover", (e) => e.preventDefault());
  lay.addEventListener("drop", (e) => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f && (f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name))) loadImageFile(f); });
  draw();
  requestAnimationFrame(() => { if (!M.view.fitted) fitView(); draw(); });
}

export function setStpGetter(fn: () => StpSource | null) { stpGetter = fn; }

export function imgModeResize() { if (canvas && canvas.isConnected) { M.view.fitted = false; draw(); } }

export function imgModeDebug() {
  return {
    step: M.step, hasImage: !!M.img, scalePts: M.scalePts.map((p) => ({ ...p })), knownMm: M.knownMm, pxPerMm: pxPerMm(),
    origin: M.origin ? { ...M.origin } : null, rot: M.rot, flipZ: M.flipZ, flipR: M.flipR, magnet: M.magnet, closed: M.closed,
    ptsImg: M.pts.map((p) => ptImg(p)), ptsZR: M.pts.map((p) => ptZR(p)), contour: contourZR(),
    view: { ...M.view },
    toScreen: (x: number, y: number) => toScreen({ x, y }),
  };
}

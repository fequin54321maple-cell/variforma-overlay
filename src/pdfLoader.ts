import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";

export interface LocalPdf { doc: PDFDocumentProxy; task: PDFDocumentLoadingTask }

export function isMobileDevice(): boolean {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Limita cada lado y el área total para no agotar la memoria de Safari iOS. */
export function safeScale(w: number, h: number, desired = 1): number {
  const maxSide = 3500;
  const maxArea = isMobileDevice() ? 6_000_000 : 10_000_000;
  return Math.min(desired, maxSide / w, maxSide / h, Math.sqrt(maxArea / (w * h)));
}

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.floor(w));
  c.height = Math.max(1, Math.floor(h));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No hay memoria suficiente para abrir este plano.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  return c;
}

export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (c) { c.width = 0; c.height = 0; }
}

export async function openPdf(file: File): Promise<LocalPdf> {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const base = new URL(import.meta.env.BASE_URL + "pdfjs/", window.location.origin).href;
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({
    data,
    cMapUrl: base + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: base + "standard_fonts/",
    wasmUrl: base + "wasm/",
    iccUrl: base + "iccs/",
    isEvalSupported: false,
    useSystemFonts: true,
    maxImageSize: 16_000_000,
  });
  try {
    const doc = await task.promise;
    return { doc, task };
  } catch (e) {
    void task.destroy();
    throw e;
  }
}

export async function renderPdfPage(pdf: LocalPdf, pageNumber: number): Promise<HTMLCanvasElement> {
  const page = await pdf.doc.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = safeScale(base.width, base.height, 3);
    const viewport = page.getViewport({ scale });
    const c = makeCanvas(Math.min(3500, Math.ceil(viewport.width)), Math.min(3500, Math.ceil(viewport.height)));
    try {
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      await page.render({ canvas: c, canvasContext: ctx, viewport, background: "#ffffff" }).promise;
      return c;
    } catch (e) {
      releaseCanvas(c);
      throw e;
    }
  } finally {
    page.cleanup();
  }
}

export async function openImage(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("No se pudo abrir la imagen: " + file.name));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("La imagen está vacía.");
    const s = safeScale(img.naturalWidth, img.naturalHeight, 1);
    const c = makeCanvas(Math.max(1, Math.floor(img.naturalWidth * s)), Math.max(1, Math.floor(img.naturalHeight * s)));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    img.src = "";
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

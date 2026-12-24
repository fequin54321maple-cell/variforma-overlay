// Guardar como: pregunta dónde guardar y cómo nombrar (PC e iPhone/Safari).
// PC (Chrome/Edge con File System Access): diálogo nativo "Guardar como".
// iPhone / Safari / sin showSaveFilePicker: diálogo propio para el nombre y luego
// hoja de compartir (iOS: "Guardar en Archivos") o descarga con ese nombre.

export type SaveResult = "saved" | "shared" | "downloaded" | "cancelled";

export interface SaveOptions {
  suggestedName: string;
  mime: string;
  ext: string; // con punto, ej. ".dxf"
  description: string;
}

interface SavePickerHandle {
  createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
}
type PickerWindow = Window & {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<SavePickerHandle>;
};

const isAbort = (e: unknown) => !!e && typeof e === "object" && (e as { name?: string }).name === "AbortError";

/** Limpia el nombre y garantiza que termine con la extensión correcta. */
export function normalizeName(input: string, suggested: string, ext: string): string {
  const e = ext.startsWith(".") ? ext.toLowerCase() : "." + ext.toLowerCase();
  let n = (input || "").trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "");
  if (!n) n = suggested;
  // quita una extensión distinta escrita al final (ej. "rin.txt") solo si es corta y conocida
  if (!n.toLowerCase().endsWith(e)) n = n.replace(/\.(dxf|png|txt|jpg|jpeg)$/i, "") + e;
  return n;
}

function downloadAnchor(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Diálogo propio para elegir el nombre. Resuelve null si se cancela. */
export function askFileName(suggested: string, ext: string, shareLikely: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const prev = document.activeElement as HTMLElement | null;
    const back = document.createElement("div");
    back.className = "save-backdrop";
    back.innerHTML =
      '<div class="save-dialog" role="dialog" aria-modal="true" aria-labelledby="saveTitle">' +
      '<h3 id="saveTitle">Guardar como</h3>' +
      '<label for="saveName">Nombre del archivo</label>' +
      '<input id="saveName" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" />' +
      '<p class="save-hint"></p>' +
      '<div class="save-actions"><button type="button" class="btn" data-act="cancel">Cancelar</button>' +
      '<button type="button" class="btn primary" data-act="ok">Guardar</button></div></div>';
    const input = back.querySelector<HTMLInputElement>("#saveName")!;
    input.value = suggested;
    back.querySelector(".save-hint")!.textContent = shareLikely
      ? 'Después se abrirá el menú para compartir: elige "Guardar en Archivos" y la carpeta donde guardarlo.'
      : "Se descargará con este nombre.";
    let done = false;
    const finish = (v: string | null) => {
      if (done) return; done = true;
      back.remove();
      try { prev?.focus?.(); } catch { /* ignore */ }
      resolve(v);
    };
    const ok = () => finish(normalizeName(input.value, suggested, ext));
    back.querySelector<HTMLButtonElement>('[data-act="ok"]')!.onclick = ok;
    back.querySelector<HTMLButtonElement>('[data-act="cancel"]')!.onclick = () => finish(null);
    back.addEventListener("click", (ev) => { if (ev.target === back) finish(null); });
    back.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); ok(); }
      else if (ev.key === "Escape") { ev.preventDefault(); finish(null); }
    });
    document.body.appendChild(back);
    setTimeout(() => {
      input.focus();
      const dot = suggested.toLowerCase().lastIndexOf(ext.toLowerCase());
      try { input.setSelectionRange(0, dot > 0 ? dot : input.value.length); } catch { input.select(); }
    }, 0);
  });
}

/**
 * Guarda un Blob preguntando nombre/ubicación.
 * Debe llamarse desde el manejador del clic (gesto del usuario), sin awaits previos largos.
 */
export async function saveFile(data: Blob | string, opts: SaveOptions): Promise<SaveResult> {
  const blob = typeof data === "string" ? new Blob([data], { type: opts.mime }) : data;
  const w = window as PickerWindow;

  // 1) PC: diálogo nativo Guardar como
  if (typeof w.showSaveFilePicker === "function") {
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName: opts.suggestedName,
        types: [{ description: opts.description, accept: { [opts.mime]: [opts.ext] } }],
      });
      const wr = await handle.createWritable();
      await wr.write(blob);
      await wr.close();
      return "saved";
    } catch (e) {
      if (isAbort(e)) return "cancelled";
      // NotAllowedError / SecurityError (iframe, política): seguir con el flujo alterno
    }
  }

  // 2) iPhone / Safari / otros: preguntar nombre
  const fileFor = (name: string) => new File([blob], name, { type: opts.mime });
  const nav = navigator as Navigator & { canShare?: (d?: ShareData) => boolean };
  let canShareFiles = false;
  try { canShareFiles = typeof nav.share === "function" && typeof nav.canShare === "function" && nav.canShare({ files: [fileFor(opts.suggestedName)] }); } catch { canShareFiles = false; }

  const finalName = await askFileName(opts.suggestedName, opts.ext, canShareFiles);
  if (finalName == null) return "cancelled";

  if (canShareFiles) {
    try {
      await nav.share({ files: [fileFor(finalName)], title: finalName });
      return "shared";
    } catch (e) {
      if (isAbort(e)) return "cancelled";
      // no soportado / sin gesto: descargar
    }
  }
  downloadAnchor(blob, finalName);
  return "downloaded";
}

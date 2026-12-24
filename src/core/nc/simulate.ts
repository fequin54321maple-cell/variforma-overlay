import { feedTime, pathLength, rapidTime, sampleArcDia, sampleLinear } from "./arc";
import { HASH_ASSIGN, extractN, intWords, lastWord, looksLikeName, parseWords, prettyTool, splitPrograms, O_WORD } from "./parse";
import { MACRO_NOTES, formatMEvent, g04Seconds } from "./mcodes";
import type { SimBlock, SimResult, SimulateOptions } from "./types";

const DEFAULT_EXTERNAL = new Set([0, 4, 5, 10, 1000, 2991]);

export function simulate(text: string, opts: SimulateOptions = {}): SimResult {
  const skipBD = !!opts.skipBlockDelete;
  const rapidX = opts.rapidX || 5200;
  const rapidZ = opts.rapidZ || 5200;
  const zrnX = opts.zrnX || 2000;
  const zrnZ = opts.zrnZ || 2000;
  const external = opts.externalSubs ? new Set(opts.externalSubs) : DEFAULT_EXTERNAL;
  const subTimes = opts.subTimes || {};
  const programs = splitPrograms(text);
  const byO: Record<number, (typeof programs)[0]> = {};
  programs.forEach((p) => {
    if (p.oNumber != null) byO[p.oNumber] = p;
  });

  const st = {
    modalG: 0,
    x: null as number | null,
    z: null as number | null,
    f: null as number | null,
    s: null as number | null,
    tool: null as string | null,
    g50X: null as number | null,
    g50Z: null as number | null,
    burner: false,
    diecoat: false,
    spindle: false,
    t: 0,
    id: 0,
    blocks: [] as SimBlock[],
    notes: [] as string[],
    feedS: 0,
    rapidS: 0,
    dwellS: 0,
    zrnS: 0,
    seenM34: false,
    seenM35: false,
    depth: 0,
  };

  function emit(fields: Partial<SimBlock> & { dt?: number }): SimBlock {
    st.id += 1;
    const dt = fields.dt || 0;
    const t0 = st.t;
    const t1 = t0 + dt;
    st.t = t1;
    const blk: SimBlock = {
      id: st.id,
      line: 0,
      oNumber: null,
      n: null,
      text: "",
      raw: "",
      blockDelete: false,
      kind: "event",
      g: null,
      r: null,
      comment: null,
      startX: null,
      startZ: null,
      endX: null,
      endZ: null,
      points: [],
      events: [],
      skipped: false,
      unknown: false,
      f: st.f,
      s: st.s,
      tool: st.tool,
      g50X: st.g50X,
      g50Z: st.g50Z,
      burner: st.burner,
      diecoat: st.diecoat,
      spindle: st.spindle,
      ...fields,
      dt,
      t0,
      t1,
    };
    st.blocks.push(blk);
    return blk;
  }

  function execProgram(prog: (typeof programs)[0], fromCall: boolean, repeats: number): void {
    if (st.depth > 8) {
      st.notes.push("Llamadas M98 anidadas > 8; se detiene la expansión de O" + prog.oNumber);
      return;
    }
    st.depth += 1;
    try {
      for (let r = 0; r < Math.max(1, repeats || 1); r++) {
        for (const sl of prog.lines) {
          if (execLine(sl, fromCall) === "return") return;
        }
      }
    } finally {
      st.depth -= 1;
    }
  }

  function execLine(sl: (typeof programs)[0]["lines"][0], inSub: boolean): "return" | null {
    const raw = sl.raw;
    const body = sl.body;
    if (!body || body.trim() === "%") {
      if (body && body.trim() === "%") {
        emit({
          line: sl.line,
          oNumber: sl.oNumber,
          text: "%",
          raw,
          blockDelete: sl.blockDelete,
          kind: "end",
          dt: 0,
          events: ["Fin de archivo (%)"],
        });
      }
      return null;
    }
    if (sl.blockDelete && skipBD) {
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: true,
        kind: "skip",
        skipped: true,
        dt: 0,
        events: ["Block delete omitido"],
      });
      return null;
    }
    if (looksLikeName(body) && !O_WORD.test(body)) {
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "comment",
        dt: 0,
        events: ["Nombre: " + body.trim()],
      });
      return null;
    }
    const words = parseWords(body);
    const events: string[] = [];
    let kind = "event";
    const cm = raw.match(/\(([^)]*)\)/);
    const comment = cm ? cm[1].trim() : null;

    if (O_WORD.test(body) && !intWords(words, "G").length && !intWords(words, "M").length) {
      const onum = parseInt((body.match(O_WORD) || raw.match(O_WORD))![1], 10);
      emit({
        line: sl.line,
        oNumber: onum,
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "comment",
        dt: 0,
        events: ["Programa O" + String(onum).padStart(4, "0")],
        comment,
      });
      return null;
    }
    const hm = body.match(HASH_ASSIGN);
    if (hm && !words.G && !words.M && !words.X) {
      const meaning = MACRO_NOTES[parseInt(hm[1], 10)];
      st.notes.push("L" + sl.line + ": asignación de macro " + hm[0] + (meaning ? " — " + meaning : ""));
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "event",
        dt: 0,
        events: ["Macro " + hm[0] + (meaning ? " — " + meaning : "")],
        comment,
      });
      return null;
    }

    const gs = intWords(words, "G");
    const ms = intWords(words, "M");
    const ts = intWords(words, "T");
    const sWord = lastWord(words, "S");
    const fWord = lastWord(words, "F");
    if (fWord != null) st.f = fWord;
    if (sWord != null) {
      st.s = sWord;
      events.push("S" + sWord);
    }
    if (ts.length) {
      st.tool = prettyTool(ts[ts.length - 1]);
      events.push(st.tool);
      kind = "tool";
    }

    for (const m of ms) {
      if (m === 3) {
        st.spindle = true;
        events.push(formatMEvent(3));
      } else if (m === 5) {
        st.spindle = false;
        events.push(formatMEvent(5));
      } else if (m === 9) {
        st.diecoat = true;
        events.push(formatMEvent(9));
      } else if (m === 10) {
        st.diecoat = false;
        events.push(formatMEvent(10));
      } else if (m === 15) events.push(formatMEvent(15));
      else if (m === 16) events.push(formatMEvent(16));
      else if (m === 34) {
        st.burner = true;
        st.seenM34 = true;
        events.push(formatMEvent(34));
      } else if (m === 35) {
        st.burner = false;
        st.seenM35 = true;
        events.push(formatMEvent(35));
      } else if (m === 36) events.push(formatMEvent(36));
      else if (m === 2) events.push(formatMEvent(2));
      else if (m === 17) events.push(formatMEvent(17));
      else if (m === 18) events.push(formatMEvent(18));
      else if (m === 30) events.push(formatMEvent(30));
      else if (m === 99) events.push(formatMEvent(99));
      else if (m === 98) {
        /* handled below */
      } else if (m === 70 || m === 71 || m === 72 || m === 74 || m === 75 || m === 78) {
        events.push(formatMEvent(m));
      } else if (m === 23 || m === 24 || m === 73) {
        events.push(formatMEvent(m));
        st.notes.push("L" + sl.line + ": M" + m + " función no confirmada.");
      } else if (m >= 100 && m <= 199) events.push(formatMEvent(m));
      else events.push("M" + m);
    }

    if (gs.indexOf(4) >= 0) {
      let dwell = 0;
      if (lastWord(words, "X") != null) dwell = lastWord(words, "X")!;
      else if (lastWord(words, "P") != null) dwell = lastWord(words, "P")! / 1000;
      else if (lastWord(words, "U") != null) dwell = lastWord(words, "U")!;
      else dwell = g04Seconds(body);
      st.dwellS += dwell;
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "dwell",
        g: 4,
        dt: dwell,
        events: events.concat(["G04 pausa " + dwell + " s"]),
        comment,
        startX: st.x,
        startZ: st.z,
        endX: st.x,
        endZ: st.z,
      });
      return null;
    }

    if (gs.indexOf(50) >= 0) {
      const gx = lastWord(words, "X");
      const gz = lastWord(words, "Z");
      if (gx != null) {
        st.g50X = gx;
        st.x = gx;
      }
      if (gz != null) {
        st.g50Z = gz;
        st.z = gz;
      }
      events.push("G50 activo X" + (st.g50X != null ? st.g50X : "—") + " Z" + (st.g50Z != null ? st.g50Z : "—"));
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "g50",
        g: 50,
        dt: 0,
        events,
        comment,
        startX: st.x,
        startZ: st.z,
        endX: st.x,
        endZ: st.z,
        unknown: st.x == null || st.z == null,
      });
      return null;
    }

    if (gs.indexOf(30) >= 0 || gs.indexOf(28) >= 0) {
      const isG28 = gs.indexOf(28) >= 0;
      const code = isG28 ? 28 : 30;
      const pWord = lastWord(words, "P");
      const u = lastWord(words, "U");
      const w = lastWord(words, "W");
      const startX = st.x;
      const startZ = st.z;
      const destX = st.g50X;
      const destZ = st.g50Z;
      let dt = 0;
      let pts: Array<[number, number]> = [];
      const unknown = destX == null || destZ == null;
      if (!unknown && startX != null && startZ != null && destX != null && destZ != null) {
        pts = sampleLinear(startZ, startX, destZ, destX);
        dt = rapidTime(startZ, startX, destZ, destX, zrnX, zrnZ);
        if (isG28) st.notes.push("L" + sl.line + ": G28 (retorno a cero máquina). Se dibuja hacia el último G50 si está definido.");
        st.zrnS += dt;
        st.x = destX;
        st.z = destZ;
      } else {
        st.notes.push("L" + sl.line + ": G" + code + " sin G50 vigente; posición de programa indeterminada.");
        st.x = destX;
        st.z = destZ;
      }
      let label = "G" + code + (pWord != null ? " P" + Math.trunc(pWord) : "");
      if (u != null || w != null) label += " U" + (u != null ? u : 0) + " W" + (w != null ? w : 0);
      events.push(label + (isG28 ? " — retorno a cero" : " — retorno a referencia"));
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: isG28 ? "g28" : "g30",
        g: code,
        startX,
        startZ,
        endX: st.x,
        endZ: st.z,
        points: pts,
        dt,
        events,
        comment,
        unknown: unknown || startX == null || startZ == null,
      });
      return null;
    }

    if (gs.indexOf(98) >= 0 && !gs.some((g) => g === 0 || g === 1 || g === 2 || g === 3)) {
      events.push("G98 (avance mm/min)");
    }

    if (ms.indexOf(98) >= 0) {
      const pnum = lastWord(words, "P");
      const lnum = lastWord(words, "L");
      const repeats = lnum && lnum >= 1 ? Math.trunc(lnum) : 1;
      if (pnum == null) {
        st.notes.push("L" + sl.line + ": M98 sin número de subprograma P.");
        emit({
          line: sl.line,
          oNumber: sl.oNumber,
          n: extractN(raw, body),
          text: (raw || body).trim(),
          raw,
          blockDelete: sl.blockDelete,
          kind: "event",
          dt: 0,
          events: events.concat(["M98 sin P"]),
          comment,
        });
        return null;
      }
      const pInt = Math.trunc(pnum);
      const target = byO[pInt];
      if (!target) {
        const ext = external.has(pInt);
        const label =
          "Subprograma externo P" +
          String(pInt).padStart(4, "0") +
          (ext ? " (máquina: lubricación/pintura/expulsión u otro)" : " — no está en el archivo");
        if (!ext) st.notes.push("L" + sl.line + ": M98 P" + pInt + " no está en el archivo ni en la lista de subs externos.");
        const subDt = Math.max(0, Number(subTimes[pInt]) || 0);
        const ev2 = events.concat([label]);
        if (subDt > 0) {
          ev2.push("Tiempo supuesto " + subDt + " s");
          st.dwellS += subDt;
        }
        emit({
          line: sl.line,
          oNumber: sl.oNumber,
          n: extractN(raw, body),
          text: (raw || body).trim(),
          raw,
          blockDelete: sl.blockDelete,
          kind: "subcall",
          dt: subDt,
          events: ev2,
          comment,
        });
        return null;
      }
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "subcall",
        dt: 0,
        events: events.concat(["Llamada M98 P" + String(pInt).padStart(4, "0") + (repeats > 1 ? " L" + repeats : "")]),
        comment,
      });
      execProgram(target, true, repeats);
      return null;
    }

    if (ms.indexOf(99) >= 0) {
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "subreturn",
        dt: 0,
        events,
        comment,
        startX: st.x,
        startZ: st.z,
        endX: st.x,
        endZ: st.z,
      });
      return inSub ? "return" : null;
    }

    let motion: number | null = null;
    for (const g of gs) {
      if (g === 0 || g === 1 || g === 2 || g === 3) {
        motion = g;
        st.modalG = g;
      }
    }
    const xw = lastWord(words, "X");
    const zw = lastWord(words, "Z");
    const uw = lastWord(words, "U");
    const ww = lastWord(words, "W");
    const rw = lastWord(words, "R");
    const iw = lastWord(words, "I");
    const kw = lastWord(words, "K");
    const hasAxis = [xw, zw, uw, ww, rw, iw, kw].some((v) => v != null);
    if (motion == null && hasAxis) motion = st.modalG;

    if (motion != null && hasAxis) {
      const startX = st.x;
      const startZ = st.z;
      let endX = startX;
      let endZ = startZ;
      if (xw != null) endX = xw;
      else if (uw != null && startX != null) endX = startX + uw;
      else if (uw != null && startX == null) endX = null;
      if (zw != null) endZ = zw;
      else if (ww != null && startZ != null) endZ = startZ + ww;
      else if (ww != null && startZ == null) endZ = null;
      if (endX == null && startX != null && xw == null && uw == null) endX = startX;
      if (endZ == null && startZ != null && zw == null && ww == null) endZ = startZ;
      const unknown = startX == null || startZ == null || endX == null || endZ == null;
      let pts: Array<[number, number]> = [];
      let note: string | null = null;
      let dt = 0;
      if (!unknown && startX != null && startZ != null && endX != null && endZ != null) {
        if (motion === 2 || motion === 3) {
          const r = sampleArcDia(startZ, startX, endZ, endX, rw, motion === 2, iw, kw, 24);
          pts = r.pts;
          note = r.note;
        } else {
          pts = sampleLinear(startZ, startX, endZ, endX);
        }
        if (note) {
          st.notes.push("L" + sl.line + ": " + note);
          events.push(note);
        }
        const length = pathLength(pts);
        if (motion === 0) {
          dt = rapidTime(startZ, startX, endZ, endX, rapidX, rapidZ);
          st.rapidS += dt;
        } else {
          dt = feedTime(length, st.f);
          st.feedS += dt;
        }
      } else {
        st.notes.push("L" + sl.line + ": movimiento con posición de partida o destino desconocida (" + body.trim() + ").");
      }
      if (endX != null) st.x = endX;
      if (endZ != null) st.z = endZ;
      emit({
        line: sl.line,
        oNumber: sl.oNumber,
        n: extractN(raw, body),
        text: (raw || body).trim(),
        raw,
        blockDelete: sl.blockDelete,
        kind: "move",
        g: motion,
        startX,
        startZ,
        endX,
        endZ,
        points: pts,
        dt,
        events,
        comment,
        unknown,
        r: rw,
      });
      return null;
    }

    if (!events.length && comment) {
      events.push(comment);
      kind = "comment";
    } else if (!events.length) kind = "comment";
    emit({
      line: sl.line,
      oNumber: sl.oNumber,
      n: extractN(raw, body),
      text: (raw || body).trim(),
      raw,
      blockDelete: sl.blockDelete,
      kind,
      dt: 0,
      events,
      comment,
      startX: st.x,
      startZ: st.z,
      endX: st.x,
      endZ: st.z,
      g: gs.length ? gs[0] : null,
    });
    return null;
  }

  if (!programs.length) st.notes.push("Archivo vacío o sin bloques.");
  else execProgram(programs[0], false, 1);
  if (st.seenM34 && !st.seenM35) {
    st.notes.push("M34 (quemador ON) aparece sin M35 (quemador OFF) en este archivo.");
  }

  return {
    filename: opts.filename || "programa.NCD",
    text,
    blocks: st.blocks,
    cycle: {
      feedS: st.feedS,
      rapidS: st.rapidS,
      zrnS: st.zrnS,
      dwellS: st.dwellS,
      totalS: st.t,
    },
    notes: st.notes,
    programs: programs.map((p) => ({ o: p.oNumber, name: p.name, startLine: p.startLine, nLines: p.lines.length })),
    skipBlockDelete: skipBD,
  };
}

export function stateAt(sim: SimResult, t: number): {
  x: number | null;
  z: number | null;
  f: number | null;
  s: number | null;
  tool: string | null;
  diecoat: boolean;
  spindle: boolean;
  block: SimBlock | null;
  index: number;
} {
  const blocks = sim.blocks;
  if (!blocks.length) {
    return { x: null, z: null, f: null, s: null, tool: null, diecoat: false, spindle: false, block: null, index: -1 };
  }
  let idx = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].t0 <= t + 1e-9) idx = i;
    else break;
  }
  const b = blocks[idx];
  let x = b.endX;
  let z = b.endZ;
  if (b.points.length >= 2 && b.dt > 1e-9 && t < b.t1) {
    const u = Math.max(0, Math.min(1, (t - b.t0) / b.dt));
    const pts = b.points;
    const total = pathLength(pts);
    let remain = total * u;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) / 2);
      if (remain <= seg || i === pts.length - 1) {
        const k = seg < 1e-12 ? 1 : remain / seg;
        z = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k;
        x = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k;
        break;
      }
      remain -= seg;
    }
  }
  return {
    x,
    z,
    f: b.f,
    s: b.s,
    tool: b.tool,
    diecoat: b.diecoat,
    spindle: b.spindle,
    block: b,
    index: idx,
  };
}

export function isSprayBlock(b: SimBlock): boolean {
  return !!(b && b.diecoat && b.points && b.points.length >= 2);
}

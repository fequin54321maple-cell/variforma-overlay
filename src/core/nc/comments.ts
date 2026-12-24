export function stripComments(line: string): string {
  let out = "";
  let i = 0;
  const n = line.length;
  while (i < n) {
    const ch = line[i];
    if (ch === "(") {
      let depth = 1;
      i += 1;
      while (i < n && depth) {
        if (line[i] === "(") depth += 1;
        else if (line[i] === ")") depth -= 1;
        i += 1;
      }
      out += " ";
      continue;
    }
    if (ch === ";") break;
    out += ch;
    i += 1;
  }
  return out.trim();
}

export function splitLines(text: string): string[] {
  return String(text ?? "").split(/\r\n|\r|\n/);
}

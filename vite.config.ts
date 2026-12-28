import { defineConfig, type Plugin } from "vitest/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Recursos de PDF.js servidos desde el mismo sitio (sin CDN).
function pdfAssets(): Plugin {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const dirs = ["cmaps", "standard_fonts", "wasm", "iccs"];
  const src = (d: string) => path.join(root, "node_modules", "pdfjs-dist", d);
  return {
    name: "local-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || "").split("?")[0];
        const m = url.match(/\/pdfjs\/(cmaps|standard_fonts|wasm|iccs)\/([A-Za-z0-9_.-]+)$/);
        if (!m) return next();
        const file = path.join(src(m[1]), m[2]);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        if (file.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
        else if (file.endsWith(".js")) res.setHeader("Content-Type", "text/javascript");
        fs.createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      const out = path.resolve(root, options.dir || "dist", "pdfjs");
      for (const d of dirs) fs.cpSync(src(d), path.join(out, d), { recursive: true });
      fs.copyFileSync(path.join(root, "node_modules", "pdfjs-dist", "LICENSE"), path.join(out, "LICENSE"));
    },
  };
}

export default defineConfig({
  base: '/variforma-overlay/',
  plugins: [pdfAssets()],
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: 5180 },
  preview: { host: "127.0.0.1", port: 4180 },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});

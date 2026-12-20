import { copyFileSync, existsSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { execSync } from "node:child_process";
import { resolve } from "node:path";

// Shown in Einstellungen → Über Yaren, so it's obvious which build a phone is running.
const build = (() => {
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return "dev";
  }
})();
import react from "@vitejs/plugin-react";

// PWA plugin (manifest + service worker) is added by the PWA unit in web/pwa.config.ts.
import { pwa } from "./web/pwa.config.ts";
import { compressDist } from "./scripts/compress-dist.ts";

function normalizeBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  return `/${trimmed.replace(/^\/+|\/+$/g, "")}/`;
}

function demoPwaStub(): Plugin {
  const virtualId = "virtual:pwa-register";
  const resolvedId = `\0${virtualId}`;
  return {
    name: "yaren-demo-pwa-stub",
    resolveId(id) {
      if (id === virtualId) return resolvedId;
      return null;
    },
    load(id) {
      if (id === resolvedId) return "export function registerSW() { return async () => {}; }";
      return null;
    },
  };
}

function demo404(): Plugin {
  let outDir = resolve("dist/demo");
  return {
    name: "yaren-demo-404",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      sequential: true,
      order: "post",
      handler() {
        const indexHtml = resolve(outDir, "index.html");
        if (existsSync(indexHtml)) copyFileSync(indexHtml, resolve(outDir, "404.html"));
      },
    },
  };
}

function precompressAssets(): Plugin {
  let outDir = resolve("dist/web");
  return {
    name: "yaren-precompress-assets",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle: {
      sequential: true,
      order: "post",
      handler() {
        const result = compressDist(outDir);
        console.log(
          `precompressed ${result.files} files: ${(result.rawBytes / 1024).toFixed(1)} KiB raw, ` +
            `${(result.brotliBytes / 1024).toFixed(1)} KiB br, ${(result.gzipBytes / 1024).toFixed(1)} KiB gzip`,
        );
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  const isDemo = mode === "demo";
  return {
    root: "web",
    ...(isDemo ? { base: normalizeBase(process.env.DEMO_BASE ?? "/yaren-family/") } : {}),
    define: { __YAREN_BUILD__: JSON.stringify(`${build} · ${new Date().toISOString().slice(0, 16).replace("T", " ")}`) },
    plugins: isDemo ? [react(), demoPwaStub(), demo404()] : [react(), pwa(), precompressAssets()],
    build: { outDir: isDemo ? "../dist/demo" : "../dist/web", emptyOutDir: true },
    server: {
      port: 5173,
      host: true,
      proxy: { "/api": "http://localhost:4310", "/join": "http://localhost:4310" },
    },
    test: { root: ".", include: ["shared/**/*.test.ts", "server/**/*.test.ts", "web/**/*.test.ts"] },
  } as any;
});

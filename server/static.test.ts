import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { registerProductionStatic } from "./static";

let root: string;
let app: Hono;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "yaren-static-"));
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Yaren</title>");
  writeFileSync(join(root, "assets", "app-abc123.js"), "console.log('yaren')");
  app = new Hono();
  registerProductionStatic(app, root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("production static delivery", () => {
  it("returns 404 instead of the SPA shell for a missing hashed asset", async () => {
    const res = await app.request("/assets/nope.js");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type") ?? "").not.toMatch(/text\/html/);
    expect(await res.text()).toBe("");
  });

  it("returns 404 for missing font files and other paths with file extensions", async () => {
    for (const path of ["/fonts/allo-rest.woff2", "/missing.txt", "/icons/nope.png"]) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type") ?? "").not.toMatch(/text\/html/);
    }
  });

  it("keeps the SPA fallback for extensionless client routes, including query strings", async () => {
    for (const path of ["/settings", "/nar?person=mama", "/bot/lale", "/split?left=nar&right=lale"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/text\/html/);
      expect(await res.text()).toContain("Yaren");
    }
  });

  it("does not use the SPA fallback for the API root", async () => {
    const res = await app.request("/api");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type") ?? "").not.toMatch(/text\/html/);
  });

  it("serves an existing asset as JavaScript with immutable caching", async () => {
    const res = await app.request("/assets/app-abc123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/javascript/);
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(await res.text()).toContain("yaren");
  });
});

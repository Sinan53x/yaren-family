import type { Env, Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";

const COMPRESSIBLE_PATH = /\.(?:js|css|html|svg|webmanifest|json|txt)$/i;
const HAS_FILE_EXTENSION = /\.[^/]+$/;
const VARY_ACCEPT_ENCODING = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i;

function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

function isMissingAssetPath(path: string): boolean {
  return path.startsWith("/assets/") || path.startsWith("/fonts/") || HAS_FILE_EXTENSION.test(path);
}

export function registerProductionStatic<E extends Env>(app: Hono<E>, webRoot: string): void {
  // The app shell and service worker must always be revalidated, or an installed iPhone app keeps
  // running an old build. Hashed assets never change, so successful responses may be cached for a year.
  app.use("*", async (c, next) => {
    await next();
    const p = c.req.path;
    if (isApiPath(p)) return;
    if (p.startsWith("/assets/") && c.res.ok) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      c.header("Cache-Control", "no-cache");
    }
    const compressible = COMPRESSIBLE_PATH.test(p) || !HAS_FILE_EXTENSION.test(p);
    const vary = c.res.headers.get("vary");
    if (compressible && !VARY_ACCEPT_ENCODING.test(vary ?? "")) {
      c.header("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
    }
  });

  app.use("*", serveStatic({ root: webRoot, precompressed: true }));
  app.get("*", async (c, next) => {
    if (isApiPath(c.req.path)) return next();
    if (isMissingAssetPath(c.req.path)) return c.body(null, 404);
    return serveStatic({ root: webRoot, path: "index.html", precompressed: true })(c, next);
  });
}

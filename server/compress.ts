import type { MiddlewareHandler } from "hono";
import { gzipSync } from "node:zlib";

const JSON_TYPE = /^\s*application\/json(?:\s*;|$)/i;
const MIN_BYTES = 1024;
const VARY_ACCEPT_ENCODING = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i;

function qualityOf(header: string | undefined, coding: "gzip" | "identity"): number {
  if (!header) return coding === "identity" ? 1 : 0;
  let exact: number | undefined;
  let wildcard: number | undefined;
  for (const part of header.split(",")) {
    const [encoding = "", ...params] = part.trim().split(";");
    const name = encoding.trim().toLowerCase();
    if (name !== coding && name !== "*") continue;
    const qParam = params.map((p) => p.trim()).find((p) => /^q\s*=/i.test(p));
    const parsed = qParam ? Number(qParam.split("=")[1]) : 1;
    const q = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
    if (name === "*") wildcard = Math.max(wildcard ?? 0, q);
    else exact = Math.max(exact ?? 0, q);
  }
  if (exact !== undefined) return exact;
  if (wildcard !== undefined) return wildcard;
  return coding === "identity" ? 1 : 0;
}

function withVary(headers: Headers): void {
  const vary = headers.get("vary");
  if (!VARY_ACCEPT_ENCODING.test(vary ?? "")) {
    headers.set("vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
  }
}

export function compressApiJson(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const res = c.res;
    if (
      c.req.method === "HEAD" ||
      res.status === 204 ||
      res.status === 304 ||
      !res.body ||
      res.headers.has("content-encoding") ||
      res.headers.has("transfer-encoding") ||
      !JSON_TYPE.test(res.headers.get("content-type") ?? "")
    ) {
      return;
    }

    withVary(res.headers);
    const acceptEncoding = c.req.header("accept-encoding");
    const gzipQ = qualityOf(acceptEncoding, "gzip");
    const identityQ = qualityOf(acceptEncoding, "identity");
    if (gzipQ <= 0) {
      if (identityQ <= 0) {
        c.res = c.json({ error: "Die Kodierung wird nicht akzeptiert." }, 406);
        withVary(c.res.headers);
      }
      return;
    }
    const mustCompress = identityQ <= 0;
    const declaredLength = Number(res.headers.get("content-length"));
    if (!mustCompress && Number.isFinite(declaredLength) && declaredLength > 0 && declaredLength < MIN_BYTES) return;
    const body = await res.clone().arrayBuffer();
    if (!mustCompress && body.byteLength < MIN_BYTES) return;

    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.set("content-encoding", "gzip");
    withVary(headers);
    const etag = headers.get("etag");
    if (etag && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`);
    c.res = new Response(gzipSync(Buffer.from(body)), {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  };
}

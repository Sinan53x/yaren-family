import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const COMPRESSIBLE = new Set([".js", ".css", ".html", ".svg", ".webmanifest", ".json", ".txt"]);
const MIN_SIZE = 1024;

export interface CompressionResult {
  files: number;
  rawBytes: number;
  brotliBytes: number;
  gzipBytes: number;
}

export function compressDist(dir: string): CompressionResult {
  const result: CompressionResult = { files: 0, rawBytes: 0, brotliBytes: 0, gzipBytes: 0 };
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile() || !COMPRESSIBLE.has(extname(entry.name).toLowerCase())) continue;
      const raw = readFileSync(path);
      if (raw.byteLength < MIN_SIZE) continue;
      const brotli = brotliCompressSync(raw, {
        params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
      });
      const gzip = gzipSync(raw, { level: constants.Z_BEST_COMPRESSION });
      writeFileSync(`${path}.br`, brotli);
      writeFileSync(`${path}.gz`, gzip);
      result.files += 1;
      result.rawBytes += raw.byteLength;
      result.brotliBytes += brotli.byteLength;
      result.gzipBytes += gzip.byteLength;
    }
  };
  if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) walk(dir);
  return result;
}

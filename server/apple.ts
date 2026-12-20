import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type EventKitResult = Record<string, unknown> & { ok: boolean; error?: string };
export type EventKitRunner = (
  command: string,
  input?: Record<string, unknown>,
  options?: { timeoutMs?: number },
) => Promise<EventKitResult>;

const HELPER_PATH = fileURLToPath(new URL("../native/bin/yaren-eventkit", import.meta.url));
const TIMEOUT_MS = 15_000;

export function eventKitBuilt(path = HELPER_PATH): boolean {
  return existsSync(path);
}

export const runEventKit: EventKitRunner = (command, input = {}, options = {}) => {
  if (!existsSync(HELPER_PATH)) {
    return Promise.resolve({ ok: false, error: "not built" });
  }

  return new Promise((resolve) => {
    const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: EventKitResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const child = spawn(HELPER_PATH, [command], {
      stdio: ["pipe", "pipe", "pipe"]
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, error: "timeout" });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      finish({ ok: false, error: error.message });
    });
    child.on("close", (code) => {
      const text = stdout.trim();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      if (typeof parsed === "object" && parsed !== null) {
        const result = parsed as Record<string, unknown>;
        finish({ ...result, ok: result.ok === true, error: typeof result.error === "string" ? result.error : undefined });
        return;
      }
      finish({ ok: false, error: stderr.trim() || `exit ${code ?? "unknown"}` });
    });

    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
};

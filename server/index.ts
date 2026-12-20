import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { openDb } from "./db";
import { createLlm } from "./llm";
import { startPushScheduler } from "./push";
import { startAppleSync, syncSoon } from "./features/apple-sync";
import { registerProductionStatic } from "./static";

try {
  process.loadEnvFile(".env");
} catch {
  // no .env: the app still runs, Nar falls back to rules and chat reports unreachable
}

const PORT = Number(process.env.PORT ?? 4310);
const db = openDb();
const app = createApp(db, { llm: createLlm(process.env) });
startPushScheduler({ db });

if (process.env.NODE_ENV === "production") {
  registerProductionStatic(app, "./dist/web");
}

const HOST = process.env.HOST ?? "127.0.0.1";

startAppleSync({ db });

function isReminderWrite(request: Request): boolean {
  const path = new URL(request.url).pathname;
  return (
    (request.method === "PATCH" && /^\/api\/reminders\/[^/]+$/.test(path)) ||
    (request.method === "DELETE" && /^\/api\/reminders\/[^/]+$/.test(path)) ||
    (request.method === "POST" && /^\/api\/inbox\/[^/]+\/resolve$/.test(path))
  );
}

function touchReminderWrite(request: Request): void {
  const path = new URL(request.url).pathname;
  const stamp = new Date().toISOString();
  const reminderMatch = path.match(/^\/api\/reminders\/([^/]+)$/);
  if (request.method === "PATCH" && reminderMatch) {
    db.prepare("UPDATE reminders SET updatedAt = ? WHERE id = ?").run(stamp, decodeURIComponent(reminderMatch[1]!));
    return;
  }
  const inboxMatch = path.match(/^\/api\/inbox\/([^/]+)\/resolve$/);
  if (request.method === "POST" && inboxMatch) {
    const row = db.prepare("SELECT payload FROM inbox WHERE id = ?").get(decodeURIComponent(inboxMatch[1]!)) as
      | { payload: string }
      | undefined;
    if (!row) return;
    try {
      const payload = JSON.parse(row.payload) as Record<string, unknown>;
      if (typeof payload.reminderId === "string") {
        db.prepare("UPDATE reminders SET updatedAt = ? WHERE id = ?").run(stamp, payload.reminderId);
      }
    } catch {
      return;
    }
  }
}

serve(
  {
    fetch: async (request) => {
      const response = await app.fetch(request);
      if (response.ok && isReminderWrite(request)) {
        touchReminderWrite(request);
        syncSoon(db);
      }
      return response;
    },
    port: PORT,
    hostname: HOST,
  },
  (info) => {
    console.log(`Yaren läuft auf http://${HOST}:${info.port}`);
  },
);

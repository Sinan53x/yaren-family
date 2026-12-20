import type { Hono } from "hono";
import type { Db } from "../db";
import { addColumn, type AppEnv, type FeatureDeps } from "./types";
import { migrateAppleSync, registerAppleSync } from "./apple-sync";
import { migrateConnections, registerConnections } from "./connections";
import { migrateHousehold, registerHousehold } from "./household";
import { migrateNarCapture, registerNarCapture } from "./nar-capture";
import { migratePrefs, registerPrefs } from "./prefs";
import { registerRecipeImport } from "./recipe-import";
import { migrateRemindersBridge, registerRemindersBridge } from "./reminders-bridge";
import { migrateReyhan, registerReyhan } from "./reyhan";

/** v0.3 feature modules. Order: migrations run after the core schema in openDb. */
export function migrateFeatures(db: Db): void {
  migratePrefs(db);
  migrateHousehold(db);
  migrateReyhan(db);
  addColumn(db, "meal_slots", "weekday", "TEXT");
  migrateAppleSync(db);
  migrateNarCapture(db);
  migrateConnections(db);
  migrateRemindersBridge(db);
}

export function registerFeatures(app: Hono<AppEnv>, deps: FeatureDeps): void {
  registerPrefs(app, deps);
  registerHousehold(app, deps);
  registerReyhan(app, deps);
  registerRecipeImport(app, deps);
  registerAppleSync(app, deps);
  registerNarCapture(app, deps);
  registerConnections(app, deps);
  registerRemindersBridge(app, deps);
}

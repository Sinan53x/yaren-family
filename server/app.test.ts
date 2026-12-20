import { describe, expect, it, beforeEach, vi } from "vitest";
import { createApp } from "./app";
import { createInvite, openDb, type Db } from "./db";
import type { Meal, Person } from "../shared/types";

vi.mock("../shared/nar-parse", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/nar-parse")>();
  return {
    ...actual,
    parseMeal: (raw: string, _now: Date) => ({
      what: raw,
      items: raw.trim() ? [{ name: raw, qty: null }] : [],
      source: "rules" as const,
      eatenAt: "2026-11-21T12:00:00+01:00",
      timeSource: "now" as const,
      day: "heute" as const,
      slot: "mittag" as const,
    }),
  };
});

let db: Db;
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  db = openDb(":memory:");
  app = createApp(db);
});

function sessionCookie(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  const pair = setCookie!.split(";")[0]!;
  expect(pair.startsWith("yaren_session=")).toBe(true);
  return pair;
}

async function loginWithCode(personId: string): Promise<string> {
  const invite = createInvite(db, personId);
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: invite.code }),
  });
  expect(res.status).toBe(200);
  return sessionCookie(res.headers.get("set-cookie"));
}

async function loginMama(): Promise<string> {
  return loginWithCode("mama");
}

async function loginDeniz(): Promise<string> {
  return loginWithCode("deniz");
}

function authed(cookie: string) {
  return { headers: { cookie } };
}

describe("auth", () => {
  it("requires a session for /api/me", async () => {
    const res = await app.request("/api/me");
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBeTruthy();
  });

  it("logs in with a one-time code and uses the cookie", async () => {
    const cookie = await loginMama();
    const res = await app.request("/api/me", authed(cookie));
    expect(res.status).toBe(200);
    const me = (await res.json()) as Person;
    expect(me.id).toBe("mama");
    expect(me.role).toBe("member");
    expect(me.simpleMode).toBe(true);
  });

  it("attributes every authenticated API response to its person", async () => {
    const cookie = await loginMama();
    for (const path of ["/api/me", "/api/people", "/api/reminders"]) {
      const res = await app.request(path, authed(cookie));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-yaren-person")).toBe("mama");
    }
  });

  it("rejects a wrong code and rejects code reuse", async () => {
    const invite = createInvite(db, "mama");
    const bad = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "000000" }),
    });
    // could theoretically collide; ensure not the real code
    if (invite.code !== "000000") expect(bad.status).toBe(401);

    const first = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: invite.code }),
    });
    expect(first.status).toBe(200);
    const second = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: invite.code }),
    });
    expect(second.status).toBe(401);
  });

  it("joins via /join/:token and redirects to /", async () => {
    const invite = createInvite(db, "deniz");
    const res = await app.request(`/join/${invite.token}`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const cookie = sessionCookie(res.headers.get("set-cookie"));
    const me = await app.request("/api/me", authed(cookie));
    expect(((await me.json()) as Person).id).toBe("deniz");
  });

  it("keeps the join link reusable and does not burn the code", async () => {
    const invite = createInvite(db, "mama");
    for (let i = 0; i < 2; i++) {
      const res = await app.request(`/join/${invite.token}`, { redirect: "manual" });
      expect(res.status).toBe(302);
    }
    const login = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: invite.code }),
    });
    expect(login.status).toBe(200);
    // the link still works after the code was used once
    const again = await app.request(`/join/${invite.token}`, { redirect: "manual" });
    expect(again.status).toBe(302);
  });

  it("rejects expired invites for both the link and the code", async () => {
    const invite = createInvite(db, "mama", -60_000);
    const join = await app.request(`/join/${invite.token}`, { redirect: "manual" });
    expect(join.status).toBe(401);
    const login = await app.request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: invite.code }),
    });
    expect(login.status).toBe(401);
  });
});

describe("people and isolation", () => {
  it("member sees only themselves, admin sees everyone", async () => {
    const mama = await loginMama();
    const mamaPeople = (await (
      await app.request("/api/people", authed(mama))
    ).json()) as Person[];
    expect(mamaPeople.map((p) => p.id)).toEqual(["mama"]);

    const deniz = await loginDeniz();
    const denizPeople = (await (
      await app.request("/api/people", authed(deniz))
    ).json()) as Person[];
    expect(denizPeople.map((p) => p.id).sort()).toEqual(["deniz", "mama"]);
  });

  it("member cannot read another person's meals", async () => {
    const mama = await loginMama();
    await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: mama },
      body: JSON.stringify({ raw: "2 Eier", eatenAt: "2026-11-21T11:00:00+01:00" }),
    });
    const res = await app.request("/api/meals?personId=deniz", authed(mama));
    expect(res.status).toBe(403);

    const deniz = await loginDeniz();
    const adminView = (await (
      await app.request("/api/meals?personId=mama", authed(deniz))
    ).json()) as Meal[];
    expect(adminView).toHaveLength(1);
    expect(adminView[0]!.what).toBe("2 Eier");
  });
});

describe("meals", () => {
  it("creates and lists meals by Europe/Berlin date", async () => {
    const cookie = await loginMama();
    const created = await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "2 Eier mit Brot", eatenAt: "2026-11-21T11:00:00+01:00" }),
    });
    expect(created.status).toBe(201);
    const meal = (await created.json()) as Meal;
    expect(meal.slot).toBe("fruehstueck"); // 11:00 counts as (late) breakfast
    expect(meal.personId).toBe("mama");

    const day = (await (
      await app.request("/api/meals?date=2026-11-21", authed(cookie))
    ).json()) as Meal[];
    expect(day.map((m) => m.id)).toEqual([meal.id]);

    const other = (await (
      await app.request("/api/meals?date=2026-11-20", authed(cookie))
    ).json()) as Meal[];
    expect(other).toHaveLength(0);
  });

  it("treats an empty personId as me", async () => {
    const cookie = await loginMama();
    await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "2 Eier", eatenAt: "2026-11-21T11:00:00+01:00" }),
    });

    const list = await app.request("/api/meals?personId=", authed(cookie));
    expect(list.status).toBe(200);
    const meals = (await list.json()) as Meal[];
    expect(meals).toHaveLength(1);
    expect(meals[0]!.personId).toBe("mama");

    const created = await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "Apfel", personId: "" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as Meal).personId).toBe("mama");
  });

  it("assigns a 23:30 local meal to that local date", async () => {
    const cookie = await loginMama();
    await app.request("/api/meals", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ raw: "später snack", eatenAt: "2026-11-21T23:30:00+01:00" }),
    });
    const same = (await (
      await app.request("/api/meals?date=2026-11-21", authed(cookie))
    ).json()) as Meal[];
    expect(same).toHaveLength(1);
    expect(same[0]!.slot).toBe("nacht");
    const next = (await (
      await app.request("/api/meals?date=2026-11-22", authed(cookie))
    ).json()) as Meal[];
    expect(next).toHaveLength(0);
  });

  it("filters a Berlin date through a bounded SQL window without changing edge behavior", async () => {
    const rows: [string, string][] = [
      ["edge-prev-in", "2026-11-20T23:30:00-01:00"],
      ["edge-same", "2026-11-21T11:00:00+01:00"],
      ["edge-next-in", "2026-11-22T00:30:00+02:00"],
      ["edge-prev-out", "2026-11-20T21:30:00-01:00"],
      ["edge-next-out", "2026-11-22T00:30:00-01:00"],
    ];
    const insert = db.prepare(
      `INSERT INTO meals (id, personId, raw, what, items, eatenAt, slot, timeSource, kcal, via, createdAt, updatedAt, deletedAt)
       VALUES (?, 'mama', ?, ?, '[]', ?, 'mittag', 'explicit', NULL, 'text', ?, ?, NULL)`
    );
    for (const [id, eatenAt] of rows) insert.run(id, id, id, eatenAt, "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z");

    const cookie = await loginMama();
    const prepareSpy = vi.spyOn(db, "prepare");
    const res = await app.request("/api/meals?date=2026-11-21", authed(cookie));
    expect(res.status).toBe(200);
    const mealQuery = prepareSpy.mock.calls
      .map((call) => String(call[0]))
      .find((sql) => sql.includes("FROM meals WHERE personId = ? AND deletedAt IS NULL"));
    expect(mealQuery).toContain("eatenAt >= ?");
    expect(mealQuery).toContain("eatenAt < ?");
    prepareSpy.mockRestore();

    const meals = (await res.json()) as Meal[];
    expect(meals.map((m) => m.id)).toEqual(["edge-prev-in", "edge-same", "edge-next-in"]);

    const all = (await (await app.request("/api/meals", authed(cookie))).json()) as Meal[];
    expect(all.map((m) => m.id).sort()).toEqual(rows.map(([id]) => id).sort());

    const plan = db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT * FROM meals WHERE personId = ? AND deletedAt IS NULL AND eatenAt >= ? AND eatenAt < ? ORDER BY eatenAt ASC"
      )
      .all("mama", "2026-11-20", "2026-11-23") as { detail: string }[];
    expect(plan.some((row) => row.detail.includes("idx_meals_person_eaten"))).toBe(true);
  });

  it("patches a meal and validates eatenAt", async () => {
    const cookie = await loginMama();
    const created = (await (
      await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "kaffee", eatenAt: "2026-11-21T15:00:00+01:00" }),
      })
    ).json()) as Meal;

    const bad = await app.request(`/api/meals/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ eatenAt: "kein datum" }),
    });
    expect(bad.status).toBe(400);

    const patched = await app.request(`/api/meals/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ what: "Kaffee und Kuchen", eatenAt: "2026-11-21T16:30:00+01:00" }),
    });
    expect(patched.status).toBe(200);
    const meal = (await patched.json()) as Meal;
    expect(meal.what).toBe("Kaffee und Kuchen");
    expect(meal.slot).toBe("nachmittag");
  });

  it("rejects impossible or unparseable eatenAt values on create and patch", async () => {
    const cookie = await loginMama();
    for (const eatenAt of ["2026-02-30T12:00:00Z", "2026-11-21T25:00:00+01:00", "kein datum"]) {
      const res = await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "suppe", eatenAt }),
      });
      expect(res.status).toBe(400);
    }
    expect((await (await app.request("/api/meals", authed(cookie))).json()) as Meal[]).toHaveLength(0);

    const created = (await (
      await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "suppe", eatenAt: "2026-11-21T18:00:00+01:00" }),
      })
    ).json()) as Meal;
    for (const eatenAt of ["2026-02-30T12:00:00Z", "kein datum"]) {
      const res = await app.request(`/api/meals/${created.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ eatenAt }),
      });
      expect(res.status).toBe(400);
    }
    const unchanged = (await (
      await app.request("/api/meals", authed(cookie))
    ).json()) as Meal[];
    expect(unchanged[0]!.eatenAt).toBe("2026-11-21T18:00:00+01:00");
  });

  it("normalizes Z and foreign-offset timestamps to Berlin ISO on create, including DST days", async () => {
    const cookie = await loginMama();
    const cases: [string, string][] = [
      ["2026-11-21T23:30:00Z", "2026-11-22T00:30:00+01:00"],
      ["2026-03-29T01:30:00Z", "2026-03-29T03:30:00+02:00"],
      ["2026-10-25T01:30:00Z", "2026-10-25T02:30:00+01:00"],
      ["2026-07-15T20:15:00-02:00", "2026-07-16T00:15:00+02:00"],
    ];
    for (const [input, expected] of cases) {
      const res = await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "snack", eatenAt: input }),
      });
      expect(res.status).toBe(201);
      expect(((await res.json()) as Meal).eatenAt).toBe(expected);
    }

    const meals = (await (await app.request("/api/meals", authed(cookie))).json()) as Meal[];
    expect(meals.map((m) => m.eatenAt).sort()).toEqual(cases.map(([, expected]) => expected).sort());

    const nov22 = (await (
      await app.request("/api/meals?date=2026-11-22", authed(cookie))
    ).json()) as Meal[];
    expect(nov22.map((m) => m.eatenAt)).toEqual(["2026-11-22T00:30:00+01:00"]);
    const nov21 = (await (
      await app.request("/api/meals?date=2026-11-21", authed(cookie))
    ).json()) as Meal[];
    expect(nov21).toHaveLength(0);
  });

  it("normalizes patched eatenAt timestamps to Berlin ISO", async () => {
    const cookie = await loginMama();
    const created = (await (
      await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "kaffee", eatenAt: "2026-11-21T15:00:00+01:00" }),
      })
    ).json()) as Meal;

    const patched = await app.request(`/api/meals/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ eatenAt: "2026-03-28T23:15:00Z" }),
    });
    expect(patched.status).toBe(200);
    const meal = (await patched.json()) as Meal;
    expect(meal.eatenAt).toBe("2026-03-29T00:15:00+01:00");
    expect(meal.slot).toBe("nacht");
  });

  it("soft deletes and restores a meal", async () => {
    const cookie = await loginMama();
    const created = (await (
      await app.request("/api/meals", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ raw: "suppe", eatenAt: "2026-11-21T18:00:00+01:00" }),
      })
    ).json()) as Meal;

    const del = await app.request(`/api/meals/${created.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(del.status).toBe(204);

    const list = (await (
      await app.request("/api/meals", authed(cookie))
    ).json()) as Meal[];
    expect(list).toHaveLength(0);

    const restored = await app.request(`/api/meals/${created.id}/restore`, {
      method: "POST",
      headers: { cookie },
    });
    expect(restored.status).toBe(200);
    const meal = (await restored.json()) as Meal;
    expect(meal.id).toBe(created.id);

    const listAfter = (await (
      await app.request("/api/meals", authed(cookie))
    ).json()) as Meal[];
    expect(listAfter).toHaveLength(1);
  });
});

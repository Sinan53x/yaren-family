import { api, ApiNetworkError, MESSAGE_PAGE_SIZE, type Backend } from "../api";
import type {
  BotId,
  Card,
  ChatMessage,
  MenuDay,
  Reminder,
  RemindersCard,
  ResearchSource,
  RunStep,
  ShoppingItem,
  ShoppingList,
  StepKind,
  VisualCard,
  WeekMenu,
} from "../../../shared/types";
import { addDays, berlinISO, isoFromDate, todayKey } from "../format";
import type { MockCtx } from "./ctx";

/** Chat mocks with steps + cards, driven by keywords:
 *   Reyhan  "Woche/Menü/plan" → Wochenmenü-Karte, "Einkauf/Liste" → Einkaufslisten-Karte
 *   Papatya "heute/anstehen/erinner…" → Erinnerungen-Karte (mit „Geändert“), "täglich/um 20:00" → Erinnerung anlegen
 *   Sümbül  anything → Recherche mit Quellen [1] [2] [3]
 *   Lale    "Einkaufsliste/auf die Liste/bestell" → Artikel auf Reyhans Liste
 *   any bot "Sauerstoff/Diagramm/visuell" → klickbares SVG-Diagramm; "JavaScript/Web/DOM/HTML" → Diagramm + DOM-Spielwiese
 *  ?tempo=0.2 speeds the steps up, ?tempo=3 slows them down (for screenshots of the running state). */

const MODEL = "default";

/** All mock threads, so the pin helper can find a message by id. */
const threads = new Map<string, ChatMessage[]>();

export async function mockPinMessage(botId: BotId, id: string, pinned: boolean): Promise<void> {
  for (const t of threads.values()) {
    const m = t.find((x) => x.id === id && x.botId === botId && x.role === "user");
    if (m) {
      m.pinned = pinned;
      return;
    }
  }
  throw new Error("Nachricht nicht gefunden");
}

interface Plan {
  kind: StepKind;
  label: string;
  detail: string;
  /** Nominal duration in ms (what the step reports); real waiting is scaled by ?tempo. */
  ms: number;
  /** Emit this card when the step starts. */
  card?: Card;
}

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

function mondayKey(): string {
  const dow = new Date(`${todayKey()}T12:00:00Z`).getUTCDay() || 7;
  return addDays(todayKey(), 1 - dow);
}

function sampleMenu(): WeekMenu {
  const mon = mondayKey();
  const dishes: [string, string, MenuDay["tags"], string | null][] = [
    ["Linsensuppe mit Vollkornbrot", "18:30", ["vorgekocht"], null],
    ["Ofengemüse mit Feta", "18:45", [], "ca. 35 Minuten"],
    ["Hähnchen-Curry (mild) mit Reis", "19:00", ["vorgekocht"], null],
    ["Spinat-Börek mit Kräuterjoghurt", "18:30", [], null],
    ["Pasta mit Tomaten-Linsen-Soße", "18:30", ["vorgekocht"], null],
    ["Abendbrot: Brot, Hüttenkäse, Gurke", "18:00", [], null],
    ["Minestrone & Curry kochen", "11:00", ["kochtag"], "2 Std."],
  ];
  const days: MenuDay[] = dishes.map(([dish, time, tags, note], i) => {
    const date = addDays(mon, i);
    return {
      date,
      weekday: WEEKDAYS[i]!,
      dish,
      time,
      tags: date === todayKey() ? [...tags, "heute"] : tags,
      note,
    };
  });
  const fmt = new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long", timeZone: "UTC" });
  const a = new Date(`${mon}T12:00:00Z`);
  const b = new Date(`${addDays(mon, 6)}T12:00:00Z`);
  const now = isoFromDate(new Date());
  return {
    id: "mock-menu",
    title: `${a.getUTCDate()}.–${fmt.format(b)}`,
    subtitle: "7 Abendessen · ohne Schärfe · Kochtag Sonntag",
    days,
    createdBy: "reyhan",
    createdAt: now,
    updatedAt: now,
  };
}

function sampleList(): ShoppingList {
  const it = (id: string, name: string, qty: string | null, category: string, checked = false): ShoppingItem => ({
    id,
    name,
    qty,
    category,
    checked,
    addedBy: "reyhan",
  });
  const now = isoFromDate(new Date());
  return {
    id: "mock-list",
    title: "Einkaufsliste KW 47",
    items: [
      it("i1", "Linsen, rot", "500 g", "Vorrat", true),
      it("i2", "Vollkornbrot", "1 Laib", "Vorrat", true),
      it("i3", "Feta", "200 g", "Milchprodukte"),
      it("i4", "Kräuterjoghurt", "500 g", "Milchprodukte"),
      it("i5", "Hähnchenbrust", "400 g", "Sonstiges"),
      it("i6", "Ofengemüse-Mix", "1 kg", "Gemüse"),
      it("i7", "Spinat", "250 g", "Gemüse"),
      it("i8", "Tomaten, stückig", "2 Dosen", "Vorrat"),
    ],
    approvedBy: null,
    createdAt: now,
    updatedAt: now,
  };
}

const remStore = new Map<string, Reminder>();

function sampleReminders(personId: string): RemindersCard {
  const today = todayKey();
  const mk = (
    id: string,
    category: string,
    text: string,
    dueAt: string,
    done = false,
    repeat: Reminder["repeat"] = null,
  ): Reminder => {
    const fresh: Reminder = { id, personId, category, text, dueAt, repeat, kind: "reminder", endAt: null, done, createdAt: isoFromDate(new Date()) };
    if (!remStore.has(id)) remStore.set(id, fresh);
    return { ...remStore.get(id)! };
  };
  const med = mk("mock-r-med", "Gesundheit", "Medikamente nachbestellen", berlinISO(today, "09:00"));
  const groups: RemindersCard["groups"] = [
    {
      label: "Familie",
      reminders: [
        mk("mock-r-deniz", "Familie", "Deniz zum Essen einladen", berlinISO(today, "18:30")),
        mk("mock-r-oma", "Familie", "Omas Geburtstag vormerken", berlinISO(addDays(today, 3), "10:00")),
      ],
    },
    {
      label: "Arzt",
      reminders: [
        mk("mock-r-lab", "Arzt", "Laborergebnisse abholen", berlinISO(addDays(today, -1), "15:00"), true),
        mk("mock-r-zahn", "Arzt", "Zahnarzt: Kontrolle bestätigen", berlinISO(addDays(today, -1), "10:15")),
      ],
    },
    {
      label: "Gesundheit",
      reminders: [med, mk("mock-r-tab", "Gesundheit", "Tabletten nehmen", berlinISO(today, "20:00"), false, "daily")],
    },
    {
      label: "Haushalt",
      reminders: [mk("mock-r-muell", "Haushalt", "Gelben Sack rausstellen", berlinISO(addDays(today, 1), "07:30"))],
    },
  ];
  const all = groups.flatMap((g) => g.reminders);
  const over = all.filter((r) => !r.done && Date.parse(r.dueAt) < Date.now()).length;
  const done = all.filter((r) => r.done).length;
  const summary = [`${all.length} Erinnerungen`, over > 0 && `${over} überfällig`, done > 0 && `${done} erledigt`]
    .filter(Boolean)
    .join(" · ");
  return {
    type: "reminders",
    title: "Heute",
    summary,
    groups,
    changed: [{ id: med.id, from: "gestern, 18:00", to: "heute, 09:00" }],
  };
}

const VITAMIN_D: { text: string; sources: ResearchSource[] } = {
  text:
    "**Zielbereich:** Für Gesunde über 60 gelten 25-OH-D-Spiegel von 30–50 ng/ml (75–125 nmol/l) als optimal. Unter 20 ng/ml spricht man von einem Mangel [1][3].\n\n" +
    "**Dosierung:** Die DGE nennt 800 IE/Tag als Schätzwert. Viele Ärzt:innen raten im Winter zu 1.000–2.000 IE/Tag, je nach Ausgangswert [1][2].\n\n" +
    "**Messen:** Am besten einmal im Spätwinter, also Februar oder März. Da ist der Spiegel am niedrigsten [2].\n\n" +
    "**Absprechen:** Bei Nierenerkrankungen oder Medikamenten wie Cortison die Dosis vorher mit der Hausärztin klären.",
  sources: [
    {
      title: "Vitamin D: Referenzwerte für die Nährstoffzufuhr",
      url: "https://www.dge.de/",
      snippet: "Schätzwert für eine angemessene Zufuhr: 20 µg (800 IE) pro Tag bei fehlender endogener Synthese.",
    },
    {
      title: "Vitamin-D-Versorgung in Deutschland",
      url: "https://www.rki.de/",
      snippet: "Im Winter liegen die Spiegel am niedrigsten, besonders bei älteren und pflegebedürftigen Menschen.",
    },
    {
      title: "Evaluation, Treatment, and Prevention of Vitamin D Deficiency",
      url: "https://www.endocrine.org/",
      snippet: "Clinical practice guideline: 25(OH)D below 20 ng/mL is deficiency, 21–29 ng/mL insufficiency.",
    },
  ],
};

function genericResearch(q: string): { text: string; sources: ResearchSource[] } {
  return {
    text:
      `Zu „${q}“ habe ich drei Quellen gelesen.\n\n` +
      "**Kurz gesagt:** Die Quellen sind sich im Kern einig [1][2]. Für Details zu deiner Situation lohnt sich ein Blick in die Originaltexte [3].\n\n" +
      "Soll ich einen Teil davon genauer nachlesen?",
    sources: [
      {
        title: "Überblick und Grundlagen",
        url: "https://de.wikipedia.org/",
        snippet: "Allgemeine Einführung mit Begriffen, Hintergrund und weiterführenden Verweisen.",
      },
      {
        title: "Verbraucherzentrale: Ratgeber",
        url: "https://www.verbraucherzentrale.de/",
        snippet: "Unabhängige Einordnung für Verbraucher:innen mit praktischen Hinweisen.",
      },
      {
        title: "Stiftung Warentest: Test und Vergleich",
        url: "https://www.test.de/",
        snippet: "Testergebnisse und Vergleichstabellen, zuletzt aktualisiert.",
      },
    ],
  };
}

interface Script {
  plan: Plan[];
  text: string;
}

// ---- Visuals (sandboxed iframe cards): "Sauerstoff/Diagramm/visuell" and "JavaScript/Web/DOM/HTML" ----

const ARROW_DEFS = `<defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="arr-head" d="M1 1L9 5L1 9z"/></marker></defs>`;

function svgNode(o: { x: number; y: number; w: number; h: number; ramp: string; title: string; sub: string }): string {
  const cx = o.x + o.w / 2;
  return (
    `<g class="node c-${o.ramp}" onclick="sendPrompt('Wie funktioniert „${o.title}“ genau?')" aria-label="${o.title}: ${o.sub}">` +
    `<rect class="box" rx="10" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}"/>` +
    `<text class="th" x="${cx}" y="${o.y + o.h / 2 - 3}" text-anchor="middle">${o.title}</text>` +
    `<text class="ts" x="${cx}" y="${o.y + o.h / 2 + 15}" text-anchor="middle">${o.sub}</text>` +
    `</g>`
  );
}

function oxygenSvg(): string {
  const w = 190;
  const h = 64;
  const xs = [20, 245, 470] as const;
  const y1 = 36;
  const y2 = 170;
  const nodes = [
    svgNode({ x: xs[0], y: y1, w, h, ramp: "teal", title: "Einatmen", sub: "Luft mit 21 % Sauerstoff" }),
    svgNode({ x: xs[1], y: y1, w, h, ramp: "teal", title: "Lungenbläschen", sub: "O₂ wechselt ins Blut" }),
    svgNode({ x: xs[2], y: y1, w, h, ramp: "coral", title: "Rote Blutkörperchen", sub: "Hämoglobin bindet O₂" }),
    svgNode({ x: xs[2], y: y2, w, h, ramp: "coral", title: "Herz und Adern", sub: "pumpen Blut zu den Zellen" }),
    svgNode({ x: xs[1], y: y2, w, h, ramp: "amber", title: "Mitochondrien", sub: "machen daraus Energie" }),
    svgNode({ x: xs[0], y: y2, w, h, ramp: "teal", title: "Ausatmen", sub: "CO₂ verlässt den Körper" }),
  ].join("");
  const a = (d: string) => `<path class="arr" d="${d}" marker-end="url(#ah)"/>`;
  const arrows = [
    a(`M212 ${y1 + h / 2}H241`),
    a(`M437 ${y1 + h / 2}H466`),
    a(`M565 ${y1 + h + 2}V${y2 - 4}`),
    a(`M468 ${y2 + h / 2}H439`),
    a(`M243 ${y2 + h / 2}H214`),
  ].join("");
  return (
    `<svg viewBox="0 0 680 262" role="img" aria-label="Wie Sauerstoff durch den Körper wandert">` +
    ARROW_DEFS +
    `<text class="ts" x="20" y="20">Sauerstoff (O₂) auf dem Weg durch den Körper · tippe auf einen Schritt</text>` +
    arrows +
    nodes +
    `<text class="ts" x="340" y="${y2 + h + 24}" text-anchor="middle">Zurück kommt Kohlendioxid (CO₂), das wir ausatmen.</text>` +
    `</svg>`
  );
}

function webSvg(): string {
  const left = [
    { y: 20, ramp: "coral", title: "HTML", sub: "Struktur: Text, Bilder" },
    { y: 100, ramp: "blue", title: "CSS", sub: "Aussehen: Farben, Abstände" },
    { y: 180, ramp: "amber", title: "JavaScript", sub: "Verhalten: Klicks, Logik" },
  ];
  const nodes = left
    .map((n) => svgNode({ x: 20, y: n.y, w: 200, h: 60, ramp: n.ramp, title: n.title, sub: n.sub }))
    .join("");
  const browser = svgNode({ x: 280, y: 100, w: 160, h: 60, ramp: "purple", title: "Browser", sub: "liest & baut die Seite" });
  const site = svgNode({ x: 500, y: 100, w: 160, h: 60, ramp: "teal", title: "Fertige Website", sub: "das, was du siehst" });
  const arrows = [
    `<path class="arr" d="M222 50C252 50 250 118 276 122" marker-end="url(#ah)"/>`,
    `<path class="arr" d="M222 130H276" marker-end="url(#ah)"/>`,
    `<path class="arr" d="M222 210C252 210 250 142 276 138" marker-end="url(#ah)"/>`,
    `<path class="arr" d="M442 130H496" marker-end="url(#ah)"/>`,
  ].join("");
  return (
    `<svg viewBox="0 0 680 260" role="img" aria-label="Wie HTML, CSS und JavaScript zur fertigen Website werden">` +
    ARROW_DEFS +
    arrows +
    nodes +
    browser +
    site +
    `<text class="ts" x="560" y="196" text-anchor="middle">Tippe auf einen Baustein</text>` +
    `</svg>`
  );
}

const DOM_PLAYGROUND = `<div class="stack">
  <div class="grid-2">
    <div class="panel">
      <div class="label">1. HTML-Element</div>
      <pre class="code-box"><code id="src"></code></pre>
    </div>
    <div class="panel">
      <div class="label">2. So sieht es im Browser aus</div>
      <div class="preview-box" id="preview"></div>
    </div>
  </div>
  <div class="panel">
    <div class="label">3. JavaScript ausführen</div>
    <div class="row">
      <button class="btn-primary" id="b-text">Text ändern</button>
      <button id="b-color">Farbe ändern</button>
      <button id="b-add">+ Element hinzufügen</button>
      <button id="b-reset">Zurücksetzen</button>
    </div>
    <div class="label" style="margin-top:14px">Ausgeführter Code</div>
    <pre class="code-box"><code id="log">// Tippe oben auf einen Button</code></pre>
  </div>
  <div class="row">
    <button class="prompt-btn" onclick="sendPrompt('Was ist das DOM? Erklär es mir an einem Beispiel aus dem Alltag.')">Was ist das DOM?</button>
    <button class="prompt-btn" onclick="sendPrompt('Wie lerne ich am besten JavaScript als Anfänger?')">Wie fange ich an?</button>
  </div>
</div>
<script>
(function () {
  var texts = ["Hallo Mama! 👋", "JavaScript hat mich geändert ✨", "Guten Appetit! 🍲", "Das DOM lebt 🌱"];
  var colors = ["var(--ink)", "var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-5)"];
  var t = 0, c = 0, n = 0;
  var preview = document.getElementById("preview");
  var src = document.getElementById("src");
  var log = document.getElementById("log");
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function render() {
    var p = document.getElementById("gruss");
    var html = '<p id="gruss"' + (c ? ' style="color: ' + colors[c] + '"' : "") + ">" + esc(p.textContent) + "</p>";
    var items = preview.querySelectorAll(".pill");
    for (var i = 0; i < items.length; i++) html += '\\n<span class="pill">' + esc(items[i].textContent) + "</span>";
    src.innerHTML = esc(html);
  }
  function reset() {
    t = 0; c = 0; n = 0;
    preview.innerHTML = '<p id="gruss" style="margin:0;font-size:18px;font-weight:600;transition:color 200ms ease"></p>';
    document.getElementById("gruss").textContent = texts[0];
    log.textContent = "// Tippe oben auf einen Button";
    render();
  }
  document.getElementById("b-text").onclick = function () {
    t = (t + 1) % texts.length;
    document.getElementById("gruss").textContent = texts[t];
    log.textContent = 'const gruss = document.getElementById("gruss");\\ngruss.textContent = "' + texts[t] + '";';
    render();
  };
  document.getElementById("b-color").onclick = function () {
    c = (c % (colors.length - 1)) + 1;
    document.getElementById("gruss").style.color = colors[c];
    log.textContent = 'document.getElementById("gruss")\\n  .style.color = "' + colors[c] + '";';
    render();
  };
  document.getElementById("b-add").onclick = function () {
    n += 1;
    var el = document.createElement("span");
    el.className = "pill";
    el.textContent = "Neu " + n;
    preview.appendChild(el);
    log.textContent = 'const neu = document.createElement("span");\\nneu.textContent = "Neu ' + n + '";\\ndocument.getElementById("preview").appendChild(neu);';
    render();
  };
  document.getElementById("b-reset").onclick = reset;
  reset();
})();
</script>`;

function visualId(tag: string): string {
  return `vis-${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function visualScript(t: string): Script | null {
  if (/javascript|\bweb|\bdom\b|\bhtml\b/.test(t) && !/wie funktioniert/.test(t)) {
    const flow: VisualCard = {
      type: "visual",
      id: visualId("web"),
      title: "Von HTML, CSS und JavaScript zur Website",
      caption: "Wie der Browser eine Seite baut",
      html: webSvg(),
      height: 270,
    };
    const playground: VisualCard = {
      type: "visual",
      id: visualId("dom"),
      title: "DOM-Spielwiese",
      caption: "JavaScript ausführen und zusehen, was passiert",
      html: DOM_PLAYGROUND,
      height: 400,
    };
    return {
      plan: [
        { kind: "gedanke", label: "Gedanke", detail: "Erst das große Bild, dann zum Ausprobieren.", ms: 600 },
        { kind: "karte", label: "Karte", detail: flow.title, ms: 800, card: flow },
        { kind: "karte", label: "Karte", detail: playground.title, ms: 900, card: playground },
      ],
      text: "Das erste Bild zeigt, wie HTML, CSS und JavaScript im Browser zur fertigen Website werden. In der Spielwiese darunter führst du selbst JavaScript aus und siehst sofort, wie sich die Seite verändert: **probier die Buttons aus** oder tippe auf einen Baustein im Diagramm.",
    };
  }
  if (/sauerstoff|diagramm|visuell/.test(t)) {
    const card: VisualCard = {
      type: "visual",
      id: visualId("o2"),
      title: "Wie Sauerstoff durch den Körper wandert",
      caption: "6 Schritte vom Einatmen bis zur Energie",
      html: oxygenSvg(),
      height: 270,
    };
    return {
      plan: [
        { kind: "gedanke", label: "Gedanke", detail: "Ein Ablauf in Schritten, das zeige ich am besten als Diagramm.", ms: 700 },
        { kind: "karte", label: "Karte", detail: card.title, ms: 900, card },
      ],
      text: "Oben siehst du, wie der Sauerstoff aus der Luft über Lunge, Blut und Herz bis in die Mitochondrien deiner Zellen kommt, wo daraus Energie wird. **Tippe auf ein Kästchen**, dann erkläre ich dir diesen Schritt genauer.",
    };
  }
  return null;
}

async function scriptFor(botId: BotId, raw: string, personId: string): Promise<Script> {
  const t = raw.toLowerCase();

  const visual = visualScript(t);
  if (visual) return visual;

  if (botId === "reyhan") {
    if (/einkauf|liste/.test(t)) {
      const list = (await api.currentShopping().catch(() => null)) ?? sampleList();
      return {
        plan: [
          { kind: "gedanke", label: "Gedanke", detail: "Ich lese das Wochenmenü und bündele die Zutaten nach Abteilung.", ms: 600 },
          { kind: "befehl", label: "Wochenmenü lesen", detail: "get_current_menu → 7 Abendessen", ms: 300 },
          {
            kind: "befehl",
            label: "Einkaufsliste speichern",
            detail: `save_shopping_list(${list.items.length} Artikel) → Liste angelegt`,
            ms: 900,
          },
          { kind: "karte", label: "Karte", detail: list.title, ms: 400, card: { type: "shopping", list } },
        ],
        text: "Die Liste ist fertig, alles nach Abteilung sortiert. Deniz schaut sie sich noch an und gibt sie frei.",
      };
    }
    if (/woche|men[üu]|plan|koch|essen|abendessen/.test(t)) {
      const menu = (await api.currentMenu().catch(() => null)) ?? sampleMenu();
      return {
        plan: [
          { kind: "gedanke", label: "Gedanke", detail: "Plane Mo–So für zwei Personen, Sonntag als Kochtag.", ms: 700 },
          { kind: "lesen", label: "Gelesen", detail: "Mahlzeiten der letzten 14 Tage gelesen", ms: 400 },
          { kind: "befehl", label: "Wochenmenü speichern", detail: "save_week_menu(7 Tage, mild) → gespeichert", ms: 1400 },
          { kind: "karte", label: "Karte", detail: menu.title, ms: 500, card: { type: "menu", menu } },
        ],
        text: "Ich habe alles mild geplant und Sonntag als Kochtag gesetzt. Die Einkaufsliste stelle ich auf Wunsch gleich zusammen.",
      };
    }
    return {
      plan: [{ kind: "gedanke", label: "Gedanke", detail: "Kurze Rückfrage, kein Plan nötig.", ms: 500 }],
      text: "Gern! Sag mir einfach, **für wie viele Tage** ich planen soll und ob etwas **nicht auf den Teller** darf.",
    };
  }

  if (botId === "papatya") {
    if (/erinner.*(um|täglich|jeden|morgen)|täglich|jeden tag/.test(t) && !/heute|anstehen/.test(t)) {
      return {
        plan: [
          { kind: "gedanke", label: "Gedanke", detail: "Eine tägliche Erinnerung um 20:00.", ms: 500 },
          { kind: "befehl", label: "Erinnerung anlegen", detail: "create_reminder(Tabletten nehmen, täglich 20:00) → angelegt", ms: 700 },
        ],
        text: "Alles klar – ich erinnere dich **jeden Tag um 20:00** an deine Tabletten.",
      };
    }
    const card = sampleReminders(personId);
    const over = card.summary.match(/(\d+) überfällig/)?.[1];
    return {
      plan: [
        { kind: "gedanke", label: "Gedanke", detail: "„Was steht heute an?“, Listen Familie und Arzt prüfen.", ms: 700 },
        { kind: "befehl", label: "Erinnerungen lesen", detail: "list_reminders(heute) → 7 Erinnerungen", ms: 2400 },
        { kind: "befehl", label: "Erinnerung ändern", detail: "update_reminder(Medikamente nachbestellen) → heute, 09:00", ms: 2100 },
        { kind: "karte", label: "Karte", detail: "Erinnerungen „Heute“ geschrieben", ms: 800, card },
      ],
      text: over
        ? `Heute ist einiges los, ${over === "1" ? "eine Erinnerung ist" : `${over} Erinnerungen sind`} überfällig. Die Medikamente habe ich auf heute 09:00 verschoben.`
        : "Heute ist einiges los. Die Medikamente habe ich auf heute 09:00 verschoben.",
    };
  }

  if (botId === "suembuel") {
    const r = /vitamin/.test(t) ? VITAMIN_D : genericResearch(raw.trim().slice(0, 80));
    const q = /vitamin/.test(t) ? "Vitamin-D-Werte im Winter Ü60" : raw.trim().slice(0, 80);
    return {
      plan: [
        { kind: "gedanke", label: "Gedanke", detail: "Medizinische Frage: Leitlinien und Fachgesellschaften zuerst.", ms: 800 },
        { kind: "suche", label: "Suche", detail: `${q} → 6 Ergebnisse`, ms: 2600 },
        { kind: "lesen", label: "Gelesen", detail: `${r.sources[0]!.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")} gelesen`, ms: 3100 },
        { kind: "lesen", label: "Gelesen", detail: `${r.sources[1]!.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")} gelesen`, ms: 2800 },
        { kind: "karte", label: "Karte", detail: `${r.sources.length} Quellen`, ms: 700, card: { type: "research", query: q, sources: r.sources } },
      ],
      text: r.text,
    };
  }

  if (botId === "lale" && /einkauf|liste|bestell|kindle|setz/.test(t)) {
    const base = (await api.currentShopping().catch(() => null)) ?? sampleList();
    const item: ShoppingItem = {
      id: `mock-add-${Date.now()}`,
      name: "Kindle Paperwhite (16 GB)",
      qty: "1",
      category: "Sonstiges",
      checked: false,
      addedBy: "lale",
    };
    let list: ShoppingList = { ...base, items: [...base.items, item] };
    try {
      list = await api.addShoppingItem(base.id, { name: item.name, qty: item.qty, category: item.category });
    } catch {
      /* household mock not ready: keep the local copy */
    }
    return {
      plan: [
        { kind: "gedanke", label: "Gedanke", detail: "Das soll auf Reyhans Einkaufsliste, nicht direkt bestellt werden.", ms: 500 },
        { kind: "befehl", label: "Artikel hinzufügen", detail: `add_shopping_items(Kindle Paperwhite) → ${list.items.length} Artikel`, ms: 600 },
        { kind: "karte", label: "Karte", detail: list.title, ms: 300, card: { type: "shopping", list } },
      ],
      text: "Erledigt, der Kindle steht jetzt auf Reyhans Liste für Sonntag.",
    };
  }

  return {
    plan: [{ kind: "gedanke", label: "Gedanke", detail: "Das lässt sich direkt beantworten.", ms: 400 }],
    text: "Klar! **So geht's:**\n- Wasser mit etwas Zitronensäure einfüllen\n- Einmal durchlaufen lassen\n- Zweimal mit klarem Wasser nachspülen",
  };
}

export function chatMock(
  ctx: MockCtx,
): Pick<Backend, "sendMessage" | "messages" | "clearMessages" | "updateReminder"> {
  const tempo = Number(ctx.params.get("tempo") ?? "1") || 1;
  const wait = (ms: number) => ctx.sleep(ms * tempo);
  const key = (botId: BotId) => `${ctx.me().id}:${botId}`;

  return {
    /** The reminders on Papatya's card are mock-only rows; everything else falls through to the shared list. */
    async updateReminder(id, req) {
      const mine = remStore.get(id);
      if (mine) {
        Object.assign(mine, req);
        return { ...mine };
      }
      const r = (await api.reminders()).find((x) => x.id === id);
      if (!r) throw new Error("Erinnerung nicht gefunden");
      Object.assign(r, req);
      return r;
    },

    async messages(botId, opts) {
      const thread = threads.get(key(botId)) ?? [];
      const limit = Math.min(200, Math.max(1, opts?.limit ?? MESSAGE_PAGE_SIZE));
      if (!opts?.before) return thread.slice(-limit);
      const end = thread.findIndex((m) => m.id === opts.before);
      if (end === -1) throw new Error("Der Verlaufszeiger ist unbekannt.");
      return thread.slice(Math.max(0, end - limit), end);
    },

    async clearMessages(botId) {
      threads.delete(key(botId));
    },

    async sendMessage(botId, text, h, signal) {
      if (ctx.offline) throw new ApiNetworkError();
      const u = ctx.me();
      const k = key(botId);
      const thread = threads.get(k) ?? [];
      threads.set(k, thread);
      const mk = (role: ChatMessage["role"], t: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
        id: crypto.randomUUID(),
        botId,
        personId: u.id,
        role,
        text: t,
        createdAt: isoFromDate(new Date()),
        cards: [],
        steps: [],
        model: role === "assistant" ? MODEL : null,
        pinned: false,
        ...extra,
      });

      const user = mk("user", text);
      thread.push(user);
      h.onUser?.(user);
      await wait(250);
      if (signal?.aborted) return;

      const script = await scriptFor(botId, text, u.id);
      const runStart = Date.now();
      let nominal = 0;
      const steps: RunStep[] = [];
      const cards: Card[] = [];
      for (let i = 0; i < script.plan.length; i++) {
        const p = script.plan[i]!;
        const startedAt = new Date(runStart + nominal).toISOString();
        const running: RunStep = { kind: p.kind, label: p.label, detail: p.detail, startedAt, ms: null, status: "running" };
        h.onStep?.(i, running);
        if (p.card) {
          cards.push(p.card);
          h.onCard?.(p.card);
        }
        await wait(p.ms);
        if (signal?.aborted) return;
        const done: RunStep = { ...running, ms: p.ms, status: "done" };
        steps.push(done);
        h.onStep?.(i, done);
        nominal += p.ms;
      }

      let acc = "";
      for (const word of script.text.split(/(?<=\s)/)) {
        if (signal?.aborted) return;
        acc += word;
        h.onDelta?.(word);
        await ctx.sleep(30);
      }
      const done = mk("assistant", acc, { cards, steps });
      thread.push(done);
      h.onDone?.(done);
    },
  };
}

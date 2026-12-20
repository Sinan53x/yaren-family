import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BOTS } from "../../../shared/bots";
import type { BotId, Locale, ModelOption, Person, Prefs, TextSize } from "../../../shared/types";
import { api } from "../api";
import { useQuery } from "../query-cache";
import { appleStatusKey, modelsKey, peopleKey, prefsKey, updateMeCaches, updatePrefsCache } from "../queries";
import { Bot } from "../Bot";
import { timeHM } from "../format";
import { tr } from "../i18n";
import { setMe, setMeIfCurrent, useMe } from "../me-store";
import { sessionGeneration } from "../session";
import { disablePush, enablePush, pushStatus, syncPush, type PushStatus } from "../push";
import { BellGlyph, BookGlyph, CalendarGlyph, ChatGlyph, ChevronDownGlyph, ChevronRightGlyph, GlobeGlyph, PeopleGlyph } from "./glyphs";
import { PageHead } from "./PageHead";
import { Connections } from "./Connections";
import { navigate } from "../router";
import "./pages.css";

const LOCALES: { id: Locale; label: string }[] = [
  { id: "de", label: "Deutsch" },
  { id: "en", label: "English" },
  { id: "tr", label: "Türkçe" },
];

function textSizes(): { id: TextSize; label: string }[] {
  return [
    { id: "normal", label: tr({ de: "Standard", en: "Standard", tr: "Standart" }) },
    { id: "gross", label: tr({ de: "Groß", en: "Large", tr: "Büyük" }) },
    { id: "sehr-gross", label: tr({ de: "Sehr groß", en: "Extra large", tr: "Çok büyük" }) },
  ];
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="pg-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === value} className={o.id === value ? "on" : ""} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`toggle pg-toggle${on ? " on" : ""}`} onClick={() => onChange(!on)} />;
}

function Row({ tile, label, hint, children, wrap, className = "", onClick }: { tile?: ReactNode; label: string; hint?: string; children?: ReactNode; wrap?: boolean; className?: string; onClick?: () => void }) {
  const cls = `pg-row${wrap ? " pg-row-wrap" : ""} ${className}`;
  const body = (
    <>
      {tile}
      <span className="pg-row-l">
        <span className="pg-row-lb">{label}</span>
        {hint && <span className="pg-row-ls">{hint}</span>}
      </span>
      {children}
    </>
  );
  return onClick ? (
    <button type="button" className={cls} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Group({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="pg-group" aria-label={title}>
      <h2 className="pg-gl">{title}</h2>
      <div className="pg-gcard">{children}</div>
      {note && <p className="pg-gnote">{note}</p>}
    </section>
  );
}

const TILE = (cls: string, child: ReactNode) => <span className={`pg-tile ${cls}`} aria-hidden="true">{child}</span>;

function PersonDot({ p, size = 32 }: { p: Pick<Person, "id" | "name">; size?: number }) {
  return (
    <span className={`person pg-person pg-person-${p.id}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {p.name.slice(0, 1)}
    </span>
  );
}

function roleLabel(p: Person): string {
  return p.role === "admin" ? tr({ de: "Administrator", en: "Administrator", tr: "Yönetici" }) : tr({ de: "Mitglied", en: "Member", tr: "Üye" });
}

const SETTINGS_BOTS = BOTS.filter((b) => b.kind === "chat" && b.status === "live");

const MAC_SYNC = false;

export function Settings({ me }: { me: Person }) {
  const live = useMe() ?? me;
  const prefsQuery = useQuery(prefsKey(me.id), () => api.prefs());
  const modelsQuery = useQuery(modelsKey(me.id), () => api.models());
  const peopleQuery = useQuery(peopleKey(me.id), () => api.people());
  const appleQuery = useQuery(me.role === "admin" ? appleStatusKey(me.id) : null, () => api.appleStatus());
  const prefs = prefsQuery.data ?? null;
  const models = modelsQuery.data ?? [];
  const people = peopleQuery.data ?? [];
  const apple = appleQuery.data ?? null;
  const [push, setPush] = useState<PushStatus | "loading">("loading");
  const [pushBusy, setPushBusy] = useState(false);
  const [testState, setTestState] = useState<"idle" | "sending" | "sent">("idle");
  const [appleBusy, setAppleBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));

  const refreshPush = useCallback(() => {
    pushStatus().then(setPush).catch(() => setPush("unsupported"));
  }, []);

  useEffect(() => {
    refreshPush();
  }, [refreshPush]);

  useEffect(() => {
    if (!prefs) return;
    void syncPush(prefs.notifications).then(refreshPush);
  }, [prefs, refreshPush]);

  async function patchMe(req: { locale?: Locale; simpleMode?: boolean; textSize?: TextSize }) {
    setError(null);
    const before = live;
    const generation = sessionGeneration();
    const optimistic = { ...before, ...req };
    setMe(optimistic); // optimistic: language, text size and Einfach-Modus change live
    updateMeCaches(optimistic);
    try {
      const updated = await api.updateMe(req);
      if (setMeIfCurrent(updated, generation)) updateMeCaches(updated);
    } catch (e) {
      if (setMeIfCurrent(before, generation)) updateMeCaches(before);
      fail(e);
    }
  }

  async function togglePush(on: boolean) {
    setPushBusy(true);
    setError(null);
    try {
      if (on) setPush(await enablePush());
      else {
        await disablePush();
        setPush("off");
      }
      prefsQuery.mutate(await api.prefs());
    } catch (e) {
      fail(e);
      refreshPush();
    } finally {
      setPushBusy(false);
    }
  }

  async function sendTest() {
    setTestState("sending");
    setError(null);
    try {
      await api.pushTest();
      setTestState("sent");
      window.setTimeout(() => setTestState("idle"), 3000);
    } catch (e) {
      setTestState("idle");
      fail(e);
    }
  }

  async function connectApple() {
    setAppleBusy("connect");
    setError(null);
    try {
      appleQuery.mutate(await api.appleConnect());
    } catch (e) {
      fail(e);
    } finally {
      setAppleBusy(null);
    }
  }

  async function syncApple() {
    setAppleBusy("sync");
    setError(null);
    try {
      await api.appleSync();
      appleQuery.mutate(await api.appleStatus());
    } catch (e) {
      fail(e);
    } finally {
      setAppleBusy(null);
    }
  }

  async function setAppleEnabled(enabled: boolean) {
    setAppleBusy("config");
    setError(null);
    try {
      appleQuery.mutate(await api.appleSetEnabled(enabled));
    } catch (e) {
      fail(e);
    } finally {
      setAppleBusy(null);
    }
  }

  async function pickModel(botId: BotId, modelId: string) {
    if (!prefs) return;
    const next = { ...prefs.models };
    if (modelId === models[0]?.id) delete next[botId];
    else next[botId] = modelId;
    const before = prefs;
    const optimistic = { ...prefs, models: next };
    updatePrefsCache(me.id, optimistic);
    try {
      updatePrefsCache(me.id, await api.updatePrefs({ models: next }));
    } catch (e) {
      updatePrefsCache(me.id, before);
      fail(e);
    }
  }

  const sizes = textSizes();
  const sizeLabel = sizes.find((s) => s.id === live.textSize)?.label ?? "";
  const langLabel = LOCALES.find((l) => l.id === live.locale)?.label ?? "";
  const pushOn = push === "on";
  const pushHint: Record<PushStatus | "loading", string> = {
    loading: "",
    on: tr({ de: "Erinnerungen und Kurzinfos auf diesem Gerät", en: "Reminders and short notes on this device", tr: "Bu cihazda hatırlatmalar ve kısa bilgiler" }),
    off: tr({ de: "Erinnerungen und Kurzinfos auf diesem Gerät", en: "Reminders and short notes on this device", tr: "Bu cihazda hatırlatmalar ve kısa bilgiler" }),
    denied: tr({ de: "Blockiert. Erlaube Yaren in den iPhone-Einstellungen unter Mitteilungen.", en: "Blocked. Allow Yaren under Notifications in your device settings.", tr: "Engellendi. Cihaz ayarlarında Bildirimler altından Yaren’e izin ver." }),
    "needs-install": tr({ de: "Zuerst Yaren auf den Home-Bildschirm legen, dann kannst du Mitteilungen einschalten.", en: "Add Yaren to your Home Screen first, then you can turn notifications on.", tr: "Önce Yaren’i ana ekrana ekle, sonra bildirimleri açabilirsin." }),
    unsupported: tr({ de: "Dieses Gerät oder dieser Browser unterstützt keine Mitteilungen.", en: "This device or browser doesn't support notifications.", tr: "Bu cihaz veya tarayıcı bildirimleri desteklemiyor." }),
  };
  const defaultModel = models[0];
  const isAdmin = live.role === "admin";
  // Modelle is an admin/power-user section: hidden in Einfach-Modus and for members (ios-einstellungen-sprache).
  const canPickModels = isAdmin && !live.simpleMode;
  const memberCount = (people.length ? people : [live]).length;
  const appleDenied = apple?.permissions?.reminders === "denied" || apple?.permissions?.calendars === "denied";
  const appleStatusLine = apple?.connected
    ? apple.lastSyncAt
      ? `Verbunden · zuletzt synchronisiert ${timeHM(apple.lastSyncAt)}`
      : "Verbunden"
    : "Nicht verbunden";
  const appleHint = !apple
    ? ""
    : apple.helper === "missing"
      ? "Der Mac-Helfer fehlt. Baue ihn mit scripts/build-eventkit.sh."
      : appleDenied
        ? "Auf dem Server-Mac: Systemeinstellungen → Datenschutz → Erinnerungen/Kalender → node erlauben."
        : apple.lastError ?? (!apple.connected && apple.permissions?.reminders === "notDetermined" ? "Noch nicht verbunden. Verbinden fragt macOS nach den Rechten." : "");
  const pageSub = tr({ de: "Sprache, Mitteilungen und Familie", en: "Language, notifications and family", tr: "Dil, bildirimler ve aile" });
  const pageSubAdmin = tr({ de: "Familie, Modelle und Mitteilungen · alles an einem Ort", en: "Family, models and notifications · all in one place", tr: "Aile, modeller ve bildirimler · hepsi tek yerde" });

  return (
    <div className="screen pg">
      <div className="scroll pg-scroll">
        <div className="pg-inner pg-wide">
          <PageHead title={tr({ de: "Einstellungen", en: "Settings", tr: "Ayarlar" })} subtitle={isAdmin ? pageSubAdmin : pageSub} />

          {error && (
            <p className="pg-err pg-banner" role="alert">
              {error}
            </p>
          )}

          <div className="pg-sgrid">
            <section className="pg-group pg-profile" aria-label={tr({ de: "Profil", en: "Profile", tr: "Profil" })}>
              <div className="pg-gcard">
                <div className="pg-row pg-pf">
                  <PersonDot p={live} size={52} />
                  <span className="pg-row-l">
                    <span className="pg-pf-n">{live.name}</span>
                    <span className="pg-pf-e">
                      {roleLabel(live)} · {live.simpleMode ? `${tr({ de: "Einfach-Modus", en: "Simple mode", tr: "Basit mod" })} · ` : ""}
                      {langLabel}
                    </span>
                  </span>
                  {live.role === "admin" && <span className="tag tag-lale pg-admintag">Admin</span>}
                </div>
              </div>
            </section>

            <div className="pg-col">
              <Group title={tr({ de: "Allgemein", en: "General", tr: "Genel" })}>
                <Row wrap tile={TILE("t-lale", <GlobeGlyph />)} label={tr({ de: "Sprache", en: "Language", tr: "Dil" })} hint={tr({ de: "Pro Person wählbar", en: "Chosen per person", tr: "Kişiye göre seçilir" })}>
                  <Seg value={live.locale} options={LOCALES} label={tr({ de: "Sprache", en: "Language", tr: "Dil" })} onChange={(locale) => void patchMe({ locale })} />
                </Row>
                <Row
                  tile={TILE("t-reyhan", <BookGlyph />)}
                  label={tr({ de: "Einfach-Modus", en: "Simple mode", tr: "Basit mod" })}
                  hint={tr({ de: "Größere Schrift, nur Nar, Reyhan, Papatya und Lale", en: "Larger text, only Nar, Reyhan, Papatya and Lale", tr: "Daha büyük yazı, yalnızca Nar, Reyhan, Papatya ve Lale" })}
                >
                  <Switch on={live.simpleMode} label={tr({ de: "Einfach-Modus", en: "Simple mode", tr: "Basit mod" })} onChange={(simpleMode) => void patchMe({ simpleMode })} />
                </Row>
                <Row wrap className="pg-row-size" tile={TILE("t-grey", "Aa")} label={tr({ de: "Textgröße", en: "Text size", tr: "Yazı boyutu" })}>
                  <span className="pg-size-val" aria-hidden="true">
                    {sizeLabel}
                    <ChevronDownGlyph width={16} height={16} />
                  </span>
                  <Seg value={live.textSize} options={sizes} label={tr({ de: "Textgröße", en: "Text size", tr: "Yazı boyutu" })} onChange={(textSize) => void patchMe({ textSize })} />
                  <select className="pg-size-sel" aria-label={tr({ de: "Textgröße", en: "Text size", tr: "Yazı boyutu" })} value={live.textSize} onChange={(e) => void patchMe({ textSize: e.target.value as TextSize })}>
                    {sizes.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </Row>
                <Row tile={TILE("t-nar", <BellGlyph />)} label={tr({ de: "Mitteilungen", en: "Notifications", tr: "Bildirimler" })} hint={pushHint[push]}>
                  {push !== "unsupported" && push !== "needs-install" && push !== "loading" && (
                    <Switch on={pushOn} disabled={pushBusy || push === "denied"} label={tr({ de: "Mitteilungen", en: "Notifications", tr: "Bildirimler" })} onChange={(v) => void togglePush(v)} />
                  )}
                </Row>
                {pushOn && (
                  <Row className="pg-row-test" label={tr({ de: "Test senden", en: "Send a test", tr: "Test gönder" })} hint={tr({ de: "Schickt dir sofort eine Mitteilung", en: "Sends you a notification right now", tr: "Sana hemen bir bildirim gönderir" })}>
                    <button type="button" className="btn btn-soft btn-sm" disabled={testState !== "idle"} onClick={() => void sendTest()}>
                      {testState === "sent" ? tr({ de: "Gesendet", en: "Sent", tr: "Gönderildi" }) : tr({ de: "Test senden", en: "Send test", tr: "Test gönder" })}
                    </button>
                  </Row>
                )}
              </Group>

              <Connections me={live} />

              {canPickModels && (
              <Group
                title={tr({ de: "Modelle", en: "Models", tr: "Modeller" })}
                note={tr({ de: "Jeder Helfer kann ein eigenes Modell nutzen. Standard ist immer das erste.", en: "Each helper can use its own model. The first one is the default.", tr: "Her yardımcı kendi modelini kullanabilir. Varsayılan ilk olandır." })}
              >
                {SETTINGS_BOTS.map((b) => {
                  const chosenId = prefs?.models[b.id] ?? defaultModel?.id ?? "";
                  const chosen = models.find((m) => m.id === chosenId);
                  return (
                    <Row key={b.id} tile={<Bot name={b.id} size={24} small className="pg-row-bot" />} label={b.name} hint={chosen?.note}>
                      <span className="pg-pick">
                        <span className="pg-pick-v" aria-hidden="true">
                          {chosen?.label ?? "…"}
                          <ChevronDownGlyph width={16} height={16} />
                        </span>
                        <select
                          className="pg-pick-sel"
                          aria-label={`${tr({ de: "Modell für", en: "Model for", tr: "Model:" })} ${b.name}`}
                          value={chosenId}
                          disabled={!prefs || models.length === 0}
                          onChange={(e) => void pickModel(b.id, e.target.value)}
                        >
                          {models.map((m, i) => (
                            <option key={m.id} value={m.id}>
                              {m.label}
                              {i === 0 ? ` · ${tr({ de: "Standard", en: "Default", tr: "Varsayılan" })}` : ""}
                            </option>
                          ))}
                        </select>
                      </span>
                    </Row>
                  );
                })}
              </Group>
              )}

              {/* Local EventKit sync: needs a Mac signed into iCloud; hidden until the native app decision. */}
              {MAC_SYNC && isAdmin && apple && (
                <Group
                  title={tr({ de: "Erweitert · Dieser Mac", en: "Advanced · This Mac", tr: "Gelişmiş · Bu Mac" })}
                  note="Teile die Liste „Yaren – Mama“ in der Erinnerungen-App mit Mamas iCloud, dann sieht sie alles auf ihrem iPhone."
                >
                  <Row wrap className="pg-row-apple" tile={TILE("t-lale", <CalendarGlyph />)} label={appleStatusLine} hint={appleHint}>
                    {apple.connected ? (
                      <button type="button" className="btn btn-soft btn-sm" disabled={appleBusy !== null} onClick={() => void syncApple()}>
                        {appleBusy === "sync" ? "Synchronisiere …" : "Jetzt synchronisieren"}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-soft btn-sm" disabled={appleBusy !== null} onClick={() => void connectApple()}>
                        {appleBusy === "connect" ? "Verbinde …" : "Verbinden"}
                      </button>
                    )}
                    <Switch on={apple.enabled} disabled={appleBusy !== null} label="Apple-Sync" onChange={(v) => void setAppleEnabled(v)} />
                  </Row>
                  {apple.people.map((person) => (
                    <Row
                      key={person.id}
                      className="pg-row-apple-person"
                      tile={TILE("t-grey", <PeopleGlyph />)}
                      label={person.name}
                      hint={`Liste: ${person.reminderListTitle ?? person.reminderListId ?? "–"} · Kalender: ${person.calendarTitle ?? person.calendarId ?? "–"}`}
                    >
                      {person.source && <span className="pg-row-val">{person.source}</span>}
                    </Row>
                  ))}
                </Group>
              )}
            </div>

            <div className="pg-col">
              <Group
                title={tr({ de: "Familie", en: "Family", tr: "Aile" })}
                note={
                  isAdmin
                    ? tr({
                        de: "Neue Person einladen: im Terminal auf dem Server „npm run invite -- <name>“ ausführen. Der Link gilt 24 Stunden.",
                        en: "Invite someone: run “npm run invite -- <name>” in the terminal on the server. The link is valid for 24 hours.",
                        tr: "Yeni kişi davet etmek için sunucuda terminalde “npm run invite -- <ad>” çalıştır. Bağlantı 24 saat geçerlidir.",
                      })
                    : undefined
                }
              >
                {isAdmin ? (
                  (people.length ? people : [live]).map((p) => (
                    <Row key={p.id} tile={TILE("t-mama", <PeopleGlyph />)} label={p.name + (p.id === live.id ? ` · ${tr({ de: "du", en: "you", tr: "sen" })}` : "")} hint={`${p.simpleMode ? tr({ de: "Einfach-Modus an", en: "Simple mode on", tr: "Basit mod açık" }) : tr({ de: "sieht alle Bots", en: "sees all bots", tr: "tüm botları görür" })} · ${LOCALES.find((l) => l.id === p.locale)?.label ?? ""}`}>
                      <span className="pg-bots-seen" aria-hidden="true">
                        {BOTS.filter((b) => b.status === "live" && (!p.simpleMode || b.id !== "suembuel")).map((b) => (
                          <Bot key={b.id} name={b.id} size={18} small />
                        ))}
                      </span>
                      <span className={`tag ${p.role === "admin" ? "tag-lale" : "pg-tag-member"}`}>{roleLabel(p)}</span>
                    </Row>
                  ))
                ) : (
                  <Row tile={TILE("t-mama", <PeopleGlyph />)} label={tr({ de: "Familie", en: "Family", tr: "Aile" })}>
                    {/* Members only see themselves via /api/people, so no count here: it would always say "1". */}
                    <span className="pg-row-val">{tr({ de: "Gemeinsam mit deiner Familie", en: "Shared with your family", tr: "Ailenle birlikte" })}</span>
                  </Row>
                )}
              </Group>

              <Group title={tr({ de: "Über Yaren", en: "About Yaren", tr: "Yaren hakkında" })}>
                <Row
                  className="pg-row-version"
                  tile={
                    <svg className="pg-appicon" width="40" height="40" viewBox="0 0 180 180" aria-hidden="true">
                      <use href="#app-icon" />
                    </svg>
                  }
                  label="Yaren"
                  hint={`${tr({ de: "Version", en: "Version", tr: "Sürüm" })} 0.3 · ${__YAREN_BUILD__}`}
                />
                {!isAdmin && (
                  <Row
                    tile={TILE("t-grey", <ChatGlyph />)}
                    label={tr({ de: "Feedback an Deniz", en: "Feedback for Deniz", tr: "Deniz’e geri bildirim" })}
                    onClick={() => navigate("/bot/lale")}
                  >
                    <ChevronRightGlyph width={18} height={18} className="pg-row-chev" />
                  </Row>
                )}
              </Group>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

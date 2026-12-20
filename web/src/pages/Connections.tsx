import { useCallback, useEffect, useRef, useState } from "react";
import type { CalendarFeedResponse, ConnectionKind, ConnectionStatus, Person } from "../../../shared/types";
import { api, type ShortcutGuideStep } from "../api";
import { get, useQuery, load } from "../query-cache";
import { calendarFeedKey, connectionsKey } from "../queries";
import { tr } from "../i18n";
import { relTime } from "./time";
import { BellGlyph, CalendarGlyph, ChevronDownGlyph } from "./glyphs";

const KINDS: ConnectionKind[] = ["icloud-calendar", "reminders-shortcut", "calendar-feed"];

function statusOf(items: ConnectionStatus[] | null, kind: ConnectionKind): ConnectionStatus | undefined {
  return items?.find((i) => i.kind === kind);
}

/** Off until the native iPhone app exists; the backend for both stays in place. */
const DIRECT_SYNC = false;

export function Connections({ me }: { me: Person }) {
  const simple = me.simpleMode;
  const connectionsQuery = useQuery(connectionsKey(me.id), () => api.connections());
  const items = connectionsQuery.data ?? null;
  const [actionErr, setActionErr] = useState<string | null>(null);
  const err = actionErr ?? connectionsQuery.error?.message ?? null;
  const [open, setOpen] = useState<Partial<Record<ConnectionKind, boolean>>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [guide, setGuide] = useState<ShortcutGuideStep[] | null>(null);
  const [feedUrl, setFeedUrl] = useState<string | null>(() => get<CalendarFeedResponse>(calendarFeedKey(me.id))?.data.url ?? null);
  const [copied, setCopied] = useState(false);
  const feedRequest = useRef(0);
  const feedAction = useRef(false);

  const fail = (e: unknown) => setActionErr(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));

  const refresh = useCallback(() => {
    setActionErr(null);
    connectionsQuery.refresh();
  }, [connectionsQuery.refresh]);

  // Keep the row open after a successful mutation: the default (open while unconnected)
  // would otherwise slam it shut the moment it reports "connected".
  const merge = (st: ConnectionStatus) => {
    connectionsQuery.mutate((prev) => (prev ? prev.map((i) => (i.kind === st.kind ? st : i)) : [st]));
    setOpen((o) => ({ ...o, [st.kind]: true }));
  };

  // Rows that aren't set up open by default so the form is right there; the feed stays closed
  // (opening it creates the token, so it must be a deliberate tap).
  const isOpen = (k: ConnectionKind, st?: ConnectionStatus) => open[k] ?? (k !== "calendar-feed" && !(st?.connected ?? false));
  const toggle = (k: ConnectionKind, st?: ConnectionStatus) => setOpen((o) => ({ ...o, [k]: !isOpen(k, st) }));

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setActionErr(null);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  }

  const cal = statusOf(items, "icloud-calendar");
  const sc = statusOf(items, "reminders-shortcut");
  const feed = statusOf(items, "calendar-feed");

  const prepareFeed = useCallback(() => {
    if (feedAction.current) return;
    feedAction.current = true;
    const request = ++feedRequest.current;
    const cached = get<CalendarFeedResponse>(calendarFeedKey(me.id));
    if (cached) setFeedUrl(cached.data.url);
    load(calendarFeedKey(me.id), () => api.calendarFeed())
      .then((r) => {
        if (request !== feedRequest.current) return;
        setFeedUrl(r.url);
        refresh();
      })
      .catch(fail)
      .finally(() => {
        feedAction.current = false;
      });
  }, [refresh, me.id]);

  useEffect(() => {
    if (items !== null && feedRequest.current === 0) prepareFeed();
  }, [items, prepareFeed]);

  function connectICloud() {
    void run("connect", async () => {
      merge(await api.connectICloud({ email, appPassword }));
      setAppPassword("");
    });
  }

  function toggleReadCalendar(id: string, on: boolean) {
    if (!cal) return;
    const readCalendarIds = on ? [...cal.readCalendarIds, id] : cal.readCalendarIds.filter((x) => x !== id);
    void run("cal", async () => {
      merge(await api.updateICloudConnection({ readCalendarIds }));
    });
  }

  function pickWriteCalendar(v: string) {
    if (!cal) return;
    void run("cal", async () => {
      merge(await api.updateICloudConnection({ writeCalendarId: v || null }));
    });
  }

  function syncICloud() {
    void run("sync", async () => {
      merge(await api.syncICloud());
    });
  }

  function disconnect(kind: ConnectionKind) {
    void run(`del:${kind}`, async () => {
      if (kind === "calendar-feed") {
        const previousUrl = feedUrl;
        const request = ++feedRequest.current;
        feedAction.current = true;
        let deleted = false;
        try {
          await api.deleteConnection(kind);
          deleted = true;
          setFeedUrl(null);
          setCopied(false);
          const fresh = await load(calendarFeedKey(me.id), () => api.calendarFeed());
          if (request === feedRequest.current) setFeedUrl(fresh.url);
        } catch (e) {
          if (!deleted && request === feedRequest.current) setFeedUrl(previousUrl);
          throw e;
        } finally {
          feedAction.current = false;
        }
      } else {
        await api.deleteConnection(kind);
      }
      if (kind === "reminders-shortcut") {
        setGuide(null);
      }
      refresh();
    });
  }

  function installShortcut() {
    void run("install", async () => {
      const res = await api.installShortcut();
      if (res.mode === "guide") {
        setGuide(res.steps);
      } else {
        setGuide(null);
      }
      setOpen((o) => ({ ...o, "reminders-shortcut": true }));
      refresh();
    });
  }

  async function copyFeed() {
    if (!feedUrl) return;
    try {
      await navigator.clipboard.writeText(feedUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionErr(tr({ de: "Kopieren hat nicht geklappt. Nutze „In Kalender abonnieren“ direkt.", en: "Copying didn't work. Use “Subscribe in Calendar” directly.", tr: "Kopyalama olmadı. “Takvim’e abone ol” düğmesini doğrudan kullan." }));
    }
  }

  const calStatus = !cal
    ? ""
    : cal.connected
      ? `${tr({ de: "Verbunden", en: "Connected", tr: "Bağlı" })} · ${cal.account ?? ""}`
      : tr({ de: "Nicht verbunden", en: "Not connected", tr: "Bağlı değil" });
  const scStatus = !sc
    ? ""
    : sc.connected && sc.lastSeenAt
      ? `${tr({ de: "Verbunden", en: "Connected", tr: "Bağlı" })} · ${tr({ de: "zuletzt abgeglichen", en: "last synced", tr: "son eşitleme" })} ${relTime(sc.lastSeenAt)}`
      : sc.connected
        ? tr({ de: "Installiert · wartet auf den ersten Abgleich", en: "Installed · waiting for the first sync", tr: "Kuruldu · ilk eşitleme bekleniyor" })
        : tr({ de: "Nicht verbunden", en: "Not connected", tr: "Bağlı değil" });
  const feedStatus = feedUrl
    ? tr({ de: "Bereit zum Abonnieren", en: "Ready to subscribe", tr: "Abone olmaya hazır" })
    : busy === "del:calendar-feed"
      ? tr({ de: "Wird neu erstellt …", en: "Creating a fresh link …", tr: "Yeni bağlantı oluşturuluyor …" })
      : tr({ de: "Wird vorbereitet …", en: "Preparing …", tr: "Hazırlanıyor …" });

  return (
    <section className="pg-group pg-conn" aria-label={tr({ de: "Verbindungen", en: "Connections", tr: "Bağlantılar" })}>
      <h2 className="pg-gl">{tr({ de: "Verbindungen", en: "Connections", tr: "Bağlantılar" })}</h2>
      <div className="pg-gcard">
        {items === null && (
          <>
            <div className="pg-row pg-conn-feed-row">
              <span className="pg-tile t-lale" aria-hidden="true">
                <CalendarGlyph />
              </span>
              <span className="pg-row-l">
                <span className="pg-row-lb">{tr({ de: "Kalender-Abo", en: "Calendar subscription", tr: "Takvim aboneliği" })}</span>
                <span className="pg-conn-st">{err ? tr({ de: "Nicht geladen", en: "Not loaded", tr: "Yüklenemedi" }) : tr({ de: "Lädt …", en: "Loading …", tr: "Yükleniyor …" })}</span>
              </span>
            </div>
            {err && (
              <div className="pg-conn-body">
                <p className="pg-err" role="alert">{err}</p>
                <div className="pg-conn-acts">
                  <button type="button" className="btn btn-soft" onClick={refresh}>
                    {tr({ de: "Nochmal versuchen", en: "Try again", tr: "Tekrar dene" })}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {items !== null && (
          <>
        {/* Direct iCloud calendar + Reminders shortcut: hidden until the native iPhone app
            ("it really needs to be simple: tap connect and it works"; a web app can't get Apple's Allow dialog). */}
        {DIRECT_SYNC && (
          <>
        {/* 1 · Apple Kalender (iCloud CalDAV) */}
        <button type="button" className="pg-row pg-conn-head" aria-expanded={isOpen("icloud-calendar", cal)} onClick={() => toggle("icloud-calendar", cal)}>
          <span className="pg-tile t-lale" aria-hidden="true">
            <CalendarGlyph />
          </span>
          <span className="pg-row-l">
            <span className="pg-row-lb">{tr({ de: "Apple Kalender (iCloud)", en: "Apple Calendar (iCloud)", tr: "Apple Takvim (iCloud)" })}</span>
            <span className="pg-conn-st">{calStatus}</span>
          </span>
          <ChevronDownGlyph width={18} height={18} className={`pg-chev${isOpen("icloud-calendar", cal) ? " open" : ""}`} />
        </button>
        {isOpen("icloud-calendar", cal) && (
          <div className="pg-conn-body">
            {cal?.connected ? (
              <>
                <p className="pg-conn-meta">
                  iCloud: {cal.account}
                  {cal.lastSyncAt
                    ? ` · ${tr({ de: "zuletzt abgeglichen", en: "last synced", tr: "son eşitleme" })} ${relTime(cal.lastSyncAt)}`
                    : ""}
                </p>
                {cal.lastError && <p className="pg-err">{cal.lastError}</p>}
                {cal.calendars.length > 0 && (
                  <div className="pg-conn-cals" role="group" aria-label={tr({ de: "Kalender, die Yaren liest", en: "Calendars Yaren reads", tr: "Yaren’in okuduğu takvimler" })}>
                    <span className="pg-conn-lb">{tr({ de: "Liest aus:", en: "Reads:", tr: "Okur:" })}</span>
                    {cal.calendars.map((c) => (
                      <label key={c.id} className="pg-conn-cal">
                        <input type="checkbox" checked={cal.readCalendarIds.includes(c.id)} disabled={busy === "cal"} onChange={(e) => toggleReadCalendar(c.id, e.target.checked)} />
                        <span className="pg-conn-cal-n">{c.name}</span>
                      </label>
                    ))}
                  </div>
                )}
                <label className="pg-conn-pick">
                  <span>{tr({ de: "Neue Termine in:", en: "New events go to:", tr: "Yeni etkinlikler şuraya:" })}</span>
                  <select value={cal.writeCalendarId ?? ""} disabled={busy === "cal"} onChange={(e) => pickWriteCalendar(e.target.value)}>
                    <option value="">{tr({ de: "Keiner (nur lesen)", en: "None (read only)", tr: "Yok (salt okunur)" })}</option>
                    {cal.calendars.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="pg-conn-acts">
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={syncICloud}>
                    {busy === "sync" ? tr({ de: "Synchronisiere …", en: "Syncing …", tr: "Eşitleniyor …" }) : tr({ de: "Jetzt abgleichen", en: "Sync now", tr: "Şimdi eşitle" })}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => disconnect("icloud-calendar")}>
                    {tr({ de: "Trennen", en: "Disconnect", tr: "Bağlantıyı kes" })}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="pg-conn-txt">
                  {simple
                    ? tr({ de: "Dein iCloud-Kalender mit Yaren verbinden. Papatya sieht dann deine Termine.", en: "Connect your iCloud calendar to Yaren. Papatya will see your events.", tr: "iCloud takvimini Yaren’e bağla. Papatya etkinliklerini görür." })
                    : tr({ de: "Verbinde deinen iCloud-Kalender mit Yaren. Papatya liest dann deine Termine und kann neue Termine für dich eintragen.", en: "Connect your iCloud calendar to Yaren. Papatya then reads your events and can add new ones for you.", tr: "iCloud takvimini Yaren’e bağla. Papatya etkinliklerini okur ve senin için yenilerini ekleyebilir." })}
                </p>
                <a className="pg-link" href="https://account.apple.com" target="_blank" rel="noreferrer">
                  {tr({ de: "App-spezifisches Passwort erstellen", en: "Create an app-specific password", tr: "Uygulamaya özel şifre oluştur" })}
                </a>
                <div className="pg-conn-form">
                  <input
                    className="pg-conn-in"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    placeholder={tr({ de: "Apple-ID (E-Mail)", en: "Apple ID (email)", tr: "Apple Kimliği (e-posta)" })}
                    aria-label={tr({ de: "Apple-ID (E-Mail)", en: "Apple ID (email)", tr: "Apple Kimliği (e-posta)" })}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <input
                    className="pg-conn-in"
                    type="password"
                    autoComplete="off"
                    placeholder={tr({ de: "App-spezifisches Passwort", en: "App-specific password", tr: "Uygulamaya özel şifre" })}
                    aria-label={tr({ de: "App-spezifisches Passwort", en: "App-specific password", tr: "Uygulamaya özel şifre" })}
                    value={appPassword}
                    onChange={(e) => setAppPassword(e.target.value)}
                  />
                  <div>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || !email.includes("@") || appPassword.trim().length < 4} onClick={connectICloud}>
                      {busy === "connect" ? tr({ de: "Verbinde …", en: "Connecting …", tr: "Bağlanıyor …" }) : tr({ de: "Verbinden", en: "Connect", tr: "Bağlan" })}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 2 · Apple Erinnerungen via personal Shortcut */}
        <button type="button" className="pg-row pg-conn-head" aria-expanded={isOpen("reminders-shortcut", sc)} onClick={() => toggle("reminders-shortcut", sc)}>
          <span className="pg-tile t-nar" aria-hidden="true">
            <BellGlyph />
          </span>
          <span className="pg-row-l">
            <span className="pg-row-lb">{tr({ de: "Apple Erinnerungen (Kurzbefehl)", en: "Apple Reminders (Shortcut)", tr: "Apple Hatırlatmalar (Kestirme)" })}</span>
            <span className="pg-conn-st">{scStatus}</span>
          </span>
          <ChevronDownGlyph width={18} height={18} className={`pg-chev${isOpen("reminders-shortcut", sc) ? " open" : ""}`} />
        </button>
        {isOpen("reminders-shortcut", sc) && (
          <div className="pg-conn-body">
            <p className="pg-conn-txt">
              {simple
                ? tr({ de: "Ein Kurzbefehl bringt deine Yaren-Erinnerungen auf dein iPhone.", en: "A shortcut brings your Yaren reminders to your iPhone.", tr: "Bir kestirme, Yaren hatırlatmalarını iPhone’una getirir." })
                : tr({ de: "Ein persönlicher Kurzbefehl auf deinem iPhone holt deine Yaren-Erinnerungen in die Apple-Erinnerungen und bringt Erledigtes zurück zu Yaren.", en: "A personal shortcut on your iPhone pulls your Yaren reminders into Apple Reminders and reports completed ones back.", tr: "iPhone’undaki kişisel bir kestirme, Yaren hatırlatmalarını Apple Hatırlatmalar’a taşır ve tamamlananları geri bildirir." })}
            </p>
            <ol className="pg-conn-steps">
              <li>
                <span className="n" aria-hidden="true">1</span>
                <span>
                  {tr({ de: "Kurzbefehl installieren", en: "Install the shortcut", tr: "Kestirmeyi kur" })}
                  <span className="pg-conn-step-d">{tr({ de: "Tippe auf den Button. iOS öffnet die Kurzbefehle-App, tippe dort auf „Fertig“.", en: "Tap the button. iOS opens the Shortcuts app, tap “Done” there.", tr: "Düğmeye dokun. iOS Kestirmeler uygulamasını açar, orada “Bitti”ye dokun." })}</span>
                </span>
              </li>
              <li>
                <span className="n" aria-hidden="true">2</span>
                <span>
                  {tr({ de: "Einmal ausführen", en: "Run it once", tr: "Bir kez çalıştır" })}
                  <span className="pg-conn-step-d">{tr({ de: "Öffne Kurzbefehle und starte den Yaren-Kurzbefehl einmal.", en: "Open Shortcuts and run the Yaren shortcut once.", tr: "Kestirmeler’i aç ve Yaren kestirmesini bir kez başlat." })}</span>
                </span>
              </li>
              <li>
                <span className="n" aria-hidden="true">3</span>
                <span>
                  {simple
                    ? tr({ de: "Optional: jeden Tag automatisch", en: "Optional: every day, automatically", tr: "İsteğe bağlı: her gün otomatik" })
                    : tr({ de: "Optional: täglich automatisch", en: "Optional: run it daily", tr: "İsteğe bağlı: her gün otomatik" })}
                  <span className="pg-conn-step-d">
                    {simple
                      ? tr({ de: "In Kurzbefehle unter Automation stellst du ein, dass er von allein läuft.", en: "In Shortcuts under Automation you can make it run by itself.", tr: "Kestirmeler’de Otomasyon’dan kendi kendine çalışmasını ayarlayabilirsin." })
                      : tr({ de: "In Kurzbefehle → Automation → „+“ → „Täglich“ diesen Kurzbefehl wählen und „Sofort ausführen“ aktivieren.", en: "In Shortcuts → Automation → “+” → “Daily” pick this shortcut and enable “Run Immediately”.", tr: "Kestirmeler → Otomasyon → “+” → “Günlük” ile bu kestirmeyi seç ve “Hemen çalıştır”ı aç." })}
                  </span>
                </span>
              </li>
            </ol>
            {guide && (
              <ol className="pg-conn-steps pg-conn-guide">
                {guide.map((g, i) => (
                  <li key={i}>
                    <span className="n" aria-hidden="true">{i + 1}</span>
                    <span>
                      {g.title}
                      <span className="pg-conn-step-d">{g.detail}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <div className="pg-conn-acts">
              {!sc?.connected && (
                <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={installShortcut}>
                  {busy === "install" ? tr({ de: "Lade …", en: "Loading …", tr: "Yükleniyor …" }) : tr({ de: "Kurzbefehl installieren", en: "Install shortcut", tr: "Kestirmeyi kur" })}
                </button>
              )}
              {sc?.connected && (
                <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => disconnect("reminders-shortcut")}>
                  {tr({ de: "Trennen", en: "Disconnect", tr: "Bağlantıyı kes" })}
                </button>
              )}
            </div>
            {sc?.connected && sc.lastSeenAt && <p className="pg-conn-meta">{tr({ de: "Zuletzt abgeglichen", en: "Last synced", tr: "Son eşitleme" })} {relTime(sc.lastSeenAt)}</p>}
          </div>
        )}

          </>
        )}

        {/* 3 · Kalender-Abo (read-only feed) */}
        <div className="pg-row pg-conn-feed-row">
          <span className="pg-tile t-lale" aria-hidden="true">
            <CalendarGlyph />
          </span>
          <span className="pg-row-l">
            <span className="pg-row-lb">{tr({ de: "Kalender-Abo", en: "Calendar subscription", tr: "Takvim aboneliği" })}</span>
            <span className="pg-conn-st">{feedStatus}</span>
          </span>
        </div>
        <div className="pg-conn-body pg-conn-feed-body">
          <p className="pg-conn-txt">
            {simple
              ? tr({ de: "Deine Yaren-Termine in Kalender, Outlook oder Google Kalender ansehen. Nur lesen.", en: "See your Yaren events in Calendar, Outlook or Google Calendar. Read only.", tr: "Yaren etkinliklerini Takvim, Outlook veya Google Takvim’de gör. Salt okunur." })
              : tr({ de: "Abonniere deine Yaren-Termine und -Erinnerungen in Kalender, Outlook oder Google Kalender. Die Ansicht ist nur lesen.", en: "Subscribe to your Yaren events and reminders in Calendar, Outlook or Google Calendar. Read-only.", tr: "Yaren etkinlik ve hatırlatmalarına Takvim, Outlook veya Google Takvim’den abone ol. Salt okunur." })}
          </p>
          <a
            className={`btn btn-primary pg-conn-subscribe${feedUrl ? "" : " is-disabled"}`}
            href={feedUrl ?? undefined}
            aria-disabled={!feedUrl}
            onClick={(event) => {
              if (!feedUrl) event.preventDefault();
            }}
          >
            {tr({ de: "In Kalender abonnieren", en: "Subscribe in Calendar", tr: "Takvim’e abone ol" })}
          </a>
          <div className="pg-conn-acts">
            <button type="button" className="btn btn-soft" disabled={!feedUrl || busy !== null} onClick={() => void copyFeed()}>
              {copied ? tr({ de: "Kopiert", en: "Copied", tr: "Kopyalandı" }) : tr({ de: "Link kopieren", en: "Copy link", tr: "Bağlantıyı kopyala" })}
            </button>
            {feed?.connected && (
              <button type="button" className="btn btn-ghost pg-conn-reset" disabled={busy !== null} onClick={() => disconnect("calendar-feed")}>
                {tr({ de: "Abo zurücksetzen", en: "Reset subscription", tr: "Aboneliği sıfırla" })}
              </button>
            )}
          </div>
        </div>
          </>
        )}
      </div>
      <p className="pg-gnote">
        {tr({ de: "Kalender und Erinnerungen direkt verbinden kommt mit der iPhone-App.", en: "Connecting Calendar and Reminders directly comes with the iPhone app.", tr: "Takvim ve Anımsatıcılar’ı doğrudan bağlamak iPhone uygulamasıyla gelecek." })}
      </p>
      {err && items !== null && (
        <p className="pg-err pg-banner" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}

import { useState, useSyncExternalStore } from "react";
import { LiveBot } from "../bot-life/LiveBot";
import { tr } from "../i18n";
import { useMe } from "../me-store";
import { enablePush } from "../push";
import { finishFirstStart, firstStartFinished, subscribeFirstStart } from "./first-start-state";
import "./first-start.css";

export { shouldShowFirstStart } from "./first-start-state";

function berlinHour(): number {
  const raw = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }).format(new Date()),
  );
  return raw === 24 ? 0 : raw;
}

// Same greeting words as Home (getGreetingWord there): German greeting regardless of locale.
function getGreetingWord(hour: number): string {
  if (hour >= 5 && hour < 11) return "Günaydın";
  if (hour >= 18) return "İyi akşamlar";
  return "Merhaba";
}

function useFinished(): boolean {
  return useSyncExternalStore(subscribeFirstStart, firstStartFinished);
}

export function FirstStart() {
  const me = useMe();
  const isFinished = useFinished();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (isFinished || !me) return null;

  async function allow() {
    setBusy(true);
    setError(null);
    try {
      // The iOS system dialog appears here; "denied" is fine, the app works without notifications.
      await enablePush();
      finishFirstStart();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr({ de: "Das hat nicht geklappt.", en: "That didn't work.", tr: "Olmadı." }));
      setBusy(false);
    }
  }

  const greeting = `${getGreetingWord(berlinHour())}, ${me.name}`;

  return (
    <div className="fs" role="dialog" aria-modal="true" aria-labelledby="fs-title">
      <div className="fs-welcome">
        <span className="fs-halo">
          <LiveBot name="lale" size={64} face="idle" interactive />
        </span>
        <h1 id="fs-title" className="display fs-h1">
          {greeting}
        </h1>
        <p className="fs-sub">{tr({ de: "Yaren ist bereit für dich.", en: "Yaren is ready for you.", tr: "Yaren senin için hazır." })}</p>
      </div>

      <section className="fs-card">
        <div className="fs-hd">
          <LiveBot name="papatya" size={40} face="idle" interactive />
          <h2 className="fs-t">{tr({ de: "Darf Yaren dir Erinnerungen schicken?", en: "May Yaren send you reminders?", tr: "Yaren sana hatırlatma gönderebilir mi?" })}</h2>
        </div>
        <p className="fs-why">
          {tr({ de: "Papatya erinnert dich an Termine, Nar ans Eintragen.", en: "Papatya reminds you of appointments, Nar of logging your meals.", tr: "Papatya randevuları, Nar yemek kaydını hatırlatır." })}
        </p>
        <button type="button" className="fs-primary" disabled={busy} onClick={allow}>
          {busy ? tr({ de: "Einen Moment …", en: "One moment …", tr: "Bir saniye …" }) : tr({ de: "Mitteilungen erlauben", en: "Allow notifications", tr: "Bildirimlere izin ver" })}
        </button>
        <button type="button" className="fs-ghost" disabled={busy} onClick={finishFirstStart}>
          {tr({ de: "Später", en: "Later", tr: "Sonra" })}
        </button>
        {error && (
          <p className="fs-err" role="alert">
            {error}
          </p>
        )}
      </section>

      <p className="fs-hint">
        {tr({ de: "Danach fragt dein iPhone noch einmal: tippe dort auf ", en: "Your iPhone will ask once more: tap ", tr: "Ardından iPhone bir kez daha soracak: " })}
        <b>{tr({ de: "„Erlauben“", en: "“Allow”", tr: "“İzin Ver”" })}</b>
        {tr({ de: ".", en: " there.", tr: "’e dokun." })}
        <span className="fs-dim">{tr({ de: "Du kannst das jederzeit in den Einstellungen ändern.", en: "You can change this any time in Settings.", tr: "Bunu istediğin zaman Ayarlar’dan değiştirebilirsin." })}</span>
      </p>
    </div>
  );
}

import { useState } from "react";
import type { Person } from "../../shared/types";
import { api, DEMO } from "./api";
import { LiveBot } from "./bot-life/LiveBot";
import "./login.css";

export function Login({ onLogin }: { onLogin: (p: Person) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(value = code) {
    if (!/^\d{6}$/.test(value) || busy) return;
    setBusy(true);
    setError(null);
    try {
      onLogin(await api.login(value));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Anmeldung fehlgeschlagen");
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen login">
      <div className="login-inner">
        <div className="login-bots" aria-hidden="true">
          <LiveBot name="lale" size={64} face="idle" interactive />
          <LiveBot name="nar" size={64} face="idle" interactive />
        </div>
        <h1 className="display">Willkommen bei Yaren</h1>
        <p className="login-sub">Gib deinen 6-stelligen Code ein.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            className="code-input"
            value={code}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "").slice(0, 6);
              setCode(v);
              if (v.length === 6) void submit(v);
            }}
            inputMode="numeric"
            enterKeyHint="done"
            pattern="[0-9]*"
            autoComplete="one-time-code"
            autoFocus
            aria-label="6-stelliger Code"
            placeholder="••••••"
            disabled={busy}
          />
          {error && <p className="login-error" role="alert">{error}</p>}
          <button className="btn btn-primary btn-block" type="submit" disabled={code.length !== 6 || busy}>
            {busy ? (
              <>
                <svg viewBox="0 0 64 64" width={18} height={18} aria-hidden="true">
                  <use href="#tea-2" />
                </svg>
                Anmelden…
              </>
            ) : (
              "Anmelden"
            )}
          </button>
        </form>
        <p className="login-note">
          {DEMO
            ? "Demo: 6 beliebige Ziffern eingeben (z. B. 123456)."
            : "Der Code steht in deiner Einladung von Deniz."}
        </p>
      </div>
    </div>
  );
}

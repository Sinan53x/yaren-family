import { useMe } from "./me-store";
import "./demo.css";

const DEMO_PEOPLE = [
  { id: "mama", label: "Mama" },
  { id: "deniz", label: "Deniz" },
] as const;

const REPO_URL = "https://github.com/Sinan53x/yaren-family";

function switchDemoPerson(id: string): void {
  try {
    localStorage.removeItem("yme1");
  } catch {
    /* private mode */
  }
  const url = new URL(window.location.href);
  url.searchParams.set("as", id);
  url.searchParams.delete("guest");
  window.location.assign(url.toString());
}

export function DemoBanner() {
  const me = useMe();
  const activeId = me?.id ?? new URLSearchParams(window.location.search).get("as") ?? "mama";

  return (
    <div className="demo-banner" role="region" aria-label="Demo mode">
      <span className="demo-banner-text">
        <span className="demo-banner-dot" aria-hidden="true" />
        <span>Demo · fake data, nothing is saved</span>
      </span>
      <span className="demo-banner-actions">
        <span className="demo-banner-switch" role="group" aria-label="Switch demo person">
          {DEMO_PEOPLE.map((p) => (
            <button
              key={p.id}
              type="button"
              className={activeId === p.id ? "on" : undefined}
              aria-pressed={activeId === p.id}
              onClick={() => {
                if (activeId !== p.id) switchDemoPerson(p.id);
              }}
            >
              {p.label}
            </button>
          ))}
        </span>
        <a
          className="demo-banner-link"
          href={REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub ↗
        </a>
      </span>
    </div>
  );
}

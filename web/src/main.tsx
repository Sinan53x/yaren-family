import { registerSW } from "virtual:pwa-register";
import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import sprite from "./brand/sprite.svg.html?raw";
import "./fonts.css";
import "./styles/yaren.css";
import "./app.css";
import App from "./App";
import { DEMO, setUnauthorizedHandler } from "./api";
import { stripBase } from "./base-path";
import { getMe, signOut } from "./me-store";
import { warmStartupCache } from "./queries";

// The SVG sprite goes once at the start of <body>.
document.body.insertAdjacentHTML("afterbegin", sprite);

// Start the launch GETs before React's first render when a persisted session exists.
// The handler must exist before those early requests can answer 401.
setUnauthorizedHandler(signOut);
const persistedMe = getMe();
if (persistedMe) warmStartupCache(persistedMe);

// Dark mode follows the system; yaren.css keys off [data-theme] on <html>.
const mq = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => {
  document.documentElement.dataset.theme = mq.matches ? "dark" : "light";
};
applyTheme();
mq.addEventListener("change", applyTheme);

// iOS keyboard. index.html asks for interactive-widget=resizes-content (Safari 26.6+): iOS then shrinks
// the layout viewport itself and nothing pans, so .app (height: var(--vvh, 100dvh)) simply follows.
// Older iOS only shrinks the *visual* viewport and pans it; there we size .app to it and follow the pan.
// No pre-sizing or height caps: fighting iOS's own animation is what made the screen bounce.
const vv = window.visualViewport;
if (vv) {
  const root = document.documentElement;
  let raf = 0;
  const apply = () => {
    raf = 0;
    // When iOS resizes the layout itself (interactive-widget=resizes-content, Safari 26.6+), innerHeight
    // already equals the visual height: let pure CSS (100dvh) follow in the same frame instead of
    // chasing it from JS a frame late, which is what made the keyboard "jump a little".
    if (Math.abs(window.innerHeight - vv.height) < 2 && vv.offsetTop < 1) {
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vvtop");
    } else {
      root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
      root.style.setProperty("--vvtop", `${Math.max(0, Math.round(vv.offsetTop))}px`);
    }
    const kb = window.innerHeight - vv.height > 120 || document.documentElement.clientHeight < screen.height * 0.75;
    root.classList.toggle("kb-open", kb);
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(apply);
  };
  apply();
  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  // iOS 26 can leave a stale pan offset after the keyboard closes.
  document.addEventListener("focusout", () => {
    window.setTimeout(() => {
      if (vv.offsetTop > 0) window.scrollTo(0, 0);
      schedule();
    }, 80);
  });
}

// Updates: an installed iPhone app stays alive for days and would keep running an old build.
// Check for a new service worker on launch, whenever the app comes back to the foreground, and every
// 30 min; with registerType "autoUpdate" the page reloads itself once the new version has taken over.
if (!DEMO) {
  registerSW({
    immediate: true,
    onRegisteredSW(_url, reg) {
      if (!reg) return;
      const check = () => void reg.update().catch(() => {});
      window.setInterval(check, 30 * 60 * 1000);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check();
      });
    },
  });
}

const initialAppPath = stripBase(location.pathname);
const DevBotLifeDemo = initialAppPath === "/bots" || (import.meta.env.DEV && initialAppPath === "/dev/bots")
  ? lazy(() => import("./bot-life/BotLifeDemo").then((module) => ({ default: module.BotLifeDemo }))) : null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>{DevBotLifeDemo ? <Suspense fallback={null}><DevBotLifeDemo /></Suspense> : <App />}</StrictMode>,
);

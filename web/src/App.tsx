import { Component, type ComponentType, type ReactNode, lazy, Suspense, useEffect, useState } from "react";
import { botById } from "../../shared/bots";
import { api, DEMO, isIdentityMismatchError, MOCK, setUnauthorizedHandler } from "./api";
import { Bot } from "./Bot";
import { Chat } from "./Chat";
import { DemoBanner } from "./DemoBanner";
import { Home } from "./Home";
import { shouldShowFirstStart } from "./install/first-start-state";
import { shouldShowInstallGuide } from "./install/should-show";
import { Login } from "./Login";
import { Nar } from "./Nar";
import { useMe, setMe, setMeIfCurrent, getMe, signOut } from "./me-store";
import { useRoute, navigate, botPath, parseSplitPair } from "./router";
import { meKey, updateMeCaches, warmIdleCache } from "./queries";
import { load } from "./query-cache";
import { isStaleSessionError, sessionGeneration } from "./session";
import { Sidebar } from "./Sidebar";
import "./layout.css";

const CHUNK_RELOAD_KEY = `yaren:chunk-reload:${__YAREN_BUILD__}`;

function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === "ChunkLoadError" ||
    error.message.includes("Failed to fetch dynamically imported module") ||
    error.message.includes("Importing a module script failed") ||
    error.message.includes("error loading dynamically imported module")
  );
}

function reloadForChunkOnce(): boolean {
  try {
    if (sessionStorage.getItem(CHUNK_RELOAD_KEY) === "1") return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, "1");
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

interface LazyScreenBoundaryProps {
  children: (retry: number) => ReactNode;
}

interface LazyScreenBoundaryState {
  retry: number;
  error: Error | null;
}

class LazyScreenErrorBoundary extends Component<LazyScreenBoundaryProps, LazyScreenBoundaryState> {
  state: LazyScreenBoundaryState = { retry: 0, error: null };

  static getDerivedStateFromError(error: Error): Partial<LazyScreenBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error): void {
    if (!isChunkLoadError(error)) return;
    if (this.state.retry === 0) {
      this.setState({ retry: 1, error: null });
      return;
    }
    reloadForChunkOnce();
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error && !isChunkLoadError(error)) throw error;
    if (error) {
      return (
        <div className="screen-error" role="alert">
          <p>Dieser Bildschirm konnte nicht geladen werden.</p>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Neu laden
          </button>
        </div>
      );
    }
    return this.props.children(this.state.retry);
  }
}

/** A screen whose code loads on demand. React.lazy suspends on first render even when its chunk is
 *  already preloaded, and React then holds the fallback for its 300 ms Suspense throttle; so once the
 *  chunk is in, render the component directly. The choice is fixed per mount so a screen never remounts. */
function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const preload = () => {
    if (loaded) return Promise.resolve();
    pending ??= load()
      .then((c) => void (loaded = c))
      .catch((error) => {
        pending = null;
        throw error;
      });
    return pending;
  };
  const createSuspending = () =>
    lazy(async () => {
      await preload();
      return { default: loaded! };
    });
  function ScreenAttempt(props: P) {
    const [C] = useState<ComponentType<P>>(() => loaded ?? createSuspending());
    return <C {...props} />;
  }
  function Screen(props: P) {
    return (
      <LazyScreenErrorBoundary>
        {(retry) => <ScreenAttempt key={retry} {...props} />}
      </LazyScreenErrorBoundary>
    );
  }
  return Object.assign(Screen, { preload });
}

const InstallGuide = lazyScreen(async () => (await import("./install/install-guide")).InstallGuide);
const FirstStart = lazyScreen(async () => (await import("./install/FirstStart")).FirstStart);
const Split = lazyScreen(async () => (await import("./Split")).Split);
const Inbox = lazyScreen(async () => (await import("./pages/Inbox")).Inbox);
const Library = lazyScreen(async () => (await import("./pages/Library")).Library);
const Activity = lazyScreen(async () => (await import("./pages/Activity")).Activity);
const Settings = lazyScreen(async () => (await import("./pages/Settings")).Settings);
const WeekMenu = lazyScreen(async () => (await import("./pages/WeekMenu")).WeekMenu);

let lazyScreensPreloaded = false;

function preloadLazyScreens(): void {
  if (lazyScreensPreloaded) return;
  lazyScreensPreloaded = true;
  for (const s of [Settings, Inbox, Library, Activity, WeekMenu, Split, FirstStart, InstallGuide]) {
    void s.preload().catch(() => {});
  }
}

function installSkipped(): boolean {
  try {
    return localStorage.getItem("skipInstall") === "1";
  } catch {
    return false;
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export default function App() {
  const me = useMe();
  const [skipInstall, setSkipInstall] = useState(installSkipped);
  const route = useRoute();
  const desktop = useMediaQuery("(min-width: 900px)");

  useEffect(() => {
    setUnauthorizedHandler(signOut);
    const persisted = getMe();
    const generation = sessionGeneration();
    const request = persisted ? load(meKey(persisted.id), () => api.me()) : api.me();
    request
      .then((person) => {
        if (setMeIfCurrent(person, generation)) updateMeCaches(person);
      })
      .catch((error) => {
        if (isIdentityMismatchError(error) || isStaleSessionError(error)) return;
        // 401 already ran signOut through the unauthorized handler. A network failure keeps
        // the persisted person on screen; with no persisted person the login screen is correct.
        if (getMe() === undefined) setMeIfCurrent(null, generation);
      });
  }, []);

  useEffect(() => {
    if (!me) return;
    const w = window as typeof window & {
      requestIdleCallback?: (callback: () => void) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (w.requestIdleCallback) {
      const handle = w.requestIdleCallback(preloadLazyScreens);
      return () => w.cancelIdleCallback?.(handle);
    }
    const handle = window.setTimeout(preloadLazyScreens, 0);
    return () => window.clearTimeout(handle);
  }, [me]);

  const split = route.path === "/split" ? parseSplitPair(route.query) : null;

  useEffect(() => {
    if (!me) return;
    const timer = window.setTimeout(() => warmIdleCache(me), 1500);
    return () => window.clearTimeout(timer);
  }, [me]);

  useEffect(() => {
    if (!desktop || !me || route.path !== "/") return;
    const qs = route.query.toString();
    navigate(`/nar${qs ? `?${qs}` : ""}`, true);
  }, [desktop, me, route.path, route.query]);

  // /split needs two distinct live bots; on phones it collapses to the left bot.
  useEffect(() => {
    if (!me || route.path !== "/split") return;
    if (!split) {
      navigate("/", true);
      return;
    }
    if (!desktop) {
      const bot = botById(split[0]);
      if (bot) navigate(botPath(bot), true);
    }
  }, [me, route.path, split, desktop]);

  const wrapDemo = (node: ReactNode) =>
    DEMO ? (
      <div className="demo-shell">
        <DemoBanner />
        {node}
      </div>
    ) : (
      node
    );

  if (me === undefined) {
    return wrapDemo(
      <div className="app">
        <div className="screen splash">
          <Bot name="nar" size={72} />
        </div>
      </div>,
    );
  }

  // Dev-only: ?mock=1&install=1 forces the guide for screenshots.
  const forceInstall = MOCK && new URLSearchParams(location.search).has("install");
  if (!skipInstall && (forceInstall || (!DEMO && shouldShowInstallGuide()))) {
    return wrapDemo(
      <div className="app">
        <Suspense fallback={null}>
          <InstallGuide
            onSkip={() => {
              try {
                localStorage.setItem("skipInstall", "1");
              } catch {
                /* private mode: skip just won't persist */
              }
              setSkipInstall(true);
            }}
          />
        </Suspense>
      </div>,
    );
  }

  // First launch of the installed PWA: ask about notifications once (install/FirstStart).
  if (me && shouldShowFirstStart()) {
    return wrapDemo(
      <div className="app">
        <Suspense fallback={null}>
          <FirstStart />
        </Suspense>
      </div>,
    );
  }

  const chatBot = route.params.botId ? botById(route.params.botId) : undefined;
  const content =
    me === null ? (
      <Login onLogin={setMe} />
    ) : route.path === "/split" && split ? (
      <Split me={me} left={split[0]} right={split[1]} />
    ) : route.path === "/inbox" ? (
      <Inbox me={me} />
    ) : route.path === "/library" ? (
      <Library me={me} />
    ) : route.path === "/activity" ? (
      <Activity me={me} />
    ) : route.path === "/settings" ? (
      <Settings me={me} />
    ) : route.path === "/menu" ? (
      <WeekMenu me={me} />
    ) : route.path === "/nar" || (desktop && route.path === "/") ? (
      <Nar
        key={route.query.get("person") ?? me.id}
        me={me}
        personId={route.query.get("person") ?? undefined}
      />
    ) : chatBot?.kind === "chat" && chatBot.status === "live" ? (
      <Chat key={chatBot.id} me={me} botId={chatBot.id} />
    ) : (
      <Home
        me={me}
        onInstall={
          !DEMO && shouldShowInstallGuide()
            ? () => {
                try {
                  localStorage.removeItem("skipInstall");
                } catch {
                  /* ignore */
                }
                setSkipInstall(false);
              }
            : undefined
        }
      />
    );

  const sizeClass =
    me?.textSize === "gross" ? " text-gross" : me?.textSize === "sehr-gross" ? " text-sehr-gross" : "";

  return wrapDemo(
    <div className={`app${me?.simpleMode ? " einfach" : ""}${sizeClass}`}>
      {me !== null && desktop && (
        <Sidebar
          me={me}
          route={route}
          onLogout={() => {
            api.logout().catch(() => {}).finally(signOut);
          }}
        />
      )}
      {me !== null && desktop ? (
        <main className="app-main">
          <Suspense fallback={null}>{content}</Suspense>
        </main>
      ) : (
        <Suspense fallback={null}>{content}</Suspense>
      )}
    </div>,
  );
}

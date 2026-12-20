# web/src/install — PWA install guide & first start

Everything here is iOS-Safari-first; other surfaces get
their own prompts later.

## Exports

- `shouldShowInstallGuide(): boolean` — true only on iOS Safari when the app is
  not already installed (`navigator.standalone !== true` and no
  `display-mode: standalone`). Returns false during SSR / non-browser envs.
- `<InstallGuide onSkip />` — full-screen guide for
  "iOS — PWA · Installieren (Safari)" (iOS 26/27 flow: ⋯ →
  Teilen → „Zum Home-Bildschirm“ → „Hinzufügen“, app-icon hero, cast of
  helpers, alt note for older iPhones, dashed arrow into a Safari mock,
  "Im Browser weiter" skip link). Body copy is ≥19px. Requires the brand
  sprite (`sprite.svg.html`) injected once in the app shell so `#app-icon`
  and the `y-*`/`s-*` glyphs resolve.
- `shouldShowFirstStart(): boolean` / `<FirstStart />` — v0.3 "Erster Start & Mitteilungen"
  screen. Shown once, only in the installed PWA
  (standalone), only while the notification permission is still undecided and the
  Push API exists. "Mitteilungen erlauben" runs `enablePush()` from `../push`
  (the iOS system dialog follows); "Später" just continues. Either choice sets
  `localStorage.yaren.firstStartDone`. App.tsx mounts it in the first-start block
  (`if (me && shouldShowFirstStart()) return <FirstStart/>`); the component finishes
  by dispatching `popstate`, which makes App re-render and drop the screen.
  Dev: `?mock=1&firststart=1` forces it.

## Wiring

```tsx
import { shouldShowInstallGuide, InstallGuide } from "./install";

// e.g. in the root component, after auth is known:
const [skipInstall, setSkipInstall] = useState(
  () => localStorage.getItem("skipInstall") === "1",
);

if (!skipInstall && shouldShowInstallGuide()) {
  return <InstallGuide onSkip={() => { localStorage.setItem("skipInstall", "1"); setSkipInstall(true); }} />;
}
```

Notes:

- `localStorage.skipInstall` persists the "Im Browser weiter" choice.
- iOS keeps Safari and the Home-Screen app in separate cookie jars, so Mama
  may see the guide again inside the installed app only if `navigator.standalone`
  is somehow false — it won't be; installed PWAs report standalone and the
  guide stays hidden.

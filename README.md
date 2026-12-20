# Yaren

An easier Grokbot alternative for your family: a small team of AI helpers that anyone at home can use from their phone's home screen. Self-hosted, private, and simple enough for your parents.

<p align="center">
  <img src="docs/demo/demo.gif" alt="Yaren app walkthrough" width="760" />
</p>

**[Try the live demo](https://sinan53x.github.io/yaren-family/)**. It runs completely in your browser with sample data, no sign-up or server required.

---

## Why Yaren (vs Grokbot)

Grokbot is xAI's platform for setting up several specialised bots, each with its own role. Yaren takes the same idea, a team of helpers that each do one thing well, and makes it simple enough for the whole family: your mum opens an icon on her phone, types "2 Eier mit Brot um 11:00", and it's logged.

| | Yaren |
| --- | --- |
| **Who it's for** | Your household, including relatives who don't want to learn an app |
| **Signing in** | An invite link or a 6-digit code. No passwords, no accounts to manage |
| **Using it** | Purpose-built screens (food diary, meal plan, shopping list, reminders), not just a chat box |
| **Accessibility** | Simple mode and three text sizes, set per person |
| **Your data** | One SQLite file on your own machine |
| **Models** | Any OpenAI-compatible endpoint you choose |
| **Cost** | Free and MIT-licensed; you pay only for the LLM calls you make |

Yaren is an independent open-source project and is **not affiliated with xAI**.

## Meet the helpers

All five helpers are live in the app:

- **Nar** – *Food diary.* A dedicated capture screen rather than a plain chat. Log meals by typing naturally, snapping a photo, scanning a barcode (via Open Food Facts with local caching), or dictating by voice. Shows a live feedforward strip of what it understood – foods, quantities, estimated calories, day, and meal slot – before you save.
- **Lale** – *Household & everyday questions.* Answers day-to-day questions about cleaning, letters and forms, cooking, small repairs, or tech. Can add items to the household shopping list and render inline SVG diagrams, charts, or small interactive calculators directly in chat.
- **Reyhan** – *Living meal planner & shopping list.* Plans a flexible weekly menu with pinned days and a pool of ideas, tracks what was actually cooked or improvised, remembers family favorites and dietary rules, imports recipes from web links, videos, or screenshots, and includes a cook sheet with serving scaling and step timers. Reconciles shopping lists without touching checked or manually added items, and can read recent Nar entries for context.
- **Papatya** – *Reminders & calendar.* Creates one-off or daily/weekly reminders and calendar events from natural language, fires Web Push notifications when due, and connects to Apple Calendar and Apple Reminders.
- **Sümbül** – *Web research.* Searches the web, reads pages, and cites every claim with numbered links `[1]` in a structured source card. Works out of the box with DuckDuckGo / Brave HTML / Wikipedia fallbacks, or with your own Tavily or Brave Search API key.

## Features

- **Installable PWA with Web Push** – Includes a web app manifest, auto-updating service worker, guided iOS "Add to Home Screen" walkthrough, and VAPID-based Web Push notifications for due reminders and inbox items.
- **Passwordless family login** – Generate a 24-hour invite link and 6-digit code from the CLI (`npm run invite`). No emails, passwords, or OAuth flows for relatives to remember.
- **Simple Mode & large text** – Per-person Simple Mode ("Einfach-Modus") trims the interface to essentials, paired with three text sizes (`Standard`, `Groß`, `Sehr groß`). Admins can adjust these settings for family members.
- **German-first UI, with English and Turkish** – Built German-first (`de`) with English (`en`) and Turkish (`tr`) language switches in Settings; missing UI strings fall back to German, and bots reply in each person's chosen language.
- **Feedforward before saving** – Nar parses time phrases locally as you type and enriches items with the LLM, letting you inspect and adjust the foods, day, or time chip before anything is stored.
- **Living animated bot mascots** – Spring-animated SVG mascots blink, glance toward the pointer, squish when tapped, and change expression as a helper thinks, searches, reads, or finishes a run (respecting `prefers-reduced-motion`).
- **Apple Calendar & Reminders integration** – Connect iCloud Calendar via CalDAV (with credentials encrypted at rest using AES-256-GCM), subscribe to a private `.ics` feed, or bridge Apple Reminders through an iOS Shortcut. An optional local macOS EventKit Swift helper also lives in `native/eventkit`.
- **Transparent tool runs & rich cards** – Chat replies stream over Server-Sent Events (SSE) with live step pills, structured cards (menus, shopping lists, reminders, sources, inline visuals), a shared household library, a decision inbox, and an activity log.
- **Private local storage** – Everything lives in a single SQLite database (`data/yaren.db`) on your own machine.

## Screenshots

| Home | Nar (Food diary) |
| :---: | :---: |
| ![Home screen](docs/demo/home.png) | ![Nar food diary](docs/demo/nar.png) |

| Reyhan (Meal plan) | Chat & helpers |
| :---: | :---: |
| ![Reyhan meal plan](docs/demo/reyhan.png) | ![Helper chat](docs/demo/chat.png) |

On a computer, helpers open side by side:

![Nar and Reyhan side by side on desktop](docs/demo/desktop.png)

The helpers are alive: they blink, glance at your pointer, get dizzy if you tap them too often, and change expression while they work.

<p align="center"><img src="docs/demo/bots.png" alt="The five living helper mascots" width="360" /></p>

A full-quality recording is in [docs/demo/demo.mp4](docs/demo/demo.mp4).

## Quick start

Requires Node.js 22+ (uses built-in `process.loadEnvFile` and `AbortSignal.any`).

```bash
git clone https://github.com/Sinan53x/yaren-family.git
cd yaren-family
npm install
cp .env.example .env
```

Edit `.env` and fill in at least `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL_FAST`, and `LLM_MODEL_CHAT`. (The app still boots without an LLM configured: Nar falls back to rule-based parsing and chat helpers report that the LLM is unreachable.)

Start the development servers (Hono API on `:4310`, Vite frontend on `:5173`):

```bash
npm run dev
```

Generate a 24-hour invite link and 6-digit login code for one of the default household profiles (`mama` or `deniz`):

```bash
npm run invite -- mama
```

Open the printed join link or visit `http://localhost:5173` and enter the 6-digit code.

Run the test suite:

```bash
npm test
```

### Production

Build the frontend and start the Node server (`NODE_ENV=production` serves the precompressed static bundle from `dist/web`):

```bash
npm run build
npm start
```

Put Yaren behind HTTPS – for example with a reverse proxy (Caddy, nginx) or [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) – and set `PUBLIC_URL` in `.env` to your public `https://` origin. HTTPS is required on phones for installing the PWA, camera/barcode scanning, and Web Push notifications.

## Configuration

All settings are read from `.env` (see [.env.example](.env.example)):

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `4310` | HTTP port for the Hono server |
| `HOST` | No | `127.0.0.1` | Bind address for the HTTP server |
| `NODE_ENV` | Prod | – | Set to `production` to serve built assets from `dist/web` |
| `PUBLIC_URL` | Prod | `http://localhost:4310` | Public HTTPS origin used in invite links, iOS Shortcut guides, and calendar feeds |
| `LLM_BASE_URL` | For AI | – | Base URL of an OpenAI-compatible API (e.g. `https://api.example.com/v1`) |
| `LLM_API_KEY` | For AI | – | Bearer token for your LLM endpoint |
| `LLM_MODEL_FAST` | For AI | – | Model ID for meal item parsing and tool-calling turns |
| `LLM_MODEL_CHAT` | For AI | – | Default model ID for streaming chat replies |
| `LLM_MODEL_VISION` | No | `LLM_MODEL_CHAT` | Vision-capable model ID for food photos and recipe screenshots |
| `TAVILY_API_KEY` | No | – | Optional Tavily API key for Sümbül web search (checked first) |
| `BRAVE_API_KEY` | No | – | Optional Brave Search API key for Sümbül web search (fallback before key-free scraping) |
| `CONNECTIONS_KEY` | For iCloud | – | Base64-encoded 32-byte key (`openssl rand -base64 32`) for AES-256-GCM encryption of iCloud CalDAV app passwords |
| `VAPID_PUBLIC_KEY` | For Push | – | Web Push VAPID public key |
| `VAPID_PRIVATE_KEY` | For Push | – | Web Push VAPID private key |
| `VAPID_SUBJECT` | No | `mailto:yaren@localhost` | VAPID contact URI (e.g. `mailto:admin@example.com`) |
| `YAREN_DIRECT_SYNC` | No | – | Set to `1` to enable background sync pushes for iCloud CalDAV and the macOS EventKit helper |
| `YAREN_RECIPE_YTDLP` | No | enabled | Set to `0` to disable `yt-dlp` metadata extraction when importing video recipe links |
| `YAREN_SHORTCUT_UNSIGNED` | No | – | Set to `1` to output unsigned `.shortcut` plist XML when running off macOS |

If a configured model ID starts with `claude-`, `server/llm.ts` automatically sends requests in the Anthropic Messages format (`POST {LLM_BASE_URL}/messages`).

## Architecture

- **`shared/`** – Shared TypeScript contract (`types.ts`), the single bot registry (`bots.ts`), and the deterministic German/English meal & time parser (`nar-parse.ts`) shared between client feedforward and server validation.
- **`server/`** – Hono HTTP API on `@hono/node-server`, SQLite via `better-sqlite3` (WAL mode, stored in `data/yaren.db`), thin `fetch`-based LLM client with SSE streaming, bot tool runners (`server/bots/`), feature modules (`server/features/`), Web Push scheduler, CalDAV client (`tsdav`), and search chain.
- **`web/`** – React 19 + TypeScript + Vite SPA with `vite-plugin-pwa`, custom SVG sprite and spring-animated mascot engine (`web/src/bot-life/`), barcode scanner (`@zxing/browser`), and a built-in browser mock mode that powers the static demo.
- **`native/eventkit/`** – Optional Swift helper for direct macOS EventKit calendar/reminders sync.

## Status & roadmap

Yaren is an early self-hosted prototype (`0.1.0`) built for real household use. A few current limitations to be aware of:

- **Default household profiles** – `server/db.ts` currently seeds two accounts (`deniz` as admin and `mama` as a Simple Mode member), and `scripts/invite.ts` invites those two names. Adding or renaming family members requires editing `server/db.ts` and `scripts/invite.ts`.
- **Timezone** – Wall-clock parsing and scheduling currently default to `Europe/Berlin` (`TIME_ZONE` in `shared/types.ts`).
- **Translations** – Core navigation, settings, and bot replies support German, English, and Turkish, while some helper prompts and edge-case labels are still German-only.

Planned next steps:

- Configurable family members and timezone via environment or Settings UI
- Complete English and Turkish UI translations
- Easier self-hosting setup (container image and one-command VAPID/key bootstrap)

## Credits & license

Yaren is released under the [MIT License](LICENSE).

Bundled fonts are licensed under the SIL Open Font License 1.1 (see [web/public/fonts/LICENSE.txt](web/public/fonts/LICENSE.txt)):

- **Allo** – Copyright 2026 Josh Puckett
- **Geist Mono** – Copyright 2024 The Geist Project Authors

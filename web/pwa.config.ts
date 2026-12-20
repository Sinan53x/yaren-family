import { VitePWA } from "vite-plugin-pwa";
import type { PluginOption } from "vite";

// vite-plugin-pwa: app-shell precache + auto-update service worker.
// /api/* and /join/* always go to the network (invite/login + diary data),
// and are excluded from the navigation fallback so the SPA never answers them.
export function pwa(): PluginOption {
  return VitePWA({
    registerType: "autoUpdate",
    // Registered from main.tsx so we can check for updates whenever the app comes to the foreground.
    injectRegister: false,
    manifest: {
      name: "Yaren",
      short_name: "Yaren",
      lang: "de",
      display: "standalone",
      start_url: "/",
      scope: "/",
      theme_color: "#F7F7F5",
      background_color: "#F7F7F5",
      icons: [
        { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    },
    workbox: {
      globPatterns: ["**/*.{js,css,html,woff2}"],
      globIgnores: ["**/assets/esm-*.js", "**/assets/allo-rest-*.woff2"],
      // Push + notificationclick handlers live in public/push-sw.js (served from the site root).
      importScripts: ["push-sw.js"],
      navigateFallbackDenylist: [/^\/api/, /^\/join/, /^\/assets\//, /^\/fonts\//, /\.[^/]+$/],
      runtimeCaching: [
        {
          urlPattern: /\/assets\/.*\.js$/,
          handler: "CacheFirst",
          options: {
            cacheableResponse: { statuses: [200] },
            plugins: [
              {
                cacheWillUpdate: async ({ response }) => {
                  const type = response.headers.get("content-type") ?? "";
                  return response.status === 200 &&
                    /^(?:text|application)\/(?:javascript|ecmascript|x-javascript)(?:\s*;|$)/i.test(type)
                    ? response
                    : null;
                },
              },
            ],
          },
        },
        { urlPattern: /^\/api\//, handler: "NetworkOnly" },
        { urlPattern: /^\/join\//, handler: "NetworkOnly" },
      ],
    },
    devOptions: { enabled: false },
  });
}

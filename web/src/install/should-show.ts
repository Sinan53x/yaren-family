// True only on iOS Safari while the app is NOT running as an installed PWA.
// navigator.standalone is the iOS-specific flag; display-mode covers the
// standard media query (and other platforms that report standalone).
export function shouldShowInstallGuide(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;

  const ios = navigator as Navigator & { standalone?: boolean };
  if (ios.standalone === true) return false;
  if (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) {
    return false;
  }

  const ua = navigator.userAgent;
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    // iPadOS 13+ reports a desktop Mac user agent; detect via touch points.
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isSafari = /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Android/.test(ua);

  return isIos && isSafari;
}

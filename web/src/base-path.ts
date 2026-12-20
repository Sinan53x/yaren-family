const BASE_PATH = (() => {
  const raw = import.meta.env.BASE_URL || "/";
  if (raw === "/" || raw === "./") return "";
  return `/${raw.replace(/^\/+|\/+$/g, "")}`;
})();

export function cleanPath(path: string): string {
  return path.replace(/\/+$/, "") || "/";
}

/** Strip Vite's configured BASE_URL prefix from a location pathname. */
export function stripBase(pathname: string): string {
  if (BASE_PATH) {
    if (pathname === BASE_PATH || pathname === `${BASE_PATH}/`) return "/";
    if (pathname.startsWith(`${BASE_PATH}/`)) return cleanPath(pathname.slice(BASE_PATH.length));
  }
  return cleanPath(pathname);
}

/** Prepend Vite's configured BASE_URL prefix to an app-relative route path. */
export function withBase(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (!BASE_PATH) return normalized;
  return normalized === "/" ? `${BASE_PATH}/` : `${BASE_PATH}${normalized}`;
}

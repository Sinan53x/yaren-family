import { useEffect, useState } from "react";

const visitedPages = new Set<string>();

/** True during a page's first visit this session, long enough for its .pg-enter cascade to play.
 *  Coming back from the sidebar shows the content at once instead of replaying the entrance. */
export function useFirstVisit(page: string): boolean {
  const [first, setFirst] = useState(() => !visitedPages.has(page));
  useEffect(() => {
    visitedPages.add(page);
    if (!first) return;
    const t = setTimeout(() => setFirst(false), 800);
    return () => clearTimeout(t);
  }, [page, first]);
  return first;
}

/** Same breakpoint the shell uses for the sidebar (layout.css, App.tsx). */
export function useDesktop(): boolean {
  const q = "(min-width: 900px)";
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return on;
}

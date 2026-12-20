import { useEffect, useState } from "react";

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

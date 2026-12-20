import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;

function I({ children, ...p }: P) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const IconChevronLeft = (p: P) => <I {...p}><path d="M15 5l-7 7 7 7" /></I>;
export const IconChevronRight = (p: P) => <I {...p}><path d="M9 5l7 7-7 7" /></I>;
export const IconPlus = (p: P) => <I {...p}><path d="M12 5v14M5 12h14" /></I>;
export const IconMic = (p: P) => (
  <I {...p}><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" /><path d="M12 18v3.5" /></I>
);
export const IconSend = (p: P) => <I {...p}><path d="M12 19V6M6.5 11.5L12 6l5.5 5.5" /></I>;
export const IconCheck = (p: P) => <I {...p}><path d="M4.5 12.5l5 5L19.5 7" /></I>;
export const IconPin = (p: P) => <I {...p}><path d="M9 4h6l-1 7 3 3H7l3-3z" /><path d="M12 14v6" /></I>;
export const IconPencil = (p: P) => (
  <I {...p}><path d="M4 20l1-4L16.6 4.4a2.1 2.1 0 0 1 3 3L8 19l-4 1z" /></I>
);
export const IconTrash = (p: P) => (
  <I {...p}><path d="M5 7h14" /><path d="M9.5 7V5h5v2" /><path d="M7 7l.9 12.1a1 1 0 0 0 1 .9h6.2a1 1 0 0 0 1-.9L17 7" /><path d="M10 11v5.5M14 11v5.5" /></I>
);
export const IconUndo = (p: P) => (
  <I {...p}><path d="M8.5 5.5L3.5 10.5l5 5" /><path d="M3.5 10.5h9a6 6 0 0 1 0 12h-3" /></I>
);
export const IconDots = (p: P) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...p}>
    <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
  </svg>
);
export const IconX = (p: P) => <I {...p}><path d="M6 6l12 12M18 6L6 18" /></I>;
export const IconUtensils = (p: P) => (
  <I {...p}><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2" /><path d="M7 2v20" /><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7" /></I>
);
export const IconArrowDown = (p: P) => <I {...p}><path d="M12 5v13M6.5 12.5L12 18l5.5-5.5" /></I>;

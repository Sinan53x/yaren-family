import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;

function G({ children, ...p }: P) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...p}
    >
      {children}
    </svg>
  );
}

/** Small icon set used by cards, inspector and chat chrome. */
export const GlyphPin = (p: P) => (
  <G {...p}>
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
  </G>
);
export const GlyphSplit = (p: P) => (
  <G {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M12 3v18" />
  </G>
);
export const GlyphPanelRight = (p: P) => (
  <G {...p}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M15 3v18" />
  </G>
);
export const GlyphCpu = (p: P) => (
  <G {...p}>
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <rect x="9" y="9" width="6" height="6" />
    <path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2" />
  </G>
);
export const GlyphChevronDown = (p: P) => (
  <G {...p}>
    <path d="M6 9l6 6 6-6" />
  </G>
);
export const GlyphChevronRight = (p: P) => (
  <G {...p}>
    <path d="M9 5l7 7-7 7" />
  </G>
);
export const GlyphBulb = (p: P) => (
  <G {...p}>
    <path d="M15 14c.2-1 .7-1.7 1.5-2.5C17.3 10.7 18 9.4 18 8a6 6 0 1 0-12 0c0 1.4.7 2.7 1.5 3.5.8.8 1.3 1.5 1.5 2.5" />
    <path d="M9 18h6M10 22h4" />
  </G>
);
export const GlyphTerminal = (p: P) => (
  <G {...p}>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M7 9l3 3-3 3M12.5 15H17" />
  </G>
);
export const GlyphSearch = (p: P) => (
  <G {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="m21 21-4.3-4.3" />
  </G>
);
export const GlyphBook = (p: P) => (
  <G {...p}>
    <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9a3 3 0 0 1 3 3v13a2.5 2.5 0 0 0-2.5-2.5H4z" />
    <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H15a3 3 0 0 0-3 3v13a2.5 2.5 0 0 1 2.5-2.5H20z" />
  </G>
);
export const GlyphCard = (p: P) => (
  <G {...p}>
    <path d="M4 17.5l9.5-9.5a2.1 2.1 0 0 1 3 3L7 20.5l-4 1z" />
  </G>
);
export const GlyphWrench = (p: P) => (
  <G {...p}>
    <path d="M11 3l2.5 2.5L9 9.5 6.5 7z" />
    <path d="M8 8l-4.5 4.5a1.6 1.6 0 0 0 0 2.3l.2.2a1.6 1.6 0 0 0 2.3 0L10.5 11" />
  </G>
);
export const GlyphClock = (p: P) => (
  <G {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </G>
);
export const GlyphWarn = (p: P) => (
  <G {...p}>
    <path d="M12 9v4M12 17h.01M10.3 3.9L2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
  </G>
);
export const GlyphUndo = (p: P) => (
  <G {...p}>
    <path d="M9 14L4 9l5-5" />
    <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
  </G>
);
export const GlyphCheck = (p: P) => (
  <G {...p}>
    <path d="M4.5 12.5l5 5L19.5 7" />
  </G>
);
export const GlyphLink = (p: P) => (
  <G {...p}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </G>
);
export const GlyphX = (p: P) => (
  <G {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </G>
);

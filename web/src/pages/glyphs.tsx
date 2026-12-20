import type { SVGProps } from "react";

/** Small outline glyphs for the W2 pages (Lucide-style 24px grid, same stroke as styles/yaren.css `.icon`). */
type P = SVGProps<SVGSVGElement>;

function G({ children, className, ...p }: P) {
  return (
    <svg className={className ? `icon ${className}` : "icon"} viewBox="0 0 24 24" aria-hidden="true" {...p}>
      {children}
    </svg>
  );
}

export const GlobeGlyph = (p: P) => (
  <G {...p}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.3 2.5 14.7 0 17-2.5-2.3-2.5-14.7 0-17z" /></G>
);
export const BookGlyph = (p: P) => (
  <G {...p}><path d="M5 20V6.5A2.5 2.5 0 0 1 7.5 4H19v13.5a2.5 2.5 0 0 1-2.5 2.5z" /><path d="M5 17.5A2.5 2.5 0 0 1 7.5 15H19" /></G>
);
export const BellGlyph = (p: P) => (
  <G {...p}><path d="M6 9a6 6 0 0 1 12 0c0 4.6 1.8 5.9 1.8 5.9H4.2S6 13.6 6 9z" /><path d="M10.2 18.5a2 2 0 0 0 3.6 0" /></G>
);
export const PeopleGlyph = (p: P) => (
  <G {...p}><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19.5c.6-3.2 2.9-4.8 5.5-4.8s4.9 1.6 5.5 4.8" /><circle cx="16.5" cy="9.5" r="2.6" /><path d="M15.5 14.9c2.4.2 4.3 1.6 4.9 4.2" /></G>
);
export const CheckGlyph = (p: P) => <G {...p}><path d="M4.5 12.5l5 5L19.5 7" /></G>;
export const ChevronRightGlyph = (p: P) => <G {...p}><path d="M9 5l7 7-7 7" /></G>;
export const ChevronLeftGlyph = (p: P) => <G {...p}><path d="M15 5l-7 7 7 7" /></G>;
export const ChevronDownGlyph = (p: P) => <G {...p}><path d="M6 9l6 6 6-6" /></G>;
export const ClockGlyph = (p: P) => <G {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></G>;
export const PlusGlyph = (p: P) => <G {...p}><path d="M12 5v14M5 12h14" /></G>;
export const XGlyph = (p: P) => <G {...p}><path d="M6 6l12 12M18 6L6 18" /></G>;
export const SearchGlyph = (p: P) => <G {...p}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></G>;
export const TerminalGlyph = (p: P) => <G {...p}><path d="m4 17 6-6-6-6" /><path d="M12 19h8" /></G>;
export const BulbGlyph = (p: P) => (
  <G {...p}><path d="M9 18h6M10 21h4" /><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z" /></G>
);
export const PageGlyph = (p: P) => (
  <G {...p}><path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></G>
);
export const CardGlyph = (p: P) => <G {...p}><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 10h17" /></G>;
export const InboxGlyph = (p: P) => (
  <G {...p}><path d="M22 12h-6l-2 3h-4l-2-3H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /></G>
);
export const CalendarGlyph = (p: P) => (
  <G {...p}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></G>
);
export const PulseGlyph = (p: P) => <G {...p}><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></G>;
export const ListGlyph = (p: P) => <G {...p}><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01" /></G>;
export const ChatGlyph = (p: P) => <G {...p}><path d="M4 5.5h16v11H10l-4.5 4v-4H4z" /></G>;

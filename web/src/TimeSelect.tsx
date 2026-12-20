/** "HH:MM" field. The native time input: iOS shows its wheel, desktop browsers their own editor.
 *  (A two-<select> version replaced it once; on iOS that opened a long menu list. The wheel UX is preferred.) */
export function TimeSelect({
  value,
  onChange,
  className = "",
}: {
  value: string;
  onChange: (hhmm: string) => void;
  className?: string;
}) {
  return (
    <input
      type="time"
      className={`time-native ${className}`}
      value={value}
      onChange={(e) => {
        if (e.target.value) onChange(e.target.value);
      }}
      aria-label="Uhrzeit"
    />
  );
}

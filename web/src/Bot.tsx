export type BotName = "lale" | "nar" | "reyhan" | "papatya" | "suembuel";

/** Yaren helper avatar from the injected SVG sprite (brand/sprite.svg.html). */
export function Bot({
  name,
  size = 32,
  small = false,
  className = "",
}: {
  name: BotName;
  size?: number;
  /** s-* glyphs are for free-standing use at ≤32px; y-* for large display. */
  small?: boolean;
  className?: string;
}) {
  const id = `${small ? "s" : "y"}-${name}`;
  // Hero sizes (>=44px, y-* glyphs) get the ebru texture filter from the sprite.
  const textured = size >= 44 && !small;
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={`bot ${className}`}
      aria-hidden="true"
    >
      {textured ? (
        <g filter="url(#tx)">
          <use href={`#${id}`} />
        </g>
      ) : (
        <use href={`#${id}`} />
      )}
    </svg>
  );
}

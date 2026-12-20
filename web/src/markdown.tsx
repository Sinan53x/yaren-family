import { Fragment, type ReactNode } from "react";

/** Tiny markdown for bot replies: paragraphs, "- " / "1. " lists, **bold**, line breaks.
 *  No dangerouslySetInnerHTML: everything is built as React nodes. */

type Block = { type: "p" | "ul"; lines: string[] };

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flushP = () => {
    if (para.length) blocks.push({ type: "p", lines: para });
    para = [];
  };
  const flushL = () => {
    if (list.length) blocks.push({ type: "ul", lines: list });
    list = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) {
      flushP();
      flushL();
      continue;
    }
    const item = line.match(/^[-*•]\s+(.*)$/) ?? line.match(/^\d+[.)]\s+(.*)$/);
    if (item) {
      flushP();
      list.push(item[1]!);
    } else {
      flushL();
      para.push(line);
    }
  }
  flushP();
  flushL();
  return blocks;
}

/** "[1]" citations from Sümbül become small numbered markers that match the source list. */
function withCites(text: string, key: string): ReactNode {
  const parts = text.split(/(\[\d{1,2}\])/);
  if (parts.length === 1) return text;
  return parts.map((p, i) => {
    const m = p.match(/^\[(\d{1,2})\]$/);
    return m ? (
      <sup className="cite" key={`${key}-c${i}`}>
        {m[1]}
      </sup>
    ) : (
      <Fragment key={`${key}-c${i}`}>{p}</Fragment>
    );
  });
}

/** **bold** pairs and [n] citations; an unclosed trailing "**" (mid-stream) stays literal. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let i = 0;
  for (;;) {
    const open = rest.indexOf("**");
    if (open === -1) {
      if (rest) out.push(<Fragment key={`${key}-${i++}`}>{withCites(rest, `${key}-${i}`)}</Fragment>);
      break;
    }
    if (open > 0) out.push(<Fragment key={`${key}-${i++}`}>{withCites(rest.slice(0, open), `${key}-${i}`)}</Fragment>);
    const close = rest.indexOf("**", open + 2);
    if (close === -1) {
      out.push(<Fragment key={`${key}-${i++}`}>{rest.slice(open)}</Fragment>);
      break;
    }
    out.push(
      <strong key={`${key}-${i++}`}>{rest.slice(open + 2, close)}</strong>,
    );
    rest = rest.slice(close + 2);
  }
  return out;
}

export function Markdown({ text }: { text: string }) {
  return (
    <>
      {parseBlocks(text).map((b, bi) =>
        b.type === "ul" ? (
          <ul key={bi}>
            {b.lines.map((l, li) => (
              <li key={li}>{inline(l, `${bi}-${li}`)}</li>
            ))}
          </ul>
        ) : (
          <p key={bi}>
            {b.lines.map((l, li) => (
              <Fragment key={li}>
                {li > 0 && <br />}
                {inline(l, `${bi}-${li}`)}
              </Fragment>
            ))}
          </p>
        ),
      )}
    </>
  );
}

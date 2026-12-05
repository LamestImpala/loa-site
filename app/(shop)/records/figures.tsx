import type { ReactNode } from "react";

// IM Fell has old-style figures only: 1 is drawn as a small-cap I and 0 as
// a lowercase o, so an album called "30" read as "3o" in a title. Wrapping
// each run of digits lets shop.css set just those in the figures face
// (.fig), the one prices use. For names set in the heading font only; the
// body font's figures are plain enough.
export function withFigures(text: string): ReactNode {
  const parts = text.split(/(\d+)/);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    i % 2 ? (
      <span key={i} className="fig">
        {part}
      </span>
    ) : (
      part
    )
  );
}

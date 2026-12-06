import { withFigures } from "./figures";

// A card writes an item's name as artist over title, on two lines, rather
// than joining them with a mark. (Running text, titles and alt text use
// itemName from lib/items.ts.) The space between the two spans keeps them
// apart when the text is read or copied as one line.
export function StackedName({
  artist,
  title,
  figures = false,
}: {
  artist: string;
  title: string;
  // Set the title's digits in the figures face (for the heading font).
  figures?: boolean;
}) {
  return (
    <>
      <span className="name-stack-artist">{artist}</span>{" "}
      <span className="name-stack-title">{figures ? withFigures(title) : title}</span>
    </>
  );
}

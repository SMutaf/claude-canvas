/**
 * How a box's label is broken into lines, and how big the box has to be to hold
 * them.
 *
 * The canonical schema gives boxes no size, so the adapter picks one. Leaving
 * that to tldraw meant a fixed box and tldraw breaking the label wherever it ran
 * out of room — mid-word, and often with a single letter stranded on its own
 * line ("MUSIC_TRACK" / "S"). A name the reader has to reassemble is worse than
 * a wider box, so the lines are decided here and the box is sized to fit them.
 *
 * Deliberately arithmetic rather than measured: the same label must produce the
 * same lines everywhere, including in tests with no font engine, and a box that
 * changes shape depending on where it was drawn would be worse than one that is
 * a few pixels wider than it needs to be.
 */

/** tldraw's own metrics for a geo label at the default size. */
const FONT_SIZE = 22;
const SIDE_PADDING = 16;

/**
 * How wide a character is, as a fraction of the font size.
 *
 * One average would not do: a first attempt with a single figure fitted
 * lowercase service names and still cut `MUSIC_SPOTIFY_CONNECTIONS` in half,
 * because capitals and underscores are far wider than the average letter in the
 * draw font. Three buckets are enough to keep every label on the line it was
 * given, and erring wide only costs a little air inside the box.
 */
const WIDE = 0.7;
const NARROW = 0.32;
const AVERAGE = 0.5;

/** Letters that take almost no room, capital I among them. */
const NARROW_CHARS = /[iljtfrI.,:;'`!|()[\]\-\s]/;
/** Capitals, digits and the wide punctuation that table names are made of. */
const WIDE_CHARS = /[A-ZÀ-ÿ0-9_—@#%&mw]/;

const LINE_HEIGHT = 30;

/** A box never gets smaller than this, so a diagram of short labels stays even. */
export const MIN_WIDTH = 200;
export const MIN_HEIGHT = 100;

/**
 * Where lines are broken. Not a hard limit: a single word longer than this makes
 * the box wider rather than being cut in half.
 */
const WRAP_WIDTH = 460;

/** A line this short reads as a typo rather than as a line. */
const ORPHAN_LENGTH = 2;

export interface LabelLayout {
  /** The label with the line breaks in it, ready for the canvas. */
  text: string;
  width: number;
  height: number;
}

export function layOutLabel(label: string): LabelLayout {
  const text = label.trim();
  const budget = WRAP_WIDTH - 2 * SIDE_PADDING;

  // The common case, and the one worth keeping exact: whatever the user or Claude
  // wrote goes to the canvas untouched, odd spacing and all.
  if (measure(text) <= budget && !text.includes("\n")) return { text, ...size([text]) };

  const lines = wrap(text, budget);
  return { text: lines.join("\n"), ...size(lines) };
}

/** Roughly how wide this text will render at the box label's size, in pixels. */
function measure(text: string): number {
  return textWidth(text, FONT_SIZE);
}

/**
 * The same estimate at any size, for callers that draw text elsewhere — an
 * arrow's label is set in a smaller face than a box's.
 */
export function textWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const character of text) {
    const fraction = NARROW_CHARS.test(character)
      ? NARROW
      : WIDE_CHARS.test(character)
        ? WIDE
        : AVERAGE;
    width += fraction * fontSize;
  }
  return width;
}

/**
 * Puts a wrapped label back the way it came.
 *
 * Every break this module inserts either replaces a space or follows an
 * underscore, so undoing it is exact — which matters because the label goes back
 * to Claude as part of the schema, and a box that came back as "MUSIC_\nTRACKS"
 * would be a different box.
 */
export function unwrapLabel(text: string): string {
  return text
    .replace(/_\n/g, "_")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/**
 * Greedy line breaking on word boundaries, and on underscores inside a word —
 * `MUSIC_SPOTIFY_OAUTH_STATES` is four readable pieces, not one unbreakable
 * lump. A piece that does not fit on its own line is never cut: the box widens.
 */
function wrap(text: string, budget: number): string[] {
  const lines: string[] = [];
  let current = "";

  for (const { piece, space } of pieces(text)) {
    if (current === "") {
      current = piece;
      continue;
    }
    const joined = `${current}${space ? " " : ""}${piece}`;
    if (measure(joined) <= budget) {
      current = joined;
    } else {
      lines.push(current);
      current = piece;
    }
  }
  if (current !== "") lines.push(current);

  // A lone letter or two at the end is a break that costs more than it saves.
  const last = lines[lines.length - 1];
  if (lines.length > 1 && last !== undefined && last.length <= ORPHAN_LENGTH) {
    const previous = lines[lines.length - 2] as string;
    lines.splice(lines.length - 2, 2, previous.endsWith("_") ? previous + last : `${previous} ${last}`);
  }

  return lines;
}

/** The label as breakable pieces, each knowing whether a space precedes it. */
function pieces(text: string): { piece: string; space: boolean }[] {
  const out: { piece: string; space: boolean }[] = [];

  for (const word of text.split(/\s+/).filter((part) => part !== "")) {
    // Split after each underscore, so the separator stays with the line it ends.
    const parts = word.split(/(?<=_)/);
    parts.forEach((part, index) => {
      if (part !== "") out.push({ piece: part, space: index === 0 });
    });
  }

  return out;
}

function size(lines: string[]): { width: number; height: number } {
  const longest = lines.reduce((most, line) => Math.max(most, measure(line)), 0);
  return {
    width: Math.max(MIN_WIDTH, Math.ceil((longest + 2 * SIDE_PADDING) / 10) * 10),
    height: Math.max(MIN_HEIGHT, lines.length * LINE_HEIGHT + 2 * SIDE_PADDING),
  };
}

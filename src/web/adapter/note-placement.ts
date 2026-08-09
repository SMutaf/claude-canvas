import { centreOf, overlapArea, type Rect } from "./geometry.js";
import { textWidth } from "../../shared/label.js";

/**
 * Keeps a note from sitting on top of a box.
 *
 * Notes carry a position in the schema, and whoever wrote the diagram — Claude,
 * usually — has to guess how tall the note will turn out. Guess short and the
 * note lands on a box: on the first real diagram the discovery-service box spent
 * the whole time hidden behind a yellow note about Eureka.
 *
 * A note in the way is pushed out of it, along whichever axis needs the smaller
 * push, so it stays as near as possible to where it was put. Boxes never move —
 * the note is the annotation, the diagram is the thing being annotated.
 */

/** tldraw's sticky note: a fixed width, growing downwards as the text needs. */
const NOTE_WIDTH = 200;
const NOTE_MIN_HEIGHT = 200;
const NOTE_FONT_SIZE = 16;
const NOTE_LINE_HEIGHT = 24;
const NOTE_PADDING = 20;

/**
 * Daylight kept around a note.
 *
 * Counted as part of the note while placing it, not only added to a push: a note
 * whose bottom edge lands exactly on a box's top edge overlaps by nothing at all
 * arithmetically, and still reads as covering it — that is precisely how the
 * Eureka note ended up sitting on the discovery-service box.
 */
const GAP = 12;

/** Enough to settle a note among a handful of neighbours; a stop, not a target. */
const ATTEMPTS = 12;

export interface PositionedNote {
  id: string;
  text: string;
  x: number;
  y: number;
}

/**
 * Where each note should actually be drawn. Notes that were already clear are
 * returned at the position they came with, unchanged.
 */
export function notePositions(
  boxes: Rect[],
  notes: PositionedNote[],
): Map<string, { x: number; y: number }> {
  const placed: Rect[] = [];
  const positions = new Map<string, { x: number; y: number }>();

  for (const note of notes) {
    const size = noteSize(note.text);
    // Placed with its margin included, so "just touching" counts as in the way.
    const rect: Rect = {
      x: note.x - GAP,
      y: note.y - GAP,
      width: size.width + 2 * GAP,
      height: size.height + 2 * GAP,
    };

    const obstacles = [...boxes, ...placed];
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const stuckOn = worstOverlap(rect, obstacles);
      if (!stuckOn) break;

      const escape = bestEscape(rect, stuckOn, obstacles);
      if (!escape) break; // Hemmed in: least bad is where it stays.
      rect.x = escape.x;
      rect.y = escape.y;
    }

    placed.push(rect);
    positions.set(note.id, { x: Math.round(rect.x + GAP), y: Math.round(rect.y + GAP) });
  }

  return positions;
}

/** How big the sticky note will be once tldraw has laid the text out in it. */
function noteSize(text: string): { width: number; height: number } {
  const usable = NOTE_WIDTH - 2 * NOTE_PADDING;
  const lines = Math.max(1, Math.ceil(textWidth(text, NOTE_FONT_SIZE) / usable));

  return {
    width: NOTE_WIDTH,
    height: Math.max(NOTE_MIN_HEIGHT, lines * NOTE_LINE_HEIGHT + 2 * NOTE_PADDING),
  };
}

/** The thing this note covers most, which is the one worth moving away from. */
function worstOverlap(rect: Rect, others: Rect[]): Rect | undefined {
  let worst: Rect | undefined;
  let worstArea = 0;

  for (const other of others) {
    const area = overlapArea(rect, other);
    if (area > worstArea) {
      worst = other;
      worstArea = area;
    }
  }

  return worst;
}

/**
 * The best of the four ways out of one obstacle — up, down, left, right — judged
 * by what the note would still be covering afterwards, not just by which push is
 * shortest.
 *
 * Taking the shortest push alone is not enough: a note wedged between two boxes
 * gets shoved into the one behind it, then back into the first, for ever. Judging
 * by the result means a way out that is blocked is not chosen at all, and a note
 * with nowhere better to go simply stays put.
 */
function bestEscape(rect: Rect, obstacle: Rect, obstacles: Rect[]): Rect | undefined {
  const from = centreOf(rect);
  const to = centreOf(obstacle);
  // The margin is already part of the rectangle, so the push is just far enough
  // to clear it.
  const outX = (rect.width + obstacle.width) / 2 - Math.abs(from.x - to.x);
  const outY = (rect.height + obstacle.height) / 2 - Math.abs(from.y - to.y);

  const candidates: Rect[] = [
    { ...rect, x: rect.x - outX },
    { ...rect, x: rect.x + outX },
    { ...rect, y: rect.y - outY },
    { ...rect, y: rect.y + outY },
  ];

  let best: Rect | undefined;
  let bestCost = totalOverlap(rect, obstacles);
  let bestMove = Infinity;

  for (const candidate of candidates) {
    const cost = totalOverlap(candidate, obstacles);
    const move = Math.abs(candidate.x - rect.x) + Math.abs(candidate.y - rect.y);

    // Clear first, and of the clear ones the one that moves the note least: the
    // author put it there for a reason.
    if (cost < bestCost || (cost === bestCost && best !== undefined && move < bestMove)) {
      best = candidate;
      bestCost = cost;
      bestMove = move;
    }
  }

  return best;
}

function totalOverlap(rect: Rect, obstacles: Rect[]): number {
  let total = 0;
  for (const obstacle of obstacles) total += overlapArea(rect, obstacle);
  return total;
}

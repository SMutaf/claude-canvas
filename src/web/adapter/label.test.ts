import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { layOutLabel, MIN_HEIGHT, MIN_WIDTH, unwrapLabel } from "./label.js";

/**
 * Every line has to end somewhere a reader would accept: at an underscore, or at
 * a space in the original label. Anywhere else means a word was cut in half.
 */
function assertNoBrokenWords(label: string) {
  const { text } = layOutLabel(label);
  const lines = text.split("\n");

  for (const line of lines.slice(0, -1)) {
    assert.ok(
      line.endsWith("_") || label.includes(`${line} `),
      `"${line}" ends mid-word — a line may only end at a space or an underscore`,
    );
  }
  for (const line of lines) {
    assert.ok(line.length > 2, `"${line}" is too short to be a line of its own`);
  }
}

describe("laying out a box label", () => {
  it("leaves a short label exactly as it was written", () => {
    const layout = layOutLabel("Auth Service");

    assert.equal(layout.text, "Auth Service");
    assert.equal(layout.width, MIN_WIDTH);
    assert.equal(layout.height, MIN_HEIGHT);
  });

  it("breaks a long table name at its underscores, never inside a word", () => {
    const layout = layOutLabel("MUSIC_SPOTIFY_OAUTH_STATES_WITH_A_VERY_LONG_TAIL");

    assertNoBrokenWords("MUSIC_SPOTIFY_OAUTH_STATES_WITH_A_VERY_LONG_TAIL");
    assert.ok(layout.text.includes("\n"), "it has to break somewhere");
    assert.ok(
      layout.text.split("\n").every((line) => !line.startsWith("_")),
      "the underscore stays with the piece it ends",
    );
  });

  it("breaks a sentence at its spaces", () => {
    const layout = layOutLabel("ORDER_ID — int, NOT NULL, FK → ORDERS, and then some more text");

    assertNoBrokenWords("ORDER_ID — int, NOT NULL, FK → ORDERS, and then some more text");
    assert.ok(layout.text.split("\n").length > 1, "it wrapped");
    // Two lines still fit the minimum box; a long one has to grow.
    assert.ok(layOutLabel(`${"a long sentence ".repeat(6)}end`).height > MIN_HEIGHT);
  });

  it("never leaves a letter or two stranded on the last line", () => {
    // The tail here would land on a line of its own under plain greedy wrapping.
    const label = `${"word ".repeat(7)}a`;

    assertNoBrokenWords(label);
    const lines = layOutLabel(label).text.split("\n");
    assert.ok((lines[lines.length - 1] ?? "").endsWith("word a"));
  });

  it("widens the box rather than cutting a word that cannot fit", () => {
    const single = "Supercalifragilisticexpialidociousandthensomemorelettersstillgoing";
    const layout = layOutLabel(single);

    assert.equal(layout.text, single, "not a single break inside the word");
    assert.ok(layout.width > 600, `expected a wide box, got ${layout.width}`);
  });

  it("grows the box with the label instead of keeping one size for everything", () => {
    const small = layOutLabel("db");
    const big = layOutLabel("MUSIC_SPOTIFY_CONNECTIONS");

    assert.equal(small.width, MIN_WIDTH);
    assert.ok(big.width > small.width);
  });
});

describe("reading a wrapped label back", () => {
  const labels = [
    "Auth Service",
    "MUSIC_SPOTIFY_OAUTH_STATES",
    "OrderItemEntity → ORDER_ITEMS",
    "ORDER_ID — int, NOT NULL, FK → ORDERS",
    "application.yml — routes",
    "Supercalifragilisticexpialidociousandthensomemorelettersstillgoing",
    `${"word ".repeat(9)}tail`,
  ];

  it("gives back exactly what was laid out, so the schema is unchanged", () => {
    for (const label of labels) {
      assert.equal(unwrapLabel(layOutLabel(label).text), label.trim(), label);
    }
  });

  it("leaves a label nobody wrapped alone", () => {
    assert.equal(unwrapLabel("Auth Service"), "Auth Service");
  });
});

# Benchmark harness

Measures two things before deciding anything about v2:

1. **Accuracy** — does claude-canvas turn a database schema into a structurally
   correct diagram?
2. **Token cost** — does a one-word edit cost the same as a sweeping one?

This is an eval tool. It is not part of the product, it never ships (`files` in
`package.json` publishes `dist` and `dist-web` only), and it changes nothing about
how the bridge behaves.

## Running it

```sh
export ANTHROPIC_API_KEY=sk-ant-...    # or: ant auth login
npm run bench
```

```
--model <id>    Model to measure (default claude-opus-5, or $BENCH_MODEL)
--runs <n>      Repeat each case n times (default 1)
--effort <l>    low | medium | high | xhigh | max
--only <part>   all | accuracy | tokens | overhead
```

Results land in `bench/results/`: a timestamped JSON per run plus `latest.md`.

Without credentials it exits 2 with instructions. The scoring logic is covered by
tests that need no API access at all:

```sh
node --import tsx --test bench/src/compare.test.ts
```

## How it measures

**Against the Anthropic API directly, not through Claude Code.** A Claude Code
session carries its own system prompt, its own tools and its own history, none of
which belong in a number that is supposed to be about this bridge. Real-world cost
is what this reports *plus* that harness's overhead.

**Using the tool definitions the bridge actually serves.** `bench/src/bridge-harness.ts`
starts a real bridge on a random port, attaches a stand-in canvas over a real
websocket, and reads the tools through a real MCP client. So the measured
tool-schema overhead is the product's overhead, and the `get_canvas` payload in
the input is byte-for-byte what Claude Code would receive — not a hand-written
approximation that could drift from it.

**`render_canvas` is forced** (`tool_choice`). What is being measured is the
diagram the model writes and what writing it costs, not whether it decides to
draw. Left open, some runs would answer in prose and could not be scored.

## Part 1: accuracy

The model gets `bench/fixtures/shop.sql` and the drawing conventions, and its
`render_canvas` argument is compared to `bench/fixtures/shop.expected.json`.

The comparison is **structural**. Layout is not scored, ids are not scored, and
cardinality wording is folded (`bire-çok`, `1:N` and `one-to-many` are the same
answer). What is scored:

- tables: precision, recall, F1, plus which were missed or invented
- relationships: precision, recall, F1, matched on the unordered table pair

A relationship counts as matched only if its cardinality, its orientation and its
`directed` flag are all right. When one of those is wrong the relationship is
reported as a specific problem — `cardinality`, `orientation`, `drawn-as-arrow` —
rather than being lumped in with a relationship that was never found. Confusing
"you got the relationship backwards" with "you missed it" would make the numbers
useless for deciding anything.

See `fixtures/README.md` for what the fixture deliberately tests.

## Part 2: token cost

Each scenario is a full round trip: `get_canvas` returns the whole diagram, and
the model writes the whole diagram back. Input therefore includes the read.

| | Change | Result size |
| --- | --- | --- |
| **A** rename one table | small | same |
| **B** relabel every table and every relationship | large | same |
| **C** add three tables | large | larger |

A and B hold the result size constant and vary how much of the diagram differs.
If they cost the same, the size of the edit is not what you pay for — the diagram
is, twice, once to read and once to rewrite. C is there to show what happens when
the diagram itself grows.

The fixed cost of the two tool definitions is measured separately with
`count_tokens` (same request with and without them) so it does not get smeared
across the per-edit figures.

## What it cannot tell you

- **Determinism.** The fixture and the prompts are frozen, but the model is not.
  Use `--runs` and read the spread; a single run is a sample, not a measurement.
- **Rendering.** Nothing here opens a browser. A diagram can score a perfect F1
  and still be unreadable on screen — overlapping boxes, lines through boxes. That
  is a real failure mode of this product and this harness does not see it.
- **Claude Code's overhead.** Not measured, by design. Add it separately.

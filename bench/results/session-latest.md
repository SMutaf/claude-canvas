# claude-canvas benchmark — Claude Code session path

Model `claude-opus-5 (via Claude Code)` · 2026-08-07T13:53:13.047Z

> Measured inside a Claude Code session, so anything token-related also carries that session's own overhead — its system prompt, its other tools, its history. These numbers are an upper bound on what the bridge costs, not the bridge's cost in isolation. The API path (npm run bench) isolates it, and needs billing this path does not.

**Two limits to read these numbers against.**

1. **Characters, not tokens.** A session cannot read its own usage counter, and a local tokeniser would be the wrong one. Everything below is measured exactly, in characters; nothing here is a token estimate.
2. **One edit's round trip, not a session's total.** Each figure is a single read plus a single write. It does not account for the diagram accumulating in the conversation and being re-counted on every later turn, which is where the real bill comes from in a long session. That is a separate question and a v2 one.

Fixture: `bench/fixtures/shop.sql` — 8 tables, 10 foreign keys.

## 1. Accuracy

| | Precision | Recall | F1 |
| --- | --- | --- | --- |
| as sent tables | 100.0% | 100.0% | 100.0% |
| as sent relationships | 100.0% | 100.0% | 100.0% |
| after canvas round trip tables | 100.0% | 100.0% | 100.0% |
| after canvas round trip relationships | 100.0% | 100.0% | 100.0% |

Every table and every relationship matched the answer key.

## 2. Cost of an edit

Each scenario is a real round trip run in the session: `get_canvas` returned the whole diagram, then `render_canvas` wrote the whole diagram back.

**Sizes, not tokens.** A session cannot read its own usage counter, and an estimate from a local tokeniser would be the wrong tokeniser. The read payload and the written diagram are measured exactly; token columns are filled only if they were pasted in from `/cost`.

| Scenario | Change | Result size | Read payload | Written diagram | Round trip | Tokens |
| --- | --- | --- | --- | --- | --- | --- |
| A One table renamed | small | same | 3421 chars | 1707 chars | 5128 chars | not reported |
| B Every table and every relationship label rewritten | large | same | 3421 chars | 1671 chars | 5092 chars | not reported |
| C Three tables added | large | larger | 3421 chars | 2301 chars | 5722 chars | not reported |

### A vs B — does the size of the change matter?

A (one table renamed) moves 5128 characters, B (everything relabelled) 5092. Ratio **0.99×**.

Renaming one table moves as much material as rewriting every label, because both resend the whole diagram. What is paid for is the diagram's size, not the edit's.

### C — what happens when the diagram grows

Adding three tables moves 5722 characters against A's 5128 (1.12×).

## 3. What a delta would have cost

Measured, not built. The bridge sends whole diagrams; this is the minimal patch a diff of before and after produces, priced the same way, to find out whether a delta protocol is worth designing.

| Scenario | Ops | FULL round trip | DELTA round trip | delta / full |
| --- | --- | --- | --- | --- |
| A One table renamed | 1 | 5128 chars | 62 chars | **1.2%** |
| B Every table and every relationship label rewritten | 18 | 5092 chars | 1068 chars | **21.0%** |
| C Three tables added | 6 | 5722 chars | 753 chars | **13.2%** |

A local edit is where a delta pays: **1.2%** of the full round trip for renaming one table. Spreading the edit across the diagram erodes that — **21.0%** when every label changes, because the patch grows with the edit. Adding tables sits in between at **13.2%**: new entities have to carry themselves, but the untouched ones do not.

So the saving is real but conditional: it tracks how *local* the edit is, not how large the diagram is. A delta protocol helps most in the case that is also the most common — nudging one thing — and helps least when the whole diagram is being rewritten, where sending it whole is barely worse.

The read side is priced twice because it depends on who edited. When Claude is changing a diagram it wrote and still has in context, it needs to be told nothing: 0 characters. When the user has been moving things since, Claude needs their patch — a one-box move measures 53 characters, against 3421 for re-reading the whole diagram. The table above uses the Claude-initiated figure.

## 4. Fixed overhead of the tool definitions

The two tool schemas are 33 and 3465 characters, with 1573 characters of description. These ride along with every request in the session.

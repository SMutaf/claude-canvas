# Benchmark fixtures

Frozen. A benchmark whose input moves cannot show a regression, so nothing in
this directory should change without deliberately re-baselining the numbers.

## `shop.sql`

An e-commerce schema: **8 tables, 10 foreign keys**. Written for this benchmark
rather than taken from a sample database, so it can be shaped around the cases a
generated diagram actually gets wrong:

| Case | Where |
| --- | --- |
| Self-referential hierarchy | `categories.parent_id → categories` |
| Junction table carrying its own columns | `order_items` between `orders` and `products` |
| Two tables pointing at the same parent | `orders` and `reviews` both → `customers` |
| A table with two foreign keys to different parents | `orders` → `customers`, `addresses` |
| Genuine one-to-one | `payments.order_id` is `UNIQUE` |

The one-to-one is the sharpest test: nothing but the `UNIQUE` on the foreign key
distinguishes it from every other one-to-many in the file.

## `shop.expected.json`

The answer key, hand-written as a canonical canvas schema. One node per table,
one edge per foreign key.

**Conventions**, which the benchmark also states in the prompt it gives the model
so that a convention mismatch is not scored as a wrong answer:

- `id` is the table name; `label` is the table name.
- Relationships are ERD-style, so `directed: false` and the cardinality lives in
  `label` — `"bire-çok"` for one-to-many, `"bire-bir"` for one-to-one.
- An edge runs **from the "one" side to the "many" side**. For undirected edges
  the pair itself is unordered, so the comparison matches edges on the unordered
  pair and reports orientation separately from a missing edge.
- `hint` is empty everywhere: there is no repo to map these tables onto, and an
  empty hint is a complete value.
- `x`/`y` exist because the schema requires them. **They are not scored.** The
  comparison is structural; layout is not part of the answer.

The self-referential edge has `from === to`. That is valid in the canonical
schema and passes its integrity check; how tldraw draws a self-loop is a
rendering question and outside what this benchmark measures.

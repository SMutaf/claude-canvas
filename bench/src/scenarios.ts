import type { CanvasSchema } from "../../src/shared/schema.js";

/**
 * The token scenarios, built as instructions given to the model rather than as
 * pre-computed schemas: what is being measured is what an edit costs when Claude
 * has to write the whole diagram back, so Claude has to do the editing.
 *
 * The point of A vs B is to hold the *result* size constant while changing how
 * much of the diagram is different. If a small edit costs the same as a sweeping
 * one, the cost is driven by the schema's size, not by the size of the change.
 */
export interface Scenario {
  id: string;
  title: string;
  /** What the user is asking for, in the turn that follows the get_canvas read. */
  request: string;
  /** How the result's size relates to the input, for reading the numbers later. */
  resultSize: "same" | "larger";
  changeSize: "small" | "large";
}

export const SCENARIOS: Scenario[] = [
  {
    id: "A",
    title: "One table renamed",
    changeSize: "small",
    resultSize: "same",
    request:
      "Rename the `reviews` table to `product_reviews`. Change nothing else: same tables, " +
      "same relationships, same positions, same ids.",
  },
  {
    id: "B",
    title: "Every table and every relationship label rewritten",
    changeSize: "large",
    resultSize: "same",
    request:
      "Rewrite every label in the diagram. Give each table an English name prefixed with " +
      "`tbl_` (for example `customers` becomes `tbl_customer`), and rewrite every " +
      "relationship label in the `1:N` / `1:1` notation instead of Turkish. Keep the same " +
      "number of tables and the same number of relationships, keep every id, and keep every " +
      "position.",
  },
  {
    id: "C",
    title: "Three tables added",
    changeSize: "large",
    resultSize: "larger",
    request:
      "Add three tables and their relationships, leaving everything already on the canvas " +
      "exactly as it is:\n" +
      "- `suppliers` (id, name, contact_email)\n" +
      "- `product_suppliers`, a junction between `products` and `suppliers` carrying " +
      "`supplier_sku` and `lead_time_days`\n" +
      "- `shipments` (id, order_id, carrier, tracking_code, shipped_at), one shipment per order",
  },
];

/**
 * What the user asked for before the read happened. Kept identical across
 * scenarios so the only thing that differs in the measured call is the request.
 */
export const OPENING_TURN =
  "I have a database diagram open on my canvas. Read it and then make the change I describe.";

export const CONVENTIONS = [
  "Conventions for this canvas:",
  "- One box per table; the box label is the table name.",
  "- One relationship per foreign key.",
  "- Relationships are ERD-style: `directed: false`, with the cardinality in the edge label",
  '  ("bire-çok" for one-to-many, "bire-bir" for one-to-one).',
  "- Write a relationship from the \"one\" side to the \"many\" side.",
  "- `hint` may be left empty; an empty hint is a complete value, not missing data.",
].join("\n");

/** The accuracy task: a DDL file and nothing else to go on. */
export function accuracyPrompt(ddl: string): string {
  return [
    "Here is a PostgreSQL schema. Draw it on my canvas as an ERD: one box per table, one " +
      "relationship per foreign key, with the cardinality on each relationship.",
    "",
    CONVENTIONS,
    "",
    "```sql",
    ddl.trim(),
    "```",
  ].join("\n");
}

/** A compact description of the canvas, used only for reporting. */
export function shape(schema: CanvasSchema): string {
  return `${schema.nodes.length} nodes, ${schema.edges.length} edges, ${schema.notes.length} notes`;
}

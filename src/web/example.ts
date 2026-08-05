import { CANVAS_VERSION, type CanvasSchema } from "../shared/schema.js";

/**
 * M2 fixture: a customer database ERD, fed straight into `schemaToCanvas` with
 * no Claude and no websocket involved. It exists to prove the adapter draws the
 * canonical schema correctly, and it is what M3 replaces with a real
 * `render_canvas` call.
 *
 * Every relationship is undirected (`directed: false`) with cardinality in the
 * label — the ERD case, not the flow case.
 */
export const CUSTOMER_DB_EXAMPLE: CanvasSchema = {
  version: CANVAS_VERSION,
  nodes: [
    { id: "customers", label: "Customers", hint: { paths: [], note: "" }, x: 80, y: 80 },
    { id: "orders", label: "Orders", hint: { paths: [], note: "" }, x: 460, y: 80 },
    { id: "order_items", label: "Order Items", hint: { paths: [], note: "" }, x: 460, y: 320 },
    { id: "products", label: "Products", hint: { paths: [], note: "" }, x: 840, y: 320 },
  ],
  edges: [
    { id: "customers_orders", from: "customers", to: "orders", label: "bire-çok", directed: false },
    { id: "orders_items", from: "orders", to: "order_items", label: "bire-çok", directed: false },
    {
      id: "products_items",
      from: "products",
      to: "order_items",
      label: "bire-çok",
      directed: false,
    },
  ],
  notes: [],
};

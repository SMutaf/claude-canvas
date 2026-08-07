-- Frozen benchmark fixture: a small e-commerce schema.
--
-- Chosen for what it exercises rather than for size: a self-referential
-- hierarchy (categories.parent_id), a junction table with payload
-- (order_items), two tables that both point at the same parent (orders and
-- reviews at customers), a second foreign key from one table to a different
-- parent (orders -> addresses), and one genuine one-to-one (payments.order_id
-- is UNIQUE). Those are the cases a diagram gets wrong.
--
-- Do not edit. The answer key in shop.expected.json is written against exactly
-- this DDL, and the point of a benchmark is that it does not move.
--
-- 8 tables, 10 foreign keys.

CREATE TABLE customers (
    id          SERIAL PRIMARY KEY,
    email       VARCHAR(255) NOT NULL UNIQUE,
    full_name   VARCHAR(255) NOT NULL,
    created_at  TIMESTAMP    NOT NULL DEFAULT now()
);

CREATE TABLE addresses (
    id           SERIAL PRIMARY KEY,
    customer_id  INTEGER      NOT NULL REFERENCES customers (id),
    line1        VARCHAR(255) NOT NULL,
    city         VARCHAR(100) NOT NULL,
    postal_code  VARCHAR(20),
    country      CHAR(2)      NOT NULL
);

-- Self-referential: a category may sit under another category.
CREATE TABLE categories (
    id         SERIAL PRIMARY KEY,
    name       VARCHAR(100) NOT NULL,
    parent_id  INTEGER      REFERENCES categories (id)
);

CREATE TABLE products (
    id           SERIAL PRIMARY KEY,
    category_id  INTEGER        NOT NULL REFERENCES categories (id),
    sku          VARCHAR(64)    NOT NULL UNIQUE,
    name         VARCHAR(255)   NOT NULL,
    price        NUMERIC(10, 2) NOT NULL,
    stock        INTEGER        NOT NULL DEFAULT 0
);

CREATE TABLE orders (
    id                   SERIAL PRIMARY KEY,
    customer_id          INTEGER        NOT NULL REFERENCES customers (id),
    shipping_address_id  INTEGER        NOT NULL REFERENCES addresses (id),
    placed_at            TIMESTAMP      NOT NULL DEFAULT now(),
    status               VARCHAR(32)    NOT NULL,
    total                NUMERIC(10, 2) NOT NULL
);

-- Junction between orders and products, carrying its own columns.
CREATE TABLE order_items (
    id          SERIAL PRIMARY KEY,
    order_id    INTEGER        NOT NULL REFERENCES orders (id),
    product_id  INTEGER        NOT NULL REFERENCES products (id),
    quantity    INTEGER        NOT NULL,
    unit_price  NUMERIC(10, 2) NOT NULL,
    UNIQUE (order_id, product_id)
);

CREATE TABLE reviews (
    id           SERIAL PRIMARY KEY,
    product_id   INTEGER   NOT NULL REFERENCES products (id),
    customer_id  INTEGER   NOT NULL REFERENCES customers (id),
    rating       SMALLINT  NOT NULL,
    body         TEXT,
    created_at   TIMESTAMP NOT NULL DEFAULT now(),
    UNIQUE (product_id, customer_id)
);

-- One-to-one: the UNIQUE constraint is what makes it one payment per order.
CREATE TABLE payments (
    id        SERIAL PRIMARY KEY,
    order_id  INTEGER        NOT NULL UNIQUE REFERENCES orders (id),
    method    VARCHAR(32)    NOT NULL,
    amount    NUMERIC(10, 2) NOT NULL,
    paid_at   TIMESTAMP      NOT NULL DEFAULT now()
);

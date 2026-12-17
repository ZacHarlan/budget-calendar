-- A category the user chose for ONE amount of one kind of transaction (its
-- masked description shape, the same key as ai_description_categories): a
-- card app's $5.99 fee and the money loaded onto the card share their bank
-- text, so "every one like this" can't tell them apart. The rule is written
-- onto matching transactions as their own category — now and as new ones
-- arrive — so every view keeps the one effective-category rule.
CREATE TABLE category_amount_rules (
  description_key text NOT NULL,
  amount_cents bigint NOT NULL,
  category text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (description_key, amount_cents)
);

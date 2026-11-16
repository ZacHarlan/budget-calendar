-- Shop Local, step 4: each listing judged on the store's page itself.
ALTER TABLE product_listings
  ADD COLUMN page_status   text CHECK (page_status IN ('ok', 'blocked', 'unreachable', 'refused', 'not-a-page')),
  ADD COLUMN checked_at    timestamptz,
  ADD COLUMN match_tier    text CHECK (match_tier IN ('exact', 'strong', 'equivalent', 'possible')),
  ADD COLUMN availability  text CHECK (availability IN ('in-stock', 'listed', 'possibly', 'out-of-stock', 'unknown')),
  -- Only a price the page itself shows.
  ADD COLUMN price_cents   bigint CHECK (price_cents > 0),
  ADD COLUMN evidence      jsonb;

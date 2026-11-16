-- What a debt costs and what it demands each month, for the payoff planner.
-- Both are optional: when missing, the planner estimates them from the
-- account's own history (interest charges → rate; payments → minimum) and
-- says so. The user can always set them.
ALTER TABLE accounts
  ADD COLUMN apr_bps integer CHECK (apr_bps BETWEEN 0 AND 10000),
  ADD COLUMN minimum_payment_cents bigint CHECK (minimum_payment_cents >= 0);

-- Whether an account holds money (checking, savings) or owes it (card, loan).
-- Overdraft warnings and "safe to spend" only make sense for deposit
-- accounts, and the payoff planner only for debts. Existing accounts are
-- classified by the sign of the balance the bank reported; the user can
-- correct it.
ALTER TABLE accounts ADD COLUMN kind text NOT NULL DEFAULT 'deposit' CHECK (kind IN ('deposit', 'debt'));
UPDATE accounts SET kind = 'debt' WHERE starting_balance_cents < 0;

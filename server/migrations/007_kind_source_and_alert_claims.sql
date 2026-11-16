-- Account kinds follow the bank. A kind the app inferred is re-inferred from
-- the balance each sync reports (a card linked while paid off at $0 becomes a
-- debt once it is used; checking that was overdrawn at link time becomes a
-- deposit again); a kind the user chose always wins. Accounts whose kind
-- already disagrees with the sign of their balance were set by hand.
ALTER TABLE accounts ADD COLUMN kind_source text NOT NULL DEFAULT 'inferred' CHECK (kind_source IN ('inferred', 'user'));
UPDATE accounts SET kind_source = 'user' WHERE (kind = 'debt') <> (starting_balance_cents < 0);

-- The daily email claims its day BEFORE sending: a 'sending' row under a
-- unique index, so two runs — or a restart in the middle of a send — can
-- never both send. A failed attempt becomes 'error', which frees the day for
-- a retry; an interrupted one stays 'sending', so it is not sent twice.
ALTER TABLE alert_runs DROP CONSTRAINT alert_runs_status_check;
ALTER TABLE alert_runs ADD CONSTRAINT alert_runs_status_check CHECK (status IN ('sending', 'sent', 'nothing', 'error'));
CREATE UNIQUE INDEX alert_runs_one_per_day ON alert_runs (run_date) WHERE trigger = 'scheduled' AND status IN ('sending', 'sent', 'nothing');

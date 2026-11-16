-- A written analysis can be for one account (the account picked in the
-- header) or, as before, for all of them (NULL).
ALTER TABLE ai_reports ADD COLUMN account_id integer REFERENCES accounts (id) ON DELETE CASCADE;

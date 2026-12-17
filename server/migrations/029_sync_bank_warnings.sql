-- What the bank itself said on a sync ("Connection to … may need attention"),
-- kept apart from the run's own notes (categorizing, skipped rows) so the app
-- can show it on screen until a sync comes back without it. NULL on runs from
-- before this column existed (nothing is guessed from their message).
ALTER TABLE simplefin_sync_runs ADD COLUMN bank_warnings text[];

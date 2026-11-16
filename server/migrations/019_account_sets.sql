-- The header's account selection can be several accounts, not just one.
--
-- The remembered selection (settings.defaultAccountFilter) was one account id;
-- it becomes a list of one.
UPDATE settings
SET value = jsonb_set(value, '{defaultAccountFilter}', jsonb_build_array(value -> 'defaultAccountFilter'))
WHERE key = 'app-settings' AND jsonb_typeof(value -> 'defaultAccountFilter') = 'number';

-- A written analysis belongs to the exact accounts it was written about (ids
-- ascending), or to all of them (NULL). A list can't be a foreign key, so
-- deleting an account deletes the write-ups that included it in code
-- (server/repos.ts deleteAccount), as ON DELETE CASCADE did for one.
ALTER TABLE ai_reports ADD COLUMN account_ids integer[];
UPDATE ai_reports SET account_ids = ARRAY[account_id] WHERE account_id IS NOT NULL;
ALTER TABLE ai_reports DROP COLUMN account_id;

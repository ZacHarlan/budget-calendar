-- The Monday check-in is written once a week for each version of its prompt
-- (Settings › AI › Prompts), so an edited prompt is used by the next email
-- instead of next week's — and the same prompt is still never paid for twice.
-- '' = the built-in prompt, which every check-in written so far used.
ALTER TABLE ai_weekly_assessments ADD COLUMN prompt_key text NOT NULL DEFAULT '';
ALTER TABLE ai_weekly_assessments DROP CONSTRAINT ai_weekly_assessments_pkey;
ALTER TABLE ai_weekly_assessments ADD PRIMARY KEY (week, prompt_key);

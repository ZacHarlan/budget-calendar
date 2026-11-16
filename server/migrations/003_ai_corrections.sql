-- User corrections to what the model learned about a description shape.
-- A corrected row is the user's word: the model never overwrites it
-- (categorization inserts with ON CONFLICT DO NOTHING), and `updated_at`
-- lets the report page tell when a stored write-up predates a correction.
ALTER TABLE ai_description_categories
  ADD COLUMN corrected_by_user boolean NOT NULL DEFAULT false,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

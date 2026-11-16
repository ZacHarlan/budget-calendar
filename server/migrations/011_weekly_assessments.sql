-- The Monday email's AI check-in, one per ISO week ("2026-W40"): written once,
-- reused by any retry or test email that week, so it is never paid for twice.
CREATE TABLE ai_weekly_assessments (
  week        text PRIMARY KEY,
  assessment  jsonb NOT NULL,
  model       text NOT NULL,
  usage       jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

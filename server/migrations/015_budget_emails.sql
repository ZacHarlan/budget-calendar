-- Budget emails (Reports → Budgets): one row per reason a budget's email went
-- out (its Monday note "week|2026-W41", passing 80% "near|2026-10", going over
-- "over|2026-10"), so each is sent once; and one "day|YYYY-MM-DD" row per
-- budget per day, claimed BEFORE sending so two runs can never both send.
CREATE TABLE budget_emails (
  budget_id  text NOT NULL,
  key        text NOT NULL,
  status     text NOT NULL CHECK (status IN ('sending', 'sent', 'error')),
  attempts   integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (budget_id, key)
);

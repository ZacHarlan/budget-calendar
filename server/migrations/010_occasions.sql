-- Occasions (birthdays, anniversaries): yearly planned spending, kept as
-- recurring rules so the calendar, forecast and safe to spend all include
-- them — but marked, because they are not bills: no payee is ever linked,
-- nothing is overdue, and no "bill due" email goes out for them.
ALTER TABLE recurring_rules ADD COLUMN purpose text CHECK (purpose IN ('occasion'));

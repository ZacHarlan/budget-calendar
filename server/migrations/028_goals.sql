-- Savings goals: a one-time planned spend (a trip, a car's down payment) with
-- a target date — a recurring rule marked 'goal' that happens once (start and
-- end on the target date). Like an occasion it is planned spending, not a bill.
ALTER TABLE recurring_rules DROP CONSTRAINT recurring_rules_purpose_check;
ALTER TABLE recurring_rules ADD CONSTRAINT recurring_rules_purpose_check CHECK (purpose IN ('occasion', 'goal'));

-- Shop Local step 8: something bought regularly that's coming due is looked
-- up ahead of the rest (behind what the user asked for).
ALTER TABLE shop_research DROP CONSTRAINT shop_research_requested_by_check;
ALTER TABLE shop_research ADD CONSTRAINT shop_research_requested_by_check CHECK (requested_by IN ('auto', 'user', 'due'));

-- descriptionKey now treats a number the bank masked with X's ("ID: XXXXXX1234")
-- like a printed one ("ID: 5550001234"), so both are one kind of transaction.
-- Re-key what was learned under the old keys. Where two old keys become one,
-- keep the user's correction first, then the key that already had the new form,
-- then the most confident answer.
CREATE TEMP TABLE rekey AS
  SELECT description_key AS old_key,
         regexp_replace(regexp_replace(description_key, '(?<![A-Z])X{2,}(?![A-Z])', '##', 'g'), '#{2,}', '##', 'g') AS new_key,
         corrected_by_user,
         confidence
  FROM ai_description_categories;

DELETE FROM ai_description_categories a
USING (
  SELECT old_key FROM (
    SELECT old_key,
           row_number() OVER (PARTITION BY new_key ORDER BY corrected_by_user DESC, (old_key = new_key) DESC, confidence DESC, old_key) AS rank
    FROM rekey
  ) ranked
  WHERE rank > 1
) losers
WHERE a.description_key = losers.old_key;

UPDATE ai_description_categories a
SET description_key = r.new_key
FROM rekey r
WHERE a.description_key = r.old_key AND r.old_key <> r.new_key;

DROP TABLE rekey;

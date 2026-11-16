-- Email alerts can go to several people: alerts.recipient (one address, or
-- absent for "the connected Gmail") becomes alerts.recipients (a list).
UPDATE settings
SET value = jsonb_set(
  value #- '{alerts,recipient}',
  '{alerts,recipients}',
  CASE
    WHEN coalesce(value #>> '{alerts,recipient}', '') = '' THEN '[]'::jsonb
    ELSE jsonb_build_array(value #>> '{alerts,recipient}')
  END
)
WHERE key = 'app-settings' AND value -> 'alerts' ? 'recipient';

-- The user's versions of the AI prompts move out of the app settings into a
-- row of their own: up to 64 KB of text no longer rides along with every small
-- settings save (the account filter, a budget, a dismissal).
INSERT INTO settings (key, value)
SELECT 'ai-prompts', value -> 'aiPrompts' FROM settings WHERE key = 'app-settings' AND value ? 'aiPrompts'
ON CONFLICT (key) DO NOTHING;
UPDATE settings SET value = value - 'aiPrompts' WHERE key = 'app-settings' AND value ? 'aiPrompts';

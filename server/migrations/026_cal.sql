-- Cal, the chat's personality.

-- Cal's picture: the owner's own photo and short clips of it, one row per
-- slot. Kept here (so backups carry it), never in the repo, never sent to a
-- model. The type is what the bytes are, checked on upload.
CREATE TABLE cal_media (
  slot       text PRIMARY KEY CHECK (slot IN ('photo', 'idle', 'thinking', 'nod', 'pleased', 'concerned')),
  kind       text NOT NULL CHECK (kind IN ('photo', 'clip')),
  mime       text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')),
  bytes      bytea NOT NULL,
  sha256     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'photo') = (slot = 'photo'))
);

-- Where a reply is, for the picture: the step and the lookups running in it,
-- beside the progress text (which stays as the caption read out).
ALTER TABLE chat_conversations ADD COLUMN step text CHECK (step IN ('thinking', 'lookup', 'reading'));
ALTER TABLE chat_conversations ADD COLUMN lookup_names text[];

-- How a reply's news felt: the model's hidden tag, overruled when a lookup
-- found bad news. On the reply's last message.
ALTER TABLE chat_messages ADD COLUMN mood text CHECK (mood IN ('pleased', 'neutral', 'calm', 'concerned'));

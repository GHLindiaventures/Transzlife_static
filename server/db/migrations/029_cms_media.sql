-- Blog media library (photos for articles) and planned dates for the content calendar.
-- Statements are separated by "-- ;;" lines (see migrate.js).

-- One row per uploaded photo. The file itself is stored resized and re-encoded (never the original upload, so camera
-- data such as GPS location is dropped): WebP and AVIF at up to three widths, listed in "variants".
CREATE TABLE cms_media (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  folder          text NOT NULL DEFAULT '' CHECK (length(folder) <= 120),   -- '' = no folder; "Monsoon/Lungs" style paths
  filename        text NOT NULL CHECK (length(filename) <= 200),            -- the uploaded file's name, cleaned
  alt             text NOT NULL DEFAULT '' CHECK (length(alt) <= 300),
  caption         text NOT NULL DEFAULT '' CHECK (length(caption) <= 300),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  url             text NOT NULL,                    -- the largest WebP: what articles use
  width           int NOT NULL CHECK (width > 0),
  height          int NOT NULL CHECK (height > 0),
  bytes           int NOT NULL CHECK (bytes > 0),   -- size of the largest WebP
  original_bytes  int NOT NULL CHECK (original_bytes > 0),
  original_format text NOT NULL,                    -- jpeg / png / webp / avif / gif (as detected from the file itself)
  storage         text NOT NULL CHECK (storage IN ('s3', 'local')),
  variants        jsonb NOT NULL DEFAULT '[]',      -- [{ key, url, width, height, format, bytes }]
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  replaced_at     timestamptz
)
-- ;;
CREATE INDEX cms_media_folder_idx ON cms_media (folder, created_at DESC)
-- ;;
CREATE INDEX cms_media_created_idx ON cms_media (created_at DESC)
-- ;;
-- Target date for a draft (the content calendar shows it); scheduled and published articles use published_at.
ALTER TABLE cms_posts ADD COLUMN planned_for date
-- ;;
CREATE INDEX cms_posts_planned_idx ON cms_posts (planned_for) WHERE planned_for IS NOT NULL

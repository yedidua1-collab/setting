CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  field TEXT,
  status TEXT NOT NULL DEFAULT 'new',   -- new / contacted / call_scheduled / won / lost
  notes TEXT,
  email_sent INTEGER NOT NULL DEFAULT 0,
  email_error TEXT,
  user_agent TEXT,
  country TEXT
);

-- Onboarding questionnaire (/start)
CREATE TABLE IF NOT EXISTS intakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  token TEXT NOT NULL,                 -- secret used in image links sent by email
  full_name TEXT NOT NULL,             -- name + professional title as shown on the page
  license TEXT,
  locations TEXT,                      -- JSON array: clinic / online
  city TEXT,
  audience TEXT,
  help_text TEXT,
  approach TEXT,
  about TEXT,
  mood TEXT,                           -- calm / warm / clean / recommend
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',  -- new / in_progress / sketch_sent / live
  notes TEXT,
  email_sent INTEGER NOT NULL DEFAULT 0,
  email_error TEXT
);
CREATE TABLE IF NOT EXISTS intake_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intake_id INTEGER NOT NULL REFERENCES intakes(id),
  kind TEXT NOT NULL,                  -- photo / logo
  mime TEXT NOT NULL,
  name TEXT,
  data TEXT NOT NULL                   -- base64 (resized in the browser)
);

-- Mentors questionnaire (/mentors/start). Separate tables so the therapist intakes stay untouched.
CREATE TABLE IF NOT EXISTS mentor_intakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  token TEXT NOT NULL,                 -- secret used in the photo link sent by email
  answers TEXT NOT NULL,               -- JSON of all answers (fields listed in QUESTIONS in mentors/start.html)
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  source TEXT,                         -- JSON: utm_source / utm_medium / utm_campaign / ref
  status TEXT NOT NULL DEFAULT 'new',  -- new / in_progress / sketch_sent / live
  notes TEXT,
  email_sent INTEGER NOT NULL DEFAULT 0,
  email_error TEXT,
  photo_expires_at TEXT                -- UTC 'YYYY-MM-DD HH:MM:SS'; the photo link 404s after this (MENTOR_PHOTO_TTL_DAYS, default 30). NULL = link never works.
);
CREATE TABLE IF NOT EXISTS mentor_intake_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intake_id INTEGER NOT NULL REFERENCES mentor_intakes(id),
  mime TEXT NOT NULL,
  name TEXT,
  data TEXT NOT NULL                   -- base64 (resized in the browser)
);

-- Rate limiting for the mentors questionnaire endpoints (fixed windows). key = "<scope>:<sha256(salt|ip) cut to 32 hex>"
-- or "global:intakes". Raw IPs are never stored. Rows older than 2 days are deleted on each intake.
CREATE TABLE IF NOT EXISTS mentor_rate (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,       -- unix seconds, start of the current window
  count INTEGER NOT NULL
);

-- Driving-instructor questionnaire (/driving/start). Also created lazily by the Worker on first submit.
CREATE TABLE IF NOT EXISTS driving_briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  token TEXT NOT NULL DEFAULT '',      -- secret returned to the browser, required to attach files
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  answers TEXT NOT NULL,               -- JSON of all answers (field ids from SECTIONS in driving/start.html)
  ref TEXT,                            -- ?ref= source
  status TEXT NOT NULL DEFAULT 'new',  -- new / in_progress / sketch_sent / live
  notes TEXT
);
CREATE TABLE IF NOT EXISTS driving_brief_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brief_id INTEGER NOT NULL REFERENCES driving_briefs(id),
  kind TEXT NOT NULL,                  -- me / car / logo / students / other / doc
  mime TEXT NOT NULL,                  -- image/jpeg|png|webp or application/pdf (checked from bytes)
  name TEXT,
  data TEXT NOT NULL,                  -- base64 (images resized in the browser)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

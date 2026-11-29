-- PROPOSED, not applied. Table for the mentors questionnaire (/mentors/start).
-- Same shape as `intakes` in db/schema.sql; photos can reuse `intake_files` only if a mentor_intake_id column is added,
-- so a separate table is proposed to keep the therapist data untouched.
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
  email_error TEXT
);
CREATE TABLE IF NOT EXISTS mentor_intake_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intake_id INTEGER NOT NULL REFERENCES mentor_intakes(id),
  mime TEXT NOT NULL,
  name TEXT,
  data TEXT NOT NULL                   -- base64 (resized in the browser)
);

ALTER TABLE users
  ALTER COLUMN google_subject DROP NOT NULL;

ALTER TABLE users
  ADD COLUMN password_hash TEXT;

ALTER TABLE users
  ADD CONSTRAINT users_auth_method_required
  CHECK (google_subject IS NOT NULL OR password_hash IS NOT NULL);

CREATE TABLE rooms (
  code TEXT PRIMARY KEY NOT NULL,
  row_token TEXT NOT NULL,
  column_token TEXT,
  puzzle INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rooms_expiry ON rooms (expires_at);

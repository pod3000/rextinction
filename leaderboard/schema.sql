CREATE TABLE IF NOT EXISTS scores (
  player TEXT PRIMARY KEY, -- random id kept in the player's browser, never shown to anyone
  name TEXT NOT NULL,
  score INTEGER NOT NULL,
  run TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scores_by_rank ON scores (score DESC, created);

CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  season TEXT NOT NULL,
  game_date TEXT NOT NULL,
  event TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  home_score REAL NOT NULL,
  away_score REAL NOT NULL,
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_games_sport_date
ON games(sport, game_date);

CREATE INDEX IF NOT EXISTS idx_games_sport_season
ON games(sport, season);

CREATE TABLE IF NOT EXISTS sync_jobs (
  sport TEXT NOT NULL,
  season TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sport, season)
);

CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY,
  sport TEXT NOT NULL,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  home_probability REAL NOT NULL,
  away_probability REAL NOT NULL,
  games_used INTEGER NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_predictions_created
ON predictions(created_at);

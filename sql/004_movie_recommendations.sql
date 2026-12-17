CREATE TABLE IF NOT EXISTS movie_recommendations (
  id BIGSERIAL PRIMARY KEY,
  tmdb_id INTEGER NOT NULL CHECK (tmdb_id > 0),
  title TEXT NOT NULL,
  release_year SMALLINT
    CHECK (release_year IS NULL OR release_year BETWEEN 1800 AND 2200),
  poster_path TEXT,
  overview TEXT NOT NULL DEFAULT '',
  tmdb_url TEXT NOT NULL,
  recommended_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS movie_recommendations_recommended_at_idx
  ON movie_recommendations (recommended_at DESC, id DESC);

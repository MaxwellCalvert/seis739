CREATE TABLE IF NOT EXISTS widget_telemetry (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  chess_moves_total BIGINT NOT NULL DEFAULT 0,
  squares_colored_total BIGINT NOT NULL DEFAULT 0,
  movie_recommendations_total BIGINT NOT NULL DEFAULT 0,
  unique_movies_recommended BIGINT NOT NULL DEFAULT 0,
  most_recommended_tmdb_id INTEGER,
  most_recommended_title TEXT,
  most_recommended_count BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO widget_telemetry (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

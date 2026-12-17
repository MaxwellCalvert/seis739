ALTER TABLE movie_recommendations
  ADD COLUMN IF NOT EXISTS popularity DOUBLE PRECISION;

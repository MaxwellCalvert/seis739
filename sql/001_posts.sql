CREATE TABLE IF NOT EXISTS posts (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO posts (title, body)
SELECT 'First post', 'Created by the database migration.'
WHERE NOT EXISTS (
  SELECT 1 FROM posts WHERE title = 'First post'
);

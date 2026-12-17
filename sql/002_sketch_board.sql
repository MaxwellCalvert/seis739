CREATE TABLE IF NOT EXISTS sketch_boards (
  id TEXT PRIMARY KEY,
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  cooldown_seconds INTEGER NOT NULL
    CHECK (cooldown_seconds BETWEEN 1 AND 3600),
  palette TEXT[] NOT NULL
    CHECK (cardinality(palette) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO sketch_boards (
  id,
  width,
  height,
  cooldown_seconds,
  palette
)
VALUES (
  'main',
  32,
  32,
  5,
  ARRAY[
    '#ffffff',
    '#000000',
    '#ef4444',
    '#f59e0b',
    '#22c55e',
    '#3b82f6',
    '#8b5cf6'
  ]
)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS sketch_pixels (
  board_id TEXT NOT NULL
    REFERENCES sketch_boards(id) ON DELETE CASCADE,
  x INTEGER NOT NULL CHECK (x >= 0),
  y INTEGER NOT NULL CHECK (y >= 0),
  color TEXT NOT NULL
    CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  visitor_id UUID NOT NULL,
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (board_id, x, y)
);

CREATE TABLE IF NOT EXISTS sketch_draw_cooldowns (
  board_id TEXT NOT NULL
    REFERENCES sketch_boards(id) ON DELETE CASCADE,
  visitor_id UUID NOT NULL,
  next_allowed_at TIMESTAMPTZ NOT NULL,
  last_draw_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (board_id, visitor_id),
  CHECK (next_allowed_at >= last_draw_at)
);

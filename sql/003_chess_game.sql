CREATE TABLE IF NOT EXISTS chess_games (
  id TEXT PRIMARY KEY,
  position_fen TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('active', 'checkmate', 'stalemate')),
  checkmate_side TEXT
    CHECK (checkmate_side IS NULL OR checkmate_side IN ('w', 'b')),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO chess_games (
  id,
  position_fen,
  status,
  checkmate_side,
  revision
)
VALUES (
  'main',
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  'active',
  NULL,
  1
)
ON CONFLICT (id) DO NOTHING;

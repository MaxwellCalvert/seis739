import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import {
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import pg from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { parseCookie, stringifySetCookie } from 'cookie';
import {
  INITIAL_CHESS_FEN,
  getLegalMoves,
  makeLegalMove,
  parseFen,
  parseSquare,
  serializeFen,
  type ChessPiece,
  type ChessSide,
  type ChessStatus,
} from './chess.js';

const app: Express = express();
app.use(express.json({ limit: '10kb' }));

const connectionString = process.env.DATABASE_URL;
const visitorSecret = process.env.SKETCH_VISITOR_SECRET;
const hostAuthToken = process.env.HOST_AUTH_TOKEN;

if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

if (!visitorSecret || visitorSecret.length < 32) {
  throw new Error(
    'SKETCH_VISITOR_SECRET must be set to at least 32 characters',
  );
}

if (!hostAuthToken || hostAuthToken.length < 32) {
  throw new Error(
    'HOST_AUTH_TOKEN must be set to at least 32 characters',
  );
}

const sketchVisitorSecret = visitorSecret;
const sketchHostAuthToken = hostAuthToken;

const pool = new pg.Pool({
  connectionString,
});

const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: '/ws' });

const VISITOR_COOKIE = 'sketch_visitor';
const HOST_COOKIE = 'sketch_host';
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const HOST_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const cookieSecure = process.env.COOKIE_SECURE !== 'false';

interface BoardRow {
  id: string;
  width: number;
  height: number;
  cooldown_seconds: number;
  palette: string[];
}

interface PixelRow {
  x: number;
  y: number;
  color: string;
  revision: number;
}

interface CooldownRow {
  next_allowed_at: Date;
}

interface ChessGameRow {
  id: string;
  position_fen: string;
  status: ChessStatus;
  checkmate_side: ChessSide | null;
  revision: number;
}

function signVisitorId(visitorId: string): string {
  const signature = createHmac('sha256', sketchVisitorSecret)
    .update(visitorId)
    .digest('base64url');

  return `${visitorId}.${signature}`;
}

function verifyVisitorCookie(value: string | undefined): string | null {
  if (!value) {
    return null;
  }

  const separatorIndex = value.lastIndexOf('.');

  if (separatorIndex < 1) {
    return null;
  }

  const visitorId = value.slice(0, separatorIndex);
  const signature = value.slice(separatorIndex + 1);

  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(visitorId)
  ) {
    return null;
  }

  const expected = createHmac('sha256', sketchVisitorSecret)
    .update(visitorId)
    .digest('base64url');

  if (
    signature.length !== expected.length ||
    !timingSafeEqual(
      Buffer.from(signature, 'utf8'),
      Buffer.from(expected, 'utf8'),
    )
  ) {
    return null;
  }

  return visitorId;
}

function getVisitorId(req: Request, res: Response): string {
  const cookies = parseCookie(req.headers.cookie ?? '');
  const existingVisitorId = verifyVisitorCookie(cookies[VISITOR_COOKIE]);

  if (existingVisitorId) {
    return existingVisitorId;
  }

  const visitorId = randomUUID();
  const cookie = stringifySetCookie({
    name: VISITOR_COOKIE,
    value: signVisitorId(visitorId),
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure,
    path: '/',
    maxAge: COOKIE_MAX_AGE_SECONDS,
  });

  res.append('Set-Cookie', cookie);
  return visitorId;
}

function signHostCookie(): string {
  const signature = createHmac('sha256', sketchHostAuthToken)
    .update('host')
    .digest('base64url');

  return `host.${signature}`;
}

function verifyHostCookie(value: string | undefined): boolean {
  if (!value) {
    return false;
  }

  const separatorIndex = value.lastIndexOf('.');

  if (separatorIndex < 1) {
    return false;
  }

  const role = value.slice(0, separatorIndex);
  const signature = value.slice(separatorIndex + 1);

  if (role !== 'host') {
    return false;
  }

  const expected = createHmac('sha256', sketchHostAuthToken)
    .update(role)
    .digest('base64url');

  return (
    signature.length === expected.length &&
    timingSafeEqual(
      Buffer.from(signature, 'utf8'),
      Buffer.from(expected, 'utf8'),
    )
  );
}

function isHostRequest(req: Request): boolean {
  const cookies = parseCookie(req.headers.cookie ?? '');
  return verifyHostCookie(cookies[HOST_COOKIE]);
}

function isValidHostToken(token: unknown): token is string {
  if (typeof token !== 'string') {
    return false;
  }

  const provided = Buffer.from(token, 'utf8');
  const expected = Buffer.from(sketchHostAuthToken, 'utf8');

  return (
    provided.length === expected.length &&
    timingSafeEqual(provided, expected)
  );
}

function isValidBoardId(boardId: string): boolean {
  return /^[a-z0-9_-]{1,64}$/i.test(boardId);
}

function retryAfterSeconds(nextAllowedAt: Date): number {
  return Math.max(
    0,
    Math.ceil((nextAllowedAt.getTime() - Date.now()) / 1000),
  );
}

function broadcastPixelUpdate(pixel: {
  boardId: string;
  x: number;
  y: number;
  color: string;
  revision: number;
}) {
  const message = JSON.stringify({
    type: 'pixel-updated',
    ...pixel,
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function broadcastChessUpdate(game: {
  id: string;
  board: Array<ChessPiece | null>;
  turn: ChessSide;
  status: ChessStatus;
  checkmateSide: ChessSide | null;
  revision: number;
  legalMoves: Array<{ from: number; to: number }>;
}) {
  const message = JSON.stringify({
    type: 'chess-updated',
    game,
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send('connected');

  ws.on('message', (message) => {
    const text = message.toString('utf8');
    ws.send(`echo: ${text}`);
  });

  ws.on('error', (error) => {
    console.error('WebSocket error:', error);
  });
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.get('/api/posts', async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT id, title, body, created_at FROM posts ORDER BY id',
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Postgres query failed:', error);
    res.status(500).json({ error: 'Database query failed' });
  }
});

app.post('/api/host/auth', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { token?: unknown };

  if (!isValidHostToken(body.token)) {
    res.status(401).json({ error: 'Invalid host token' });
    return;
  }

  res.append(
    'Set-Cookie',
    stringifySetCookie({
      name: HOST_COOKIE,
      value: signHostCookie(),
      httpOnly: true,
      sameSite: 'strict',
      secure: cookieSecure,
      path: '/',
      maxAge: HOST_COOKIE_MAX_AGE_SECONDS,
    }),
  );
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});

function chessGameResponse(
  row: ChessGameRow,
  isHost: boolean,
) {
  const position = parseFen(row.position_fen);
  const legalMoves = getLegalMoves(position).map(({ from, to }) => ({
    from,
    to,
  }));

  return {
    game: {
      id: row.id,
      board: position.board,
      turn: position.turn,
      status: row.status,
      checkmateSide: row.checkmate_side,
      revision: row.revision,
      legalMoves,
    },
    host: isHost,
  };
}

app.get('/api/chess-game', async (req: Request, res: Response) => {
  const gameId =
    typeof req.query.id === 'string' ? req.query.id : 'main';

  if (!isValidBoardId(gameId)) {
    res.status(400).json({ error: 'Invalid game ID' });
    return;
  }

  try {
    const result = await pool.query<ChessGameRow>(
      `SELECT id, position_fen, status, checkmate_side,
              revision::INTEGER
       FROM chess_games
       WHERE id = $1`,
      [gameId],
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Chess game not found' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(chessGameResponse(result.rows[0], isHostRequest(req)));
  } catch (error) {
    console.error('Chess game load failed:', error);
    res.status(500).json({ error: 'Could not load chess game' });
  }
});

app.post('/api/chess-game/moves', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    gameId?: unknown;
    from?: unknown;
    to?: unknown;
    promotion?: unknown;
  };

  if (
    typeof body.gameId !== 'string' ||
    !isValidBoardId(body.gameId) ||
    typeof body.from !== 'string' ||
    typeof body.to !== 'string' ||
    (body.promotion !== undefined &&
      (typeof body.promotion !== 'string' ||
        !['q', 'r', 'b', 'n'].includes(body.promotion)))
  ) {
    res.status(400).json({ error: 'Invalid chess move' });
    return;
  }

  const from = parseSquare(body.from);
  const to = parseSquare(body.to);

  if (from === null || to === null) {
    res.status(400).json({ error: 'Invalid chess square' });
    return;
  }

  const isHost = isHostRequest(req);
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;

    const gameResult = await client.query<ChessGameRow>(
      `SELECT id, position_fen, status, checkmate_side,
              revision::INTEGER
       FROM chess_games
       WHERE id = $1
       FOR UPDATE`,
      [body.gameId],
    );

    if (gameResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(404).json({ error: 'Chess game not found' });
      return;
    }

    const game = gameResult.rows[0];

    if (game.status !== 'active') {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(409).json({
        error: 'game-over',
        status: game.status,
        checkmateSide: game.checkmate_side,
      });
      return;
    }

    const position = parseFen(game.position_fen);
    const allowedSide = isHost ? 'b' : 'w';

    if (position.turn !== allowedSide) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(403).json({
        error: isHost
          ? 'Host can only move black pieces'
          : 'Visitors can only move white pieces',
      });
      return;
    }

    const movingPiece = position.board[from];
    const targetRow = Math.floor(to / 8);
    const isPawnPromotion =
      movingPiece?.toLowerCase() === 'p' &&
      (targetRow === 0 || targetRow === 7);
    const promotion = body.promotion ?? 'q';
    const promotionPiece = isPawnPromotion
      ? ((
          position.turn === 'w'
            ? promotion.toUpperCase()
            : promotion
        ) as ChessPiece)
      : undefined;

    const moveResult = makeLegalMove(position, {
      from,
      to,
      promotion: promotionPiece,
    });

    if (!moveResult) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(400).json({ error: 'Illegal chess move' });
      return;
    }

    const updateResult = await client.query<ChessGameRow>(
      `UPDATE chess_games
       SET position_fen = $2,
           status = $3,
           checkmate_side = $4,
           revision = revision + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, position_fen, status, checkmate_side,
                 revision::INTEGER`,
      [
        game.id,
        serializeFen(moveResult.position),
        moveResult.status,
        moveResult.checkmateSide,
      ],
    );

    await client.query('COMMIT');
    transactionStarted = false;

    const response = chessGameResponse(updateResult.rows[0], isHost);
    broadcastChessUpdate(response.game);
    res.json(response);
  } catch (error) {
    if (transactionStarted) {
      await client.query('ROLLBACK');
    }

    console.error('Chess move failed:', error);
    res.status(500).json({ error: 'Could not make chess move' });
  } finally {
    client.release();
  }
});

app.post('/api/chess-game/reset', async (req: Request, res: Response) => {
  if (!isHostRequest(req)) {
    res.status(403).json({ error: 'Host authentication required' });
    return;
  }

  const gameId =
    typeof req.body?.gameId === 'string' ? req.body.gameId : 'main';

  if (!isValidBoardId(gameId)) {
    res.status(400).json({ error: 'Invalid game ID' });
    return;
  }

  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;

    const result = await client.query<ChessGameRow>(
      `UPDATE chess_games
       SET position_fen = $2,
           status = 'active',
           checkmate_side = NULL,
           revision = revision + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, position_fen, status, checkmate_side,
                 revision::INTEGER`,
      [gameId, INITIAL_CHESS_FEN],
    );

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(404).json({ error: 'Chess game not found' });
      return;
    }

    await client.query('COMMIT');
    transactionStarted = false;

    const response = chessGameResponse(result.rows[0], true);
    broadcastChessUpdate(response.game);
    res.json(response);
  } catch (error) {
    if (transactionStarted) {
      await client.query('ROLLBACK');
    }

    console.error('Chess reset failed:', error);
    res.status(500).json({ error: 'Could not reset chess game' });
  } finally {
    client.release();
  }
});

app.get('/api/sketch-board', async (req: Request, res: Response) => {
  const boardId =
    typeof req.query.board === 'string' ? req.query.board : 'main';

  if (!isValidBoardId(boardId)) {
    res.status(400).json({ error: 'Invalid board ID' });
    return;
  }

  const visitorId = getVisitorId(req, res);
  const isHost = isHostRequest(req);

  try {
    const boardResult = await pool.query<BoardRow>(
      `SELECT id, width, height, cooldown_seconds, palette
       FROM sketch_boards
       WHERE id = $1`,
      [boardId],
    );

    if (boardResult.rows.length === 0) {
      res.status(404).json({ error: 'Board not found' });
      return;
    }

    const [pixelsResult, cooldownResult] = await Promise.all([
      pool.query<PixelRow>(
        `SELECT x, y, color, revision::INTEGER
         FROM sketch_pixels
         WHERE board_id = $1
         ORDER BY y, x`,
        [boardId],
      ),
      isHost
        ? Promise.resolve({ rows: [] as CooldownRow[] })
        : pool.query<CooldownRow>(
          `SELECT next_allowed_at
           FROM sketch_draw_cooldowns
           WHERE board_id = $1
             AND visitor_id = $2
             AND next_allowed_at > NOW()`,
          [boardId, visitorId],
        ),
    ]);

    const board = boardResult.rows[0];
    const cooldown = cooldownResult.rows[0];

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      board: {
        id: board.id,
        width: board.width,
        height: board.height,
        cooldownSeconds: board.cooldown_seconds,
        palette: board.palette,
      },
      pixels: pixelsResult.rows,
      host: isHost,
      cooldown: {
        retryAfterSeconds: cooldown
          ? retryAfterSeconds(cooldown.next_allowed_at)
          : 0,
      },
    });
  } catch (error) {
    console.error('Sketch board load failed:', error);
    res.status(500).json({ error: 'Could not load sketch board' });
  }
});

app.post('/api/sketch-board/pixels', async (req: Request, res: Response) => {
  const body = req.body as {
    boardId?: unknown;
    x?: unknown;
    y?: unknown;
    color?: unknown;
  };

  if (
    typeof body.boardId !== 'string' ||
    !isValidBoardId(body.boardId) ||
    typeof body.x !== 'number' ||
    !Number.isInteger(body.x) ||
    typeof body.y !== 'number' ||
    !Number.isInteger(body.y) ||
    typeof body.color !== 'string'
  ) {
    res.status(400).json({ error: 'Invalid pixel update' });
    return;
  }

  const visitorId = getVisitorId(req, res);
  const isHost = isHostRequest(req);
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;

    const boardResult = await client.query<BoardRow>(
      `SELECT id, width, height, cooldown_seconds, palette
       FROM sketch_boards
       WHERE id = $1
       FOR SHARE`,
      [body.boardId],
    );

    if (boardResult.rows.length === 0) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(404).json({ error: 'Board not found' });
      return;
    }

    const board = boardResult.rows[0];

    if (
      body.x < 0 ||
      body.x >= board.width ||
      body.y < 0 ||
      body.y >= board.height ||
      !board.palette.includes(body.color)
    ) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      res.status(400).json({ error: 'Pixel is outside the board or palette' });
      return;
    }

    if (!isHost) {
      const cooldownResult = await client.query<CooldownRow>(
        `INSERT INTO sketch_draw_cooldowns (
           board_id,
           visitor_id,
           next_allowed_at,
           last_draw_at
         )
         VALUES (
           $1,
           $2,
           NOW() + ($3::INTEGER * INTERVAL '1 second'),
           NOW()
         )
         ON CONFLICT (board_id, visitor_id)
         DO UPDATE SET
           next_allowed_at =
             NOW() + ($3::INTEGER * INTERVAL '1 second'),
           last_draw_at = NOW()
         WHERE sketch_draw_cooldowns.next_allowed_at <= NOW()
         RETURNING next_allowed_at`,
        [board.id, visitorId, board.cooldown_seconds],
      );

      if (cooldownResult.rows.length === 0) {
        const existingCooldown = await client.query<CooldownRow>(
          `SELECT next_allowed_at
           FROM sketch_draw_cooldowns
           WHERE board_id = $1
             AND visitor_id = $2`,
          [board.id, visitorId],
        );

        await client.query('ROLLBACK');
        transactionStarted = false;

        const nextAllowedAt = existingCooldown.rows[0]?.next_allowed_at;
        res.status(429).json({
          error: 'cooldown',
          retryAfterSeconds: nextAllowedAt
            ? retryAfterSeconds(nextAllowedAt)
            : board.cooldown_seconds,
        });
        return;
      }
    }

    const pixelResult = await client.query<
      PixelRow & { board_id: string }
    >(
      `INSERT INTO sketch_pixels (
         board_id,
         x,
         y,
         color,
         visitor_id,
         revision,
         updated_at
       )
       VALUES ($1, $2, $3, $4, $5, 1, NOW())
       ON CONFLICT (board_id, x, y)
       DO UPDATE SET
         color = EXCLUDED.color,
         visitor_id = EXCLUDED.visitor_id,
         revision = sketch_pixels.revision + 1,
         updated_at = NOW()
       RETURNING board_id, x, y, color, revision::INTEGER`,
      [board.id, body.x, body.y, body.color, visitorId],
    );

    await client.query('COMMIT');
    transactionStarted = false;

    const pixel = pixelResult.rows[0];
    const update = {
      boardId: pixel.board_id,
      x: pixel.x,
      y: pixel.y,
      color: pixel.color,
      revision: pixel.revision,
    };

    broadcastPixelUpdate(update);

    res.json({
      pixel: update,
      host: isHost,
      cooldown: {
        retryAfterSeconds: isHost ? 0 : board.cooldown_seconds,
      },
    });
  } catch (error) {
    if (transactionStarted) {
      await client.query('ROLLBACK');
    }

    console.error('Sketch pixel update failed:', error);
    res.status(500).json({ error: 'Could not update pixel' });
  } finally {
    client.release();
  }
});

const distPath = fileURLToPath(new URL('../dist', import.meta.url));

app.use(express.static(distPath));

const port = Number(process.env.PORT ?? 3000);

server.listen(port, () => {
  console.log(`Server is listening on port ${port}`);
});
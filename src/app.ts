import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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
import {
  getTmdbMovie,
  searchTmdbMovies,
  TmdbApiError,
  TmdbConfigurationError,
} from './tmdb.js';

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
const recommendedMovieKeys = new Set<string>();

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

interface MovieRecommendationRow {
  id: string;
  tmdb_id: number;
  title: string;
  release_year: number | null;
  poster_path: string | null;
  overview: string;
  tmdb_url: string;
  recommended_at: Date;
  popularity: number | null;
  recommendation_count: number;
  total_count: number;
  total_recommendations: number;
}

interface TelemetryRow {
  chess_moves_total: number;
  squares_colored_total: number;
  movie_recommendations_total: number;
  unique_movies_recommended: number;
  most_recommended_tmdb_id: number | null;
  most_recommended_title: string | null;
  most_recommended_count: number;
  updated_at: Date;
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

function broadcastSketchBoardClear(boardId: string) {
  const message = JSON.stringify({
    type: 'sketch-board-cleared',
    boardId,
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function broadcastMovieRecommendation(recommendation: {
  tmdbId: number;
  title: string;
  releaseYear: number | null;
  posterUrl: string | null;
  overview: string;
  tmdbUrl: string;
  popularity: number | null;
  recommendedAt: Date;
  recommendationCount: number;
}) {
  const message = JSON.stringify({
    type: 'movie-recommended',
    recommendation,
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

function telemetryResponse(row: TelemetryRow) {
  return {
    chessMovesTotal: Number(row.chess_moves_total),
    squaresColoredTotal: Number(row.squares_colored_total),
    movieRecommendationsTotal: Number(
      row.movie_recommendations_total,
    ),
    uniqueMoviesRecommended: Number(row.unique_movies_recommended),
    mostRecommendedMovie:
      row.most_recommended_tmdb_id === null
        ? null
        : {
          tmdbId: row.most_recommended_tmdb_id,
          title: row.most_recommended_title,
          recommendationCount: Number(
            row.most_recommended_count,
          ),
        },
    updatedAt: row.updated_at,
  };
}

function broadcastTelemetryUpdate(row: TelemetryRow) {
  const message = JSON.stringify({
    type: 'telemetry-updated',
    telemetry: telemetryResponse(row),
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function broadcastViewerCount() {
  const message = JSON.stringify({
    type: 'viewer-count',
    viewerCount: wss.clients.size,
  });

  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

wss.on('connection', (ws) => {
  ws.send('connected');
  broadcastViewerCount();

  ws.on('message', (message) => {
    const text = message.toString('utf8');
    ws.send(`echo: ${text}`);
  });

  ws.on('error', (error) => {
    console.error('WebSocket error:', error);
  });

  ws.on('close', () => {
    broadcastViewerCount();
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

app.get('/api/telemetry', async (_req: Request, res: Response) => {
  if (!isHostRequest(_req)) {
    res.status(403).json({ error: 'Host authentication required' });
    return;
  }

  try {
    const result = await pool.query<TelemetryRow>(
      `SELECT chess_moves_total, squares_colored_total,
              movie_recommendations_total, unique_movies_recommended,
              most_recommended_tmdb_id, most_recommended_title,
              most_recommended_count, updated_at
       FROM widget_telemetry
       WHERE id = 1`,
    );

    if (result.rows.length === 0) {
      res.status(404).json({ error: 'Telemetry not found' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      telemetry: telemetryResponse(result.rows[0]),
      viewerCount: wss.clients.size,
    });
  } catch (error) {
    console.error('Telemetry load failed:', error);
    res.status(500).json({ error: 'Could not load telemetry' });
  }
});

app.get('/api/tmdb/search', async (req: Request, res: Response) => {
  const query =
    typeof req.query.query === 'string'
      ? req.query.query.trim()
      : '';

  if (query.length < 2 || query.length > 100) {
    res.status(400).json({
      error: 'Search query must contain 2 to 100 characters',
    });
    return;
  }

  try {
    const movies = await searchTmdbMovies(query);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ movies });
  } catch (error) {
    if (error instanceof TmdbConfigurationError) {
      res.status(503).json({
        error: 'TMDB credentials are not configured',
      });
      return;
    }

    if (error instanceof TmdbApiError) {
      console.error('TMDB search failed:', error.message);
      res.status(502).json({ error: 'TMDB search failed' });
      return;
    }

    console.error('TMDB search failed:', error);
    res.status(500).json({ error: 'TMDB search failed' });
  }
});

app.post('/api/movie-recommendations', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { tmdbId?: unknown };

  if (
    typeof body.tmdbId !== 'number' ||
    !Number.isInteger(body.tmdbId) ||
    body.tmdbId <= 0
  ) {
    res.status(400).json({ error: 'Invalid TMDB movie ID' });
    return;
  }

  const visitorId = getVisitorId(req, res);
  const recommendationKey = `${visitorId}:${body.tmdbId}`;

  if (recommendedMovieKeys.has(recommendationKey)) {
    res.status(409).json({ error: 'already-recommended' });
    return;
  }

  recommendedMovieKeys.add(recommendationKey);

  try {
    const movie = await getTmdbMovie(body.tmdbId);
    const result = await pool.query<MovieRecommendationRow>(
      `INSERT INTO movie_recommendations (
         tmdb_id,
         title,
         release_year,
         poster_path,
         overview,
         tmdb_url,
         popularity
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, tmdb_id, title, release_year, poster_path,
                 overview, tmdb_url, popularity, recommended_at`,
      [
        movie.tmdbId,
        movie.title,
        movie.releaseYear,
        movie.posterUrl
          ? new URL(movie.posterUrl).pathname.replace('/t/p/w342', '')
          : null,
        movie.overview,
        movie.tmdbUrl,
        movie.popularity,
      ],
    );

    const row = result.rows[0];
    const countResult = await pool.query<{ recommendation_count: number }>(
      `SELECT COUNT(*)::INTEGER AS recommendation_count
       FROM movie_recommendations
       WHERE tmdb_id = $1`,
      [row.tmdb_id],
    );
    const telemetryResult = await pool.query<TelemetryRow>(
      `UPDATE widget_telemetry
       SET movie_recommendations_total =
             movie_recommendations_total + 1,
           unique_movies_recommended =
             unique_movies_recommended +
             CASE WHEN $3 = 1 THEN 1 ELSE 0 END,
           most_recommended_tmdb_id =
             CASE
               WHEN $3 > most_recommended_count THEN $1
               ELSE most_recommended_tmdb_id
             END,
           most_recommended_title =
             CASE
               WHEN $3 > most_recommended_count THEN $2
               ELSE most_recommended_title
             END,
           most_recommended_count =
             GREATEST(most_recommended_count, $3),
           updated_at = NOW()
       WHERE id = 1
       RETURNING chess_moves_total, squares_colored_total,
                 movie_recommendations_total,
                 unique_movies_recommended,
                 most_recommended_tmdb_id,
                 most_recommended_title,
                 most_recommended_count,
                 updated_at`,
      [
        row.tmdb_id,
        row.title,
        countResult.rows[0].recommendation_count,
      ],
    );
    const recommendation = {
      id: row.id,
      tmdbId: row.tmdb_id,
      title: row.title,
      releaseYear: row.release_year,
      posterUrl: row.poster_path
        ? `https://image.tmdb.org/t/p/w342${row.poster_path}`
        : null,
      overview: row.overview,
      tmdbUrl: row.tmdb_url,
      popularity: row.popularity,
      recommendedAt: row.recommended_at,
      recommendationCount: countResult.rows[0].recommendation_count,
    };

    broadcastMovieRecommendation(recommendation);
    broadcastTelemetryUpdate(telemetryResult.rows[0]);
    res.status(201).json({ recommendation });
  } catch (error) {
    recommendedMovieKeys.delete(recommendationKey);

    if (error instanceof TmdbConfigurationError) {
      res.status(503).json({
        error: 'TMDB credentials are not configured',
      });
      return;
    }

    if (error instanceof TmdbApiError) {
      console.error('TMDB movie lookup failed:', error.message);
      res.status(502).json({ error: 'TMDB movie lookup failed' });
      return;
    }

    console.error('Movie recommendation failed:', error);
    res.status(500).json({ error: 'Could not recommend movie' });
  }
});

app.get('/api/movie-recommendations', async (req: Request, res: Response) => {
  if (!isHostRequest(req)) {
    res.status(403).json({ error: 'Host authentication required' });
    return;
  }

  const page = Number(req.query.page ?? 1);
  const perPage = Number(req.query.perPage ?? 10);
  const sort =
    typeof req.query.sort === 'string'
      ? req.query.sort
      : 'recent';

  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(perPage) ||
    perPage < 1 ||
    perPage > 50 ||
    ![
      'recent',
      'title-asc',
      'title-desc',
      'popularity-desc',
      'popularity-asc',
      'times-recommended',
    ].includes(sort)
  ) {
    res.status(400).json({ error: 'Invalid pagination' });
    return;
  }

  const sortClause =
    sort === 'title-asc'
      ? 'title ASC'
      : sort === 'title-desc'
        ? 'title DESC'
        : sort === 'popularity-desc'
          ? 'popularity DESC NULLS LAST'
          : sort === 'popularity-asc'
            ? 'popularity ASC NULLS LAST'
            : sort === 'times-recommended'
              ? 'recommendation_count DESC'
              : 'recommended_at DESC';

  try {
    const result = await pool.query<MovieRecommendationRow>(
      `WITH grouped AS (
         SELECT tmdb_id,
                (array_agg(title ORDER BY recommended_at DESC, id DESC))[1]
                  AS title,
                (array_agg(release_year ORDER BY recommended_at DESC, id DESC))[1]
                  AS release_year,
                (array_agg(poster_path ORDER BY recommended_at DESC, id DESC))[1]
                  AS poster_path,
                (array_agg(overview ORDER BY recommended_at DESC, id DESC))[1]
                  AS overview,
                (array_agg(tmdb_url ORDER BY recommended_at DESC, id DESC))[1]
                  AS tmdb_url,
                (array_agg(popularity ORDER BY recommended_at DESC, id DESC))[1]
                  AS popularity,
                MAX(recommended_at) AS recommended_at,
                COUNT(*)::INTEGER AS recommendation_count
         FROM movie_recommendations
         GROUP BY tmdb_id
       ),
       paged AS (
         SELECT grouped.*,
                COUNT(*) OVER()::INTEGER AS total_count,
                SUM(recommendation_count) OVER()::INTEGER
                  AS total_recommendations
         FROM grouped
       )
       SELECT tmdb_id, title, release_year, poster_path,
              overview, tmdb_url, recommended_at, popularity,
              recommendation_count, total_count,
              total_recommendations
       FROM paged
       ORDER BY ${sortClause}
       LIMIT $1
       OFFSET $2`,
      [perPage, (page - 1) * perPage],
    );

    const totalCount = result.rows[0]?.total_count ?? 0;
    const totalRecommendations =
      result.rows[0]?.total_recommendations ?? 0;
    const recommendations = result.rows.map((row) => ({
      tmdbId: row.tmdb_id,
      title: row.title,
      releaseYear: row.release_year,
      posterUrl: row.poster_path
        ? `https://image.tmdb.org/t/p/w342${row.poster_path}`
        : null,
      overview: row.overview,
      tmdbUrl: row.tmdb_url,
      recommendedAt: row.recommended_at,
      popularity: row.popularity,
      recommendationCount: row.recommendation_count,
    }));

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      recommendations,
      pagination: {
        page,
        perPage,
        totalCount,
        totalPages: Math.ceil(totalCount / perPage),
        totalRecommendations,
      },
    });
  } catch (error) {
    console.error('Movie recommendations load failed:', error);
    res.status(500).json({ error: 'Could not load recommendations' });
  }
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
    const telemetryResult = await client.query<TelemetryRow>(
      `UPDATE widget_telemetry
       SET chess_moves_total = chess_moves_total + 1,
           updated_at = NOW()
       WHERE id = 1
       RETURNING chess_moves_total, squares_colored_total,
                 movie_recommendations_total,
                 unique_movies_recommended,
                 most_recommended_tmdb_id,
                 most_recommended_title,
                 most_recommended_count,
                 updated_at`,
    );

    await client.query('COMMIT');
    transactionStarted = false;

    const response = chessGameResponse(updateResult.rows[0], isHost);
    broadcastChessUpdate(response.game);
    broadcastTelemetryUpdate(telemetryResult.rows[0]);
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
    const telemetryResult = await client.query<TelemetryRow>(
      `UPDATE widget_telemetry
       SET squares_colored_total = squares_colored_total + 1,
           updated_at = NOW()
       WHERE id = 1
       RETURNING chess_moves_total, squares_colored_total,
                 movie_recommendations_total,
                 unique_movies_recommended,
                 most_recommended_tmdb_id,
                 most_recommended_title,
                 most_recommended_count,
                 updated_at`,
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
    broadcastTelemetryUpdate(telemetryResult.rows[0]);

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

app.post('/api/sketch-board/clear', async (req: Request, res: Response) => {
  if (!isHostRequest(req)) {
    res.status(403).json({ error: 'Host authentication required' });
    return;
  }

  const boardId =
    typeof req.body?.boardId === 'string' ? req.body.boardId : 'main';

  if (!isValidBoardId(boardId)) {
    res.status(400).json({ error: 'Invalid board ID' });
    return;
  }

  try {
    const result = await pool.query(
      `DELETE FROM sketch_pixels
       WHERE board_id = $1
       RETURNING board_id`,
      [boardId],
    );

    if (result.rows.length === 0) {
      const boardResult = await pool.query(
        `SELECT id FROM sketch_boards WHERE id = $1`,
        [boardId],
      );

      if (boardResult.rows.length === 0) {
        res.status(404).json({ error: 'Board not found' });
        return;
      }
    }

    broadcastSketchBoardClear(boardId);
    res.json({ ok: true, boardId });
  } catch (error) {
    console.error('Sketch board clear failed:', error);
    res.status(500).json({ error: 'Could not clear sketch board' });
  }
});

const distPath = fileURLToPath(new URL('../dist', import.meta.url));

app.use(express.static(distPath));

const port = Number(process.env.PORT ?? 3000);

export function startServer() {
  server.listen(port, () => {
    console.log(`Server is listening on port ${port}`);
  });
}

export { app, pool, server };

const entryPoint = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : null;

if (entryPoint === import.meta.url) {
  startServer();
}
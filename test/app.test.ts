import assert from 'node:assert/strict';
import { after, before, describe, test, mock } from 'node:test';
import pg from 'pg';
import {
  INITIAL_CHESS_FEN,
  parseFen,
} from '../src/chess.ts';
import {
  parseThemeCookie,
  themeCookieString,
} from '../src/theme.ts';

const originalFetch = globalThis.fetch;
const hostToken = 'host-auth-token-0123456789abcdef';
const telemetryRow = {
  chess_moves_total: 4,
  squares_colored_total: 17,
  movie_recommendations_total: 8,
  unique_movies_recommended: 5,
  most_recommended_tmdb_id: 550,
  most_recommended_title: 'Fight Club',
  most_recommended_count: 3,
  updated_at: new Date('2026-12-17T08:03:33.307Z'),
};

let baseUrl = '';
let server: {
  listen: (
    port: number,
    host: string,
    callback: () => void,
  ) => void;
  close: (callback: () => void) => void;
  address: () => { port: number } | string | null;
};
let pool: { end: () => Promise<void> };
let hostCookie = '';

function queryStub(text: string) {
  if (text.includes('FROM widget_telemetry')) {
    return { rows: [telemetryRow], rowCount: 1 };
  }

  if (text.includes('FROM chess_games')) {
    return {
      rows: [{
        id: 'main',
        position_fen: INITIAL_CHESS_FEN,
        status: 'active',
        checkmate_side: null,
        revision: 1,
      }],
      rowCount: 1,
    };
  }

  if (text.includes('FROM sketch_boards')) {
    return {
      rows: [{
        id: 'main',
        width: 32,
        height: 32,
        cooldown_seconds: 5,
        palette: ['#ffffff', '#000000'],
      }],
      rowCount: 1,
    };
  }

  if (text.includes('FROM sketch_pixels')) {
    return {
      rows: [{
        x: 5,
        y: 7,
        color: '#000000',
        revision: 1,
      }],
      rowCount: 1,
    };
  }

  if (text.includes('FROM sketch_draw_cooldowns')) {
    return { rows: [], rowCount: 0 };
  }

  if (text.includes('WITH grouped AS')) {
    return {
      rows: [{
        tmdb_id: 550,
        title: 'Fight Club',
        release_year: 1999,
        poster_path: '/fight-club.jpg',
        overview: 'Test overview',
        tmdb_url: 'https://www.themoviedb.org/movie/550',
        recommended_at: new Date('2026-12-17T08:03:33.307Z'),
        popularity: 44.8655,
        recommendation_count: 2,
        total_count: 1,
        total_recommendations: 2,
      }],
      rowCount: 1,
    };
  }

  if (text.includes('INSERT INTO movie_recommendations')) {
    return {
      rows: [{
        id: '20',
        tmdb_id: 550,
        title: 'Fight Club',
        release_year: 1999,
        poster_path: '/fight-club.jpg',
        overview: 'Test overview',
        tmdb_url: 'https://www.themoviedb.org/movie/550',
        popularity: 44.8655,
        recommended_at: new Date('2026-12-17T08:03:33.307Z'),
      }],
      rowCount: 1,
    };
  }

  if (text.includes('SELECT COUNT(*)::INTEGER AS recommendation_count')) {
    return { rows: [{ recommendation_count: 1 }], rowCount: 1 };
  }

  if (text.includes('UPDATE widget_telemetry')) {
    return { rows: [telemetryRow], rowCount: 1 };
  }

  throw new Error(`Unexpected query in test: ${text}`);
}

async function apiRequest(path: string, init?: RequestInit) {
  return originalFetch(`${baseUrl}${path}`, init);
}

before(async () => {
  process.env.DATABASE_URL =
    'postgresql://test:test@localhost:5432/test';
  process.env.SKETCH_VISITOR_SECRET =
    '0123456789abcdef0123456789abcdef';
  process.env.HOST_AUTH_TOKEN =
    'host-auth-token-0123456789abcdef';
  process.env.COOKIE_SECURE = 'false';

  mock.method(
    pg.Pool.prototype,
    'query',
    async (text: string) => queryStub(text),
  );

  mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request) => {
      const url = String(input);

      if (url.includes('/3/search/movie')) {
        return Response.json({
          results: [{
            id: 550,
            title: 'Fight Club',
            release_date: '1999-10-15',
            poster_path: '/fight-club.jpg',
            overview: 'Test overview',
          }],
        });
      }

      if (url.includes('/3/movie/550')) {
        return Response.json({
          id: 550,
          title: 'Fight Club',
          release_date: '1999-10-15',
          poster_path: '/fight-club.jpg',
          overview: 'Test overview',
          popularity: 44.8655,
        });
      }

      throw new Error(`Unexpected TMDB request: ${url}`);
    },
  );

  const appModule = await import('../src/app.ts');
  server = appModule.server;
  pool = appModule.pool;

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await pool.end();
  mock.restoreAll();
});

describe('host authentication and dedicated host view', () => {
  test('rejects invalid host tokens', async () => {
    const response = await apiRequest('/api/host/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-token' }),
    });

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: 'Invalid host token',
    });
  });

  test('authenticates the host and exposes host telemetry', async () => {
    const authResponse = await apiRequest('/api/host/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: hostToken }),
    });

    assert.equal(authResponse.status, 200);
    assert.deepEqual(await authResponse.json(), { ok: true });

    const setCookie = authResponse.headers.get('set-cookie');
    assert.ok(setCookie);
    hostCookie = setCookie.split(';')[0];

    const publicResponse = await apiRequest('/api/telemetry');
    assert.equal(publicResponse.status, 403);

    const hostResponse = await apiRequest('/api/telemetry', {
      headers: { Cookie: hostCookie },
    });
    assert.equal(hostResponse.status, 200);

    const data = await hostResponse.json();
    assert.equal(data.telemetry.chessMovesTotal, 4);
    assert.equal(data.telemetry.squaresColoredTotal, 17);
    assert.equal(data.telemetry.mostRecommendedMovie.title, 'Fight Club');
    assert.equal(typeof data.viewerCount, 'number');
  });
});

describe('visitor theme preference', () => {
  test('parses and serializes light/dark theme cookies', () => {
    assert.equal(parseThemeCookie('site_theme=dark'), 'dark');
    assert.equal(
      parseThemeCookie('other=value; site_theme=light'),
      'light',
    );
    assert.equal(parseThemeCookie('other=value'), null);
    assert.equal(
      themeCookieString('dark'),
      'site_theme=dark; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});

describe('widget API functionality', () => {
  test('returns chess game state', async () => {
    const response = await apiRequest('/api/chess-game?id=main');
    assert.equal(response.status, 200);

    const data = await response.json();
    assert.equal(data.game.id, 'main');
    assert.equal(data.game.turn, 'w');
    assert.equal(data.game.status, 'active');
    assert.equal(parseFen(INITIAL_CHESS_FEN).board.length, 64);
  });

  test('returns sketch-board state', async () => {
    const response = await apiRequest('/api/sketch-board?board=main');
    assert.equal(response.status, 200);

    const data = await response.json();
    assert.equal(data.board.width, 32);
    assert.equal(data.pixels[0].x, 5);
    assert.equal(data.cooldown.retryAfterSeconds, 0);
  });

  test('returns TMDB search results', async () => {
    const response = await apiRequest(
      '/api/tmdb/search?query=fight',
    );
    assert.equal(response.status, 200);

    const data = await response.json();
    assert.equal(data.movies[0].tmdbId, 550);
    assert.equal(data.movies[0].title, 'Fight Club');
  });

  test('adds a movie recommendation', async () => {
    const response = await apiRequest('/api/movie-recommendations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tmdbId: 550 }),
    });

    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.recommendation.tmdbId, 550);
    assert.equal(data.recommendation.title, 'Fight Club');
    assert.equal(data.recommendation.recommendationCount, 1);
  });

  test('returns host movie recommendations', async () => {
    const response = await apiRequest(
      '/api/movie-recommendations?page=1&perPage=10&sort=recent',
      { headers: { Cookie: hostCookie } },
    );

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.recommendations[0].tmdbId, 550);
    assert.equal(data.pagination.totalRecommendations, 2);
  });
});

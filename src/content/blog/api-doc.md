---
title: 'API Documentation'
description: 'Documentation of the API created for this site.'
pubDate: 'Dec 17 2026'
heroImage: '../../assets/blog-placeholder-3.jpg'
---

This post documents the HTTP routes exposed by `src/app.ts`. The server uses JSON request bodies where applicable and returns JSON responses.

## `GET /api/health`

Checks that the Express server is running.

### Request

No request body or query parameters.

```http
GET /api/health
```

### Response

```json
{
  "ok": true
}
```

### Example

```sh
curl https://localhost/api/health
```

Output:

```json
{"ok":true}
```

## `GET /api/posts`

Reads the `posts` table from Postgres in ascending ID order.

### Request

No request body or query parameters.

```http
GET /api/posts
```

### Response

An array of posts:

```json
[
  {
    "id": "1",
    "title": "First post",
    "body": "Created by the database migration.",
    "created_at": "2026-12-14T03:07:42.272Z"
  }
]
```

On a database error, the route returns HTTP 500:

```json
{
  "error": "Database query failed"
}
```

### Example

```sh
curl https://localhost/api/posts
```

## `POST /api/host/auth`

Authenticates the host by checking a secret token. A successful request sets a signed, HTTP-only `sketch_host` cookie that is used by host-only routes.

### Request

```json
{
  "token": "YOUR_HOST_AUTH_TOKEN"
}
```

### Response

```json
{
  "ok": true
}
```

The response also sets a `Set-Cookie` header for `sketch_host`.

An invalid token returns HTTP 401:

```json
{
  "error": "Invalid host token"
}
```

### Example

```sh
curl -X POST https://localhost/api/host/auth \
  -H 'Content-Type: application/json' \
  -d '{"token":"YOUR_HOST_AUTH_TOKEN"}'
```

## `GET /api/tmdb/search`

Searches TMDB for movies and returns the five most relevant results.

### Request

The `query` parameter must contain between 2 and 100 characters.

```http
GET /api/tmdb/search?query=fight
```

### Response

```json
{
  "movies": [
    {
      "tmdbId": 550,
      "title": "Fight Club",
      "releaseYear": 1999,
      "posterUrl": "https://image.tmdb.org/t/p/w342/...jpg",
      "overview": "A ticking-time-bomb insomniac...",
      "tmdbUrl": "https://www.themoviedb.org/movie/550",
      "popularity": null
    }
  ]
}
```

The search route returns HTTP 400 for an invalid query, HTTP 503 when TMDB credentials are missing, and HTTP 502 when TMDB returns an error.

### Example

```sh
curl 'https://localhost/api/tmdb/search?query=fight'
```

## `GET /api/telemetry`

Returns aggregate widget metrics and the current number of WebSocket
connections. This route is host-only.

### Request

No request body or query parameters. The host cookie must be present.

```http
GET /api/telemetry
```

### Response

```json
{
  "telemetry": {
    "chessMovesTotal": 42,
    "squaresColoredTotal": 17,
    "movieRecommendationsTotal": 8,
    "uniqueMoviesRecommended": 5,
    "mostRecommendedMovie": {
      "tmdbId": 550,
      "title": "Fight Club",
      "recommendationCount": 3
    },
    "updatedAt": "2026-12-17T08:03:33.307Z"
  },
  "viewerCount": 4
}
```

The server also broadcasts `viewer-count` and `telemetry-updated` WebSocket
messages. `viewer-count` contains the current number of connected WebSocket
clients. `telemetry-updated` contains the same telemetry object returned by
this route.

### Example

```sh
curl https://localhost/api/telemetry
```

## `POST /api/movie-recommendations`

Adds an anonymous movie recommendation. The server verifies the TMDB movie ID, reads current movie details, and stores the recommendation in Postgres.

The existing anonymous visitor cookie prevents the same visitor from recommending the same movie twice during the server process.

### Request

```json
{
  "tmdbId": 550
}
```

### Response

HTTP 201:

```json
{
  "recommendation": {
    "id": "20",
    "tmdbId": 550,
    "title": "Fight Club",
    "releaseYear": 1999,
    "posterUrl": "https://image.tmdb.org/t/p/w342/...jpg",
    "overview": "A ticking-time-bomb insomniac...",
    "tmdbUrl": "https://www.themoviedb.org/movie/550",
    "popularity": 44.8655,
    "recommendedAt": "2026-12-17T08:03:33.307Z",
    "recommendationCount": 1
  }
}
```

A repeated recommendation by the same anonymous visitor returns HTTP 409:

```json
{
  "error": "already-recommended"
}
```

After a successful insert, the server broadcasts a `movie-recommended`
WebSocket message to connected browsers. Host browsers use it to update their
recommendation list without refreshing or changing the selected sort:

```json
{
  "type": "movie-recommended",
  "recommendation": {
    "tmdbId": 550,
    "title": "Fight Club",
    "releaseYear": 1999,
    "posterUrl": "https://image.tmdb.org/t/p/w342/...jpg",
    "overview": "A ticking-time-bomb insomniac...",
    "tmdbUrl": "https://www.themoviedb.org/movie/550",
    "popularity": 44.8655,
    "recommendedAt": "2026-12-17T08:03:33.307Z",
    "recommendationCount": 3
  }
}
```

### Example

```sh
curl -X POST https://localhost/api/movie-recommendations \
  -H 'Content-Type: application/json' \
  -d '{"tmdbId":550}'
```

## `GET /api/movie-recommendations`

Returns the host's grouped recommendation list. Movies with repeated recommendations appear once with a count.

This route requires the host cookie set by `POST /api/host/auth`.

### Request

Query parameters:

- `page`: positive page number; defaults to `1`
- `perPage`: 1–50 results per page; defaults to `10`
- `sort`: one of `recent`, `title-asc`, `title-desc`, `popularity-desc`, `popularity-asc`, or `times-recommended`

```http
GET /api/movie-recommendations?page=1&perPage=10&sort=times-recommended
```

### Response

```json
{
  "recommendations": [
    {
      "tmdbId": 550,
      "title": "Fight Club",
      "releaseYear": 1999,
      "posterUrl": "https://image.tmdb.org/t/p/w342/...jpg",
      "overview": "A ticking-time-bomb insomniac...",
      "tmdbUrl": "https://www.themoviedb.org/movie/550",
      "recommendedAt": "2026-12-17T08:03:33.307Z",
      "popularity": 44.8655,
      "recommendationCount": 3
    }
  ],
  "pagination": {
    "page": 1,
    "perPage": 10,
    "totalCount": 1,
    "totalPages": 1,
    "totalRecommendations": 3
  }
}
```

A non-host request returns HTTP 403:

```json
{
  "error": "Host authentication required"
}
```

### Example

```sh
curl 'https://localhost/api/movie-recommendations?page=1&perPage=10&sort=recent'
```

## `GET /api/chess-game`

Loads the shared chess game. The response tells the browser whether the current cookie belongs to the host.

### Request

The optional `id` query parameter identifies a game; it defaults to `main`.

```http
GET /api/chess-game?id=main
```

### Response

```json
{
  "game": {
    "id": "main",
    "board": [
      "r", "n", "b", "q", "k", "b", "n", "r",
      "p", "p", "p", "p", "p", "p", "p", "p",
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      "P", "P", "P", "P", "P", "P", "P", "P",
      "R", "N", "B", "Q", "K", "B", "N", "R"
    ],
    "turn": "w",
    "status": "active",
    "checkmateSide": null,
    "revision": 1,
    "legalMoves": [
      { "from": 52, "to": 44 },
      { "from": 52, "to": 36 }
    ]
  },
  "host": false
}
```

The board is an array of 64 entries, ordered from `a8` to `h1`. Empty squares are `null`.

### Example

```sh
curl 'https://localhost/api/chess-game?id=main'
```

## `POST /api/chess-game/moves`

Makes a legal move in the shared chess game. Public visitors may move only White; authenticated hosts may move only Black.

### Request

```json
{
  "gameId": "main",
  "from": "e2",
  "to": "e4",
  "promotion": "q"
}
```

`promotion` is optional and is used only for pawn promotion.

### Response

The response contains the updated game and host status:

```json
{
  "game": {
    "id": "main",
    "board": [
      "r", "n", "b", "q", "k", "b", "n", "r",
      "p", "p", "p", "p", "p", "p", "p", "p",
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      null, null, null, null, "P", null, null, null,
      null, null, null, null, null, null, null, null,
      "P", "P", "P", "P", null, "P", "P", "P",
      "R", "N", "B", "Q", "K", "B", "N", "R"
    ],
    "turn": "b",
    "status": "active",
    "checkmateSide": null,
    "revision": 2,
    "legalMoves": [
      { "from": 12, "to": 20 },
      { "from": 12, "to": 28 }
    ]
  },
  "host": false
}
```

Illegal moves return HTTP 400. Wrong-turn requests return HTTP 403. A completed game returns HTTP 409.

### Example

```sh
curl -X POST https://localhost/api/chess-game/moves \
  -H 'Content-Type: application/json' \
  -d '{"gameId":"main","from":"e2","to":"e4","promotion":"q"}'
```

## `POST /api/chess-game/reset`

Restores the shared game to the standard starting position. This route is host-only.

### Request

```json
{
  "gameId": "main"
}
```

`gameId` defaults to `main` when omitted.

### Response

```json
{
  "game": {
    "id": "main",
    "board": [
      "r", "n", "b", "q", "k", "b", "n", "r",
      "p", "p", "p", "p", "p", "p", "p", "p",
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      null, null, null, null, null, null, null, null,
      "P", "P", "P", "P", "P", "P", "P", "P",
      "R", "N", "B", "Q", "K", "B", "N", "R"
    ],
    "turn": "w",
    "status": "active",
    "checkmateSide": null,
    "revision": 9,
    "legalMoves": []
  },
  "host": true
}
```

A non-host request returns HTTP 403.

### Example

```sh
curl -X POST https://localhost/api/chess-game/reset \
  -H 'Content-Type: application/json' \
  -d '{"gameId":"main"}'
```

## `GET /api/sketch-board`

Loads the shared pixel board, its palette, and the current anonymous visitor's cooldown state.

### Request

The optional `board` query parameter defaults to `main`.

```http
GET /api/sketch-board?board=main
```

### Response

```json
{
  "board": {
    "id": "main",
    "width": 32,
    "height": 32,
    "cooldownSeconds": 5,
    "palette": ["#ffffff", "#000000", "#ef4444"]
  },
  "pixels": [
    {
      "x": 5,
      "y": 7,
      "color": "#3b82f6",
      "revision": 1
    }
  ],
  "host": false,
  "cooldown": {
    "retryAfterSeconds": 0
  }
}
```

Authenticated hosts receive `host: true` and a zero-second cooldown.

### Example

```sh
curl 'https://localhost/api/sketch-board?board=main'
```

## `POST /api/sketch-board/pixels`

Changes one pixel on the shared board. Public visitors must wait for their server-side cooldown; hosts may draw without one.

### Request

```json
{
  "boardId": "main",
  "x": 5,
  "y": 7,
  "color": "#3b82f6"
}
```

The coordinates must be inside the board dimensions, and the color must be present in the board palette.

### Response

```json
{
  "pixel": {
    "boardId": "main",
    "x": 5,
    "y": 7,
    "color": "#3b82f6",
    "revision": 1
  },
  "host": false,
  "cooldown": {
    "retryAfterSeconds": 5
  }
}
```

A visitor still in cooldown receives HTTP 429:

```json
{
  "error": "cooldown",
  "retryAfterSeconds": 5
}
```

Invalid coordinates or colors return HTTP 400.

### Example

```sh
curl -X POST https://localhost/api/sketch-board/pixels \
  -H 'Content-Type: application/json' \
  -d '{"boardId":"main","x":5,"y":7,"color":"#3b82f6"}'
```

## `POST /api/sketch-board/clear`

Deletes every pixel from a shared sketch board. This route is host-only.

### Request

```json
{
  "boardId": "main"
}
```

`boardId` defaults to `main` when omitted.

### Response

```json
{
  "ok": true,
  "boardId": "main"
}
```

A non-host request returns HTTP 403:

```json
{
  "error": "Host authentication required"
}
```

An unknown board returns HTTP 404:

```json
{
  "error": "Board not found"
}
```

### Example

```sh
curl -X POST https://localhost/api/sketch-board/clear \
  -H 'Content-Type: application/json' \
  -d '{"boardId":"main"}'
```

# SEIS 739 Semester Project

Below are some basic instructions for running the necessary servers locally. You will also need a connected database, which I did not include instructions for. 

Please visit src/content/blog to find documentation for my API routes as well as a markdown file containing Mermaid syntax for my architecture diagrams. These diagrams display correctly on the site, but not when viewed in GitHub. The API documentation is perfectly viewable in GitHub. Images of the diagrams can also be found in my presentation submitted elsewhere.

## Local application

Astro serves the front end from `src/`. Express listens on port 3000 and provides:

- `GET /api/health` — returns `{ "ok": true }`
- `GET /api/posts` — reads rows from the Postgres `posts` table
- `WS /ws` — sends `connected`, then echoes messages as `echo: ...`

Create the table and seed a sample row:

```sh
npm run db:migrate
```

Copy `.env.example` to `.env` and replace both secrets with independent random
values of at least 32 characters:

```sh
cp .env.example .env
```

### Host authentication

The site has no login page. The host authenticates by providing the
`HOST_AUTH_TOKEN` to the browser once:

```js
fetch('/api/host/auth', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'same-origin',
  body: JSON.stringify({ token: 'YOUR_HOST_AUTH_TOKEN' }),
}).then((response) => response.json())
```

Run that command in the browser console while on `https://localhost`. The server
checks the token and sets a signed, HTTP-only host cookie. Reload the page after
authentication. Host mode enables unlimited sketch-board editing, black-piece
chess moves and resets, and the private movie-recommendation list.

The host token is not embedded in the front end. The host cookie is signed, and
the server performs the host check on every host-protected request.

### TMDB movie recommendations

The movie widget uses TMDB's server-side search API. Add either of these values
to `.env`:

```env
TMDB_API_READ_ACCESS_TOKEN=<TMDB-v4-read-access-token>
TMDB_API_KEY=<TMDB-v3-api-key>
```

The read access token is preferred when both values are present. The server
never exposes either credential to the browser.

Start the application:

```sh
npm run dev
```

This runs the Astro development server on port 4321 and the Express server on
port 3000. Start Caddy in another terminal:

```sh
caddy run --config Caddyfile
```

Then verify:

```sh
curl https://localhost/
curl https://localhost/api/health
curl https://localhost/api/posts
```

Caddy uses its local certificate authority for `localhost`. Use `caddy trust` once
if your system needs the local root certificate trusted.

## Production-style build

Build the Astro front end and start Express:

```sh
npm run build
npm start
```

In another terminal, use the production Caddy configuration:

```sh
caddy run --config Caddyfile.production
```

Express serves the generated `dist/` directory, while `/api/*` and `/ws` remain
handled by the same server.

## Testing

Run the test suite with:

```sh
npm test
```

The suite uses Node's built-in test runner and stubbed Postgres/TMDB responses,
so it does not require a live database or TMDB credentials.

It verifies:

- Host authentication rejects invalid tokens and sets the host cookie for valid
  tokens.
- Dedicated host view access is denied to public visitors and allows host
  telemetry requests.
- Visitor theme preferences parse and serialize light/dark theme cookies.
- Chess game state is returned by the API.
- Sketch-board state is returned by the API.
- TMDB search returns the expected movie results.
- Movie recommendations can be created and returned to the host.
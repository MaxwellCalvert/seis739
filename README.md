# SEIS 739 Semester Project

## Local application

Astro serves the front end from `src/`. Express listens on port 3000 and provides:

- `GET /api/health` — returns `{ "ok": true }`
- `GET /api/posts` — reads rows from the Postgres `posts` table
- `WS /ws` — sends `connected`, then echoes messages as `echo: ...`

Create the table and seed a sample row:

```sh
npm run db:migrate
```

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
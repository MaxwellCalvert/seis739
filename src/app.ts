import 'dotenv/config';
import express, { type Express, type Request, type Response } from 'express';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import pg from 'pg';
import { WebSocketServer } from 'ws';

const app: Express = express();

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const pool = new pg.Pool({
  connectionString,
});

const server = http.createServer(app);

const wss = new WebSocketServer({ server, path: '/ws' });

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

const distPath = fileURLToPath(new URL('../dist', import.meta.url));

app.use(express.static(distPath));

const port = Number(process.env.PORT ?? 3000);

server.listen(port, () => {
  console.log(`Server is listening on port ${port}`);
});
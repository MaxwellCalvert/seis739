import express, { type Express, type Request, type Response } from 'express';
import pg from 'pg';

const app: Express = express();

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL
});

app.get('/', (req: Request, res: Response) => {
  res.send(process.env.DATABASE_URL);
});

app.get('/api/health', async (req: Request, res: Response) => {
  try {
    const client = await pool.connect();
    const result = await client.query('SELECT NOW()');
    client.release();
    res.json({ status: 'ok', time: result.rows[0].now });
  } catch (err) {
    console.error(err);
    res.status(500).json({ status: 'error', message: 'Database connection failed' });
  }
});

app.listen(3000);
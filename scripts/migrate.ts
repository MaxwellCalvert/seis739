import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const pool = new pg.Pool({ connectionString });

try {
  const migration = await readFile(
    new URL('../sql/001_posts.sql', import.meta.url),
    'utf8',
  );

  await pool.query(migration);
  console.log('Database migration completed');
} finally {
  await pool.end();
}

import 'dotenv/config';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is required');
}

const pool = new pg.Pool({ connectionString });

try {
  const sqlDirectory = new URL('../sql/', import.meta.url);
  const migrationFiles = (await readdir(sqlDirectory))
    .filter((fileName) => fileName.endsWith('.sql'))
    .sort();

  for (const fileName of migrationFiles) {
    const migration = await readFile(
      new URL(fileName, sqlDirectory),
      'utf8',
    );
    await pool.query(migration);
    console.log(`Applied ${fileName}`);
  }

  console.log('Database migrations completed');
} finally {
  await pool.end();
}

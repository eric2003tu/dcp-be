/**
 * Empties the database: every record of every table, accounts included, so
 * the install starts over. The tables and the migration history stay, so the
 * schema is untouched and `prisma migrate deploy` goes on as before.
 *
 * It first writes every table to `backups/<time>/` (JSON, one file per table,
 * git-ignored), and refuses to run unless the database name is typed back:
 *
 *   npm run db:wipe -- --confirm <database name>
 *   npm run db:seed            (then: reference data + the first administrator)
 *
 * `--no-backup` skips the copy (only for a database whose data does not matter).
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createPool } from '../src/database/prisma.service.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set.');

const target = new URL(url);
const database = decodeURIComponent(target.pathname.replace(/^\//, ''));
const where = `"${database}" on ${target.hostname}`;

const args = process.argv.slice(2);
const confirmed = args[args.indexOf('--confirm') + 1];
const backup = !args.includes('--no-backup');

if (!args.includes('--confirm') || confirmed !== database) {
  console.error(`This deletes every record in ${where}, accounts included.`);
  console.error(`To go ahead, type the database name back: npm run db:wipe -- --confirm ${database}`);
  process.exit(1);
}

/** Binary columns (file contents) are written as base64. */
const plain = (row: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, Buffer.isBuffer(value) ? { base64: value.toString('base64') } : value]),
  );

async function main() {
  const pool = createPool(url!);
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`,
    );
    const tables = rows.map((row) => row.tablename);
    const counts: Record<string, number> = {};

    if (backup) {
      const folder = path.join(import.meta.dirname, '..', 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
      mkdirSync(folder, { recursive: true });
      for (const table of tables) {
        const { rows: records } = await client.query(`SELECT * FROM "${table}"`);
        counts[table] = records.length;
        writeFileSync(path.join(folder, `${table}.json`), JSON.stringify(records.map(plain), null, 1));
      }
      writeFileSync(
        path.join(folder, 'manifest.json'),
        JSON.stringify({ database, host: target.hostname, at: new Date().toISOString(), counts }, null, 2),
      );
      console.log(`Backed up ${tables.length} tables (${Object.values(counts).reduce((a, b) => a + b, 0)} records) to ${folder}`);
    }

    await client.query('BEGIN');
    await client.query(`TRUNCATE TABLE ${tables.map((table) => `"${table}"`).join(', ')} RESTART IDENTITY CASCADE`);
    await client.query('COMMIT');

    const left = await client.query<{ n: string }>(
      `SELECT ${tables.map((table) => `(SELECT count(*) FROM "${table}")`).join(' + ')} AS n`,
    );
    console.log(`Emptied ${tables.length} tables in ${where}: ${left.rows[0]!.n} records left.`);
    console.log('Next: npm run db:seed (with NODE_ENV=production and ADMIN_PASSWORD) for the reference data and the first administrator.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

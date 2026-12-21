'use strict';
/**
 * PostgreSQL access (Supabase). Uses the connection string from DATABASE_URL.
 * On Vercel use Supabase's *transaction pooler* URL (port 6543). All queries are
 * parameterized ($1, $2 …) — never build SQL from user input.
 */
const pg = require('pg');

pg.types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v))); // numeric -> number
pg.types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));   // int8 -> number
pg.types.setTypeParser(1082, (v) => v);                                     // date -> 'YYYY-MM-DD'
pg.types.setTypeParser(1083, (v) => (v ? v.slice(0, 5) : v));               // time -> 'HH:MM'

let pool = globalThis.__bfPool;
function getPool() {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not configured');
  const local = /localhost|127\.0\.0\.1/.test(url);
  pool = new pg.Pool({
    connectionString: url,
    ssl: local || process.env.DATABASE_SSL === 'false' ? undefined : { rejectUnauthorized: false },
    max: Number(process.env.DATABASE_POOL_MAX || (process.env.VERCEL ? 3 : 10)),
    idleTimeoutMillis: 10000,
  });
  pool.on('error', (e) => console.error('[db] pool error:', e.message));
  globalThis.__bfPool = pool;
  return pool;
}

const query = (sql, params) => getPool().query(sql, params);
const many = async (sql, params) => (await query(sql, params)).rows;
const one = async (sql, params) => (await query(sql, params)).rows[0] || null;

/** Run fn inside a transaction. fn receives a client with query/many/one. */
async function tx(fn) {
  const client = await getPool().connect();
  const c = {
    query: (s, p) => client.query(s, p),
    many: async (s, p) => (await client.query(s, p)).rows,
    one: async (s, p) => (await client.query(s, p)).rows[0] || null,
  };
  try {
    await client.query('BEGIN');
    const out = await fn(c);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { query, many, one, tx, getPool };

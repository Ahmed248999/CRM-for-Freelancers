// Neon PostgreSQL connection pool over TLS (sslmode=require) using pg driver.
// Supports parameterized queries ($1, $2) and explicit ACID transactions.

import pg from 'pg';
import { AppError } from '../middleware/error.middleware.js';
import { getEnvString } from './env.js';

const { Pool } = pg;

let pool = null;
let poolOverride = null;

/**
 * Allows the local development preview server to inject an embedded PostgreSQL
 * adapter ONLY when DATABASE_URL is not configured. Production & Floci always
 * connect directly to Neon PostgreSQL via pg.Pool over TLS.
 */
export function setPoolOverride(customPool) {
  poolOverride = customPool;
}

function buildNeonConnectionString(rawUrl) {
  const url = new URL(rawUrl);
  if (!url.searchParams.has('sslmode')) {
    url.searchParams.set('sslmode', 'require');
  }
  return url.toString();
}

export function getPool() {
  if (poolOverride) {
    return poolOverride;
  }

  if (!pool) {
    const databaseUrl = getEnvString('DATABASE_URL', '');
    if (!databaseUrl) {
      throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database connection is not configured.');
    }

    const rejectUnauthorized = process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false';
    const isLocalHost = databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');

    pool = new Pool({
      connectionString: isLocalHost ? databaseUrl : buildNeonConnectionString(databaseUrl),
      ssl: isLocalHost && process.env.PG_FORCE_SSL !== 'true'
        ? false
        : { rejectUnauthorized },
      max: Number(process.env.PG_POOL_MAX || 5),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  return pool;
}

/**
 * Execute a strictly parameterized SQL query.
 */
export async function query(text, params = []) {
  const activePool = getPool();
  return activePool.query(text, params);
}

/**
 * Run a callback inside an explicit PostgreSQL transaction (BEGIN / COMMIT / ROLLBACK).
 */
export async function withTransaction(callback) {
  const activePool = getPool();
  const client = await activePool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback secondary failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function checkDatabaseHealth() {
  const start = Date.now();
  await query('SELECT 1 AS ok');
  return { latencyMs: Date.now() - start };
}

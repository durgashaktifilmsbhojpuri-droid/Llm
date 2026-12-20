import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import type { ClientConfig } from 'pg';
import type { Db, DbStatement } from './types.js';
import {
  insertTargetTable,
  isInsertStatement,
  replaceNamedParams,
  splitSqlStatements,
  translateExecSql,
  translatePragma,
  translateSql,
} from './pg-sql.js';

const QUERY_TIMEOUT_MS = 120_000;

interface WorkerResponse {
  id: number;
  ok: boolean;
  rows?: unknown[];
  rowCount?: number | null;
  error?: { message: string; code?: string; detail?: string; constraint?: string };
}

function buildClientConfig(connectionString: string): ClientConfig {
  let ssl: ClientConfig['ssl'];
  let resolvedConnectionString = connectionString;
  try {
    const url = new URL(connectionString);
    const sslMode = url.searchParams.get('sslmode')?.toLowerCase();
    if (sslMode === 'disable') {
      ssl = false;
    } else if (sslMode && sslMode !== 'allow') {
      ssl = { rejectUnauthorized: false };
    } else if (!sslMode && /(^|\.)render\.com$/i.test(url.hostname)) {
      // Render's external database URLs need TLS; internal ones use a bare
      // hostname and work without it.
      ssl = { rejectUnauthorized: false };
    }
    if (ssl !== undefined && sslMode) {
      // pg 8.16+ treats sslmode=require as verify-full in the connection
      // string and lets it override the explicit `ssl` option above. That
      // rejects providers with a private CA (Aiven, Supabase, ...). Remove
      // the query parameter so the TLS setting below is the one that applies.
      url.searchParams.delete('sslmode');
      resolvedConnectionString = url.toString();
    }
  } catch {
    // Let pg report a malformed connection string.
  }
  const config: ClientConfig = {
    connectionString: resolvedConnectionString,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
  };
  if (ssl !== undefined) config.ssl = ssl;
  return config;
}

/** Safe log label for a PostgreSQL URL (never includes the password). */
export function describePostgresTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    const database = url.pathname.replace(/^\//, '') || 'postgres';
    return `${url.hostname}${url.port ? `:${url.port}` : ''}/${database}`;
  } catch {
    return 'configured server';
  }
}

function normalizeParam(value: unknown): unknown {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return value.toString();
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return value;
}

function workerScriptPath(): string {
  const here = fileURLToPath(import.meta.url);
  const extension = here.endsWith('.ts') ? '.ts' : '.js';
  return path.join(path.dirname(here), `pg-worker${extension}`);
}

/**
 * Synchronous Db backed by PostgreSQL.
 *
 * A worker thread owns the async pg connection. Each query posts a request to
 * the worker, waits on a SharedArrayBuffer, and reads the response from a
 * MessagePort synchronously. This keeps the existing synchronous call sites
 * (1,000+ prepared statements and transactions) unchanged.
 */
export function createPostgresDb(connectionString: string): Db {
  const sab = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const signal = new Int32Array(sab);
  const channel = new MessageChannel();
  const worker = new Worker(workerScriptPath(), {
    workerData: {
      port: channel.port2,
      sab,
      config: buildClientConfig(connectionString),
    },
    transferList: [channel.port2],
  });
  worker.unref();

  let sequence = 0;
  let closed = false;
  let fatalError: Error | null = null;
  let transactionDepth = 0;
  let savepointSequence = 0;
  const idColumnCache = new Map<string, boolean>();
  const returningSqlCache = new Map<string, string>();

  worker.on('error', (err) => {
    fatalError = err instanceof Error ? err : new Error(String(err));
    console.error('[postgres] worker error:', fatalError.message);
    Atomics.store(signal, 0, Number.MAX_SAFE_INTEGER);
    Atomics.notify(signal, 0);
  });
  worker.on('exit', (code) => {
    if (code !== 0 && !closed) {
      fatalError = fatalError ?? new Error(`PostgreSQL worker exited with code ${code}`);
      console.error(`[postgres] worker exited with code ${code}`);
      Atomics.store(signal, 0, Number.MAX_SAFE_INTEGER);
      Atomics.notify(signal, 0);
    }
  });

  function queryRaw(sql: string, params: unknown[] = []): { rows: unknown[]; rowCount: number } {
    if (closed) throw new Error('PostgreSQL connection is closed');
    if (fatalError) throw fatalError;

    const id = ++sequence;
    channel.port1.postMessage({ id, sql, params: params.map(normalizeParam) });

    const deadline = Date.now() + QUERY_TIMEOUT_MS;
    for (;;) {
      if (fatalError) throw fatalError;
      const current = Atomics.load(signal, 0);
      if (current === id) break;
      if (current === Number.MAX_SAFE_INTEGER) {
        throw fatalError ?? new Error('PostgreSQL worker stopped');
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`PostgreSQL query timed out after ${QUERY_TIMEOUT_MS}ms`);
      }
      Atomics.wait(signal, 0, current, Math.min(remaining, 500));
    }

    let message: WorkerResponse | undefined;
    for (let spin = 0; !message && spin < 2000; spin += 1) {
      const received = receiveMessageOnPort(channel.port1);
      if (received) {
        message = received.message as WorkerResponse;
        break;
      }
      // The worker posts before it notifies; this is only a safety net.
      Atomics.wait(signal, 1, 0, 1);
    }
    if (!message) throw new Error('PostgreSQL worker sent no response');
    if (!message.ok) {
      const error = new Error(message.error?.message ?? 'PostgreSQL query failed') as Error & {
        code?: string;
        detail?: string;
        constraint?: string;
      };
      error.code = message.error?.code;
      if (message.error?.detail) error.detail = message.error.detail;
      if (message.error?.constraint) error.constraint = message.error.constraint;
      throw error;
    }
    return { rows: message.rows ?? [], rowCount: message.rowCount ?? 0 };
  }

  function tableHasId(table: string): boolean {
    const key = table.toLowerCase();
    const cached = idColumnCache.get(key);
    if (cached !== undefined) return cached;
    const result = queryRaw(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1`,
      [key],
    );
    if (result.rows.length === 0) return false; // table not created yet
    const hasId = (result.rows as Array<{ column_name: string }>).some(row => row.column_name === 'id');
    idColumnCache.set(key, hasId);
    return hasId;
  }

  function syncSequences(): void {
    // One round trip instead of three per table: a hosted PostgreSQL can be
    // hundreds of milliseconds away and a schema has dozens of identity tables.
    queryRaw(`
      DO $openllm$
      DECLARE
        r record;
        max_id bigint;
      BEGIN
        FOR r IN
          SELECT n.nspname AS schema_name,
                 c.relname AS table_name,
                 a.attname AS column_name,
                 pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
           WHERE c.relkind = 'r'
             AND n.nspname = current_schema()
             AND a.attidentity IN ('a', 'd')
        LOOP
          IF r.seq IS NOT NULL THEN
            EXECUTE format('SELECT COALESCE(MAX(%I), 0) FROM %I.%I', r.column_name, r.schema_name, r.table_name)
              INTO max_id;
            PERFORM setval(r.seq::regclass, GREATEST(max_id, 1), max_id > 0);
            INSERT INTO sqlite_sequence (name, seq) VALUES (r.table_name, max_id)
              ON CONFLICT(name) DO UPDATE SET seq = GREATEST(sqlite_sequence.seq, excluded.seq);
          END IF;
        END LOOP;
      END
      $openllm$;
    `);
  }

  // Compatibility table used by migration/rebuild code that reads or preserves
  // SQLite AUTOINCREMENT high-water marks. Kept in sync by syncSequences().
  queryRaw(
    'CREATE TABLE IF NOT EXISTS sqlite_sequence (name TEXT PRIMARY KEY, seq BIGINT NOT NULL DEFAULT 0)',
  );

  const database: Db = {
    dialect: 'postgres',
    memory: false,
    prepare(sql: string): DbStatement {
      const named = replaceNamedParams(sql);
      const namedOrder = named.names;
      const translated = translateSql(named.sql);
      const insert = isInsertStatement(named.sql);
      const targetTable = insert ? insertTargetTable(named.sql) : null;

      const bind = (params: unknown[]): unknown[] => {
        if (namedOrder.length === 0) return params;
        if (
          params.length === 1 &&
          params[0] !== null &&
          typeof params[0] === 'object' &&
          !Array.isArray(params[0]) &&
          !Buffer.isBuffer(params[0]) &&
          !(params[0] instanceof Date) &&
          !(params[0] instanceof Uint8Array)
        ) {
          const record = params[0] as Record<string, unknown>;
          return namedOrder.map((name) => record[name]);
        }
        return params;
      };

      const runQuery = (finalSql: string, params: unknown[]) => {
        const result = queryRaw(finalSql, bind(params));
        return result;
      };

      return {
        get(...params: unknown[]): unknown {
          return runQuery(translated, params).rows[0];
        },
        all(...params: unknown[]): unknown[] {
          return runQuery(translated, params).rows;
        },
        run(...params: unknown[]): { lastInsertRowid?: number | bigint; changes: number } {
          let finalSql = translated;
          if (insert && targetTable && tableHasId(targetTable)) {
            const cached = returningSqlCache.get(sql);
            if (cached) {
              finalSql = cached;
            } else {
              const withReturning = translateSql(named.sql, { appendReturningId: true, tableHasId: true });
              returningSqlCache.set(sql, withReturning);
              finalSql = withReturning;
            }
          }
          const result = runQuery(finalSql, params);
          const first = result.rows[0] as { id?: number | bigint } | undefined;
          return {
            lastInsertRowid: first?.id ?? 0,
            changes: result.rowCount,
          };
        },
      };
    },
    exec(sql: string): void {
      let translated = translateExecSql(sql);
      // Rebuilding a table (DROP + RENAME back) drops foreign keys that other
      // tables hold on it via DROP TABLE ... CASCADE. Capture and restore them
      // after the script so PostgreSQL ends with the same constraints SQLite
      // had (SQLite rebuilds only toggled PRAGMA foreign_keys around it).
      const statements = splitSqlStatements(sql);
      const dropped = new Set<string>();
      for (const statement of statements) {
        const drop = statement.match(/^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["'`]?([A-Za-z_][A-Za-z0-9_]*)/i);
        if (drop) dropped.add(drop[1]);
      }
      const restores: string[] = [];
      for (const table of dropped) {
        const renamedBack = statements.some(statement =>
          new RegExp(`RENAME\\s+TO\\s+["'\u0060]?${table}["'\u0060]?\\b`, 'i').test(statement),
        );
        if (!renamedBack) continue;
        const rows = queryRaw(
          `SELECT conrelid::regclass::text AS source_table, conname, pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE contype = 'f'
              AND confrelid = (
                SELECT c.oid FROM pg_class c
                JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relname = $1 AND n.nspname = current_schema()
              )`,
          [table],
        ).rows as Array<{ source_table: string; conname: string; definition: string }>;
        for (const row of rows) {
          restores.push(
            `ALTER TABLE ${row.source_table} ADD CONSTRAINT "${row.conname.replaceAll('"', '""')}" ${row.definition}`,
          );
        }
      }
      if (restores.length > 0) {
        translated = `${translated.replace(/;\s*$/, '')};\n${restores.join(';\n')};`;
      }
      queryRaw(translated);
    },
    transaction<F extends (...args: any[]) => unknown>(fn: F): F {
      const wrapped = function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
        const outermost = transactionDepth === 0;
        const savepoint = `openllm_tx_${++savepointSequence}`;
        queryRaw(outermost ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
        transactionDepth += 1;
        try {
          const result = fn.apply(this, args) as ReturnType<F>;
          if (result && typeof (result as { then?: unknown }).then === 'function') {
            throw new Error('PostgreSQL transaction callbacks must be synchronous');
          }
          queryRaw(outermost ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
          return result;
        } catch (error) {
          try {
            if (outermost) {
              queryRaw('ROLLBACK');
            } else {
              queryRaw(`ROLLBACK TO SAVEPOINT ${savepoint}`);
              queryRaw(`RELEASE SAVEPOINT ${savepoint}`);
            }
          } catch {
            // Preserve the original callback/commit error.
          }
          throw error;
        } finally {
          transactionDepth -= 1;
        }
      };
      return wrapped as F;
    },
    pragma(source: string): unknown {
      const translated = translatePragma(source);
      if (!translated) return undefined;
      return queryRaw(translated).rows;
    },
    syncSequences,
    close(): void {
      if (closed) return;
      closed = true;
      try {
        channel.port1.postMessage({ id: ++sequence, close: true });
      } catch {
        // already closed
      }
      void worker.terminate();
      channel.port1.close();
    },
  };

  return database;
}

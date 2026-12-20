/**
 * Worker thread that owns the node-postgres connection.
 *
 * The application uses a synchronous database API (it was written for
 * better-sqlite3). This worker runs the async `pg` client in its own event
 * loop; the main thread blocks on a SharedArrayBuffer and receives each
 * result synchronously through a MessagePort (see pg-adapter.ts).
 */
import { workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { Client, types } from 'pg';
import type { ClientConfig, QueryResult } from 'pg';

interface WorkerInit {
  port: MessagePort;
  sab: SharedArrayBuffer;
  config: ClientConfig;
}

interface QueryRequest {
  id: number;
  sql: string;
  params: unknown[];
}

const { port, sab, config } = workerData as WorkerInit;
const signal = new Int32Array(sab);

// Return bigint (COUNT(*), SUM(integer), ...) and numeric as JS numbers, like
// SQLite does. Values outside the safe integer range stay as strings.
types.setTypeParser(20, (value: string) => {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
});
types.setTypeParser(1700, (value: string) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : value;
});

let client: Client | null = null;
let connecting: Promise<Client> | null = null;
let inTransaction = false;

function isTransactionControl(sql: string): boolean {
  return /^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql);
}

function connectionFailed(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? '';
  return (
    code.startsWith('08') || // connection exception
    code === '57P01' || // admin shutdown
    code === '57P02' || // crash shutdown
    code === '57P03' || // cannot connect now
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'EPIPE' ||
    /Connection terminated|not queryable|Client has encountered a connection error/i.test(
      (err as { message?: string } | null)?.message ?? '',
    )
  );
}

function dropClient(): void {
  const current = client;
  client = null;
  if (current) {
    current.removeAllListeners('error');
    current.on('error', () => {});
    void current.end().catch(() => {});
  }
}

async function getClient(): Promise<Client> {
  if (client) return client;
  if (connecting) return connecting;
  const next = new Client(config);
  next.on('error', (err) => {
    if (client === next) {
      client = null;
      inTransaction = false;
    }
    console.error('[postgres] connection error:', err.message);
  });
  connecting = next
    .connect()
    .then(() => {
      client = next;
      connecting = null;
      return next;
    })
    .catch((err) => {
      connecting = null;
      next.removeAllListeners('error');
      next.on('error', () => {});
      void next.end().catch(() => {});
      throw err;
    });
  return connecting;
}

async function execute(sql: string, params: unknown[]): Promise<QueryResult> {
  const attempt = async (): Promise<QueryResult> => {
    const c = await getClient();
    return c.query(sql, params);
  };

  try {
    const result = await attempt();
    if (/^\s*BEGIN\b/i.test(sql)) inTransaction = true;
    else if (/^\s*(COMMIT|ROLLBACK)\b/i.test(sql)) inTransaction = false;
    return result;
  } catch (err) {
    const failed = connectionFailed(err);
    if (failed) dropClient();
    // Retry once on a broken idle connection, but never inside a transaction:
    // replaying a statement there would silently split the transaction.
    if (failed && !inTransaction && !isTransactionControl(sql)) {
      const result = await attempt();
      return result;
    }
    if (failed) inTransaction = false;
    throw err;
  }
}

port.on('message', (message: QueryRequest | { id: number; close: true }) => {
  if ('close' in message) {
    void (async () => {
      try {
        await getClient().then((c) => c.end());
      } catch {
        // ignore close errors
      }
      port.close();
    })();
    return;
  }

  const { id, sql, params } = message;
  void (async () => {
    let response: Record<string, unknown>;
    try {
      const result = await execute(sql, params);
      response = { id, ok: true, rows: result.rows, rowCount: result.rowCount };
    } catch (err) {
      const e = err as { message?: string; code?: string; detail?: string; constraint?: string };
      response = {
        id,
        ok: false,
        error: {
          message: e?.message ?? String(err),
          code: e?.code,
          detail: e?.detail,
          constraint: e?.constraint,
        },
      };
    }
    port.postMessage(response);
    Atomics.store(signal, 0, id);
    Atomics.notify(signal, 0);
  })();
});

port.start();

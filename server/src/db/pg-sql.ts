/**
 * SQLite -> PostgreSQL SQL translation for the server's existing queries.
 *
 * The whole server is written against SQLite's SQL dialect (synchronous
 * better-sqlite3 API, `?` placeholders, `datetime('now')`, `INSERT OR IGNORE`,
 * `PRAGMA table_info`, `sqlite_master`, ...). The PostgreSQL adapter in
 * pg-adapter.ts runs these exact queries through this translator so the
 * application logic stays in one dialect and one code path.
 *
 * Keep this file free of runtime dependencies so it can be unit-tested in
 * isolation.
 */

const TRIGGER_TABLES: Record<string, string> = {
  fallback_config_clear_retirement_mark: 'fallback_config',
  profile_models_clear_retirement_mark: 'profile_models',
  requests_key_monthly_usage: 'requests',
  requests_model_monthly_usage: 'requests',
};

const SQLITE_MASTER_REPLACEMENT =
  "(SELECT tablename AS name, tablename AS tbl_name, 'table'::text AS type, ''::text AS sql " +
  "FROM pg_tables WHERE schemaname = current_schema()) AS sqlite_master";

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function tableNameFromPragmaArg(raw: string): string {
  return raw.trim().replace(/^["'`]|["'`]$/g, '');
}

function tableInfoSql(table: string): string {
  const t = quoteLiteral(table);
  return `SELECT (c.ordinal_position - 1)::int AS cid,
       c.column_name AS name,
       c.data_type AS type,
       CASE WHEN c.is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull,
       c.column_default AS dflt_value,
       CASE WHEN EXISTS (
         SELECT 1
           FROM information_schema.table_constraints tc
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name
            AND ccu.table_schema = tc.table_schema
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND tc.table_schema = c.table_schema
            AND tc.table_name = c.table_name
            AND ccu.column_name = c.column_name
       ) THEN 1 ELSE 0 END AS pk
  FROM information_schema.columns c
 WHERE c.table_schema = current_schema()
   AND c.table_name = ${t}
 ORDER BY c.ordinal_position`;
}

function foreignKeyListSql(table: string): string {
  const t = quoteLiteral(table);
  return `SELECT c.conname AS id,
       0 AS seq,
       confrel.relname::text AS "table",
       ''::text AS "from",
       ''::text AS "to",
       ''::text AS on_update,
       ''::text AS on_delete,
       ''::text AS match
  FROM pg_constraint c
  JOIN pg_class rel ON rel.oid = c.conrelid
  JOIN pg_class confrel ON confrel.oid = c.confrelid
  JOIN pg_namespace n ON n.oid = rel.relnamespace
 WHERE c.contype = 'f'
   AND rel.relname = ${t}
   AND n.nspname = current_schema()`;
}

/** Replace SQLite function calls that have a direct PostgreSQL equivalent. */
function translateFunctions(sql: string): string {
  let out = sql;

  // datetime('now', ...) variants first, before the generic form.
  out = out.replace(
    /\bdatetime\s*\(\s*'now'\s*,\s*'start of day'\s*\)/gi,
    "(to_char(date_trunc('day', now() AT TIME ZONE 'utc'), 'YYYY-MM-DD HH24:MI:SS'))",
  );
  out = out.replace(
    /\bdatetime\s*\(\s*'now'\s*,\s*'start of month'\s*\)/gi,
    "(to_char(date_trunc('month', now() AT TIME ZONE 'utc'), 'YYYY-MM-DD HH24:MI:SS'))",
  );
  out = out.replace(
    /\bdatetime\s*\(\s*'now'\s*\)/gi,
    "(to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD HH24:MI:SS'))",
  );
  out = out.replace(
    /\bdatetime\s*\(\s*([A-Za-z_][A-Za-z0-9_.]*(?:\s*,\s*'[^']*')?)\s*\)/gi,
    "to_char(($1)::timestamp, 'YYYY-MM-DD HH24:MI:SS')",
  );

  // strftime patterns used by the server and migrations.
  out = out.replace(
    /\bstrftime\s*\(\s*'%Y-%m-%dT%H:%M:%SZ'\s*,\s*([^()]+?)\s*\)/gi,
    `to_char(($1)::timestamp, 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
  );
  out = out.replace(
    /\bstrftime\s*\(\s*'%Y-%m'\s*,\s*'now'\s*\)/gi,
    "to_char(now() AT TIME ZONE 'utc', 'YYYY-MM')",
  );
  out = out.replace(
    /\bstrftime\s*\(\s*'%Y-%m'\s*,\s*([^()]+?)\s*\)/gi,
    'substr(($1)::text, 1, 7)',
  );

  // julianday() is days since the Julian epoch. Difference of two values only
  // needs a consistent epoch, so Unix epoch seconds / 86400 is equivalent.
  out = out.replace(
    /\bjulianday\s*\(\s*'now'\s*\)/gi,
    "(extract(epoch from now() AT TIME ZONE 'utc') / 86400.0)",
  );
  out = out.replace(
    /\bjulianday\s*\(\s*([A-Za-z_][A-Za-z0-9_.]*|\?)\s*\)/gi,
    '(extract(epoch from ($1)::timestamp) / 86400.0)',
  );

  // instr(haystack, needle) -> strpos(haystack, needle)
  out = out.replace(
    /\binstr\s*\(\s*([^,()]+?)\s*,\s*([^()]+?)\s*\)/gi,
    'strpos($1, $2)',
  );

  // SQLite JSON1 helpers used by the server. json_group_array returns a JSON
  // text string (and '[]' for zero rows); json_agg returns json/NULL, so cast
  // to text and coalesce. json_array_length needs the text cast to json.
  out = out.replace(
    /\bjson_group_array\s*\(\s*([^()]+?)\s*\)/gi,
    "COALESCE(json_agg($1)::text, '[]')",
  );
  out = out.replace(
    /\bjson_array_length\s*\(\s*([^()]+?)\s*\)/gi,
    'json_array_length(($1)::json)',
  );

  return out;
}

function triggerDefinition(name: string): string | null {
  if (name === 'fallback_config_clear_retirement_mark' || name === 'profile_models_clear_retirement_mark') {
    const table = TRIGGER_TABLES[name];
    return `CREATE OR REPLACE FUNCTION pg_${name}() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.enabled = 1 AND NEW.disabled_by_retirement = 1 THEN
    UPDATE ${table} SET disabled_by_retirement = 0 WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ${name} ON ${table};
CREATE TRIGGER ${name}
  AFTER UPDATE OF enabled ON ${table}
  FOR EACH ROW
  WHEN (NEW.enabled = 1 AND NEW.disabled_by_retirement = 1)
  EXECUTE FUNCTION pg_${name}();`;
  }

  if (name === 'requests_key_monthly_usage') {
    return `CREATE OR REPLACE FUNCTION pg_requests_key_monthly_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.key_id IS NOT NULL AND NEW.status = 'success' AND NEW.created_at IS NOT NULL THEN
    INSERT INTO key_monthly_usage (key_id, month, requests, tokens)
    VALUES (NEW.key_id, substr(NEW.created_at::text, 1, 7), 1,
            GREATEST(0, NEW.input_tokens) + GREATEST(0, NEW.output_tokens))
    ON CONFLICT (key_id, month) DO UPDATE SET
      requests = key_monthly_usage.requests + 1,
      tokens = key_monthly_usage.tokens + excluded.tokens;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS requests_key_monthly_usage ON requests;
CREATE TRIGGER requests_key_monthly_usage
  AFTER INSERT ON requests
  FOR EACH ROW
  EXECUTE FUNCTION pg_requests_key_monthly_usage();`;
  }

  if (name === 'requests_model_monthly_usage') {
    return `CREATE OR REPLACE FUNCTION pg_requests_model_monthly_usage() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.request_type = 'chat' AND NEW.created_at IS NOT NULL THEN
    INSERT INTO model_monthly_usage (platform, model_id, month, tokens)
    VALUES (NEW.platform, NEW.model_id, substr(NEW.created_at::text, 1, 7),
            NEW.input_tokens + NEW.output_tokens)
    ON CONFLICT (platform, model_id, month) DO UPDATE SET
      tokens = model_monthly_usage.tokens + excluded.tokens;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS requests_model_monthly_usage ON requests;
CREATE TRIGGER requests_model_monthly_usage
  AFTER INSERT ON requests
  FOR EACH ROW
  EXECUTE FUNCTION pg_requests_model_monthly_usage();`;
  }

  return null;
}

/** Translate a SQLite CREATE TRIGGER statement to its PostgreSQL equivalent. */
export function translateCreateTrigger(sql: string): string {
  const match = sql.match(/CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z0-9_]+)/i);
  const name = match?.[1];
  if (!name) throw new Error(`Unsupported CREATE TRIGGER statement: ${sql.slice(0, 80)}`);
  const translated = triggerDefinition(name);
  if (!translated) {
    throw new Error(`PostgreSQL adapter has no translation for trigger "${name}"`);
  }
  return translated;
}

function translateDropTrigger(sql: string): string {
  return sql.replace(
    /DROP\s+TRIGGER\s+(IF\s+EXISTS\s+)?["'`]?([A-Za-z0-9_]+)["'`]?\s*(?:ON\s+[A-Za-z0-9_"]+)?;?/gi,
    (_all, ifExists: string | undefined, name: string) => {
      const table = TRIGGER_TABLES[name];
      if (!table) return _all;
      return `DROP TRIGGER ${ifExists ?? ''}${name} ON ${table};`;
    },
  );
}

/**
 * Apply a transformation only to SQL code, leaving single-quoted strings,
 * double-quoted identifiers, and comments untouched.
 */
function mapOutsideQuotes(sql: string, fn: (chunk: string) => string): string {
  let out = '';
  let chunk = '';
  let i = 0;
  const flush = () => {
    if (chunk) {
      out += fn(chunk);
      chunk = '';
    }
  };
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      flush();
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") j += 2;
          else { j += 1; break; }
        } else {
          j += 1;
        }
      }
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '"') {
      flush();
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') j += 2;
          else { j += 1; break; }
        } else {
          j += 1;
        }
      }
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      flush();
      let j = sql.indexOf('\n', i);
      if (j < 0) j = sql.length;
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      flush();
      const end = sql.indexOf('*/', i + 2);
      const j = end < 0 ? sql.length : end + 2;
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    chunk += ch;
    i += 1;
  }
  flush();
  return out;
}

export interface TranslateOptions {
  /** Append `RETURNING id` to an INSERT so `.run()` can report lastInsertRowid. */
  appendReturningId?: boolean;
  /** True when the INSERT target table has an `id` column. */
  tableHasId?: boolean;
}

/**
 * Translate one SQLite statement to PostgreSQL.
 */
export function translateSql(sql: string, options: TranslateOptions = {}): string {
  const trimmed = sql.trim();

  // PRAGMA introspection used by migrations and runtime checks.
  const tableInfo = trimmed.match(/^PRAGMA\s+table_info\s*\(\s*([^)]+?)\s*\)\s*;?$/i);
  if (tableInfo) return tableInfoSql(tableNameFromPragmaArg(tableInfo[1]));
  const fkList = trimmed.match(/^PRAGMA\s+foreign_key_list\s*\(\s*([^)]+?)\s*\)\s*;?$/i);
  if (fkList) return foreignKeyListSql(tableNameFromPragmaArg(fkList[1]));

  // Triggers are handled as complete statements (their bodies contain
  // semicolons and SQLite-only syntax).
  if (/^CREATE\s+TRIGGER\b/i.test(trimmed)) return translateCreateTrigger(trimmed);
  if (/^DROP\s+TRIGGER\b/i.test(trimmed)) return translateDropTrigger(trimmed);

  // Other PRAGMAs are connection settings with no direct SQL equivalent.
  if (/^PRAGMA\b/i.test(trimmed)) return 'SELECT 1 AS ok WHERE false';

  let out = translateFunctions(sql);

  let insertOrIgnore = false;
  out = mapOutsideQuotes(out, (chunk) => {
    let c = chunk;
    c = c.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, () => {
      insertOrIgnore = true;
      return 'INSERT INTO';
    });
    c = c.replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY');
    c = c.replace(/\bAUTOINCREMENT\b/gi, '');
    // Epoch-millisecond columns hold 13-digit values (SQLite INTEGER is 64-bit).
    c = c.replace(/\b([A-Za-z_][A-Za-z0-9_]*_ms)\s+INTEGER\b/gi, '$1 BIGINT');
    c = c.replace(/\bBLOB\b/gi, 'BYTEA');
    c = c.replace(/\bsqlite_master\b/gi, SQLITE_MASTER_REPLACEMENT);
    c = c.replace(/\bIFNULL\s*\(/gi, 'COALESCE(');
    // SQLite's two-argument MAX/MIN are scalar functions; PostgreSQL names
    // those GREATEST/LEAST (MAX/MIN with two arguments is an aggregate error).
    c = c.replace(/\bMAX\s*\(([^(),]+),\s*([^()]+)\)/gi, 'GREATEST($1, $2)');
    c = c.replace(/\bMIN\s*\(([^(),]+),\s*([^()]+)\)/gi, 'LEAST($1, $2)');
    c = c.replace(/\bLIKE\b/gi, 'ILIKE');
    // Table rebuilds in migrations drop a table while other tables reference
    // it (SQLite had foreign_keys off). CASCADE drops those FKs; the adapter
    // re-adds them after the RENAME that follows.
    c = c.replace(/\bDROP\s+TABLE\s+(IF\s+EXISTS\s+)?([A-Za-z_][A-Za-z0-9_]*)/gi, (match, ifExists: string | undefined, name: string, offset: number, whole: string) => {
      if (/^\s*CASCADE\b/i.test(whole.slice(offset + match.length, offset + match.length + 16))) return match;
      return `DROP TABLE ${ifExists ?? ''}${name} CASCADE`;
    });
    return c;
  });

  // Placeholders: ? -> $1, $2, ... in code (not inside literals/comments).
  let paramIndex = 0;
  out = mapOutsideQuotes(out, (chunk) => chunk.replace(/\?/g, () => `$${++paramIndex}`));

  out = qualifyOnConflictAssignments(out);

  if (insertOrIgnore) {
    const semicolon = /;\s*$/.test(out);
    const body = semicolon ? out.replace(/;\s*$/, '') : out;
    out = `${body} ON CONFLICT DO NOTHING${semicolon ? ';' : ''}`;
  }

  if (options.appendReturningId && options.tableHasId && !/\bRETURNING\b/i.test(out)) {
    const semicolon = /;\s*$/.test(out);
    const body = semicolon ? out.replace(/;\s*$/, '') : out;
    out = `${body} RETURNING id${semicolon ? ';' : ''}`;
  }

  return out;
}

/**
 * Replace better-sqlite3 named parameters (@name, :name, $name) with `?`
 * placeholders and return the parameter name for each occurrence, in order.
 * The adapter binds those names from the single object argument.
 */
export function replaceNamedParams(sql: string): { sql: string; names: string[] } {
  const names: string[] = [];
  const out = mapOutsideQuotes(sql, (chunk) =>
    chunk.replace(/(?<!:)([:@$])([A-Za-z_][A-Za-z0-9_]*)/g, (_match, _prefix: string, name: string) => {
      names.push(name);
      return '?';
    }),
  );
  return { sql: out, names };
}

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      current += ch;
      i += 1;
      while (i < text.length) {
        current += text[i];
        if (text[i] === quote) {
          if (text[i + 1] === quote) {
            current += text[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  parts.push(current);
  return parts;
}

/**
 * In PostgreSQL, a bare column name on the right side of ON CONFLICT DO UPDATE
 * SET is ambiguous because both the target row and `excluded` expose it
 * (`SET count = count + 1` fails). SQLite resolves it to the target row, so
 * qualify those references with the target table name.
 */
function qualifyOnConflictAssignments(sql: string): string {
  const tableMatch = sql.match(/^\s*INSERT\s+INTO\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)/i);
  if (!tableMatch) return sql;
  const table = tableMatch[1];
  const conflictRe = /\bON\s+CONFLICT\s*(?:\([^)]*\))?\s*DO\s+UPDATE\s+SET\s+/gi;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = conflictRe.exec(sql)) !== null) {
    const bodyStart = match.index + match[0].length;
    let bodyEnd = sql.length;
    const tail = sql.slice(bodyStart);
    const returning = tail.search(/\bRETURNING\b/i);
    if (returning >= 0) bodyEnd = Math.min(bodyEnd, bodyStart + returning);
    const semi = tail.indexOf(';');
    if (semi >= 0) bodyEnd = Math.min(bodyEnd, bodyStart + semi);
    const body = sql.slice(bodyStart, bodyEnd);
    const assignments = splitTopLevelCommas(body);
    const columns = new Set<string>();
    const parsed = assignments.map((assignment) => {
      let depth = 0;
      let eq = -1;
      let i = 0;
      while (i < assignment.length) {
        const ch = assignment[i];
        if (ch === "'" || ch === '"') {
          const quote = ch;
          i += 1;
          while (i < assignment.length) {
            if (assignment[i] === quote) {
              if (assignment[i + 1] === quote) { i += 2; continue; }
              i += 1;
              break;
            }
            i += 1;
          }
          continue;
        }
        if (ch === '(') depth += 1;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (ch === '=' && depth === 0) { eq = i; break; }
        i += 1;
      }
      if (eq < 0) return assignment;
      const lhs = assignment.slice(0, eq);
      const rhs = assignment.slice(eq + 1);
      const name = lhs.trim().replace(/^.*\./, '').replace(/^["`]|["`]$/g, '');
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) columns.add(name);
      return `${lhs}=${rhs}`;
    });
    const newBody = parsed.map((assignment) => {
      const eq = assignment.indexOf('=');
      if (eq < 0) return assignment;
      const lhs = assignment.slice(0, eq);
      let rhs = assignment.slice(eq + 1);
      rhs = mapOutsideQuotes(rhs, (chunk) => {
        let c = chunk;
        for (const column of columns) {
          const re = new RegExp(`(?<![A-Za-z0-9_.$"])${column}(?![A-Za-z0-9_"])`, 'g');
          c = c.replace(re, `${table}.${column}`);
        }
        return c;
      });
      return `${lhs}=${rhs}`;
    }).join(',');
    out += sql.slice(last, bodyStart) + newBody;
    last = bodyEnd;
  }
  if (last === 0) return sql;
  return out + sql.slice(last);
}

/** Extract the target table of an INSERT statement, or null. */
export function insertTargetTable(sql: string): string | null {
  const match = sql.match(/\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+["'`]?([A-Za-z_][A-Za-z0-9_]*)/i);
  return match?.[1] ?? null;
}

/** Whether an SQL statement is a plain INSERT that can take RETURNING id. */
export function isInsertStatement(sql: string): boolean {
  return /^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\b/i.test(sql);
}

/** Whether an SQL statement is a read query (returns rows). */
export function isSelectLike(sql: string): boolean {
  return /^\s*(?:SELECT|WITH|PRAGMA|SHOW|VALUES)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
}

/**
 * Split a multi-statement SQLite script into individual statements. Handles
 * quotes, comments, and SQLite trigger bodies (CREATE TRIGGER ... END;).
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;
  const pushCurrent = () => {
    const text = current.trim();
    if (text) statements.push(text);
    current = '';
  };
  const rest = sql;
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      current += ch;
      i += 1;
      while (i < rest.length) {
        current += rest[i];
        if (rest[i] === quote) {
          if (rest[i + 1] === quote) {
            current += rest[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '-' && rest[i + 1] === '-') {
      const end = rest.indexOf('\n', i);
      const j = end < 0 ? rest.length : end;
      current += rest.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '/' && rest[i + 1] === '*') {
      const end = rest.indexOf('*/', i + 2);
      const j = end < 0 ? rest.length : end + 2;
      current += rest.slice(i, j);
      i = j;
      continue;
    }
    if (ch === ';') {
      // Keep a CREATE TRIGGER ... BEGIN ... END; body together: its inner
      // statements also end in semicolons.
      if (/^\s*CREATE\s+TRIGGER\b/i.test(current.trim()) && !/\bEND\s*$/i.test(current.trim())) {
        current += ch;
        i += 1;
        continue;
      }
      pushCurrent();
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  pushCurrent();
  return statements;
}

/** Translate a multi-statement script (db.exec) to PostgreSQL. */
export function translateExecSql(sql: string): string {
  const parts: string[] = [];
  for (const statement of splitSqlStatements(sql)) {
    const trimmed = statement.trim();
    if (!trimmed) continue;
    if (/^PRAGMA\b/i.test(trimmed)) continue; // connection knobs: no-op
    const translated = translateSql(trimmed);
    if (translated.trim()) parts.push(translated.replace(/;\s*$/, ''));
  }
  if (parts.length === 0) return 'SELECT 1 WHERE false';
  return `${parts.join(';\n')};`;
}

/** Translate a PRAGMA call made through db.pragma(). */
export function translatePragma(source: string): string | null {
  const trimmed = source.trim();
  const tableInfo = trimmed.match(/^table_info\s*\(\s*([^)]+?)\s*\)$/i);
  if (tableInfo) return tableInfoSql(tableNameFromPragmaArg(tableInfo[1]));
  const fkList = trimmed.match(/^foreign_key_list\s*\(\s*([^)]+?)\s*\)$/i);
  if (fkList) return foreignKeyListSql(tableNameFromPragmaArg(fkList[1]));
  if (/^foreign_keys$/i.test(trimmed)) return 'SELECT 1 AS foreign_keys';
  return null; // setting/checkpoint pragmas are no-ops on PostgreSQL
}

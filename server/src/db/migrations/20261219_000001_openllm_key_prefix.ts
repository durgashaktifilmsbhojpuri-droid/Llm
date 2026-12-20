// Migration: move the stored unified API key from the old prefix to openllm-
// Created: 2026-12-19
//
// DOWN: reversible (restores the old prefix on the stored key)
//
// Existing API clients may still send the old key. The auth helpers accept
// that prefix as an alias for the same secret, so migrating the stored value
// changes the key shown in the dashboard without breaking old clients.

import type { Db } from '../types.js';

const LEGACY_PREFIX = 'freellmapi-';
const OPENLLM_PREFIX = 'openllm-';

function rewriteStoredPrefix(db: Db, from: string, to: string): void {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'unified_api_key'").get() as { value: string } | undefined;
  if (!row?.value.startsWith(from)) return;
  db.prepare("UPDATE settings SET value = ? WHERE key = 'unified_api_key'")
    .run(`${to}${row.value.slice(from.length)}`);
}

export function up(db: Db): void {
  rewriteStoredPrefix(db, LEGACY_PREFIX, OPENLLM_PREFIX);
}

export function down(db: Db): void {
  rewriteStoredPrefix(db, OPENLLM_PREFIX, LEGACY_PREFIX);
}

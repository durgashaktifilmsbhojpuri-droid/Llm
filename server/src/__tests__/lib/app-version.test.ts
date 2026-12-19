import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb } from '../../db/index.js';
import { mintDashboardToken } from '../helpers/auth.js';
import { getAppVersion, resetAppVersionCache } from '../../lib/app-version.js';

describe('app version resolution', () => {
  const saved = process.env.FREEAPI_VERSION;

  beforeEach(() => {
    resetAppVersionCache();
    delete process.env.FREEAPI_VERSION;
  });

  afterEach(() => {
    resetAppVersionCache();
    if (saved === undefined) delete process.env.FREEAPI_VERSION;
    else process.env.FREEAPI_VERSION = saved;
  });

  it('uses the configured FREEAPI_VERSION', () => {
    process.env.FREEAPI_VERSION = '9.9.9';
    expect(getAppVersion()).toBe('9.9.9');
  });

  it('returns null when FREEAPI_VERSION is blank', () => {
    process.env.FREEAPI_VERSION = '   ';
    expect(getAppVersion()).toBeNull();
  });

  it('does not infer a version from workspace metadata', () => {
    expect(getAppVersion()).toBeNull();
  });

  it('caches the configured version', () => {
    process.env.FREEAPI_VERSION = '1.2.3';
    const first = getAppVersion();
    expect(first).toBe('1.2.3');
    process.env.FREEAPI_VERSION = 'ignored-because-cached';
    expect(getAppVersion()).toBe(first);
  });
});

describe('GET /api/settings/version', () => {
  const savedVersion = process.env.FREEAPI_VERSION;
  let app: Express;
  let token = '';

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    process.env.FREEAPI_VERSION = '1.2.3';
    resetAppVersionCache();
    initDb(':memory:');
    app = createApp();
    token = mintDashboardToken();
  });

  afterAll(() => {
    resetAppVersionCache();
    if (savedVersion === undefined) delete process.env.FREEAPI_VERSION;
    else process.env.FREEAPI_VERSION = savedVersion;
  });

  async function get(headers: Record<string, string>) {
    const server = app.listen(0, '127.0.0.1');
    if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/settings/version`, { headers });
    const body = await res.json().catch(() => null);
    server.close();
    return { status: res.status, body };
  }

  it('serves the version to a signed-in dashboard', async () => {
    const { status, body } = await get({ Authorization: `Bearer ${token}` });
    expect(status).toBe(200);
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('requires auth — a build number is not for anonymous callers', async () => {
    const { status } = await get({});
    expect(status).toBe(401);
  });

  it('does not collide with the Ollama emulation, which already owns /api/version', async () => {
    // The obvious path for this endpoint was /api/version — but ollamaRouter is
    // mounted first and serves it to real Ollama clients, which gate features on
    // its value. Mounting there would have shadowed it and produced a dead route
    // besides. This asserts /api/version is still ANSWERED BY OLLAMA: with the
    // emulation off (the default) that is its own 404, never a version payload.
    const server = app.listen(0, '127.0.0.1');
    if (!server.listening) await new Promise<void>(resolve => server.once('listening', () => resolve()));
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/version`);
    const body = await res.json();
    server.close();
    expect(res.status).toBe(404);
    expect(body.error).toMatch(/Ollama emulation is disabled/);
    expect(body.version).toBeUndefined();
    expect(body.version).not.toBe(getAppVersion());
  });
});

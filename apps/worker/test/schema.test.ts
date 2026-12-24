import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ensureSchema } from '../src/index';
import { req } from './helpers';

describe('registry schema', () => {
  it('brings an M1 events table up to date, idempotently', async () => {
    const db = env.REGISTRY;
    await db.batch([
      db.prepare('DROP TABLE IF EXISTS events'),
      db.prepare(
        'CREATE TABLE events (id TEXT PRIMARY KEY, name TEXT NOT NULL, mode TEXT NOT NULL, sandbox INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)',
      ),
      db.prepare("INSERT INTO events (id, name, mode, sandbox, created_at) VALUES ('old', 'Old Cup', '1v4', 0, 1)"),
    ]);
    await ensureSchema(env, true);
    await ensureSchema(env, true);
    const cols = (await db.prepare('PRAGMA table_info(events)').all<{ name: string }>()).results.map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['sandbox_of', 'expires_at', 'deleted_at', 'deleted_by', 'deleted_with', 'org_id']));
    const list = await req('/api/admin/events', { admin: true });
    expect(list.body.events).toContainEqual({
      id: 'old',
      name: 'Old Cup',
      mode: '1v4',
      sandbox: false,
      createdAt: 1,
      sandboxOf: null,
      expiresAt: null,
      deletedAt: null,
      deletedBy: null,
      deletedWith: null,
      purgeAt: null,
      orgId: null,
      orgName: null,
    });
  });
});

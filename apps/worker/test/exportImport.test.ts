import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { EXPORT_FORMAT, type EventInput, type ExportFile } from '@dto/core';
import { M, addMember, authHeaders, importFile, createOrg, ORIGIN, client, createEvent, createLink, inc, ref, req, setupMatchup, type Auth } from './helpers';

async function richSource() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const org = client(ev.eventId, ev.organizer.token);
  const inp = await createLink(ev.eventId, ev.organizer.token, 'inputter');
  const cas = await createLink(ev.eventId, ev.organizer.token, 'caster', 20_000);
  const i = client(ev.eventId, inp.token);
  expect((await i.post('/claims', { matchupId: M })).status).toBe(200);
  await i.append({ type: 'half.setKiller', payload: { ref: ref(), killer: 'a' } }, inc(2), inc(1));
  const wrong = (await i.append(inc(1))).body.entries[0].seq;
  const undo = (await i.append({ type: 'revoke', payload: { seq: wrong } })).body.entries[0].seq;
  await i.append({ type: 'revoke', payload: { seq: undo } }); // redo
  await i.append(inc(1, 'hookStages'), { type: 'matchup.setLive', payload: { matchupId: M, live: { game: 0, half: 1 } } });
  // 1 hook stage and no fresh hook: staff confirm the mismatch to declare the set winner.
  const declared = await org.append(
    { type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner: 'a', confirmInconsistent: true } },
    { type: 'matchup.declareWinner', payload: { matchupId: M, winner: 'a' } },
  );
  expect(declared.status).toBe(200);
  await org.post(`/links/${inp.link.id}/revoke`);
  return { ...ev, org, inp, cas };
}

async function exportOf(eventId: string, as: Auth) {
  const res = await SELF.fetch(`${ORIGIN}/api/e/${eventId}/export`, { headers: authHeaders(as) });
  return { res, body: (await res.json()) as ExportFile };
}

describe('export', () => {
  it('exports metadata, links without secrets and the full log', async () => {
    const src = await richSource();
    const { res, body } = await exportOf(src.eventId, src.organizer.token);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename="${src.eventId}.json"`);
    expect(body.format).toBe(EXPORT_FORMAT);
    expect(body.event).toEqual({ id: src.eventId, name: { primary: 'Test Cup' }, mode: '1v4', sandbox: false });
    expect(body.links.map((l) => l.id).sort()).toEqual([src.organizer.linkId, src.inp.link.id, src.cas.link.id].sort());
    expect(body.links.find((l) => l.id === src.inp.link.id)!.revoked).toBe(true);
    const text = JSON.stringify(body);
    expect(text).not.toContain(src.organizer.token);
    expect(text).not.toMatch(/token_?hash/i);
    const log = (await src.org.get('/log')).body;
    expect(body.entries).toEqual(log.entries);
    expect(body.entries.some((e) => 'undoneBy' in e)).toBe(false);

    expect((await client(src.eventId, src.cas.token).get('/export')).status).toBe(403);
  });
});

describe('import', () => {
  it('round-trips: same head state, links revoked, reissue works', async () => {
    const src = await richSource();
    const { body: file } = await exportOf(src.eventId, src.organizer.token);
    const srcSnap = (await src.org.get('/snapshot')).body;

    const r = await importFile({ file });
    expect(r.status).toBe(201);
    const { eventId, organizer } = r.body;
    expect(eventId).not.toBe(src.eventId);

    const imp = client(eventId, organizer.token);
    const snap = (await imp.get('/snapshot')).body;
    expect(snap.cursor).toBe(srcSnap.cursor);
    expect(snap.state).toEqual(srcSnap.state);
    expect((await imp.get('/log')).body.entries).toEqual(file.entries);

    const links = (await imp.get('/links')).body.links as { id: string; revoked: boolean; role: string; label: string; delayMs: number }[];
    for (const l of file.links) {
      expect(links).toContainEqual(expect.objectContaining({ id: l.id, role: l.role, label: l.label, delayMs: l.delayMs, revoked: true }));
    }
    // The importing organizer is a login, not a link; an old organizer link can't be revived.
    expect(links).toHaveLength(file.links.length);
    const back = await imp.post(`/links/${src.organizer.linkId}/reissue`);
    expect([back.status, back.body.error]).toEqual([403, 'organizer_login_only']);
    // Old tokens are not valid on the imported event.
    expect((await client(eventId, src.cas.token).get('/me')).status).toBe(401);
    expect((await client(eventId, src.organizer.token).get('/me')).status).toBe(401);

    const ri = await imp.post(`/links/${src.cas.link.id}/reissue`);
    expect(ri.status).toBe(200);
    expect(ri.body.link).toMatchObject({ id: src.cas.link.id, revoked: false, delayMs: 20_000 });
    const me = await client(eventId, ri.body.token).get('/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ linkId: src.cas.link.id, role: 'caster' });

    // History labels resolve for imported actors.
    const actors = (await imp.get('/actors')).body.actors;
    expect(actors).toContainEqual({ linkId: src.inp.link.id, role: 'inputter', label: 'inputter link' });

    const list = await req('/api/admin/events', { admin: true });
    expect(list.body.events).toContainEqual(
      expect.objectContaining({ id: eventId, name: 'Test Cup', mode: '1v4', sandbox: false, expiresAt: null }),
    );

    // The imported event keeps working.
    expect((await imp.append(inc(-1))).status).toBe(200);
  });

  it('imports logs from before the hook stats check (set winner over mismatched stats, unconfirmed)', async () => {
    const src = await richSource();
    const { body: file } = await exportOf(src.eventId, src.organizer.token);
    const entries = structuredClone(file.entries);
    const declare = entries.find((e) => e.type === 'game.declareWinner')!;
    if (declare.type === 'game.declareWinner') delete declare.payload.confirmInconsistent;
    const r = await importFile({ file: { ...file, entries } });
    expect(r.status).toBe(201);
    const snap = (await client(r.body.eventId, r.body.organizer.token).get('/snapshot')).body;
    expect(snap.state.matchups[M].games[0].declaredWinner).toBe('a');
  });

  it('imports a set winner that goes against the winner rule without a confirm', async () => {
    const src = await richSource();
    const at = (half: 0 | 1, value: number) => ({ type: 'metric.set', payload: { ref: { ...ref(), half }, metric: 'gens', value } }) as const;
    const r0 = await src.org.append(
      { type: 'config.set', payload: { hookStatsCheck: false, winnerRule: { order: ['gens'] } } },
      ...[at(0, 1), at(1, 4)],
      { type: 'game.declareWinner', payload: { matchupId: M, game: 0, winner: 'b', confirmRuleMismatch: true } },
    );
    expect(r0.status).toBe(200);
    const { body: file } = await exportOf(src.eventId, src.organizer.token);
    const entries = structuredClone(file.entries);
    const last = entries.at(-1)!;
    if (last.type === 'game.declareWinner') delete last.payload.confirmRuleMismatch;
    const r = await importFile({ file: { ...file, entries } });
    expect(r.status).toBe(201);
    const snap = (await client(r.body.eventId, r.body.organizer.token).get('/snapshot')).body;
    expect(snap.state.matchups[M].games[0].declaredWinner).toBe('b');
  });

  it('keeps stage rules, and imports old logs that moved a group with matchups', async () => {
    const src = await richSource();
    const state = (await src.org.get('/snapshot')).body.state;
    const stageId = state.matchups[M].stageId;
    const rules = { optionalMetrics: { escapes: true }, hookStatsCheck: false, winnerRule: { order: ['gens', 'escapes'] } };
    const group = (to: string): EventInput => ({ type: 'group.upsert', payload: { id: 'gx', stageId: to, label: { primary: 'G' }, order: 0, teamIds: [] } });
    const { id: _, ...stage } = state.stages[stageId];
    const r0 = await src.org.append(
      { type: 'stage.setRules', payload: { stageId, rules } },
      inc(1, 'escapes'),
      { type: 'stage.upsert', payload: { ...stage, id: 'sx' } },
      group(stageId),
      { type: 'matchup.upsert', payload: { id: 'mx', stageId, groupId: 'gx', bestOf: 1, slotA: { kind: 'team', teamId: null }, slotB: { kind: 'team', teamId: null } } },
      group(stageId),
    );
    expect(r0.status).toBe(200);
    const moved = await src.org.append(group('sx'));
    expect([moved.status, moved.body.error]).toEqual([422, 'group_has_matchups']);
    const { body: file } = await exportOf(src.eventId, src.organizer.token);
    const entries = structuredClone(file.entries);
    const last = entries.at(-1)!;
    if (last.type === 'group.upsert') last.payload.stageId = 'sx';
    const r = await importFile({ file: { ...file, entries } });
    expect(r.status).toBe(201);
    const copy = (await client(r.body.eventId, r.body.organizer.token).get('/snapshot')).body.state;
    expect(copy.stages[stageId].rules).toEqual(rules);
    expect(copy.matchups[M].games[0].halves[0].values.escapes).toBe(1);
    expect(copy.groups.gx.stageId).toBe('sx');
  });

  it('imports as a sandbox that expires', async () => {
    const { eventId, organizer } = await createEvent('1v1');
    const { body: file } = await exportOf(eventId, organizer.token);
    const r = await importFile({ file, sandbox: true, ttlHours: 3 });
    expect(r.status).toBe(201);
    const state = (await client(r.body.eventId, r.body.organizer.token).get('/snapshot')).body.state;
    expect(state.config.sandbox).toBe(true);
    expect(state.config.mode).toBe('1v1');
    const list = await req('/api/admin/events', { admin: true });
    const row = list.body.events.find((e: { id: string }) => e.id === r.body.eventId);
    expect(row).toMatchObject({ sandbox: true, sandboxOf: null });
    expect(row.expiresAt).toBeGreaterThan(Date.now() + 2.9 * 3_600_000);
    expect(row.expiresAt).toBeLessThanOrEqual(Date.now() + 3 * 3_600_000);
  });

  it('needs an organizer and rejects bad files', async () => {
    const src = await richSource();
    const { body: file } = await exportOf(src.eventId, src.organizer.token);

    const { orgId, organizer } = await createOrg();
    const path = `/api/orgs/${orgId}/import`;
    expect((await req(path, { method: 'POST', token: src.organizer.token, json: { file } })).status).toBe(401);
    expect((await req(path, { method: 'POST', json: { file } })).status).toBe(401);
    expect((await req(path, { method: 'POST', as: await addMember(orgId, organizer, 'operator'), json: { file } })).status).toBe(403);

    const raw = await req(path, { method: 'POST', as: organizer, body: '{nope' });
    expect(raw.status).toBe(400);
    expect(raw.body.error).toBe('invalid_json');

    const badFormat = await importFile({ file: { ...file, format: 'other@1' } });
    expect(badFormat.status).toBe(400);
    expect(badFormat.body.error).toBe('invalid_file');

    const gap = await importFile({ file: { ...file, entries: file.entries.filter((e) => e.seq !== 3) } });
    expect(gap.status).toBe(422);
    expect(gap.body.error).toBe('non_contiguous_seq');

    // An entry that was never valid at its position: metric.inc before the matchup exists.
    const entries = structuredClone(file.entries);
    const incAt = entries.findIndex((e) => e.type === 'metric.inc');
    const matchupAt = entries.findIndex((e) => e.type === 'matchup.upsert');
    const [moved] = entries.splice(incAt, 1);
    entries.splice(matchupAt, 0, moved!);
    entries.forEach((e, i) => {
      e.seq = i + 1;
      e.ts = file.entries[i]!.ts;
    });
    const invalid = await importFile({ file: { ...file, entries } });
    expect(invalid.status).toBe(422);
    expect(invalid.body).toEqual({ error: 'unknown_half', index: matchupAt });

    const dupLinks = await importFile({ file: { ...file, links: [file.links[0], file.links[0]] } });
    expect(dupLinks.status).toBe(422);
    expect(dupLinks.body.error).toBe('duplicate_link');

    expect((await importFile({ file: { ...file, entries: [] } })).status).toBe(422);
  });
});

describe('openapi', () => {
  it('serves an OpenAPI 3.1 document without auth', async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/openapi.json`, { headers: { Origin: 'https://elsewhere.example' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const doc = (await res.json()) as any;
    expect(doc.openapi).toBe('3.1.0');
    for (const p of ['me', 'log', 'snapshot', 'ws']) expect(doc.paths).toHaveProperty(`/api/e/{eventId}/${p}`);
    expect(doc.components.securitySchemes.linkToken).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(doc.components.schemas.EventInput.oneOf ?? doc.components.schemas.EventInput.anyOf).toBeInstanceOf(Array);
    expect(JSON.stringify(doc.components.schemas.LogEntry)).toContain('seq');
    // Every local $ref resolves.
    const refs = [...JSON.stringify(doc).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g)].map((m) => m[1]!);
    for (const r of refs) expect(doc.components.schemas).toHaveProperty(r);
  });
});

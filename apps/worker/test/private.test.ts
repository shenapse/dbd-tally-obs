import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { CreateEventResponse, ExportFile, PrivateInfo, RehearsalResponse } from '@dto/core';
import { ADMIN_KEY, M, ORIGIN, client, createEvent, createLink, openSocket, req, settle, setupMatchup } from './helpers';

const FOOTER = { participantFooter: { primary: 'Check in on Discord 15 min early', ja: '15分前にチェックイン' } };
const LOBBY = { startTime: '19:30', lobby: 'code ZXCV / pw 1234', note: 'stream delay 2 min' };

async function setup() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const make = async (role: 'operator' | 'inputter' | 'caster' | 'api') => {
    const l = await createLink(ev.eventId, ev.organizer.token, role, role === 'caster' || role === 'api' ? 0 : undefined);
    return { ...client(ev.eventId, l.token), token: l.token, id: l.link.id };
  };
  return {
    ...ev,
    org: client(ev.eventId, ev.organizer.token),
    op: await make('operator'),
    inp: await make('inputter'),
    inp2: await make('inputter'),
    cas: await make('caster'),
    api: await make('api'),
  };
}

const put = (eventId: string, token: string, path: string, json: unknown) =>
  req<PrivateInfo & { error?: string }>(`/api/e/${eventId}/private${path}`, { method: 'PUT', token, json });

describe('private notes', () => {
  it('staff read and write; organizer/operator edit event notes; inputters need the claim', async () => {
    const s = await setup();
    expect((await s.org.get('/private')).body).toEqual({ event: {}, matchups: {}, teams: {} });

    const ev = await put(s.eventId, s.op.token, '/event', FOOTER);
    expect(ev.status).toBe(200);
    expect(ev.body).toEqual({ event: FOOTER, matchups: {}, teams: {} });
    const denied = await put(s.eventId, s.inp.token, '/event', FOOTER);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('forbidden');

    const noClaim = await put(s.eventId, s.inp.token, `/matchups/${M}`, LOBBY);
    expect(noClaim.status).toBe(403);
    expect(noClaim.body.error).toBe('claim_required');
    expect((await s.inp.post('/claims', { matchupId: M })).status).toBe(200);
    const ok = await put(s.eventId, s.inp.token, `/matchups/${M}`, LOBBY);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ event: FOOTER, matchups: { [M]: LOBBY }, teams: {} });
    // Another inputter (no claim) cannot; operator and organizer can.
    expect((await put(s.eventId, s.inp2.token, `/matchups/${M}`, {})).body.error).toBe('claim_required');
    expect((await put(s.eventId, s.organizer.token, `/matchups/${M}`, { lobby: 'new' })).status).toBe(200);
    expect((await s.inp2.get('/private')).body.matchups[M]).toEqual({ lobby: 'new' }); // PUT replaces

    // Validation.
    const unknown = await put(s.eventId, s.op.token, '/matchups/zz', LOBBY);
    expect(unknown.status).toBe(422);
    expect(unknown.body.error).toBe('unknown_matchup');
    expect((await put(s.eventId, s.op.token, `/matchups/${M}`, { lobby: 'x'.repeat(401) })).status).toBe(400);
    expect((await put(s.eventId, s.op.token, `/matchups/${M}`, { extra: 1 })).body.error).toBe('invalid_request');
    expect((await put(s.eventId, s.op.token, '/event', { participantFooter: { en: 'no primary' } })).status).toBe(400);
    const big = await put(s.eventId, s.op.token, '/event', { participantFooter: { primary: 'x'.repeat(300_000) } });
    expect(big.status).toBe(413);
    expect(big.body.error).toBe('payload_too_large');

    // Empty object deletes.
    const del = await put(s.eventId, s.op.token, `/matchups/${M}`, {});
    expect(del.body).toEqual({ event: FOOTER, matchups: {}, teams: {} });
    expect((await put(s.eventId, s.organizer.token, '/event', {})).body).toEqual({ event: {}, matchups: {}, teams: {} });
  });

  it('never reaches caster/api roles or the event log', async () => {
    const s = await setup();
    await put(s.eventId, s.organizer.token, '/event', FOOTER);
    await put(s.eventId, s.organizer.token, `/matchups/${M}`, LOBBY);

    for (const c of [s.cas, s.api]) {
      const g = await c.get('/private');
      expect(g.status).toBe(403);
      expect(g.body.error).toBe('forbidden');
      expect((await put(s.eventId, c.token, '/event', FOOTER)).status).toBe(403);
      expect((await put(s.eventId, c.token, `/matchups/${M}`, LOBBY)).status).toBe(403);
      for (const path of ['/log', '/snapshot', '/me']) expect(JSON.stringify((await c.get(path)).body)).not.toContain('ZXCV');
    }
    expect(JSON.stringify((await s.org.get('/log')).body)).not.toContain('ZXCV');
    expect(JSON.stringify((await s.org.get('/snapshot')).body)).not.toContain('Discord');
  });

  it('is pushed over WebSocket to staff only', async () => {
    const s = await setup();
    await put(s.eventId, s.organizer.token, '/event', FOOTER);

    const staff = await openSocket(s.eventId);
    staff.send({ type: 'auth', token: s.inp.token });
    await staff.next('welcome');
    await staff.next('log');
    await staff.next('claims');
    expect(await staff.next('private')).toEqual({ type: 'private', event: FOOTER, matchups: {}, teams: {} });
    // `private` follows `claims` on auth, then the Discord status.
    await staff.next('discord');
    expect(staff.messages.map((m) => m.type)).toEqual(['welcome', 'log', 'claims', 'private', 'discord']);

    const others = [];
    for (const token of [s.cas.token, s.api.token]) {
      const o = await openSocket(s.eventId);
      o.send({ type: 'auth', token });
      await o.next('welcome');
      others.push(o);
    }

    await put(s.eventId, s.op.token, `/matchups/${M}`, LOBBY);
    expect(await staff.next('private')).toEqual({ type: 'private', event: FOOTER, matchups: { [M]: LOBBY }, teams: {} });
    await settle();
    for (const o of others) {
      expect(o.messages.some((m) => m.type === 'private')).toBe(false);
      expect(JSON.stringify(o.messages)).not.toContain('ZXCV');
    }
  });

  it('is exported, restored on import (known matchups only) and only event notes go to a rehearsal', async () => {
    const s = await setup();
    await put(s.eventId, s.organizer.token, '/event', FOOTER);
    await put(s.eventId, s.organizer.token, `/matchups/${M}`, LOBBY);

    const res = await SELF.fetch(`${ORIGIN}/api/e/${s.eventId}/export`, { headers: { Authorization: `Bearer ${s.organizer.token}` } });
    const file = (await res.json()) as ExportFile;
    expect(file.private).toEqual({ event: FOOTER, matchups: { [M]: LOBBY }, teams: {} });

    const withGhost = { ...file, private: { event: FOOTER, matchups: { [M]: LOBBY, ghost: { note: 'gone' } } } };
    const imp = await req<CreateEventResponse>('/api/admin/import', { method: 'POST', token: ADMIN_KEY, json: { file: withGhost } });
    expect(imp.status).toBe(201);
    expect((await client(imp.body.eventId, imp.body.organizer.token).get('/private')).body).toEqual({
      event: FOOTER,
      matchups: { [M]: LOBBY },
      teams: {},
    });

    // Older exports without `private` import fine.
    const { private: _omit, ...old } = file;
    const imp2 = await req<CreateEventResponse>('/api/admin/import', { method: 'POST', token: ADMIN_KEY, json: { file: old } });
    expect(imp2.status).toBe(201);
    expect((await client(imp2.body.eventId, imp2.body.organizer.token).get('/private')).body).toEqual({ event: {}, matchups: {}, teams: {} });

    const reh = await s.org.post<RehearsalResponse>('/rehearsal', {});
    expect(reh.status).toBe(201);
    expect((await client(reh.body.eventId, reh.body.organizer.token).get('/private')).body).toEqual({
      event: FOOTER,
      matchups: {},
      teams: {},
    });
  });
});

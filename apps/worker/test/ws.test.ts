import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { M, advanceClock, client, createEvent, createLink, inc, openSocket, room, settle, setupMatchup } from './helpers';

describe('websocket', () => {
  it('staff: auth, welcome, initial log, claims, live appends, ping', async () => {
    const { eventId, organizer } = await createEvent();
    await setupMatchup(eventId, organizer.token);
    const org = client(eventId, organizer.token);
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: organizer.token, after: 2 });

    const welcome = await s.next('welcome');
    expect(welcome.me).toMatchObject({ eventId, role: 'organizer', linkId: organizer.linkId });
    expect(typeof welcome.serverNow).toBe('number');
    const log = await s.next('log');
    expect(log.reset).toBe(false);
    expect(log.entries.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(log.cursor).toBe(5);
    expect((await s.next('claims')).claims).toEqual([]);

    const seq = (await org.append(inc())).body.entries[0].seq;
    const pushed = await s.next('log');
    expect(pushed.entries.map((e) => e.seq)).toEqual([seq]);
    expect(pushed.cursor).toBe(seq);

    await org.post('/claims', { matchupId: M });
    expect((await s.next('claims')).claims).toHaveLength(1);

    s.send({ type: 'ping' });
    await s.next('pong');
    s.ws.close(1000);
  });

  it('rejects bad tokens and closes sockets of revoked links', async () => {
    const { eventId, organizer } = await createEvent();
    const bad = await openSocket(eventId);
    bad.send({ type: 'auth', token: 'f'.repeat(64) });
    expect((await bad.next('error')).error).toBe('unauthorized');
    expect((await bad.closed).code).toBe(4001);

    const op = await createLink(eventId, organizer.token, 'operator');
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: op.token });
    await s.next('welcome');
    await client(eventId, organizer.token).post(`/links/${op.link.id}/revoke`);
    expect((await s.closed).code).toBe(4001);
  });

  it('unauthenticated sockets are closed after the auth timeout', async () => {
    const { eventId } = await createEvent();
    const s = await openSocket(eventId);
    await advanceClock(eventId, 11_000);
    expect(await runDurableObjectAlarm(room(eventId))).toBe(true);
    expect((await s.closed).code).toBe(4000);
  });

  it('caster: receives an entry only when the alarm fires after the delay', async () => {
    const { eventId, organizer } = await createEvent();
    await setupMatchup(eventId, organizer.token);
    const org = client(eventId, organizer.token);
    const cas = await createLink(eventId, organizer.token, 'caster', 10_000);
    await advanceClock(eventId, 11_000);

    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: cas.token });
    await s.next('welcome');
    const first = await s.next('log');
    expect(first.cursor).toBe(5);
    expect(first.horizon).toBe(5);
    const casterMsg = await s.next('caster');
    expect(casterMsg.state.delayMs).toBe(10_000);

    const seq = (await org.append(inc())).body.entries[0].seq;
    await settle();
    expect(s.messages.filter((m) => m.type === 'log')).toHaveLength(1);
    expect(JSON.stringify(s.messages)).not.toContain(`"seq":${seq}`);

    // Alarm before the release time pushes nothing.
    await advanceClock(eventId, 5_000);
    await runDurableObjectAlarm(room(eventId));
    await settle();
    expect(s.messages.filter((m) => m.type === 'log')).toHaveLength(1);

    await advanceClock(eventId, 5_500);
    expect(await runDurableObjectAlarm(room(eventId))).toBe(true);
    const released = await s.next('log');
    expect(released.reset).toBe(false);
    expect(released.entries.map((e) => e.seq)).toEqual([seq]);
    expect(released.cursor).toBe(seq);

    // Caster changes reach every socket of the link (control page + overlays).
    const overlay = await openSocket(eventId);
    overlay.send({ type: 'auth', token: cas.token, after: seq });
    await overlay.next('welcome');
    expect((await overlay.next('log')).entries).toEqual([]);
    await overlay.next('caster');
    await client(eventId, cas.token).patch('/caster', { patch: { mode: 'hold', holdCursor: 2 } });
    for (const sock of [s, overlay]) {
      const c = await sock.next('caster');
      expect(c.state).toMatchObject({ mode: 'hold', holdCursor: 2 });
      const l = await sock.next('log');
      expect(l.reset).toBe(true);
      expect(l.cursor).toBe(2);
      expect(l.entries.map((e) => e.seq)).toEqual([1, 2]);
    }
  });

  it('survives hibernation: state reloads and sockets keep receiving', async () => {
    const { eventId, organizer } = await createEvent();
    await setupMatchup(eventId, organizer.token);
    const s = await openSocket(eventId);
    s.send({ type: 'auth', token: organizer.token });
    await s.next('welcome');
    await s.next('log');
    await evictDurableObject(room(eventId), { webSockets: 'hibernate' });
    const seq = (await client(eventId, organizer.token).append(inc())).body.entries[0].seq;
    expect(seq).toBe(6);
    const pushed = await s.next('log');
    expect(pushed.entries.map((e) => e.seq)).toEqual([seq]);
  });
});

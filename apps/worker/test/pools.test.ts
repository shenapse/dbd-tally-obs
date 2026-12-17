import { describe, expect, it } from 'vitest';
import type { EventInput } from '@dto/core';
import { M, client, createEvent, createLink, setupMatchup } from './helpers';

const pools: EventInput = {
  type: 'config.set',
  payload: {
    maps: [
      { id: 'a', name: { primary: 'Map A' } },
      { id: 'b', name: { primary: 'Map B' } },
    ],
    killers: [{ id: 'k', name: { primary: 'Killer K' }, mapIds: ['a'] }],
  },
};
const pick = (killerId: string, mapId: string): EventInput => ({ type: 'game.setPick', payload: { matchupId: M, game: 0, killerId, mapId } });

describe('killer and map pools', () => {
  it('only the organizer sets pools; claimed staff pick allowed combinations from them', async () => {
    const ev = await createEvent();
    const { eventId, organizer } = ev;
    await setupMatchup(eventId, organizer.token);
    const org = client(eventId, organizer.token);
    const op = client(eventId, (await createLink(eventId, organizer.token, 'operator')).token);
    const inp = client(eventId, (await createLink(eventId, organizer.token, 'inputter')).token);

    expect((await op.append(pools)).status).toBe(403);
    expect((await inp.append(pools)).status).toBe(403);
    expect((await org.append(pools)).status).toBe(200);

    expect((await inp.append(pick('k', 'a'))).body.error).toBe('claim_required');
    await inp.post('/claims', { matchupId: M });
    const bad = await inp.append(pick('k', 'b'));
    expect([bad.status, bad.body.error]).toEqual([422, 'map_not_allowed']);
    const typed = await inp.append({ type: 'game.setMap', payload: { matchupId: M, game: 0, map: 'Typed' } });
    expect([typed.status, typed.body.error]).toEqual([422, 'map_pool_only']);
    expect((await inp.append(pick('k', 'a'))).status).toBe(200);

    const { state } = (await org.get('/snapshot')).body;
    expect(state.matchups[M].games[0]).toMatchObject({ map: 'Map A', killerPick: { id: 'k' }, mapPick: { id: 'a' } });

    // Picker rule: organizer only. It sets the killer sides together with the picking team, in one entry.
    const rule: EventInput = { type: 'config.set', payload: { pickerPlaysKillerFirst: true } };
    expect((await op.append(rule)).status).toBe(403);
    expect((await org.append(rule)).status).toBe(200);
    expect((await inp.append({ type: 'game.setPick', payload: { matchupId: M, game: 0, pickedBy: 'b' } })).status).toBe(200);
    const ruled = (await org.get('/snapshot')).body.state.matchups[M].games[0];
    expect([ruled.pickedBy, ruled.halves[0].killer, ruled.halves[1].killer]).toEqual(['b', 'b', 'a']);

    const copy = await org.post('/rehearsal', {});
    expect(copy.status).toBe(201);
    const cs = (await client(copy.body.eventId, copy.body.organizer.token).get('/snapshot')).body.state;
    expect(cs.config.killers).toEqual(state.config.killers);
    expect(cs.config.pickerPlaysKillerFirst).toBe(true);
    expect(cs.matchups[M].games[0].killerPick).toBeNull();
  });
});

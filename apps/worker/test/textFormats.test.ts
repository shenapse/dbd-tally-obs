import { describe, expect, it } from 'vitest';
import { DEFAULT_PARTICIPANT_FORMATS, type EventInput, type PrivateInfo, type RehearsalResponse, type TextFormat } from '@dto/core';
import { client, createEvent, createLink, req, setupMatchup } from './helpers';

const fmt = (id: string, full: string): TextFormat => ({
  id,
  name: { primary: id },
  level: 'matchup',
  en: { full, statItem: '{label}: {value}', statSep: ' / ', playerSep: ', ', gameItem: 'G{game}', gameSep: '\n' },
});
const setTexts = (formats: TextFormat[] | null): EventInput => ({ type: 'texts.set', payload: { formats } });

async function setup() {
  const ev = await createEvent();
  await setupMatchup(ev.eventId, ev.organizer.token);
  const make = async (role: 'operator' | 'inputter' | 'caster' | 'api') => {
    const l = await createLink(ev.eventId, ev.organizer.token, role, role === 'caster' || role === 'api' ? 0 : undefined);
    return { ...client(ev.eventId, l.token), token: l.token };
  };
  return {
    ...ev,
    org: client(ev.eventId, ev.organizer.token),
    op: await make('operator'),
    inp: await make('inputter'),
    cas: await make('caster'),
    api: await make('api'),
  };
}

describe('text formats', () => {
  it('audience formats: organizer and operator set them in the log; others may not', async () => {
    const s = await setup();
    expect((await s.op.append(setTexts([fmt('x', '{teamA} {scoreA}-{scoreB} {teamB}')]))).status).toBe(200);
    expect((await s.org.get('/snapshot')).body.state.audienceFormats).toEqual([fmt('x', '{teamA} {scoreA}-{scoreB} {teamB}')]);
    expect((await s.org.append(setTexts(null))).status).toBe(200);
    expect((await s.org.get('/snapshot')).body.state.audienceFormats).toBeNull();
    for (const c of [s.inp, s.cas, s.api]) expect((await c.append(setTexts(null))).status).toBe(403);
    // Duplicate ids and too-long templates are refused.
    expect((await s.org.append(setTexts([fmt('x', 'a'), fmt('x', 'b')]))).status).toBe(400);
    expect((await s.org.append(setTexts([fmt('x', 'a'.repeat(2001))]))).status).toBe(400);
  });

  it('participant formats are private event notes, saved by organizer/operator', async () => {
    const s = await setup();
    const formats = [...DEFAULT_PARTICIPANT_FORMATS, fmt('secret', 'Lobby password ZXCV {lobby}')];
    const body = { participantFooter: { primary: 'Footer' }, participantFormats: formats };
    const r = await req<PrivateInfo>(`/api/e/${s.eventId}/private/event`, { method: 'PUT', token: s.op.token, json: body });
    expect(r.status).toBe(200);
    expect(r.body.event).toEqual(body);
    expect((await req(`/api/e/${s.eventId}/private/event`, { method: 'PUT', token: s.inp.token, json: body })).status).toBe(403);
    for (const c of [s.cas, s.api]) for (const path of ['/log', '/snapshot']) expect(JSON.stringify((await c.get(path)).body)).not.toContain('ZXCV');
    expect(JSON.stringify((await s.org.get('/log')).body)).not.toContain('ZXCV');

    // A rehearsal copy keeps both kinds of formats.
    await s.org.append(setTexts([fmt('x', '{teamA}')]));
    const reh = await client(s.eventId, s.organizer.token).post<RehearsalResponse>('/rehearsal', {});
    expect(reh.status).toBe(201);
    const c = client(reh.body.eventId, reh.body.organizer!.token);
    expect((await c.get('/snapshot')).body.state.audienceFormats).toEqual([fmt('x', '{teamA}')]);
    expect((await c.get('/private')).body.event.participantFormats).toEqual(formats);
  });
});

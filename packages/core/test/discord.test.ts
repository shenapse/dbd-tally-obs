import { describe, expect, it } from 'vitest';
import {
  DISCORD_MAX_CHARS,
  DISCORD_WEBHOOK_RE,
  discordCallKey,
  discordMessage,
  discordPings,
  discordRoom,
  parseMentions,
  Projector,
  type PrivateInfo,
} from '../src';
import { LogBuilder, basicSetup, matchup, stage, tslot } from './helpers';

const U1 = '111111111111111111';
const U2 = '222222222222222222';
const R1 = '333333333333333333';
const R2 = '444444444444444444';

describe('parseMentions', () => {
  it('reads pasted user and role mentions, nicknames and bare ids, deduplicated', () => {
    const r = parseMentions(`<@${U1}> <@!${U2}>, <@&${R1}>\n${R2} <@${U1}>`, 'role');
    expect(r.mentions).toEqual([
      { kind: 'user', id: U1 },
      { kind: 'user', id: U2 },
      { kind: 'role', id: R1 },
      { kind: 'role', id: R2 },
    ]);
    expect(r.invalid).toEqual([]);
    expect(parseMentions(R2, 'user').mentions).toEqual([{ kind: 'user', id: R2 }]);
  });

  it('reports what it does not understand', () => {
    const r = parseMentions(`@everyone 123 <@${U1}> <#${R1}>`, 'user');
    expect(r.mentions).toEqual([{ kind: 'user', id: U1 }]);
    expect(r.invalid).toEqual(['@everyone', '123', `<#${R1}>`]);
  });
});

describe('discordCallKey', () => {
  it('keys a call by format and the picked scope', () => {
    expect(discordCallKey('call', null, null)).toBe('call');
    expect(discordCallKey('call', 1, null)).toBe('call:g1');
    expect(discordCallKey('call', 1, 1)).toBe('call:g1:h1');
    expect(discordCallKey('a b/c', null, 0)).toBe('a_b_c');
  });
});

describe('discordPings / discordMessage', () => {
  const b = new LogBuilder();
  b.addAll([...basicSetup(), stage('s2'), matchup('m2', 's2', tslot('t1'), tslot(null)), matchup('m3', 's2', tslot('t3'), tslot('t3'))]);
  const state = new Projector(b.entries).state;
  const priv: Pick<PrivateInfo, 'teams'> = {
    teams: {
      t1: { mentions: [{ kind: 'role', id: R1 }, { kind: 'user', id: U1 }] },
      t2: { mentions: [{ kind: 'user', id: U1 }, { kind: 'user', id: U2 }] },
    },
  };

  it('pings both teams, each mention once', () => {
    const p = discordPings(state, priv, 'm1');
    expect(p.teams.map((t) => t.teamId)).toEqual(['t1', 't2']);
    expect(p.users).toEqual([U1, U2]);
    expect(p.roles).toEqual([R1]);
    expect(p.line).toBe(`<@&${R1}> <@${U1}> <@${U2}>`);
    expect(discordMessage(p, 'Matchup call')).toBe(`<@&${R1}> <@${U1}> <@${U2}>\nMatchup call`);
    expect(discordMessage(p, 'x', true)).toBe(`[REHEARSAL] <@&${R1}> <@${U1}> <@${U2}>\nx`);
    expect(discordRoom(p)).toBe(DISCORD_MAX_CHARS - p.line.length - 1);
  });

  it('leaves out TBD sides and teams without mentions', () => {
    const p = discordPings(state, priv, 'm2');
    expect(p.teams).toEqual([{ teamId: 't1', mentions: priv.teams.t1!.mentions }]);
    const none = discordPings(state, priv, 'm3');
    expect(none.teams).toEqual([{ teamId: 't3', mentions: [] }]);
    expect(none.line).toBe('');
    expect(discordMessage(none, 'hi')).toBe('hi');
    expect(discordRoom(none)).toBe(DISCORD_MAX_CHARS);
    expect(discordPings(state, null, 'nope').teams).toEqual([]);
  });
});

describe('DISCORD_WEBHOOK_RE', () => {
  it('accepts Discord webhook URLs only', () => {
    const tok = 'abcDEF_123-xyz'.repeat(4);
    expect(DISCORD_WEBHOOK_RE.test(`https://discord.com/api/webhooks/${U1}/${tok}`)).toBe(true);
    expect(DISCORD_WEBHOOK_RE.test(`https://canary.discord.com/api/v10/webhooks/${U1}/${tok}`)).toBe(true);
    expect(DISCORD_WEBHOOK_RE.test(`https://discordapp.com/api/webhooks/${U1}/${tok}`)).toBe(true);
    expect(DISCORD_WEBHOOK_RE.test(`http://discord.com/api/webhooks/${U1}/${tok}`)).toBe(false);
    expect(DISCORD_WEBHOOK_RE.test(`https://evil.com/api/webhooks/${U1}/${tok}`)).toBe(false);
    expect(DISCORD_WEBHOOK_RE.test(`https://discord.com.evil.com/api/webhooks/${U1}/${tok}`)).toBe(false);
    expect(DISCORD_WEBHOOK_RE.test(`https://discord.com/api/webhooks/${U1}/${tok}?wait=true`)).toBe(false);
  });
});

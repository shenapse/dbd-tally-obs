// Discord login (OAuth2 authorization code + PKCE) and the session endpoints.

import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { randomHex, type AuthMeResponse, type OrgSummary } from '@dto/core';
import { safeEqual } from './auth';
import {
  appOrigin,
  assertSameOrigin,
  cookieSpec,
  currentUser,
  endSession,
  isAdminUser,
  refreshSession,
  startSession,
  upsertUser,
  userInfo,
  type Ctx,
} from './accounts';
import { allow, clientIp, rateLimiters } from './rateLimit';

const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';
const ME_URL = 'https://discord.com/api/v10/users/@me';
const CALLBACK_PATH = '/api/auth/discord/callback';
/** Time to finish logging in on Discord. */
const STATE_TTL_S = 600;
const DISCORD_TIMEOUT_MS = 10_000;

/** Test hook: outbound requests to Discord. */
export const discordOauth = { fetch: (url: string, init?: RequestInit): Promise<Response> => fetch(url, init) };

/** A path on this app to return to after login; anything else becomes "/". */
export function safeNext(next: string | undefined, origin: string): string {
  if (!next || !next.startsWith('/') || next.length > 500) return '/';
  try {
    const u = new URL(next, origin);
    // The result must also re-parse as a path: "/.//evil.example" normalises to "//evil.example".
    if (u.origin !== origin || u.pathname.startsWith('//') || u.pathname.startsWith('/api/')) return '/';
    return u.pathname + u.search;
  } catch {
    return '/';
  }
}

async function pkceChallenge(verifier: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

async function fetchDiscordUser(c: Ctx, code: string, verifier: string): Promise<DiscordUser> {
  const signal = AbortSignal.timeout(DISCORD_TIMEOUT_MS);
  const tok = await discordOauth.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: c.env.DISCORD_CLIENT_ID!,
      client_secret: c.env.DISCORD_CLIENT_SECRET!,
      grant_type: 'authorization_code',
      code,
      redirect_uri: appOrigin(c) + CALLBACK_PATH,
      code_verifier: verifier,
    }).toString(),
    signal,
  });
  if (!tok.ok) throw new Error(`token exchange: ${tok.status}`);
  const { access_token } = (await tok.json()) as { access_token?: unknown };
  if (typeof access_token !== 'string') throw new Error('token exchange: no access_token');
  const res = await discordOauth.fetch(ME_URL, { headers: { Authorization: `Bearer ${access_token}` }, signal });
  if (!res.ok) throw new Error(`users/@me: ${res.status}`);
  const u = (await res.json()) as DiscordUser;
  if (!/^\d{5,25}$/.test(u.id) || typeof u.username !== 'string') throw new Error('users/@me: unexpected body');
  return u;
}

export function registerAuthRoutes(app: Hono<{ Bindings: Env }>): void {
  const enabled = (env: Env) => !!env.DISCORD_CLIENT_ID && !!env.DISCORD_CLIENT_SECRET;

  app.get('/api/auth/discord/login', async (c) => {
    if (!enabled(c.env)) return c.redirect('/?login_error=not_configured');
    const origin = appOrigin(c);
    const state = randomHex(16);
    const verifier = randomHex(32);
    const { name, options } = cookieSpec(c, 'dto_oauth');
    setCookie(c, name, `${state}.${verifier}.${safeNext(c.req.query('next'), origin)}`, { ...options, maxAge: STATE_TTL_S });
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: c.env.DISCORD_CLIENT_ID!,
      scope: 'identify',
      redirect_uri: origin + CALLBACK_PATH,
      state,
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: 'S256',
      prompt: 'none',
    }).toString();
    return c.redirect(url.toString());
  });

  app.get(CALLBACK_PATH, async (c) => {
    const origin = appOrigin(c);
    const { name, options } = cookieSpec(c, 'dto_oauth');
    const saved = /^([a-f0-9]{32})\.([a-f0-9]{64})\.(\/.*)$/.exec(getCookie(c, name) ?? '');
    setCookie(c, name, '', { ...options, maxAge: 0 });
    const failed = (code: string) => c.redirect(`/?login_error=${code}`);
    if (!enabled(c.env)) return failed('not_configured');
    if (!(await allow(rateLimiters.login ?? c.env.LOGIN_RATE_LIMITER, clientIp(c.req.raw)))) return failed('rate_limited');
    // The state ties this callback to a login started in this browser.
    if (!saved || !(await safeEqual(saved[1]!, c.req.query('state') ?? ''))) return failed('state');
    const code = c.req.query('code');
    if (!code) return failed(c.req.query('error') === 'access_denied' ? 'denied' : 'failed');
    let u: DiscordUser;
    try {
      u = await fetchDiscordUser(c, code, saved[2]!);
    } catch (e) {
      console.error('discord login', e);
      return failed('failed');
    }
    const userId = await upsertUser(c.env, {
      provider: 'discord',
      provider_id: u.id,
      username: u.username.slice(0, 64),
      display_name: (u.global_name || u.username).slice(0, 64),
      avatar: typeof u.avatar === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(u.avatar) ? u.avatar : null,
    });
    await startSession(c, userId);
    return c.redirect(safeNext(saved[3], origin));
  });

  app.get('/api/auth/me', async (c) => {
    const u = await currentUser(c);
    const base = { loginEnabled: enabled(c.env) };
    if (!u) return c.json({ ...base, user: null, orgs: [] } satisfies AuthMeResponse);
    await refreshSession(c, u.expires_at);
    const { results } = await c.env.REGISTRY.prepare(
      'SELECT o.id, o.name, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name, o.id',
    )
      .bind(u.id)
      .all<OrgSummary>();
    return c.json({ ...base, user: { ...userInfo(u), admin: isAdminUser(c.env, u) }, orgs: results } satisfies AuthMeResponse);
  });

  app.post('/api/auth/logout', async (c) => {
    assertSameOrigin(c);
    await endSession(c);
    return c.json({ ok: true });
  });
}

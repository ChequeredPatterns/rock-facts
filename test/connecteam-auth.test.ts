import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isConfigured, missingEnv } from '../src/lib/config';
import {
  listConnecteamSchedulers,
  resetConnecteamTokenCache,
} from '../src/lib/connectors/connecteam';

const KEYS = [
  'CONNECTEAM_CLIENT_ID',
  'CONNECTEAM_CLIENT_SECRET',
  'CONNECTEAM_API_KEY',
  'CONNECTEAM_SCHEDULER_ID',
];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;

function setEnv(vars: Record<string, string | undefined>) {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  globalThis.fetch = realFetch;
  resetConnecteamTokenCache();
});

interface Call {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

/** A fake Connecteam: hands out tokens and answers the schedulers call. */
function fakeConnecteam(opts: { rejectFirstToken?: boolean; tokenStatus?: number } = {}) {
  const calls: Call[] = [];
  let issued = 0;
  const live = new Set<string>();
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(
      Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    calls.push({ url, headers, body: init?.body ? String(init.body) : undefined });

    if (url.endsWith('/oauth/v1/token')) {
      if (opts.tokenStatus && opts.tokenStatus !== 200) {
        return new Response(JSON.stringify({ detail: 'invalid_client' }), {
          status: opts.tokenStatus,
        });
      }
      issued++;
      const token = `tok-${issued}`;
      if (!(opts.rejectFirstToken && issued === 1)) live.add(token);
      return new Response(
        JSON.stringify({ access_token: token, token_type: 'Bearer', expires_in: 86400 }),
      );
    }
    const auth = headers.authorization ?? '';
    const key = headers['x-api-key'];
    if (key === 'disabled-key') {
      return new Response(JSON.stringify({ detail: 'API key has been disabled' }), {
        status: 403,
      });
    }
    if (!key && !live.has(auth.replace(/^Bearer /, ''))) {
      return new Response('{}', { status: 401 });
    }
    return new Response(JSON.stringify({ data: { schedulers: [{ id: 1, name: 'Crew' }] } }));
  }) as typeof fetch;
  return calls;
}

test('Connecteam is configured by an OAuth app or a legacy key, plus the scheduler', () => {
  setEnv({ CONNECTEAM_SCHEDULER_ID: '1', CONNECTEAM_CLIENT_ID: 'a', CONNECTEAM_CLIENT_SECRET: 'b' });
  assert.equal(isConfigured('connecteam'), true);
  setEnv({ CONNECTEAM_SCHEDULER_ID: '1', CONNECTEAM_API_KEY: 'k' });
  assert.equal(isConfigured('connecteam'), true);
  // Half an OAuth pair is not enough, and Setup asks for the OAuth pair.
  setEnv({ CONNECTEAM_SCHEDULER_ID: '1', CONNECTEAM_CLIENT_ID: 'a' });
  assert.equal(isConfigured('connecteam'), false);
  assert.deepEqual(missingEnv('connecteam'), ['CONNECTEAM_CLIENT_SECRET']);
  setEnv({ CONNECTEAM_CLIENT_ID: 'a', CONNECTEAM_CLIENT_SECRET: 'b' });
  assert.deepEqual(missingEnv('connecteam'), ['CONNECTEAM_SCHEDULER_ID']);
});

test('OAuth: one token request with Basic auth, then the token is reused', async () => {
  setEnv({ CONNECTEAM_CLIENT_ID: 'my-id', CONNECTEAM_CLIENT_SECRET: 'my-secret' });
  const calls = fakeConnecteam();
  await listConnecteamSchedulers();
  await listConnecteamSchedulers();
  const tokenCalls = calls.filter((c) => c.url.endsWith('/oauth/v1/token'));
  assert.equal(tokenCalls.length, 1);
  assert.equal(
    tokenCalls[0].headers.authorization,
    `Basic ${Buffer.from('my-id:my-secret').toString('base64')}`,
  );
  assert.equal(tokenCalls[0].body, 'grant_type=client_credentials');
  const apiCalls = calls.filter((c) => !c.url.endsWith('/oauth/v1/token'));
  assert.ok(apiCalls.every((c) => c.headers.authorization === 'Bearer tok-1'));
  assert.ok(apiCalls.every((c) => c.headers['x-api-key'] === undefined));
});

test('OAuth wins over a leftover API key', async () => {
  setEnv({
    CONNECTEAM_CLIENT_ID: 'id',
    CONNECTEAM_CLIENT_SECRET: 'secret',
    CONNECTEAM_API_KEY: 'disabled-key',
  });
  fakeConnecteam();
  const s = await listConnecteamSchedulers();
  assert.equal(s.length, 1);
});

test('a token rejected early is replaced once, then the call succeeds', async () => {
  setEnv({ CONNECTEAM_CLIENT_ID: 'id', CONNECTEAM_CLIENT_SECRET: 'secret' });
  const calls = fakeConnecteam({ rejectFirstToken: true });
  const s = await listConnecteamSchedulers();
  assert.equal(s.length, 1);
  assert.equal(calls.filter((c) => c.url.endsWith('/oauth/v1/token')).length, 2);
});

test('bad OAuth credentials give a plain explanation, not a crash', async () => {
  setEnv({ CONNECTEAM_CLIENT_ID: 'id', CONNECTEAM_CLIENT_SECRET: 'wrong' });
  fakeConnecteam({ tokenStatus: 401 });
  await assert.rejects(listConnecteamSchedulers(), /refused the OAuth client ID and secret.*invalid_client/);
});

test("a disabled API key passes on Connecteam's own reason", async () => {
  setEnv({ CONNECTEAM_API_KEY: 'disabled-key' });
  fakeConnecteam();
  await assert.rejects(listConnecteamSchedulers(), /API key has been disabled/);
});

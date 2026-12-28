import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRemote } from './remote';

vi.mock('./config', () => ({
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_KEY: 'sb_publishable_test',
  isSyncConfigured: true,
}));

const { openConnection } = await import('./client');

const encode = (value: object) => btoa(JSON.stringify(value)).replaceAll('=', '');

/** Puts a session where supabase-js keeps it. */
function signIn(id: string, expiresIn = 3600) {
  const exp = Math.floor(Date.now() / 1000) + expiresIn;
  const token = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: id, exp })}.sig`;
  const session = {
    access_token: token,
    refresh_token: 'refresh',
    expires_at: exp,
    expires_in: expiresIn,
    token_type: 'bearer',
    user: { id },
  };
  localStorage.setItem('sb-test-auth-token', JSON.stringify(session));
  return token;
}

let requests: { path: string; bearer: string | null }[];

const NodeBlob = (await new Response('').blob()).constructor;

beforeEach(() => {
  localStorage.clear();
  requests = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  // `Response` is Node's, and does not accept jsdom's `Blob`.
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    const bearer = new Headers(init.headers).get('authorization');
    if (path.startsWith('/auth/')) {
      return Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 });
    }
    requests.push({ path, bearer });
    return Response.json([]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('sends every request as its own user', async () => {
  const token = signIn('a');
  const connection = openConnection('a');
  const remote = createRemote(connection);
  expect(await connection.getUserId()).toBe('a');
  await remote.listChanges(null, 1);
  await remote.remove(['p']);
  expect(requests).toEqual([
    { path: '/rest/v1/items', bearer: `Bearer ${token}` },
    { path: '/storage/v1/object/files', bearer: `Bearer ${token}` },
  ]);
});

it.each([
  ['another user is signed in', () => signIn('b')],
  ['nobody is signed in', () => undefined],
  ['the session cannot be renewed', () => signIn('a', -60)],
])('sends nothing when %s', async (_, prepare) => {
  signIn('a');
  const remote = createRemote(openConnection('a'));
  localStorage.clear();
  prepare();
  await expect(remote.listChanges(null, 1)).rejects.toThrow();
  await expect(remote.push([], 'a')).rejects.toThrow();
  await expect(remote.upload('p', new Blob(['x']))).rejects.toThrow();
  expect(requests).toEqual([]);
});

it('sends nothing after it is closed', async () => {
  signIn('a');
  const aborted = vi.fn(async (_: string, init: RequestInit) => {
    init.signal!.throwIfAborted();
    return Response.json([]);
  });
  vi.stubGlobal('fetch', aborted);
  const remote = createRemote(openConnection('a'));
  remote.close();
  await expect(remote.listChanges(null, 1)).rejects.toThrow('aborted');
});

describe('returning from Google', () => {
  /** Opens the page anew at `address`, with a sign-in begun or not. */
  async function open(address: string, { begun = true, reply = {} as object, status = 200 } = {}) {
    if (begun) localStorage.setItem('sb-test-auth-token-code-verifier', '"verifier"');
    window.history.replaceState(null, '', address);
    vi.stubGlobal('fetch', async () => Response.json(reply, { status }));
    vi.resetModules();
    const auth = await import('./auth');
    const result = await auth.getRedirectResult();
    return { result, address: window.location.pathname + window.location.search };
  }

  afterEach(() => window.history.replaceState(null, '', '/'));

  it('reports success', async () => {
    signIn('a');
    const session = JSON.parse(localStorage.getItem('sb-test-auth-token')!);
    localStorage.clear();
    const opened = await open('/?code=123', { reply: session });
    expect(opened).toEqual({ result: 'signed-in', address: '/' });
  });

  it('reports a refusal, but not again on reload', async () => {
    const opened = await open('/files?a=1&error=access_denied&error_description=Cancelled');
    expect(opened).toEqual({ result: { error: 'Cancelled' }, address: '/files?a=1' });
    expect((await open('/files?a=1')).result).toBeNull();
  });

  it('reports a code that was refused', async () => {
    const reply = { error_code: 'bad_code', msg: 'Bad code' };
    const opened = await open('/?code=123', { reply, status: 400 });
    expect(opened).toEqual({ result: { error: expect.any(String) }, address: '/' });
  });

  it('ignores a code it did not ask for', async () => {
    expect((await open('/?code=123', { begun: false })).result).toBeNull();
  });
});

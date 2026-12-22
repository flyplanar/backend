import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ORIGIN, PASSWORD, pkce, startInstance } from './harness.ts';

test('first run needs the setup code and creates exactly one administrator', async () => {
  const h = await startInstance({ setup: false });
  try {
    const input = { email: 'admin@example.org', name: 'Admin', password: PASSWORD, publicUrl: ORIGIN };
    assert.equal((await h.admin.get('/api/session')).json().setupRequired, true);
    assert.equal((await h.admin.post('/api/setup', { ...input, code: 'WRONG-CODE' })).json().error, 'wrong_setup_code');
    assert.equal((await h.admin.post('/api/setup', { ...input, code: 'TEST-CODE-1234', password: 'short' })).json().error, 'weak_password');
    const both = await Promise.all([1, 2].map((n) => h.browser().post('/api/setup', { ...input, email: `a${n}@example.org`, code: 'TEST-CODE-1234' })));
    assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
    assert.equal(h.ctx.accounts.count(), 1);
    assert.equal((await h.browser().post('/api/setup', { ...input, code: 'TEST-CODE-1234' })).statusCode, 409);
  } finally {
    await h.close();
  }
});

test('the session cookie is protected and only its digest is stored', async () => {
  const h = await startInstance();
  try {
    const response = await h.browser().post('/api/login', { email: 'ADMIN@example.org ', password: PASSWORD });
    const cookie = response.cookies.find((c) => c.name === 'planar_session')!;
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, 'Lax');
    const stored = h.ctx.database.all('SELECT * FROM sessions');
    assert.ok(!JSON.stringify(stored).includes(cookie.value));
  } finally {
    await h.close();
  }
});

test('a wrong email and a wrong password look the same, and guesses are limited even in parallel', async () => {
  const h = await startInstance();
  try {
    const attacker = h.browser();
    const unknown = await attacker.post('/api/login', { email: 'nobody@example.org', password: 'x' });
    const wrong = await attacker.post('/api/login', { email: 'admin@example.org', password: 'x' });
    assert.deepEqual([unknown.statusCode, unknown.body], [wrong.statusCode, wrong.body]);
    const burst = await Promise.all(Array.from({ length: 25 }, () => attacker.post('/api/login', { email: 'admin@example.org', password: 'x' })));
    assert.equal(burst.filter((r) => r.statusCode === 401).length, 9);
    assert.equal(burst.filter((r) => r.statusCode === 429).length, 16);
    assert.ok(Number(burst.at(-1)!.headers['retry-after']) > 0);
    assert.ok(h.ctx.accounts.listEvents().some((event) => event.kind === 'login_failed'));
  } finally {
    await h.close();
  }
});

test('the activity journal forgets addresses after six months', async () => {
  const h = await startInstance();
  try {
    h.clock.now += 179 * 24 * 60 * 60 * 1000;
    h.ctx.accounts.purge();
    assert.ok(h.ctx.accounts.listEvents().some((event) => event.kind === 'setup'));
    h.clock.now += 2 * 24 * 60 * 60 * 1000;
    h.ctx.accounts.record('login_failed', { detail: 'someone@example.org', ip: '192.0.2.1' });
    h.ctx.accounts.purge();
    assert.deepEqual(h.ctx.accounts.listEvents().map((event) => event.kind), ['login_failed']);
  } finally {
    await h.close();
  }
});

test('guesses from many addresses are limited without locking out the owner', async () => {
  const h = await startInstance();
  try {
    const from = (ip: string, password: string) => h.app.inject({
      method: 'POST', url: '/api/login', remoteAddress: ip, payload: { email: 'admin@example.org', password },
      headers: { host: 'planar.test', origin: 'https://planar.test', 'x-planar-web': '1' },
    });
    const codes: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      codes.push(...await Promise.all(Array.from({ length: 20 }, async (_, i) => (await from(`203.0.113.${i % 6}`, 'x')).statusCode)));
    }
    assert.equal(codes.filter((code) => code === 401).length, 50);
    assert.equal(codes.filter((code) => code === 429).length, 10);
    // Even the right password is refused from a new address, but not from the one used at setup.
    assert.equal((await from('198.51.100.7', PASSWORD)).statusCode, 429);
    assert.equal((await from('127.0.0.1', PASSWORD)).statusCode, 200);
  } finally {
    await h.close();
  }
});

test('wrong setup codes and a flood of strangers do not keep the owner out', async () => {
  const h = await startInstance({ setup: false });
  try {
    const headers = { host: 'planar.test', origin: ORIGIN, 'x-planar-web': '1' };
    const setup = (ip: string, code: string) => h.app.inject({
      method: 'POST', url: '/api/setup', remoteAddress: ip, headers, payload: { code, email: 'admin@example.org', name: 'Admin', password: PASSWORD, publicUrl: ORIGIN },
    });
    const wrong = await Promise.all(Array.from({ length: 120 }, async () => (await setup('203.0.113.1', 'AAAA-BBBB-CCCC')).statusCode));
    assert.equal(wrong.filter((code) => code === 403).length, 100);
    assert.equal((await setup('198.51.100.7', 'TEST-CODE-1234')).statusCode, 200);

    const login = (ip: string, email: string, password: string) => h.app.inject({ method: 'POST', url: '/api/login', remoteAddress: ip, headers, payload: { email, password } });
    const flood = Array.from({ length: 80 }, (_, i) => login(`203.0.113.${i}`, `stranger${i}@example.org`, 'x'));
    const started = performance.now();
    const owner = await login('198.51.100.7', 'admin@example.org', PASSWORD);
    const waited = performance.now() - started;
    assert.equal(owner.statusCode, 200);
    const strangers = await Promise.all(flood);
    assert.ok(performance.now() - started > waited * 2, 'the owner goes first');
    const refused = strangers.filter((r) => r.statusCode === 503);
    assert.ok(refused.length >= 40);
    assert.equal(refused[0]!.json().error, 'sign_in_busy');
  } finally {
    await h.close();
  }
});

test('changes from another site are refused', async () => {
  const h = await startInstance();
  try {
    const patch = (headers: Record<string, string>) => h.admin.send('PATCH', '/api/account', { name: 'Hacked' }, headers);
    assert.equal((await patch({ 'x-planar-web': '' })).statusCode, 403);
    assert.equal((await patch({ 'sec-fetch-site': 'cross-site' })).statusCode, 403);
    assert.equal((await patch({ 'sec-fetch-site': 'same-site' })).statusCode, 403);
    assert.equal((await patch({ origin: 'https://evil.test' })).statusCode, 403);
    assert.equal((await patch({})).statusCode, 200);
    assert.equal((await h.admin.get('/api/session')).headers['access-control-allow-origin'], undefined);
  } finally {
    await h.close();
  }
});

test('members cannot reach administration, and the last administrator stays', async () => {
  const h = await startInstance();
  try {
    const member = await h.member('bob@example.org');
    for (const url of ['/api/admin/status', '/api/admin/settings', '/api/admin/users', '/api/admin/events']) {
      assert.equal((await member.get(url)).statusCode, 403, url);
      assert.equal((await h.browser().get(url)).statusCode, 401, url);
    }
    assert.equal((await member.patch('/api/admin/settings', { instanceName: 'x' })).statusCode, 403);
    const { id } = (await h.admin.get('/api/session')).json().user;
    assert.equal((await h.admin.patch(`/api/admin/users/${id}`, { role: 'member' })).json().error, 'last_admin');
    assert.equal((await h.admin.patch(`/api/admin/users/${id}`, { disabled: true })).json().error, 'last_admin');
    assert.equal((await h.admin.delete(`/api/admin/users/${id}`)).json().error, 'last_admin');
  } finally {
    await h.close();
  }
});

test('disabling an account cuts its sessions and phones at once', async () => {
  const h = await startInstance();
  try {
    const bob = await h.member('bob@example.org');
    const phone = await h.phone(bob);
    const { id } = (await bob.get('/api/session')).json().user;
    assert.equal((await phone.send('GET', '/v1/me')).statusCode, 200);
    await h.admin.patch(`/api/admin/users/${id}`, { disabled: true });
    assert.equal((await bob.get('/api/library')).statusCode, 401);
    assert.equal((await phone.send('GET', '/v1/me')).statusCode, 401);
  } finally {
    await h.close();
  }
});

test('changing the password signs out the other browsers only', async () => {
  const h = await startInstance();
  try {
    const other = h.browser();
    await other.post('/api/login', { email: 'admin@example.org', password: PASSWORD });
    assert.equal((await h.admin.post('/api/account/password', { current: 'wrong', password: 'another long one' })).statusCode, 403);
    assert.equal((await h.admin.post('/api/account/password', { current: PASSWORD, password: 'another long one' })).statusCode, 204);
    assert.equal((await h.admin.get('/api/library')).statusCode, 200);
    assert.equal((await other.get('/api/library')).statusCode, 401);
  } finally {
    await h.close();
  }
});

test('sessions expire when idle', async () => {
  const h = await startInstance();
  try {
    h.clock.now += 31 * 24 * 60 * 60 * 1000;
    assert.equal((await h.admin.get('/api/library')).statusCode, 401);
  } finally {
    await h.close();
  }
});

test('a phone connects with a one-time code bound to its own secret', async () => {
  const h = await startInstance();
  try {
    const { verifier, challenge } = pkce();
    const state = 'state-with-enough-characters';
    const ask = async (extra: object = {}) =>
      h.admin.post('/api/connect', { redirectUri: 'planar://instance', state, codeChallenge: challenge, device: 'Alice’s iPhone', ...extra });
    const redeem = (code: string, codeVerifier = verifier, redirect = 'planar://instance') =>
      h.app.inject({ method: 'POST', url: '/v1/auth/token', payload: { code, code_verifier: codeVerifier, redirect_uri: redirect } });

    assert.equal((await ask({ redirectUri: 'https://evil.test' })).statusCode, 400);
    assert.equal((await h.browser().post('/api/connect', { redirectUri: 'planar://instance', state, codeChallenge: challenge, device: '' })).statusCode, 401);

    const location = new URL((await ask()).json().location);
    assert.equal(`${location.protocol}//${location.host}`, 'planar://instance');
    assert.equal(location.searchParams.get('state'), state);
    const code = location.searchParams.get('code')!;
    const answer = await redeem(code);
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.json().device.name, 'Alice’s iPhone');
    assert.equal((await redeem(code)).json().error, 'invalid_grant');

    // A stolen code is useless without the verifier, and trying it spends it.
    const stolen = new URL((await ask()).json().location).searchParams.get('code')!;
    assert.equal((await redeem(stolen, pkce().verifier)).statusCode, 400);
    assert.equal((await redeem(stolen)).statusCode, 400);

    const late = new URL((await ask()).json().location).searchParams.get('code')!;
    h.clock.now += 121_000;
    assert.equal((await redeem(late)).statusCode, 400);

    const headers = { authorization: `Bearer ${answer.json().token}` };
    assert.equal((await h.app.inject({ url: '/v1/me', headers })).statusCode, 200);
    assert.equal((await h.app.inject({ method: 'DELETE', url: '/v1/me/device', headers })).statusCode, 204);
    assert.equal((await h.app.inject({ url: '/v1/me', headers })).statusCode, 401);
  } finally {
    await h.close();
  }
});

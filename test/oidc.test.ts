import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeReturnPath } from '../src/oidc.ts';
import { PASSWORD, startInstance, startProvider, type Browser } from './harness.ts';

type Provider = Awaited<ReturnType<typeof startProvider>>;

async function setup(settings: object = {}) {
  const provider = await startProvider();
  const h = await startInstance();
  const saved = await h.admin.patch('/api/admin/settings', { ...provider.settings, ...settings });
  assert.equal(saved.statusCode, 200, saved.body);
  return { h, provider, close: async () => { await h.close(); await provider.close(); } };
}

async function signIn(browser: Browser, provider: Provider, query = ''): Promise<string> {
  const start = await browser.get(`/api/oidc/start${query}`);
  if (!String(start.headers.location).startsWith(provider.issuer)) return String(start.headers.location);
  return String((await browser.get(provider.approve(String(start.headers.location)))).headers.location);
}

test('single sign-on creates an account when allowed, then finds it again by identity', async () => {
  const { h, provider, close } = await setup({ oidcAutoCreate: true });
  try {
    const alice = h.browser();
    assert.equal(await signIn(alice, provider, '?returnTo=%2Fflights%3Fyear%3D2026'), '/flights?year=2026');
    const { user } = (await alice.get('/api/session')).json();
    assert.deepEqual([user.email, user.role, user.hasPassword, user.oidcLinked], ['alice@example.org', 'member', false, true]);
    provider.state.claims.email = 'alice.new@example.org';
    const again = h.browser();
    assert.equal(await signIn(again, provider), '/');
    assert.equal((await again.get('/api/session')).json().user.id, user.id);
    assert.equal(h.ctx.accounts.count(), 2);
  } finally {
    await close();
  }
});

test('unknown people are refused unless an administrator invited them', async () => {
  const { h, provider, close } = await setup();
  try {
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_no_account');
    // Someone connecting a phone keeps that destination, to try again or use a password.
    const connect = encodeURIComponent('/connect?state=a');
    assert.equal(await signIn(h.browser(), provider, `?returnTo=${connect}`), `/login?error=oidc_no_account&returnTo=${connect}`);
    await h.admin.post('/api/admin/users', { email: 'alice@example.org', name: 'Alice', role: 'member', withPassword: false });
    provider.state.claims.email_verified = false;
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_link_required');
    provider.state.claims.email_verified = true;
    assert.equal(await signIn(h.browser(), provider), '/');
    // The invitation is spent: another identity with the same email does not get in.
    provider.state.claims.sub = 'mallory';
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_link_required');
  } finally {
    await close();
  }
});

test('an identity cannot take over an existing account by using its email', async () => {
  const { h, provider, close } = await setup({ oidcAutoCreate: true });
  try {
    provider.state.claims = { sub: 'mallory', email: 'admin@example.org', email_verified: true };
    const mallory = h.browser();
    assert.equal(await signIn(mallory, provider), '/login?error=oidc_link_required');
    assert.equal((await mallory.get('/api/session')).json().user, null);
    // The real owner can link it from their session, and from the same site only.
    assert.equal((await h.admin.get('/api/oidc/start?link=1', { 'sec-fetch-site': 'cross-site' })).headers.location, '/account?error=oidc_failed');
    assert.equal(await signIn(h.admin, provider, '?link=1'), '/account?linked=1');
    assert.equal(await signIn(h.browser(), provider), '/');
  } finally {
    await close();
  }
});

test('answers that are not for this browser, forged or replayed are refused', async () => {
  const { h, provider, close } = await setup({ oidcAutoCreate: true });
  try {
    const victim = h.browser();
    const attacker = h.browser();
    const attackerCallback = provider.approve(String((await attacker.get('/api/oidc/start')).headers.location));
    assert.equal((await victim.get(attackerCallback)).headers.location, '/login?error=oidc_expired');
    await victim.get('/api/oidc/start');
    assert.equal((await victim.get(attackerCallback)).headers.location, '/login?error=oidc_failed');

    provider.state.wrongNonce = true;
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_failed');
    provider.state.wrongNonce = false;
    provider.state.audience = 'another-app';
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_failed');
    provider.state.audience = 'planar';
    provider.state.forged = true;
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_failed');
    provider.state.forged = false;

    const slow = h.browser();
    const callback = provider.approve(String((await slow.get('/api/oidc/start')).headers.location));
    h.clock.now += 11 * 60 * 1000;
    assert.equal((await slow.get(callback)).headers.location, '/login?error=oidc_expired');
    assert.equal(h.ctx.accounts.count(), 1);
  } finally {
    await close();
  }
});

test('groups decide who gets in and who administers', async () => {
  const { h, provider, close } = await setup({ oidcAutoCreate: true, oidcAllowedGroups: 'family, friends', oidcAdminGroup: 'ops' });
  try {
    assert.equal(await signIn(h.browser(), provider), '/login?error=oidc_not_allowed');
    provider.state.claims.groups = ['friends'];
    const alice = h.browser();
    assert.equal(await signIn(alice, provider), '/');
    assert.equal((await alice.get('/api/session')).json().user.role, 'member');
    provider.state.claims.groups = ['ops'];
    await signIn(alice, provider);
    assert.equal((await alice.get('/api/session')).json().user.role, 'admin');
    provider.state.claims.groups = ['family'];
    await signIn(alice, provider);
    assert.equal((await alice.get('/api/session')).json().user.role, 'member');
  } finally {
    await close();
  }
});

test('password sign-in can only be turned off once single sign-on works for the administrator', async () => {
  const { h, provider, close } = await setup();
  try {
    assert.equal((await h.admin.patch('/api/admin/settings', { passwordLogin: false })).json().setting, 'passwordLogin');
    await signIn(h.admin, provider, '?link=1');
    assert.equal((await h.admin.patch('/api/admin/settings', { passwordLogin: false })).statusCode, 200);
    assert.equal((await h.browser().post('/api/login', { email: 'admin@example.org', password: PASSWORD })).json().error, 'password_login_disabled');
    assert.equal((await h.admin.patch('/api/admin/settings', { oidcEnabled: false })).statusCode, 400);
    assert.equal((await h.admin.patch('/api/admin/settings', { oidcIssuer: 'https://other.example.org' })).statusCode, 400);
    assert.equal((await h.admin.delete('/api/account/oidc')).statusCode, 409);
    assert.equal(await signIn(h.browser(), provider), '/');
  } finally {
    await close();
  }
});

test('settings can be tested against the provider before they are saved', async () => {
  const provider = await startProvider();
  const h = await startInstance();
  try {
    const ok = await h.admin.post('/api/admin/oidc/test', { oidcIssuer: provider.issuer, oidcClientId: 'planar' });
    assert.deepEqual([ok.statusCode, ok.json().redirectUri], [200, 'https://planar.test/api/oidc/callback']);
    assert.equal((await h.admin.post('/api/admin/oidc/test', { oidcIssuer: 'http://127.0.0.1:9' })).json().error, 'oidc_unreachable');
    assert.equal(h.ctx.settings.get('oidcIssuer'), '');
  } finally {
    await h.close();
    await provider.close();
  }
});

test('people are only ever sent back to a page of this site', () => {
  for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', '/a\\b', 'javascript:alert(1)', '/a\nb', '', undefined]) assert.equal(safeReturnPath(bad), '/');
  assert.equal(safeReturnPath('/connect?state=abc'), '/connect?state=abc');
});

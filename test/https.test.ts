import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AcmeError, type issueCertificate } from '../src/acme.ts';
import { startInstance } from './harness.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function selfSigned(name: string, days = 90, key: string[] = ['-newkey', 'rsa:2048', '-nodes']) {
  const dir = mkdtempSync(join(tmpdir(), 'planar-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', ...key, '-keyout', join(dir, 'key'), '-out', join(dir, 'cert'), '-days', String(days),
      '-subj', `/CN=${name}/O=Test CA`, '-addext', `subjectAltName=${/^[\d.]+$/.test(name) ? 'IP' : 'DNS'}:${name}`], { stdio: 'ignore' });
    return { certificate: readFileSync(join(dir, 'cert'), 'utf8'), privateKey: readFileSync(join(dir, 'key'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address() as AddressInfo;
    server.close(() => resolve(port));
  });
});

/** Opens a page over real TLS, trusting only `ca`. */
function open(port: number, ca: string, options: { path?: string; method?: string; host?: string; name?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: NodeJS.Dict<string | string[]>; body: string }>((resolve, reject) => {
    const request = httpsRequest({
      port, host: '127.0.0.1', servername: options.name ?? 'planar.test', ca, path: options.path ?? '/health', method: options.method ?? 'GET',
      agent: new Agent({ keepAlive: false }), headers: { host: options.host ?? `planar.test:${port}`, ...options.headers },
    }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; }).on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    request.on('error', reject).end(options.body);
  });
}

async function startWithHttps(options: Parameters<typeof startInstance>[0] = {}) {
  const httpsPort = await freePort();
  const h = await startInstance({ now: Date.now(), ...options, config: { httpsPort, ...options.config } });
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  await h.ctx.https.start(h.app.routing);
  const save = async (settings: object) => {
    const response = await h.admin.patch('/api/admin/settings', settings);
    await h.ctx.https.refresh();
    return response;
  };
  const refused = async (settings: object) => {
    const response = await h.admin.patch('/api/admin/settings', settings);
    assert.equal(response.statusCode, 400);
    return `${response.json().setting} ${response.json().message}`;
  };
  const cookie = () => [...h.admin.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  return { ...h, httpsPort, save, refused, cookie, state: async () => (await h.admin.get('/api/admin/https')).json() };
}

test('mistakes in a certificate are explained before anything is saved', async () => {
  const h = await startWithHttps();
  try {
    const good = selfSigned('planar.test');
    const other = selfSigned('other.test');
    const own = { httpsMode: 'own', httpsCertificate: good.certificate, httpsPrivateKey: good.privateKey };
    assert.match(await h.refused({ httpsMode: 'own' }), /^httpsCertificate is required/);
    assert.match(await h.refused({ ...own, httpsCertificate: 'hello' }), /^httpsCertificate is not a certificate/);
    assert.match(await h.refused({ ...own, httpsPrivateKey: 'hello' }), /^httpsPrivateKey is not a private key/);
    assert.match(await h.refused({ ...own, httpsPrivateKey: other.privateKey }), /^httpsPrivateKey does not belong/);
    assert.match(await h.refused({ ...own, httpsCertificate: other.certificate, httpsPrivateKey: other.privateKey }), /^httpsCertificate was made for another/);
    const locked = selfSigned('planar.test', 90, ['-newkey', 'rsa:2048', '-passout', 'pass:secret-word']);
    assert.match(await h.refused({ ...own, httpsCertificate: locked.certificate, httpsPrivateKey: locked.privateKey }), /^httpsPrivateKey is protected/);
    assert.match(await h.refused({ ...own, publicUrl: 'http://planar.test' }), /^publicUrl must use HTTPS/);
    h.clock.now += 100 * DAY;
    // The session is over by then too: sign in again.
    await h.admin.post('/api/login', { email: 'admin@example.org', password: 'correct horse battery' });
    assert.match(await h.refused(own), /^httpsCertificate has expired/);
    for (const publicUrl of ['https://planar.local', 'https://planar', 'https://192.168.1.10', 'https://[2001:db8::1]']) {
      assert.match(await h.refused({ httpsMode: 'automatic', publicUrl }), /^publicUrl needs a public domain/);
    }
    assert.equal((await h.state()).listening, false);
  } finally {
    await h.close();
  }
});

test('an own certificate serves the instance, can be replaced and turned off, and its key never comes back', async () => {
  const h = await startWithHttps();
  try {
    const first = selfSigned('planar.test');
    const saved = await h.save({ httpsMode: 'own', httpsCertificate: first.certificate.replaceAll('\n', '\r\n'), httpsPrivateKey: first.privateKey });
    assert.equal(saved.statusCode, 200);
    assert.ok(!saved.body.includes('PRIVATE KEY') && !saved.body.includes('BEGIN CERTIFICATE'));
    assert.equal(saved.json().secrets.httpsPrivateKey, true);
    assert.ok(!JSON.stringify(h.ctx.database.all('SELECT * FROM settings')).includes('PRIVATE KEY'));
    const state = await h.state();
    assert.deepEqual([state.listening, state.error, state.certificate.names, state.certificate.issuer], [true, null, ['planar.test'], 'Test CA']);
    assert.equal((await open(h.httpsPort, first.certificate)).status, 200);

    // A visitor of this port cannot pretend to be a proxy, even where one is trusted.
    const seen = await open(h.httpsPort, first.certificate, {
      path: '/api/login', method: 'POST', headers: { 'content-type': 'application/json', origin: `https://planar.test:${h.httpsPort}`, 'x-planar-web': '1', 'x-forwarded-for': '6.6.6.6' },
      body: JSON.stringify({ email: 'admin@example.org', password: 'correct horse battery' }),
    });
    assert.equal(seen.status, 200);
    assert.match(String(seen.headers['set-cookie']), /; Secure/);
    assert.equal(h.ctx.accounts.listEvents(1)[0]!.ip, '127.0.0.1');

    const second = selfSigned('planar.test');
    await h.save({ httpsCertificate: second.certificate, httpsPrivateKey: second.privateKey });
    assert.equal((await open(h.httpsPort, second.certificate)).status, 200);
    await assert.rejects(open(h.httpsPort, first.certificate));

    await h.save({ httpsMode: 'off' });
    await assert.rejects(open(h.httpsPort, second.certificate), /ECONNREFUSED/);
  } finally {
    await h.close();
  }
});

test('plain HTTP is only turned away once HTTPS is proven to work', async () => {
  const h = await startWithHttps({ config: { trustProxy: 1 } });
  try {
    const { certificate, privateKey } = selfSigned('planar.test');
    const publicUrl = `https://planar.test:${h.httpsPort}`;
    assert.match(await h.refused({ httpsRedirect: true }), /^httpsRedirect needs a certificate/);
    await h.save({ publicUrl, httpsMode: 'own', httpsCertificate: certificate, httpsPrivateKey: privateKey });
    assert.match(await h.refused({ httpsRedirect: true }), /^httpsRedirect must be turned on from/);
    const plain = (url: string, method: 'GET' | 'POST' = 'GET', headers = {}) => h.app.inject({ url, method, headers: { host: 'planar.test', ...headers } });
    assert.equal((await plain('/v1/instance')).statusCode, 200);
    assert.equal((await plain('/v1/instance')).headers['strict-transport-security'], undefined);

    const patch = await open(h.httpsPort, certificate, {
      path: '/api/admin/settings', method: 'PATCH', body: '{"httpsRedirect":true}',
      headers: { cookie: h.cookie(), 'content-type': 'application/json', origin: publicUrl, 'x-planar-web': '1' },
    });
    assert.equal(patch.status, 200);
    const moved = await plain('/connect?state=a');
    assert.deepEqual([moved.statusCode, moved.headers.location], [307, `${publicUrl}/connect?state=a`]);
    assert.equal((await plain('//evil.test')).headers.location, `${publicUrl}//evil.test`);
    assert.equal((await plain('/v1/auth/token', 'POST')).json().error, 'https_required');
    assert.equal((await plain('/health')).statusCode, 200);
    assert.equal((await plain('/.well-known/acme-challenge/nothing')).statusCode, 404);
    // Never remembered for longer than a day: the certificate is ours, and could go away.
    assert.equal((await open(h.httpsPort, certificate, { path: '/v1/instance' })).headers['strict-transport-security'], 'max-age=86400');

    // An expired certificate must not lock people out.
    h.clock.now += 91 * DAY;
    assert.equal((await plain('/v1/instance')).statusCode, 200);
  } finally {
    await h.close();
  }
});

test('a new address or mode has to be proven again, and turning HTTPS off releases browsers', async () => {
  const h = await startWithHttps();
  try {
    const { certificate, privateKey } = selfSigned('planar.test');
    const publicUrl = `https://planar.test:${h.httpsPort}`;
    await h.save({ publicUrl, httpsMode: 'own', httpsCertificate: certificate, httpsPrivateKey: privateKey });
    const secure = (settings: object) => open(h.httpsPort, certificate, {
      path: '/api/admin/settings', method: 'PATCH', body: JSON.stringify(settings),
      headers: { cookie: h.cookie(), 'content-type': 'application/json', origin: publicUrl, 'x-planar-web': '1' },
    });
    const redirected = async () => (await h.app.inject({ url: '/connect', headers: { host: 'planar.test' } })).statusCode === 307;
    assert.equal((await secure({ httpsRedirect: true })).status, 200);
    assert.equal(await redirected(), true);

    // The same certificate covers this port, but nothing listens there.
    assert.equal(JSON.parse((await secure({ publicUrl: 'https://planar.test:9', httpsRedirect: true })).body).setting, 'httpsRedirect');
    const moved = JSON.parse((await secure({ publicUrl: 'https://planar.test:9' })).body);
    assert.deepEqual([moved.values.publicUrl, moved.values.httpsRedirect], ['https://planar.test:9', false]);
    assert.equal(await redirected(), false);

    assert.equal((await secure({ publicUrl })).status, 200);
    assert.equal((await secure({ httpsRedirect: true })).status, 200);
    const off = await secure({ httpsMode: 'off' });
    assert.deepEqual([off.status, off.headers['strict-transport-security'], JSON.parse(off.body).values.httpsRedirect], [200, 'max-age=0', false]);
    await h.ctx.https.refresh();
    // Back over plain HTTP: the redirect did not survive.
    await h.save({ publicUrl: 'https://planar.test:9', httpsMode: 'own' });
    assert.equal(h.ctx.https.ready, true);
    assert.equal(await redirected(), false);
  } finally {
    await h.close();
  }
});

test('an own certificate that no longer fits is reported, not shown as working', async () => {
  const h = await startWithHttps();
  try {
    const { certificate, privateKey } = selfSigned('planar.test', 30);
    await h.save({ httpsMode: 'own', httpsCertificate: certificate, httpsPrivateKey: privateKey });
    assert.equal((await h.state()).error, null);
    h.clock.now += 40 * DAY;
    await h.ctx.https.refresh();
    const state = h.ctx.https.state();
    assert.deepEqual([state.listening, state.error?.code], [true, 'https_certificate_expired']);
  } finally {
    await h.close();
  }
});

test('changing the settings gives up the certificate request under way', async () => {
  let started = 0;
  const h = await startWithHttps({
    issueCertificate: ({ signal }) => new Promise((_, reject) => {
      started += 1;
      signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
    }),
  });
  try {
    await h.admin.patch('/api/admin/settings', { publicUrl: 'https://planar.example.org', httpsMode: 'automatic' });
    while (!started) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await h.state()).busy, true);
    await h.save({ httpsMode: 'off' });
    const state = await h.state();
    assert.deepEqual([state.busy, state.error], [false, null]);
    // It is not a failure: nothing makes the next request wait.
    assert.equal(h.ctx.database.all('SELECT * FROM certificates').length, 0);
  } finally {
    await h.close();
  }
});

test('a silent connection does not hold the shutdown', async () => {
  const h = await startWithHttps();
  const { certificate, privateKey } = selfSigned('planar.test');
  await h.save({ httpsMode: 'own', httpsCertificate: certificate, httpsPrivateKey: privateKey });
  const silent = connect(h.httpsPort, '127.0.0.1');
  silent.on('error', () => {});
  await new Promise((resolve) => silent.once('connect', resolve));
  const started = Date.now();
  await h.close();
  assert.ok(Date.now() - started < 6000);
  silent.destroy();
});

test('automatic certificates are requested, kept, renewed in time, and failures are not repeated in a loop', async () => {
  const pair = selfSigned('planar.example.org', 90);
  const calls: Parameters<typeof issueCertificate>[0][] = [];
  let failure: Error | null = new AcmeError('https_domain_unreachable', 'Connection refused');
  let answered = '';
  const h = await startWithHttps({
    issueCertificate: async (options) => {
      calls.push(options);
      if (failure) throw failure;
      options.publish('token-1', 'token-1.thumbprint');
      answered = (await h.app.inject('/.well-known/acme-challenge/token-1')).body;
      options.publish('token-1', null);
      return pair;
    },
  });
  try {
    assert.equal((await h.save({ publicUrl: 'https://planar.example.org', httpsMode: 'automatic' })).statusCode, 200);
    assert.equal(calls.length, 1);
    let state = await h.state();
    assert.deepEqual([state.listening, state.error.code, state.retryAt], [false, 'https_domain_unreachable', h.clock.now + HOUR]);
    await h.ctx.https.refresh();
    assert.equal(calls.length, 1);
    // Off and on again, like a restart: the reason and the next attempt are still shown.
    await h.save({ httpsMode: 'off' });
    assert.equal((await h.state()).error, null);
    await h.save({ httpsMode: 'automatic' });
    state = await h.state();
    assert.deepEqual([calls.length, state.error.code, state.retryAt], [1, 'https_domain_unreachable', h.clock.now + HOUR]);
    h.clock.now += HOUR;
    await h.ctx.https.refresh();
    assert.equal(calls.length, 2);
    assert.equal((await h.state()).retryAt, h.clock.now + 2 * HOUR);

    failure = null;
    assert.equal((await h.admin.post('/api/admin/https/retry')).statusCode, 202);
    await h.ctx.https.refresh();
    assert.equal(calls.length, 3);
    assert.equal(answered, 'token-1.thumbprint');
    assert.equal((await h.app.inject('/.well-known/acme-challenge/token-1')).statusCode, 404);
    state = await h.state();
    assert.deepEqual([state.listening, state.error, state.certificate.names], [true, null, ['planar.example.org']]);
    assert.equal((await open(h.httpsPort, pair.certificate, { name: 'planar.example.org' })).status, 200);
    // The account is the same for every order, and keys are sealed in the database.
    assert.ok(calls[0]!.accountKey.equals(calls[2]!.accountKey));
    assert.ok(!JSON.stringify([h.ctx.database.all('SELECT * FROM certificates'), h.ctx.database.all('SELECT * FROM acme_accounts')]).includes('PRIVATE KEY'));

    h.clock.now += 55 * DAY;
    await h.ctx.https.refresh();
    assert.equal(calls.length, 3);
    h.clock.now += 6 * DAY;
    failure = new AcmeError('https_rate_limited', 'Too many', 50 * HOUR);
    await h.ctx.https.refresh();
    assert.equal(calls.length, 4);
    // A failed renewal keeps the current certificate at work.
    assert.equal(h.ctx.https.state().listening, true);
    assert.equal(h.ctx.https.state().retryAt, h.clock.now + 50 * HOUR);
  } finally {
    await h.close();
  }
});

test('a busy port is reported without stopping the server', async () => {
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => blocker.once('listening', resolve));
  const h = await startWithHttps({ config: { httpsPort: (blocker.address() as AddressInfo).port } });
  try {
    const { certificate, privateKey } = selfSigned('planar.test');
    await h.save({ httpsMode: 'own', httpsCertificate: certificate, httpsPrivateKey: privateKey });
    assert.equal((await h.state()).error.code, 'https_port_unavailable');
    blocker.close();
    await h.ctx.https.refresh();
    const state = await h.state();
    assert.deepEqual([state.listening, state.error], [true, null]);
  } finally {
    await h.close();
  }
});

test('a busy port stays reported while an automatic certificate is valid', async () => {
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => blocker.once('listening', resolve));
  const h = await startWithHttps({ config: { httpsPort: (blocker.address() as AddressInfo).port }, issueCertificate: async () => selfSigned('planar.example.org') });
  try {
    await h.save({ publicUrl: 'https://planar.example.org', httpsMode: 'automatic' });
    await h.ctx.https.refresh();
    const state = await h.state();
    assert.deepEqual([state.listening, state.error?.code, state.certificate.names], [false, 'https_port_unavailable', ['planar.example.org']]);
  } finally {
    blocker.close();
    await h.close();
  }
});

// Runs against Pebble, the test server of Let's Encrypt, when PEBBLE_HTTP_PORT says where it validates. See ci.yml.
test('a real ACME server delivers a certificate', { skip: !process.env.PEBBLE_HTTP_PORT, timeout: 60_000 }, async () => {
  const httpsPort = await freePort();
  const h = await startInstance({ now: Date.now(), config: { httpsPort, acmeDirectory: 'https://localhost:14000/dir' } });
  try {
    await h.app.listen({ host: '0.0.0.0', port: Number(process.env.PEBBLE_HTTP_PORT) });
    await h.ctx.https.start(h.app.routing);
    for (const name of ['planar.example.org', 'second.example.org']) {
      assert.equal((await h.admin.patch('/api/admin/settings', { publicUrl: `https://${name}`, httpsMode: 'automatic' })).statusCode, 200);
      await h.ctx.https.refresh();
      const state = h.ctx.https.state();
      assert.equal(state.error, null);
      assert.deepEqual([state.listening, state.certificate?.names], [true, [name]]);
    }
    const plain = await new Promise<number>((resolve, reject) => {
      httpRequest({ port: Number(process.env.PEBBLE_HTTP_PORT), host: '127.0.0.1', path: '/health' }, (r) => { r.resume(); resolve(r.statusCode!); }).on('error', reject).end();
    });
    assert.equal(plain, 200);
  } finally {
    await h.close();
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendExpoPush, type PushMessage } from '../src/flights/push.ts';
import { jsonResponse } from './helpers.ts';

const message: PushMessage = { to: 'ExpoPushToken[abc123456789]', title: 't', body: 'b', sound: 'default', data: {} };
const ticket = (details?: string) =>
  jsonResponse({ data: details ? { status: 'error', message: 'x', details: { error: details } } : { status: 'ok', id: '1' } });

test('Expo push outcomes separate dead tokens, rejected messages and transient failures', async () => {
  assert.equal((await sendExpoPush(message, async () => ticket())).kind, 'delivered');
  assert.equal((await sendExpoPush(message, async () => jsonResponse({ data: [{ status: 'ok' }] }))).kind, 'delivered');
  assert.equal((await sendExpoPush(message, async () => ticket('DeviceNotRegistered'))).kind, 'token_invalid');
  assert.equal((await sendExpoPush(message, async () => ticket('InvalidCredentials'))).kind, 'token_invalid');
  assert.equal((await sendExpoPush(message, async () => ticket('MessageTooBig'))).kind, 'rejected');
  assert.equal((await sendExpoPush(message, async () => ticket('MessageRateExceeded'))).kind, 'transient');
  assert.equal((await sendExpoPush(message, async () => jsonResponse({}, 503))).kind, 'transient');
  assert.equal((await sendExpoPush(message, async () => jsonResponse({}, 400))).kind, 'rejected');
  assert.equal((await sendExpoPush(message, async () => {
    throw new TypeError('fetch failed');
  })).kind, 'transient');
});

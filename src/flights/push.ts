export interface PushMessage {
  to: string;
  title: string;
  body: string;
  sound: 'default';
  data: Record<string, string>;
}

/**
 * - `delivered`: Expo accepted the notification.
 * - `token_invalid`: the push token is dead for good (app uninstalled, wrong project credentials);
 *   every watch using it should go.
 * - `rejected`: Expo refused this message for a reason that a retry would not fix.
 * - `transient`: network failure, Expo 5xx or rate limit; the same change may be sent again later.
 */
export type PushOutcome =
  | { kind: 'delivered' }
  | { kind: 'token_invalid'; reason: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'transient'; reason: string };

const TOKEN_ERRORS = new Set(['DeviceNotRegistered', 'InvalidCredentials', 'MismatchSenderId']);

interface Ticket {
  status?: string;
  message?: string;
  details?: { error?: string };
}

/** Sends one notification through the Expo Push Service. Never throws. */
export async function sendExpoPush(message: PushMessage, fetcher: typeof fetch = fetch): Promise<PushOutcome> {
  let response: Response;
  try {
    response = await fetcher('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Accept-Encoding': 'gzip, deflate', 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return { kind: 'transient', reason: 'Expo Push Service is unreachable' };
  }
  if (response.status === 429 || response.status >= 500) {
    return { kind: 'transient', reason: `Expo Push Service returned HTTP ${response.status}` };
  }
  if (!response.ok) return { kind: 'rejected', reason: `Expo Push Service returned HTTP ${response.status}` };

  let result: { data?: Ticket | Ticket[] };
  try {
    result = await response.json() as { data?: Ticket | Ticket[] };
  } catch {
    return { kind: 'transient', reason: 'Expo Push Service returned an unreadable response' };
  }
  const ticket = Array.isArray(result.data) ? result.data[0] : result.data;
  if (ticket?.status === 'ok') return { kind: 'delivered' };
  if (ticket?.status !== 'error') return { kind: 'transient', reason: 'Expo Push Service returned no ticket' };
  const code = ticket.details?.error ?? 'unknown';
  if (TOKEN_ERRORS.has(code)) return { kind: 'token_invalid', reason: `Expo push ticket error ${code}` };
  if (code === 'MessageRateExceeded') return { kind: 'transient', reason: `Expo push ticket error ${code}` };
  return { kind: 'rejected', reason: `Expo push ticket error ${code}` };
}

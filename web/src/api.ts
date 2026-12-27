export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly setting: string | null;
  constructor(status: number, code: string, message: string, setting: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.setting = setting;
  }
}

/** Set by the app: called when the session has ended, so it can go back to sign-in. */
export const session = { onSignedOut: () => {} };

export async function api<T = void>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'X-Planar-Web': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'The instance cannot be reached');
  }
  if (response.status === 204) return undefined as T;
  const answer = (await response.json().catch(() => ({}))) as { error?: string; message?: string; setting?: string };
  if (!response.ok) {
    if (answer.error === 'signed_out') session.onSignedOut();
    throw new ApiError(response.status, answer.error ?? 'unknown', answer.message ?? '', answer.setting ?? null);
  }
  return answer as T;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
  hasPassword: boolean;
  oidcLinked: boolean;
}

export interface Session {
  user: User | null;
  setupRequired: boolean;
  instanceName: string;
  passwordLogin: boolean;
  oidc: { label: string } | null;
  version: string;
}

export interface FlightData {
  carrier: string | null;
  number: string | null;
  departure_date: string;
  departure_at?: number | null;
  /** Real gate times (ms), once the flight is over. */
  dep_actual_at?: number | null;
  arr_actual_at?: number | null;
  cancelled_at?: number | null;
  dep_code: string;
  dep_name: string;
  dep_lat: number;
  dep_lon: number;
  arr_code: string;
  arr_name: string;
  arr_lat: number;
  arr_lon: number;
  seat: string | null;
  airline_name?: string | null;
  aircraft_type?: string | null;
  duration_min?: number | null;
}

export interface TrackSummary {
  distanceM?: number;
  airborneS?: number;
  maxAltitudeM?: number | null;
  maxGroundSpeedMps?: number | null;
}

export interface TrackInfo {
  id: string;
  flightId: string | null;
  startedAt: number;
  endedAt: number;
  summary: TrackSummary | null;
  simulated: boolean;
  points: number;
  preview: [number, number][];
  deletedAt: number | null;
}

export interface Library {
  flights: { id: string; data: FlightData; updatedAt: number; deletedAt: number | null }[];
  tracks: TrackInfo[];
  usage: { bytes: number; quotaBytes: number | null };
  trashDays: number;
  backupEnabled: boolean;
}

export interface TrackBody {
  id: string;
  points: {
    t: number[];
    lat: number[];
    lon: number[];
    alt_gnss_m: (number | null)[];
    ground_speed_mps: (number | null)[];
    track_deg: (number | null)[];
    vertical_speed_mps: (number | null)[];
    pressure_hpa: (number | null)[];
    h_accuracy_m: (number | null)[];
    source: string[];
    phase: string[];
  };
}

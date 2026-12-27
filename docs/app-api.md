# App API

What the Planar app calls. Every route below `/v1` except `GET /v1/instance` and `POST /v1/auth/token`
needs `Authorization: Bearer <device token>`. Each phone has its own token, listed and revocable in the
web interface. It does not expire: it works until the person disconnects the phone or loses the account.
Errors are `{ "error": "<code>", "message": "<English text>" }`.

## Discover the instance

`GET /v1/instance` (public)

```json
{
  "name": "Planar",
  "version": "1.0.0",
  "api": 1,
  "setupRequired": false,
  "features": { "status": true, "watches": true, "backup": true }
}
```

An older server answers `404`.

## Connect a phone

The app never sees a password. Sign-in (password or OpenID Connect) happens in the browser, then the
instance hands the app a one-time code. This is the OAuth 2.0 authorization code flow with PKCE (S256).

1. The app creates `state` (random, 16 bytes or more) and `code_verifier` (43 to 128 characters of
   `A-Z a-z 0-9 - . _ ~`), then opens an authentication session on:

   `{instance}/connect?redirect_uri=planar://instance&state=…&code_challenge=…&device=iPhone`

   `code_challenge` is `base64url(sha256(code_verifier))` without padding. `device` is optional
   (80 characters at most). `redirect_uri` must be exactly `planar://instance`.
2. After the person signs in and approves, the browser goes to
   `planar://instance?code=…&state=…`, or `planar://instance?error=access_denied&state=…`.
   The app must check `state`.
3. `POST /v1/auth/token` with `{ "code": "…", "code_verifier": "…", "redirect_uri": "planar://instance" }`
   answers `200`:

   ```json
   {
     "token": "plnr_…",
     "device": { "id": "uuid", "name": "Alice’s iPhone" },
     "user": { "id": "uuid", "name": "Alice", "email": "alice@example.org" }
   }
   ```

   A code works once and for 2 minutes. A wrong, used or expired code answers `400 invalid_grant`.
   `409 too_many_devices` means the account already has 50 phones: one must be disconnected in the web
   interface first. The code is spent in both cases, so start again from step 1.

`error=access_denied` is only sent when the person refuses on the approval page. Someone who gives up earlier,
at the identity provider for instance, closes the browser: the authentication session ends without an address.

The app needs nothing from OpenID Connect: no client ID, no issuer, no library. When the instance uses single
sign-on, the page above takes care of it, and the app gets the same code and the same permanent token.

`GET /v1/me` answers `{ "device": {…}, "user": {…} }`, or `401` when the token was revoked.

`DELETE /v1/me/device` revokes the calling token (`204`). Backed-up data stays.

A token can also be created by hand in the web interface (Devices) and pasted in the app.

## Backup

Backup is incremental. Each record has a `revision`: an opaque string chosen by the app (64 characters
at most, for instance a SHA-256 of what it sends). The app compares revisions and only sends what changed.
Compute it over a fixed list of fields, without the empty ones. If a new column in the app changed every
revision, each phone would send everything again and undo the deletions made elsewhere.

### `GET /v1/backup/manifest`

```json
{
  "flights": [{ "id": "…", "revision": "…", "deleted": false }],
  "tracks": [{ "id": "…", "revision": "…", "deleted": false }],
  "usage": { "bytes": 123456, "quotaBytes": 2147483648 }
}
```

`deleted: true` means the record was deleted from another phone or from the web interface: it is in the
trash, or already erased. **Do not send it back while its revision is the one listed**, or a deletion would
be undone by every phone that still holds the record. When the person has changed it since (another
revision), send it: it leaves the trash.
`quotaBytes` is `null` without a quota.

### `POST /v1/backup/flights`

`{ "items": [{ "id": "…", "revision": "…", "data": { …flights row… } }] }`, 1 to 200 items.
`data` is the row of the app's `flights` table with its column names (`departure_date`, `dep_code`,
`dep_lat`, …). Unknown scalar columns are kept, so newer apps can back up to older servers.
Answers `200 { "saved": 200 }`. The whole request is refused if one item is invalid.

### `PUT /v1/backup/tracks/{id}`

Body of 32 MiB at most, 250 000 points at most:

```json
{
  "revision": "…",
  "track": { "flight_id": "…", "started_at": 1766400000000, "ended_at": 1766407200000, "summary": "{…}", "simulated": 0 },
  "points": {
    "t": [1766400000000], "lat": [48.99], "lon": [2.55],
    "alt_gnss_m": [120.5], "ground_speed_mps": [80.1], "track_deg": [270], "vertical_speed_mps": [null],
    "pressure_hpa": [null], "h_accuracy_m": [5], "source": ["gnss"], "phase": ["takeoff"]
  },
  "battery": [{ "t": 1766400000000, "level": 0.8, "charging": 0 }]
}
```

Points are stored by column: all arrays have the same length, `t` is strictly increasing,
in whole milliseconds. `lat` and `lon` are never null. `source` is `gnss`, `estimated`, `simulated` or `imported`.
`phase` is `parked`, `taxi`, `takeoff`, `climb`, `cruise`, `descent`, `approach`, `landing` or `unknown`. `summary` is the
JSON text of the app's `tracks.summary` column (16 384 characters at most), or null. Only ended tracks can be backed up.
Answers `204`. `413 quota_exceeded` when the account is full, `413 too_large` when this track is over the limit,
`400 invalid_backup` when it breaks a rule above: skip that track and go on with the others.

### `POST /v1/backup/deletions`

`{ "flights": ["id"], "tracks": ["id"] }` moves records to the trash. They are erased after the number
of days set on the instance (30 by default). Unknown ids are ignored. Answers `204`.
Only call this when the person deletes a given flight or track. Never call it when the app is reset:
that is when the backup is needed.

### Restore

- `GET /v1/backup/flights?after={id}&limit=200` answers `{ "items": [{ "id", "revision", "data" }], "next": "id" | null }`,
  without the records in the trash.
- `GET /v1/backup/tracks/{id}` answers the body that was sent with `PUT`, plus `id`. Take the ids from
  `manifest.tracks` where `deleted` is false. A track in the trash or erased answers `404 track_not_found`:
  one may be deleted during a restore, so go on with the next.

Backup routes accept 600 requests per minute and per device; the others 60. Beyond that the answer is
`429 rate_limited` with `Retry-After`. Large transfers share a fixed amount of memory: `503 busy` with
`Retry-After` means trying again shortly. `503 backup_disabled` means the administrator turned backup off.

## Flight status and watches

- `GET /v1/flights/{number}/{date}?from=LIS&to=OPO`: normalized status and its provider's `{ name, url }` attribution, see `/openapi.json`. The administrator selects the main provider: AeroDataBox, FlightAware, or AirLabs. With backup sources on, another one can answer, so the attribution can change from one request to the next; a report never mixes providers.
- `GET /v1/routes/{from}/{to}/{date}`: the flights of a route on a local departure date, to find the number of one:
  `{ "flights": [{ "number", "airline", "departureAt", "arrivalAt", "departureLocal", "arrivalLocal", "aircraft" }], "attribution": {…} | null }`.
  Times are in milliseconds, or `HH:MM` at each airport when the provider gives them. An empty list means no provider lists
  any; an instance older than this route answers `404`.
- `GET /v1/flights/{number}/{date}/inbound?from=LIS&to=OPO`: the flight its aircraft makes just before,
  `{ "report": {…}, "position": {…} | null, "attribution": {…} }`, from the provider that answers for the flight itself.
  `404` when it is not known; AirLabs never knows it.
- `GET /v1/flights/{number}/{date}/track?from=LIS&to=OPO`: the path a finished flight flew, `{ "positions": [{ "t", "lat", "lon",
  "altitudeFt", "groundSpeedKt", "trackDeg" }], "attribution": {…} }`. Only FlightAware has it, else `404`. With another
  provider, the report’s `aircraft.icao24` lets the app read public ADS-B by itself.
- `GET /v1/usage`: provider requests used and allowed, `{ "day": { "used": 3, "limit": 30 }, "month": { "used": 45, "limit": 200 } }`.
  `day` is for the account, since midnight UTC; `month` is for the whole instance. `limit` is `null` without one. The routes
  of this section, errors included, say the same in a header: `X-Planar-Usage: day=3/30, month=45/200`, without the slash
  when there is no limit. Answers from the cache are not counted.
- Airports are IATA codes, or the ICAO code of an airport without one.
- `POST /v1/watches`, `DELETE /v1/watches/{id}`: change notifications through Expo Push.
  Creating a watch that exists answers `200` with the same id, so it can be repeated safely.
- `503 provider_not_configured` when the administrator has not entered a flight data key.
- `429 watch_limit_device` or `429 watch_limit_instance`: too many flights are followed. Waiting does not help, and
  there is no `Retry-After`.
- `429 provider_rate_limited`: the flight data allowance is used up, also without `Retry-After`. Keep the last status.
- `400 date_out_of_range` beyond one year in the past or in the future.

AirLabs returns the closest flight for a flight number, so it only matches around the travel date; its free plan has no status, delay, gate or UTC time, so creating a watch answers `422 flight_not_schedulable`. Flights more than nine days old are in FlightAware’s history, which only its paid tiers include: without it, the next provider is asked. FlightAware gives status, delays and gates from two days before departure; until then, up to a year ahead, the report only has the published times (`status: "scheduled"`). FlightAware AeroAPI Personal is licensed for one individual's personal use and does not permit transferring or sublicensing its data. A shared instance needs a FlightAware plan that authorizes distribution to its connected users; see the [AeroAPI licenses](https://www.flightaware.com/commercial/aeroapi/).

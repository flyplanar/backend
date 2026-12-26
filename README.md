# Planar backend

A home for your Planar flights, on your own server.

- **Backup.** The app saves flights and recorded tracks here as you travel, and gets them back on a new phone.
- **Web logbook.** Every flight on a globe, with replay, altitude and speed, search, statistics and the countries you visited. The map is built in: no tile service, no tracker, no outside request from the browser.
- **Live flight status.** Choose [AeroDataBox](https://aerodatabox.com), [FlightAware](https://www.flightaware.com/commercial/aeroapi/), or [AirLabs](https://airlabs.co) for status and gate notifications to connected phones.
- **Accounts for the family.** Passwords, single sign-on with OpenID Connect, or both. Each phone has its own access, which you can cut at any time.

Your data stays in one folder. Nothing is sent to the Planar team.

## Install

You need Docker and a domain name with HTTPS.

```bash
curl -O https://raw.githubusercontent.com/flyplanar/backend/main/compose.yaml
```

```bash
docker compose up -d
```

```bash
docker compose logs planar
```

The log shows a **setup code**. Open your instance in a browser, enter the code and create the administrator account. Until then nobody else can claim it.

Then, in the Planar app: **Settings**, **Planar instance**, and enter the address.

### HTTPS

Use HTTPS as soon as your instance can be reached from the internet. On a home network or behind a VPN, recent versions of the iPhone app can also connect over plain HTTP, after a warning: what it exchanges with Planar, its access token included, is then readable by whoever can listen on that network.

There are two ways to get HTTPS.

**With a reverse proxy.** Any of them works; with [Caddy](https://caddyserver.com) on the same machine this is all there is to write:

```caddyfile
planar.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

`PLANAR_TRUST_PROXY` in `compose.yaml` is the **number of proxies** in front of Planar. It tells Planar where the visitor's real address is, which sign-in limits depend on. Do not count more proxies than there are.

**Without one.** Planar can hold the certificate itself. In `compose.yaml`, publish ports 80 and 443 as the comments show and set `PLANAR_TRUST_PROXY` to `0`. Then, in **Settings, Address and HTTPS**, enter your `https://` address and choose:

- **an automatic certificate** from Let's Encrypt, renewed on its own. It needs a public domain name that leads to your server, with port 80 open;
- **your own certificate**, pasted or read from a file. If the phone does not trust whoever issued it, recent versions of the iPhone app show its fingerprint and let you accept that exact certificate; replacing it means connecting again. Browsers show their own warning.

HTTP keeps working next to HTTPS until you turn on **Always use HTTPS**, which can only be done from the https address, so nobody is sent to a page that does not open. Changing the address turns it off again. If the certificate ever expires, HTTP opens again; a browser that came by in the last day may insist on HTTPS until that day is over. The HTTPS port is for visitors, not for a proxy: it ignores `X-Forwarded-For`.

A track upload can weigh a few megabytes: if your proxy limits request sizes (nginx does, at 1 MB), allow 64 MB.

## Single sign-on

Create an OpenID Connect application (web, confidential, authorization code) at your provider with this redirect address:

```text
https://planar.example.org/api/oidc/callback
```

Then fill in **Settings, Sign-in**, use **Test the connection**, and save.

| Provider | Issuer address |
| --- | --- |
| Authentik | `https://auth.example.org/application/o/planar/` |
| Authelia | `https://auth.example.org` |
| Keycloak | `https://auth.example.org/realms/home` |
| Pocket ID | `https://id.example.org` |

People get in when an administrator added them without a password (the first sign-in with the same, verified email address claims the account), or when they link single sign-on from their own account. **Create accounts automatically** opens the instance to everyone your provider accepts: restrict it with **Allowed groups** if needed. An identity never takes over an existing account because the email matches.

Locked out because the provider is down? Start once with `PLANAR_FORCE_PASSWORD_LOGIN=true`.

## Settings

Everything is in the web interface. You can also fix any setting from the environment: its name is `PLANAR_` followed by the setting in capitals, and it is then read-only in the interface.

| Variable | Default | |
| --- | --- | --- |
| `PLANAR_PUBLIC_URL` | asked at setup | Address people use |
| `PLANAR_HTTPS_MODE` | `off` | `off`, `automatic` or `own` |
| `PLANAR_HTTPS_CERTIFICATE`, `PLANAR_HTTPS_PRIVATE_KEY` | | PEM text for `own`, with `\n` for line breaks |
| `PLANAR_HTTPS_REDIRECT` | `false` | Sends HTTP visitors to the public address |
| `PLANAR_STATUS_PROVIDER` | `aerodatabox` | `aerodatabox`, `flightaware` or `airlabs` |
| `PLANAR_STATUS_FALLBACK` | `false` | Asks the other providers with a key when the first has no answer |
| `PLANAR_AERODATABOX_KEY` | | Flight data key |
| `PLANAR_AERODATABOX_GATEWAY` | `rapidapi` | `rapidapi`, `apimarket` or `direct` |
| `PLANAR_FLIGHTAWARE_KEY` | | FlightAware AeroAPI key |
| `PLANAR_AIRLABS_KEY` | | AirLabs API key |
| `PLANAR_PROVIDER_MONTHLY_CALLS` | `200` | For the whole instance, 0 for no limit |
| `PLANAR_PROVIDER_DAILY_CALLS_PER_USER` | `30` | 0 for no limit |
| `PLANAR_BACKUP_QUOTA_MB` | `2048` | Per person, 0 for no limit |
| `PLANAR_TRASH_DAYS` | `30` | Days before deleted flights are erased |
| `PLANAR_SNAPSHOT_KEEP` | `3` | Daily copies of the database |
| `PLANAR_PASSWORD_LOGIN` | `true` | |
| `PLANAR_OIDC_ENABLED`, `PLANAR_OIDC_ISSUER`, `PLANAR_OIDC_CLIENT_ID`, `PLANAR_OIDC_CLIENT_SECRET` | | Single sign-on |
| `PLANAR_OIDC_LABEL`, `PLANAR_OIDC_SCOPES`, `PLANAR_OIDC_TOKEN_AUTH`, `PLANAR_OIDC_AUTO_CREATE`, `PLANAR_OIDC_GROUPS_CLAIM`, `PLANAR_OIDC_ALLOWED_GROUPS`, `PLANAR_OIDC_ADMIN_GROUP` | | Single sign-on, details |

These exist only in the environment:

| Variable | Default | |
| --- | --- | --- |
| `PLANAR_TRUST_PROXY` | `0` | Number of reverse proxies |
| `PLANAR_SECRET_KEY` | a file in `/data` | 32 characters or more, encrypts the stored secrets |
| `PLANAR_SETUP_CODE` | random | Fixed setup code |
| `PLANAR_FORCE_PASSWORD_LOGIN` | `false` | Way back in without single sign-on |
| `PLANAR_ACME_DIRECTORY` | Let's Encrypt | Another certificate authority, such as a private step-ca. Add its root with `NODE_EXTRA_CA_CERTS` |
| `PORT`, `HTTPS_PORT` | `3000`, `3443` | |

## Look after your data

Everything is in the `/data` volume. A copy of the database is made there every day (`snapshots/`), which protects from mistakes but not from a broken disk: **copy the volume to another machine too**. Take the snapshots and `secret.key`; the live `planar.sqlite` must not be copied while Planar runs.

To go back to a snapshot, stop Planar, replace `planar.sqlite` with it, delete `planar.sqlite-wal` and `planar.sqlite-shm`, and start again.

Anyone can also download their own flights and tracks from **Settings, Account**, in the same file as the app's export.

What Planar keeps about people, besides their flights: their email and name, the browsers and phones they use, and a journal of sign-ins and changes with the visitor's address, for six months or the last 2,000 events. The container's own log also shows those addresses; `compose.yaml` limits its size. Flight statuses are kept for 7 days without the name of who asked; the number of requests each person made per day, for 31 days. For each watched flight, Planar keeps its number, date, airports, last status and the phone's notification token, until a day after arrival at most. Whatever is erased stays in the daily copies until they are replaced: 3 days by default. Whoever runs an instance for other people is responsible for this data and should tell them.

Forgotten password:

```bash
docker compose exec planar node src/reset-password.ts you@example.org
```

## Update

```bash
docker compose pull && docker compose up -d
```

`compose.yaml` uses `edge`, which follows the main branch: every change that passes the tests, before it is part of a version. To get published versions only, use the `1` tag instead. Images are built for amd64 and arm64 by GitHub Actions, and you can check where one comes from:

```bash
gh attestation verify oci://ghcr.io/flyplanar/backend:edge --owner flyplanar
```

## Flight data and notifications

The main provider is asked first. If you turn on the backup sources, the others with a saved key are asked in turn, AeroDataBox, FlightAware then AirLabs, when it does not know the flight, has reached its limit or does not answer; every request counts towards the limits of the instance. A status always comes from a single provider, because FlightAware forbids combining its data with another live source. The instance returns its name and link with each status so the app can show the right attribution. FlightAware gives the published times up to a year ahead, then status, delays and gates from two days before departure. AirLabs returns the closest flight for a number, so it only matches around the day of travel, and its free plan gives scheduled times without status, delays or gates, so without notifications. FlightAware AeroAPI Personal is licensed for one individual and does not permit transferring or sublicensing its data; use an AeroAPI plan that allows distribution to everyone who can access status on this instance. See the [FlightAware Personal License](https://www.flightaware.com/commercial/aeroapi/AeroAPI_Personal_License_Jul2026_v2.pdf) and [AeroAPI plan details](https://www.flightaware.com/commercial/aeroapi/).

To notify a phone, the instance sends the notification token and the text (flight number and what changed) to Expo's push service, which passes it to Apple or Google. Flight status requests go to the main provider, and to the backup ones if you turn them on, with the flight number, date and airports. Backups are never sent anywhere.

Backups are readable by whoever runs the server. Use an instance you trust.

## Develop

Node.js 24 runs the TypeScript sources directly.

```bash
npm ci
npm run dev
npm run dev:web   # in another terminal
scripts/dev-https.sh  # a throwaway instance over HTTPS, to try the app in a simulator
```

`npm run typecheck` and `npm test` must pass. The API used by the app is described in [docs/app-api.md](docs/app-api.md).

## Security

Report a vulnerability privately with [GitHub's form](https://github.com/flyplanar/backend/security/advisories/new), not in an issue.

## License

[MIT](LICENSE). The map is made with [Natural Earth](https://www.naturalearthdata.com). The [B612](https://b612-font.com) typeface is under the SIL Open Font License.

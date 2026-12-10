# The agent Chrome extension

Screen pops for agents. When the agent's call reaches a point that has a
screen, the extension opens it in a new tab. It also shows the call state and
the agent's availability in the toolbar popup.

It replaces the Angular 11 build (`voipappz/chrome`) with React 19, Vite,
MUI 7 and CRXJS. The behaviour is unchanged, ported one-for-one. The plan and
open work are in [PLAN.md](PLAN.md).

## Commands

Node 22 comes from `mise.toml`; every target runs through `mise exec`.

| Target | What it does |
| --- | --- |
| `make setup` | Installs node, the dependencies and Chromium for the e2e specs. |
| `make build` | Builds into `dist/`. In `chrome://extensions`, turn on Developer mode, then **Load unpacked** that folder. |
| `make dev` | Keeps `dist/` live (HMR inside the extension). The popup also opens as a plain page at <http://localhost:5175/index.html>. |
| `make test` | Lint, unit tests, then the offline e2e specs in a real Chrome. CI (`.github/workflows/ci.yml`) runs the same. |
| `make e2e SPEC=login` | One Playwright spec; see the table at the end for the env the live ones need. |
| `make pack` | Zips `dist/` to `extension-build.zip`. `EXT_VERSION=0.0.11` overrides the version. Nothing is published. |

## How it works

Sign in with the **Device QR**, the same one the phone app scans. Paste its
link (`/tasks/qrcode_extension/<id>.png?va_token=...`) or the QR image into the
extension. It does what Cloud Softphone does: reads the `csc:` code, gets the
device's SIP account from `voipappz.com/api/acrobits`, signs in through
`action=tab` (which redirects to the portal with a one-time `login_token`), and
redeems that code on the portal. The portal is then used for API requests and Cable.

Or sign in with the **user's sign-in QR** (admin: Users -> Sign-in QR), link
(`https://<portal>/?login_token=...`) or image. It is already a one-time
`login_token` for that user, so the extension redeems it on that portal directly,
without the directory. That code lasts 10 minutes and is used once; the session it
gets never expires. A user-QR sign-in keeps no device, so if the server ever
refuses the session (user disabled or deleted) the agent signs in again.
Portals must be under `*.voipappz.io`, which the extension already has access to.

The extension is named **VoipAppz** in Chrome. The popup loads its logo, title,
icon and primary color from the portal's `/tasks/customer_portal_data` endpoint.
It starts with the configured server and switches to the signed-in server.

```
popup (index.html)            service worker (background.js)        server
  login  ── route via voipappz.com, then POST /auth/user_qr_login ──▶  API
  main   ── runtime port {event:"login", token} ─▶ WebSocket ──────▶  node /cable (ActionCable)
         ◀── {event:"realtime"|"call"} ──────────  ◀── Notifications ──  ◀── NATS
                                                   tab:new → chrome.tabs.create(url)
```

- **The popup** signs in at the API and stores the session in its
  `localStorage` (`_token`, `_id`, `_domain`; see `src/session.js`). Then it
  hands the session to the worker over a runtime port. The worker has no
  storage of its own.
- **The worker** holds one ActionCable socket to the node, with the login
  token, and subscribes to `Notifications` and `StateChannel`. On a `tab:new`
  notification it opens the tab. Call events and the connection state go to
  any open popup, and nothing is persisted. Protocol:
  [CABLE_CONTRACT.md](CABLE_CONTRACT.md).
- **Why cable, not NATS directly:** cable admits the socket with the agent's
  own token and streams only that agent's notifications. NATS checks a fixed
  username and password, which a Chrome extension cannot keep secret. Cable is
  NATS-backed, so the events are the same.
- **The hosts** for a new sign-in come from the central directory. The server
  chosen at sign-in supplies both the API and its `/cable` endpoint.

The popup's theme (`src/popup/theme.js`) keeps the indigo look of the Angular
build, with an Emotion cache that mirrors styles for the Hebrew main page.

## e2e specs (`tests/e2e`)

| Spec | Needs |
| --- | --- |
| `mock-realtime` | Nothing. A fake HTTPS node with `/auth/user_login` and `/cable`, started by the spec. |
| `login`, `user-connect` | `TEST_DOMAIN`, `TEST_USERNAME`, `TEST_PASSWORD`. The USER login (users table), not the account one. |
| `real-receive` | A test queue with an enabled Chrome rule, an assigned agent, and an API/Cable deployment that executes the rule. See below. |

```
make e2e SPEC=login TEST_DOMAIN=https://switch.voipappz.io TEST_USERNAME=... TEST_PASSWORD=...
```

### Queue screen pop

Set `TEST_RECEIVE=1`, `TEST_DOMAIN`, the test agent's `TEST_USERNAME` and
`TEST_PASSWORD`, and `TEST_SCREEN_POP_URL` to the exact HTTPS URL saved on
the test queue's Chrome rule. Set `TEST_CABLE_URL` if Cable is on a separate
origin. Run `make e2e SPEC=real-receive` with one of these setups:

- **Real call:** Set `SCREEN_POP_READY_FILE` to a new file in a private
  directory. When it appears, answer a call to the test queue as the agent
  signed into the extension. Crystal publishes the event from the call.
- **Event replay:** Set `TEST_NATS_URL` to your isolated broker's WebSocket
  URL and set `TEST_NODE_UUID`, `TEST_ENVIRONMENT_UUID`, and `TEST_QUEUE_UUID`
  to the test queue's identifiers. Supply `NATS_TOKEN` or
  `NATS_USER`/`NATS_PASSWORD` if needed. The publisher needs access to
  `call_events`. The spec replays Crystal's answer event and checks that a
  new tab opens on the configured URL.

## Releases

`make release VERSION=0.0.11` tags `v0.0.11` and pushes it. The Release workflow builds that version (it is stamped into the manifest), runs the unit tests, the offline e2e (including a real browser restart) and the live check against `wss://switch.voipappz.io/cable`, then publishes a GitHub Release with one zip per customer (`voipappz-extension-0.0.11.zip`, `nimbus-extension-0.0.11.zip`). Install: unzip, `chrome://extensions` → Developer mode → Load unpacked. Not published to the Chrome Web Store.

## Customers

One build profile per customer, from `src/customers.js`: `EXT_CUSTOMER=nimbus make build` (default `voipappz`). The build sets the initial server. Sign-in uses the portal the Device QR or user QR belongs to.

# Pocket ID remote access

Opens the DSH web GUI to other devices at a public URL. Every remote visitor signs in through an OIDC provider ([Pocket ID](https://pocket-id.org) at `auth.haelp.dev` here) and must belong to an allowed group. Remote visitors never need the `?token=` URL that `dsh web` prints, and there is no QR pairing.

Local access is unchanged. `http://127.0.0.1:3080` and its printed token URL work exactly as before.

## How it works

```
phone ── https://dsh.haelp.dev ── cloudflared ── 127.0.0.1:3081 (this plugin) ── 127.0.0.1:3080 (dsh web)
```

The plugin runs its own listener on `127.0.0.1:3081`, and the tunnel points there instead of at DSH.

1. A request whose `Host` is not the public host gets 421, which blocks DNS rebinding of the loopback port.
2. Without a session, a page load goes to `/auth/login` and every other request gets 401. The install manifest and app icons stay public because browsers fetch them without cookies. The manifest's `theme_color` and `background_color` are rewritten to `manifestColor`, because Chrome on Android paints an installed app's navigation bar from the manifest and ignores the page's dark theme there.
3. `/auth/login` starts an authorization-code flow with PKCE, a state value tied to the browser through a short-lived `__Host-dsh-oidc` cookie, and a nonce. `/auth/callback` validates the ID token and checks the `groups` claim, then sets a `__Host-dsh-remote` session cookie (Secure, HttpOnly, SameSite=Lax).
4. Signed-in requests and WebSocket upgrades are forwarded to DSH. The plugin swaps the browser's cookies for a DSH browser cookie it minted for itself through the launch-token exchange, rewrites `Host` and `Origin` to the loopback origin, and strips forwarding headers. DSH auth cookies are never sent back to the browser.
5. A remote page normally runs as a guest, which hides the configuration surfaces in Settings. Index pages get `__DSH_TRANSPORT__.ownsHost = true` so that a signed-in owner sees the full Settings. Set `hostMode: false` to turn this off.

Sessions last `sessionDays` (30 by default) from sign-in. The store at `$DSH_HOME/pocketid-remote/sessions.json` (mode 0600) holds only SHA-256 hashes of session ids, so sessions survive a DSH restart.

## Phones

DSH already switches the sidebar to a drawer below 768px. On touch screens narrower than 768px the plugin also:

- sizes the app to the dynamic viewport and pads it for the notch and home indicator (`viewport-fit=cover`)
- resizes the layout when the on-screen keyboard opens (`interactive-widget=resizes-content`)
- keeps text fields at 16px or larger so iOS does not zoom when you focus one
- gives buttons a 32px minimum hit area
- keeps the session list scrollable by touch, which DSH locks until the sidebar's outer viewport reports its end
- keeps an opaque `theme-color` matching the app background, so the status bar stays dark under a transparent theme such as `dsh-plugin-background`
- opens the drawer with a right swipe from the left edge, and closes it with a left swipe

Swipes that start inside a horizontally scrolling block, such as code or a table, are left to that block. Mobile Enter behavior comes from `dsh-plugin-ui-patches`.

The CSS keys on DSH's `data-sidebar-drawer`, `data-shell-bottom`, `data-sidebar-scrollport`, and `data-sidebar-list-area` attributes. The composer padding also matches the `_composerSeat` class suffix, which a DSH rename could break, so check it after DSH updates.

## Paired devices

The Android app does not use a browser session. It pairs once and gets its own token, which reaches only the paths below.

1. The app opens `/auth/device?challenge=…&state=…&name=…` in a browser, where `challenge` is a PKCE S256 challenge. After sign-in, a consent page names the device, the account, and what the device may do.
2. Approving redirects to `dev.haelp.dsh:/pair?code=…&state=…`. Cancel redirects to `dev.haelp.dsh:/pair?error=access_denied&state=…`.
3. The app sends `{ code, verifier }` as JSON to `POST /auth/device/token`, without an `Authorization` header, and receives `{ token, id, scopes }`. A code lasts two minutes and any attempt uses it up.

The app then sends `Authorization: Bearer dshd_…`. An unknown token gets 401, and any other path gets 403.

| Scope | Requests |
| --- | --- |
| `status` | `GET /notify/state`, `/notify/app/summary`, `/notify/app/transcript`, and `POST /notify/subscribe`, `/unsubscribe`, `/test`, `/settings` |
| `approve` | `POST /notify/app/answer`, `/notify/app/stop`, `/notify/app/pause` |
| `prompt` | `POST /notify/app/prompt` |

Pairing grants all three. `prompt` and `approve` let the phone run work on this computer, so treat a paired phone like a signed-in browser.

Requests from a device reach DSH with its id in `x-dsh-device`, without the token or any browser cookies. Copies of that header sent by clients are dropped. If DSH refuses the gate's own cookie, the device gets 503 instead of 401 and should retry.

A device expires after `deviceDays` without use. To remove one sooner, use `/auth/devices` in a signed-in browser, or let the app call `POST /auth/device/revoke` with its token. Each removal, including expiry, emits `pocketid-remote/device-revoked` with `{ id }` on the host context, so other plugins can drop what they stored for it. Expired devices are removed within ten minutes while DSH runs. The store at `$DSH_HOME/pocketid-remote/devices.json` (mode 0600) holds only SHA-256 hashes of tokens.

`/.well-known/assetlinks.json` links the domain to the app's signing certificate, which lets the app open DSH without a browser bar. It answers 404 until `androidApp.sha256` is set.

## Setup

1. Create a confidential OIDC client in Pocket ID with PKCE enabled.
   - Callback URL: `https://dsh.haelp.dev/auth/callback`
   - Logout callback URL: `https://dsh.haelp.dev/`
   - Restrict it to the allowed group.
2. Store its secret in the macOS Keychain:
   ```sh
   security add-generic-password -U -a dsh -s dsh-remote-pocketid -w
   ```
3. Install the plugin:
   ```sh
   dsh plugin --profile web add file:/Users/halp/code/dsh/plugins/pocketid-remote
   ```
4. Point the tunnel ingress for the public host at `http://127.0.0.1:3081`.

## Configuration

```yaml
- id: pocketid-remote
  config:
    publicUrl: https://dsh.haelp.dev        # required, https origin
    issuer: https://auth.haelp.dev
    clientId: dsh
    clientSecretKeychain: dsh-remote-pocketid  # or clientSecret: …
    allowedGroups: [admins]
    listen: { host: 127.0.0.1, port: 3081 }
    sessionDays: 30
    deviceDays: 90                          # days without use before a paired device expires
    androidApp:
      package: dev.haelp.dsh                # also the URL scheme that receives the pairing code
      sha256: []                            # signing certificate fingerprints, AA:BB:…
    hostMode: true
    mobile: true
    manifestColor: '#151517'                # or false to serve DSH's manifest unchanged
```

A same-id patch replaces the whole `config`, so restate `publicUrl` in any override.

## Signing out

- `/auth/logout` ends this browser's session and the Pocket ID session.
- `/auth/logout?all=1` ends every remote session and revokes every paired device. It requires a signed-in browser.

Removing a user from the allowed group blocks new sign-ins. Sessions and paired devices that already exist keep working until they expire or you sign out everywhere.

## Test

```sh
pnpm --filter dsh-plugin-pocketid-remote run test
```

The tests run the full sign-in against a local fake issuer and a stub DSH upstream.

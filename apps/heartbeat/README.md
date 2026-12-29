# dsh-heartbeat

A dead man's switch for a Mac running coding agents. While sessions run, the Mac uploads encrypted, VAPID-signed push requests with every heartbeat. If heartbeats stop, this Worker sends those requests unchanged. It never holds the VAPID private key.

## Setup

1. Install dependencies and sign in.

   ```sh
   pnpm install
   pnpm exec cf auth login
   ```

2. Generate a token on the clipboard, then paste it at both Keychain prompts.

   ```sh
   openssl rand -hex 32 | pbcopy
   security add-generic-password -U -a dsh -s dsh-heartbeat -w
   ```

3. Deploy with the secret. The first deploy fails without it.

   ```sh
   printf '{"HEARTBEAT_TOKEN":"%s"}' "$(security find-generic-password -a dsh -s dsh-heartbeat -w)" |
     pnpm exec cf deploy --secrets-file /dev/stdin
   ```

Repeat steps 2 and 3 to rotate the token. Use `pnpm exec cf deploy` for code changes.

## Contract

Every call to `/beat` needs `Authorization: Bearer <token>`.

| Call | Effect | Success |
| --- | --- | --- |
| `PUT /beat` | Replaces the stored requests and restarts the countdown | 204 |
| `DELETE /beat` | Disarms and clears the stored requests | 204 |
| `GET /beat` | Returns `{ armed, lastBeatAt, firesAt, lastFiredAt }` | 200 |

Times are millisecond timestamps or `null`.

```json
{
  "graceSeconds": 300,
  "expiresAt": 1800000000000,
  "requests": [
    {
      "endpoint": "https://fcm.googleapis.com/fcm/send/...",
      "headers": { "TTL": "3600", "Authorization": "vapid ..." },
      "body": "<base64>"
    }
  ]
}
```

- `graceSeconds` is an integer from 60 to 3600.
- `expiresAt` is when the signatures stop being valid. It must fall after the grace period ends.
- `requests` has 1 to 20 entries, and the whole body is at most 256 KB.
- `endpoint` is an https URL on `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com`, or `*.notify.windows.com`.
- `headers` may contain `TTL`, `Authorization`, `Content-Type`, `Content-Encoding`, `Urgency`, `Topic`, `Crypto-Key`, and `Encryption`. `Content-Length` is accepted and dropped.

Errors are 400 for an invalid body, 401 for a bad token, 404 for another path, 405 for another method, and 413 for an oversized body.

Each arming fires at most once. If the Worker dies while sending, the unsent requests are dropped so that nothing is sent twice.

## Development

```sh
pnpm test
pnpm typecheck
pnpm deploy:check
```

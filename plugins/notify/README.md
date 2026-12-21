# dsh-plugin-notify

Push notifications from DeepSeek Harness to your phone through Web Push. Your phone gets a notification when a session is waiting on you or has finished:

| Event | When it is sent |
| --- | --- |
| Approval needed | A tool approval has waited 2 s without an answer |
| Plan ready for review | An `exit_plan_mode` review has waited 2 s |
| Question asked | An `ask_user_question` has waited 2 s |
| Turn finished | 3 s after the agent goes idle following a completed turn |
| Turn failed | Same timing, for a turn that ended in an error or hit the output token limit |

Approvals, plans, and questions are reported for subagents too, because they block you just the same. Turn ends are reported only for top-level sessions. The grace period means an answerer that settles a request by itself (auto-review, ACP) never buzzes the phone. The debounce means a chain of turns (a goal run, a queued message) reports once, when the chain ends.

Tapping a notification opens that session.

## When it sends

One host-wide mode, set from Settings > Notifications or from the bell at the foot of the sidebar (one click moves Off to Auto to Always and back to Off):

| Mode | Sends |
| --- | --- |
| Off | nothing |
| Auto | only while the Mac lid is closed or the screen is locked |
| Always | every enabled event |

In Auto, the moment the Mac becomes unattended the plugin sends one catch-up notification for whatever is already waiting: unanswered requests, and turns that ended in the last two minutes while you were still at the Mac. If there is one item you get its normal notification. If there are several you get "N sessions need you".

Lid and lock state come from `ioreg` (`AppleClamshellState` and `CGSSessionScreenIsLocked`). The plugin reads them every 3 s, but only while the mode is Auto and at least one device is subscribed. A pending event also reads them right before sending.

A Mac that is actually asleep cannot send anything. On battery, closing the lid normally sleeps the Mac, and `dsh-plugin-lid-pause` holds agents in that state anyway. Auto is useful on AC with sleep prevented (Amphetamine, `caffeinate`, or clamshell mode). If the Mac sleeps within 3 s of the lid closing, the catch-up may not go out.

## Setup on a phone

Web Push needs HTTPS, so use the public URL (`dsh-plugin-pocketid-remote`), not `127.0.0.1`.

**Android:** open DSH in Chrome or the installed app, then go to Settings > Notifications > Turn on here and allow notifications. Send test confirms delivery.

**iPhone (iOS 16.4+):** add DSH to the Home Screen first, open it from there, then do the same steps. Safari tabs cannot subscribe.

Every subscribed device gets every notification, including one with DSH open in front of you.

## Install

```bash
pnpm --filter dsh-plugin-notify run build
dsh plugin --profile web add file:/Users/halp/code/dsh/plugins/notify
```

Restart `dsh web`, then reload the page. pnpm installs `file:` dependencies as a copy, so build and run the same command again after editing the source.

## Configuration

Override from the profile `cordis.patch.yml`:

```yaml
- id: notify
  config:
    contact: mailto:me@example.com
```

| Key | Default | Meaning |
| --- | --- | --- |
| `contact` | `mailto:admin@haelp.dev` | VAPID subject. Push services use it to reach the sender. |
| `presencePollMs` | `3000` | Lid and lock poll interval in Auto |
| `interactionGraceMs` | `2000` | How long a request waits unanswered before it is sent |
| `completionDebounceMs` | `3000` | How long an idle agent stays idle before its turn end is sent |
| `dedupeMs` | `10000` | One notification per session and event type in this window |
| `catchUpWindowMs` | `120000` | How far back the catch-up looks for finished turns |

## State

`$DSH_HOME/notify/` holds three files, written with mode 0600:

- `vapid.json`: the VAPID key pair, generated on first start. Deleting it invalidates every subscription. A corrupt file stops the plugin rather than replacing the keys.
- `state.json`: mode and event toggles.
- `subscriptions.json`: one push subscription per device. A device whose push service reports it gone (404 or 410) is removed.

## Routes

All of these sit behind the `connection` Host/Origin check and browser login, except the worker and badge. Browsers fetch those two without a session.

| Route | Purpose |
| --- | --- |
| `GET /notify/state` | mode, toggles, lid and lock state, VAPID public key, devices |
| `POST /notify/settings` | `{ mode?, events? }` |
| `POST /notify/subscribe` | `{ subscription, label }` |
| `POST /notify/unsubscribe` | `{ id }` or `{ endpoint }` |
| `POST /notify/test` | `{ id? }`, ignores the mode |
| `GET /notify-sw.js` | the service worker, scope `/` |
| `GET /notify/badge.png` | the Android status bar badge |

Device endpoints never leave the host. The browser sees only ids and labels.

## Layout

- `src/policy.ts`: send decision, payloads, catch-up, dedupe
- `src/presence.ts`: lid and lock reading and polling
- `src/events.ts`: approval, question, plan, and turn observers
- `src/store.ts`, `src/sender.ts`: persistence and Web Push delivery
- `src/index.ts`: node half wiring and routes
- `src/client/`: settings section, sidebar bell, subscription, deep links
- `assets/sw.js`: the service worker
- `tests/`: `pnpm test`

# 🛰️ dsh-agy-link

Google Antigravity models in DeepSeek Harness, run through the official `agy` CLI with your own `agy` sign-in.

> This is halp's fork of [amlyczz/dsh-agy-link](https://github.com/amlyczz/dsh-agy-link) 0.6.162, cut down to what the [Antigravity Terms of Service](https://antigravity.google/terms/) (revised Dec 1, 2026) allow. It lives in the `~/code/dsh` monorepo.

## How it stays within the terms

| Terms requirement | What this fork does |
| --- | --- |
| Run the unmodified harness through a supported interface | Every turn runs the official `agy` binary over `agy acp` (Agent Client Protocol) or headless `agy -p`. The binary is never patched and its auto-updater is left alone. |
| No Antigravity OAuth tokens in third-party software | The plugin never reads, refreshes, writes or imports an Antigravity credential. Sign-in goes through `agy login`, and signed-in state comes from `agy login --status`. |
| No raw model proxy or internal APIs | The plugin makes no HTTP request to Google. Quota comes from `agy usage`, credits from `agy -p /credits`, and the plan tier from the `agy acp` handshake. `CLOUD_CODE_URL` overrides are stripped from the agy environment. |
| No pooling of entitlements | Only the account agy itself is signed in to is used. Upstream's multi-account pool, isolated account homes, token import, account rotation and Gemini API key routing are removed. |
| No tampering with the harness | Upstream's system-prompt rewriting ("cloaking"), `SSH_CONNECTION` credential redirection and updater pre-emption are removed. |

## Requirements

- DSH with Node.js 24 or later
- The Antigravity CLI 1.5 or later on `PATH` (`agy --version`)

## Install

```bash
cd ~/code/dsh && pnpm install
dsh plugin --profile web add file:/Users/halp/code/dsh/plugins/agy-link
```

Then sign in, either from the Antigravity settings panel or in chat:

```text
/agy auth            # prints the sign-in URL
/agy auth-code <code>
/agy status
```

Running `agy login` in a terminal works too. Pick an **Antigravity** model in the model picker.

## What remains from upstream

- Streaming chat, thinking, native tool cards and token metering for agy's own agent loop
- Persistent `agy acp` sessions with `agy -p` fallback, permission modes and the reverse MCP bridge
- 5-hour and weekly quota bars, warmup, AI Credits overage (agy's own `useG1Credits` setting), and banked reset cards listed read-only (redeem them in Antigravity)
- `/tsl` translation, `/atw` side questions, `agy_image` and the `/a*` agy slash-command shortcuts
- English, Chinese, Spanish and Portuguese UI

Configuration keys are listed in [docs/CONFIGURATION.md](<docs/CONFIGURATION.md>). Keys for removed features are ignored.

## Development

```bash
pnpm --filter dsh-agy-link build
pnpm --filter dsh-agy-link test
pnpm --filter dsh-agy-link check
```

## License

MIT, as upstream.

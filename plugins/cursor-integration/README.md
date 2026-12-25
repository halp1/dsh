# 🧩 DSH Cursor Integration

Use models in DSH through the official Cursor SDK, with multi-account management, usage stats, session recovery and SSH tool coordination.

> This is halp's local fork of [qinvnb/dsh-cursor-integration](https://github.com/qinvnb/dsh-cursor-integration) 0.1.38. It lives in the `~/code/dsh` monorepo, and its composer bar is reduced to a single credit-usage percent pill.

## Features

- **Account pool**: picks an account by model category and usage, or set the active key in Settings > Cursor integration.
- **Usage stats**: shows each account's Cursor models, External models and On-demand percentages, with bulk lookup and totals.
- **Session recovery**: saves a checkpoint after each completed turn and tries to resume the original Agent after a restart.
- **Tool calls**: DSH approves and runs them, and repeated SDK calls reuse the original result.
- **Network settings**: supports a Cursor-only proxy, per-model route checks and a preferred route display.
- **Composer bar**: one pill with the percent of credits used for the current model's quota (External models, Cursor models, or On-demand once that quota is full), left of the local context estimate. Hover it for every quota.

The current local version is **0.1.38**. Session recovery, usage, proxy and tool continuation are verified against a mock SDK.

## Installation

Requires Node.js **24.9 or later**, the DSH LLM interface **0.2.1-rc.3 or later**, and a Cursor API key with access to the models you need. Currently built on `@cursor/sdk@1.0.40`.

1. Download the `.tgz` package from [GitHub Releases](https://github.com/qinvnb/dsh-cursor-integration/releases/latest), then enter its absolute local path in the DSH plugin manager.
2. Open **Cursor integration** in Settings and save an account name and API key.
3. Expand the model catalog, search for or add the models you need, and click a model to edit its options.
4. Optionally enter a local HTTP or mixed proxy port, switch the streaming protocol (HTTP/2 by default, or **HTTP/1.1 (SSE)**), or turn on **Enable Cursor SDK stream auto-reconnect (proxy and direct)**, then click **Save connection settings**.

"Cursor integration → DSH auto compaction" sets the native `thresholdRatio` (greater than 0, at most 1). It applies to models that use this policy, and per-model overrides take precedence. Saving must pass native checks such as the retention ratio, and the actual trigger point is limited by the output reserve and safety margin.

DSH call steps, SDK sends, creates/rebuilds, checkpoint recoveries and DSH automatic retries are counted separately. SDK internal retries show "Not counted" when they cannot be observed. All four token types are measured the same way at the SDK entry point. Older records whose source or measurement cannot be confirmed are listed separately and excluded from the calibrated total, and original session files are never rewritten. These stats are not an official itemized bill.

Models accept image input by default, because the Cursor catalog does not report modalities. For a text-only model, clear Image in Settings or set `inputModalities` to `[text]`.

## Configuration

```yaml
- id: cursor-integration
  name: dsh-cursor-integration
  config:
    proxyUrl: http://127.0.0.1:7890
    providers:
      cursor:
        apiKeyEnv: CURSOR_API_KEY
        usageRefreshMinutes: 5
        models:
          - id: your-model-id
            name: Your model
            inputModalities: # optional, defaults to text and image
              - text
              - image
```

Model IDs and parameters follow the account's catalog. `contextWindow` is measured in tokens and should match what the backend actually supports. The API key is stored in the DSH credential service, and the configuration holds a credential reference.
Pick an account in "Cursor integration → Model catalog" and fetch the catalog to see Cursor's published context limits and available reasoning levels. A manually entered context size takes precedence for DSH's context budget, and the SDK picks the smallest available tier that fits that budget. When the catalog does not report a size, the plugin shows it as unknown.

`proxyUrl` takes an HTTP or mixed proxy address, with the port matching your local setup. The proxy is scoped per request and handles fetch, HTTPS and HTTP/2 calls to Cursor domains, covering `cursor.com`, `cursor.sh`, `cursorapi.com` and their subdomains.

`agentHttpProtocol` is `http2` (default) or `http1`. The latter uses the Cursor SDK's HTTP/1.1 SSE transport, and you can switch back at any time. Request diagnostics record the configured protocol, and network events separately record the protocol actually observed.

Local diagnostics are written to `~/.dsh/storages/dsh-cursor-integration/request-diagnostics.jsonl`, keeping the current file and one previous file. Records include request and retry IDs for `Run` / `RunSSE` / `BidiAppend` and similar calls, the direct or proxy route, connection errors, allowlist-classified run failure traits and visible response status. API keys, chat content and raw error text are never written. When `run.wait()` or the `connect`/`send` phase hits an unrecognized error category, only a short `unrecognizedSummary` is written to this local file, after strict redaction (URLs, paths, tokens and credentials removed, truncated to 160 characters). Set `requestDiagnostics: false` in the plugin configuration to turn this off. Some SDK internal errors only show up as a repeated request, so the cause may still be hidden.

Regular chats turn off the Cursor SDK's transport auto-retry by default, so the first failure goes back to DSH. In the initial phase, before any content or tool call is produced, a rate limit or auth failure puts the account on cooldown (5/10 minutes) and retries once on a healthy account. A transient server or network error waits 1.5 seconds and retries once. Tool continuations and requests that already produced content are never replayed. To turn on SDK internal stream auto-reconnect, enable "Enable Cursor SDK stream auto-reconnect (proxy and direct)" in Settings (or set `proxyAgentRetries: true` in the plugin configuration). The plugin then cuts its losses after more than 3 consecutive reconnects, or after 60 seconds without progress before a response is established (`CURSOR_RETRY_EXHAUSTED`). The 60-second window pauses once HTTP 200 response headers arrive, so healthy long streams are not killed. The plugin also turns off DSH's default hidden auto-retry (`maxRetries: 0`) and maps recoverable errors to DSH's standard continuable error codes (the message keeps the original internal code). Use the native "Continue" action to resume a failed turn. Context compaction through the proxy still uses SDK auto-retry.

### Account selection

Cursor models and third-party models are each ranked by their own quota category. Accounts whose plan quota is not used up and whose usage share is lower come first.

Once the plan quota is used up, On-demand scheduling uses billing cycle progress as a soft limit. The current account stays in use while it is below the soft limit. After that, accounts with a lower On-demand share are preferred.

```text
Today's soft limit = days elapsed in this billing cycle / total days in this billing cycle × 100%
```

Month length is taken into account. **The current implementation always resets on the 23rd of each month**, so other billing cycles need changes to the scheduler.

Usage and account choices are maintained in the background, refreshing every 5 minutes by default (configurable from 1 to 1440 minutes). Sending a message reads the existing snapshot. If the startup cache is not ready yet, the saved default account is used, and a lookup may still run when the model catalog is missing.

Changing the active key applies to new requests, and tool result continuations keep using the original account. Overall usage is weighted by amount when amounts and limits are complete, and falls back to the average of the available percentages when data is incomplete.

### Context and compaction

Cursor sessions hide DSH's native context entry by default and keep a local estimate and usage breakdown in the composer. Click it to open the breakdown. Click outside or press Esc to close.

The local estimate counts the system prompt, tool definitions and chat messages visible to DSH. The Cursor SDK's internal prompts and hidden history may be measured differently, so the local estimate can differ from SDK usage or the native ring reading.

Auto compaction is managed by DSH's `@deepseek-ai/dsh-compaction-basic`. For example, with `thresholdRatio: 0.7`, summary needs are checked at roughly 70% estimated pressure, and tool output pruning may lower the pressure first. The status line reads the actual summary and pruning events.

Desktop configuration can replace the `command-compact` entry in the active preset with `dsh-cursor-integration/manual-compaction`. `/compact` then confirms once compaction starts and shows the result through DSH's session events. Use `/compact cancel` to cancel the current session's background manual compaction.

The SDK does not expose a hard output token limit. `maxTokens` in summary requests becomes prompt guidance, and DSH checks how much the result was actually shortened.

## How it works

Regular follow-ups reuse the Agent and append the new message where possible, and the full history is assembled only when a rebuild is needed. Before restoring a checkpoint, the plugin checks the account, model, tool configuration, workspace and history fingerprint, and rebuilds from DSH history if anything does not match.

A completion marker is saved as soon as a turn finishes, and a file lock controls who claims a checkpoint. If recovery hits a 429 or a transient network failure, a checkpoint that has not sent a new message yet is kept for the next retry.

The tool bridge recognizes repeated deliveries by SDK call ID, tool name and arguments. Pending duplicates share a result, completed calls return the original result, and the same ID with different arguments reports a conflict. Results are cleared when the current Agent is released, and calls with different IDs are handled independently.

Tool argument validation allows two corrections. The correction allowance resets after a valid tool result is returned, so separate errors already corrected in a long task do not add up. Repeated invalid arguments still stop the current run, and executed tools are not replayed.

Connection and SDK operations keep their timeout protection. Streaming runs reset the wait limit on SDK activity, so a whole turn is no longer required to finish within 30 minutes. The SDK inactivity timer pauses while waiting for DSH tools to run, and DSH manages tool time limits and cancellation.

Continuation failures after tool results are submitted use a dedicated error code, so they are not automatically resent like an ordinary request timeout. Failure records are kept briefly in the same process, and a repeated submission returns the original failure category. To continue, send a new user message, which recovers from DSH's saved history instead of reusing the old continuation ID. These records hold only a fingerprint and error category, and are not a cross-process transaction guarantee for tool execution.

In SSH workspaces, project files and commands go to remote tools. Local tool output generated by the current SDK run is provided to the model through a path-restricted local read.

<details>
<summary>Request flow</summary>

```mermaid
flowchart TD
    A[DSH receives a message] --> B[Read account pool result and pick a route]
    B --> C{Can the session be reused or recovered}
    C -->|Yes| D[Resume the original Agent and append the new message]
    C -->|Rebuild needed| E[Assemble DSH history as needed]
    D --> F[Official Cursor SDK]
    E --> F
    F --> G{Response}
    G -->|Text and thinking| H[Stream to the display]
    G -->|Tool call| I[Validate arguments and detect repeated delivery]
    I --> J[DSH approves and runs]
    J --> F
    H --> K[Save a checkpoint after a normal finish]
```

</details>

## Local data

The data directory is `~/.dsh/storages/dsh-cursor-integration/`. Checkpoints contain conversations and tool output and should be handled as local chat data.

Idle checkpoints are cleaned up in the background at startup and every 6 hours, keeping 7 days and at most 32 by default, with a 1 GiB target for total SDK state files. Data in use is skipped, so usage may temporarily exceed the target.

## Migrating from an existing local version

The old package and this project both register DSH's `cursor` provider, so a profile should enable only one of them.

1. Quit DSH completely and back up the profile configuration.
2. Install this project and disable the old `cursor-provider` entry.
3. Copy `proxyUrl` and `providers` from the old entry's `config` into the new `cursor-integration` entry. On the same machine, keeping the original credential-ref reuses the saved keys.
4. Once the new integration builds a session from DSH history, it saves its own checkpoints.

On a new machine you need to enter keys again. Accounts, usage cache, chats and checkpoints are managed locally on each machine.

## Development

```sh
npm ci --legacy-peer-deps
npm run build
npm test
npm pack
```

`package-lock.json` pins dependencies, and the build generates `src/client.js` for the DSH ModuleLoader.

Tests use a mock SDK and cover accounts, image declarations, argument validation, repeated calls, cancellation, proxy, history pruning, summary requests and checkpoint recovery after the process exits directly. Before a public release, the settings page and real tool calls also need to be verified on the target DSH desktop version.

## License

[MIT](LICENSE). Dependencies such as `@cursor/sdk`, DSH, Ajv, Zod and Undici are used under their own licenses, and the browser bundle keeps the dependency notices generated by the build tools.

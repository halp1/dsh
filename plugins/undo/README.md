# dsh-plugin-undo

Adds a rewind button directly before Branch on every DeepSeek Harness response
that has later turns. After a confirmation, everything after that response is
permanently deleted and the same conversation continues from there.

## What a rewind changes

| Item | After a rewind |
| --- | --- |
| Later messages, tool calls, and queued input | Deleted from the session log. There is no way to get them back. |
| Files and commands from the deleted turns | Not reverted. |
| Permissions, sandbox mode, approval policy, model | The current values stay. |
| Title | Stays, unless it was generated from a deleted message. |
| Open terminals in the conversation | Closed, because the session is unloaded. The dialog says so first. |
| Subagent sessions started by deleted turns | Stay in storage. |

Rewinding to a response from before a compaction brings back the full history up
to that response. Other tabs showing the conversation update on their own.

A rewind refuses to start while the conversation is running a turn, a job, or a
subagent. Subagent conversations have no rewind button.

## How it works

DSH session logs are append-only and the store has no truncation API. The plugin
unloads the session, takes the store's write lock, writes a shortened copy of the
log, swaps it in atomically, and reads it back through DSH. If that read fails,
the original log is restored. Then the session is loaded again.

## Limits

- Only the shipped JSONL session store is supported.
- The plugin relies on a few DSH internals: the agent-loop lifecycle effect, the
  projection cache table, and the browser session manager. If the lifecycle
  effect is missing, the rewind refuses before touching the log. If the browser
  internals change, the page reloads instead of updating in place.

## Tests

```sh
pnpm --filter dsh-plugin-undo test
```

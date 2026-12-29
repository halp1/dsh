# dsh-plugin-pause

Adds a Pause button to the DeepSeek Harness composer, joined to Stop. Pausing
holds the running session without ending its turn, and the button becomes
Resume.

## What a pause holds

| Work | While paused |
| --- | --- |
| A response being generated | The text freezes. The provider finishes sending in the background, and the rest appears on resume. |
| The next model call, including compaction | Waits. |
| New tool calls | Wait. Held time does not count toward the tool's timeout. |
| Tools that already started | Run to completion. |
| Subagents of the session | Held the same way. Resuming a subagent also resumes the sessions above it. |

Because the current response is still generated in full, a pause does not save
its tokens. Stop works while paused.

A pause ends when the session goes idle or DSH restarts. With a draft in the
composer, DSH replaces Stop with Send, so Pause hides until the draft is sent
or cleared. Resume stays visible beside Send.

Host plugins can use the same controls through the `sessionPause` service:
`isPaused(id)`, `pause(id)`, which returns false when the session is not
running, and `resume(id)`.

## Placement

The composer offers no slot beside Stop. The plugin finds Stop as the toolbar
button with a rectangle icon, so a DSH redesign of that icon hides Pause.

## Tests

```sh
pnpm --filter dsh-plugin-pause test
```

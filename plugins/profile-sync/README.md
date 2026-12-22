# dsh-plugin-profile-sync

Keeps the DeepSeek Harness `web` and `desktop` profiles on the same models,
tools, and MCP servers. UI plugins stay web only.

Install it in `web`. It runs there and updates `desktop` within a few seconds of
a change, so `dsh web` must be running for a sync to happen.

## What is shared

| Item | Direction |
| --- | --- |
| Bundles in `bundles`: installed, enabled, version | web to desktop |
| Settings of those bundles, MCP servers, and the host rows in `rows` | both ways |
| Rows in `oneWay` | web to desktop |
| Everything else | not shared |

Desktop links to the plugin copies in the web profile, so there is one version
of each. Install, update, and remove shared plugins from web.

If both profiles changed the same row since the last sync, web wins. A desktop
patch that lost every shared row counts as reset and is refilled.

A new plugin is web only until its package name is added to `bundles` in
`cordis.patch.yml`.

## Install

```sh
dsh plugin --profile web add link:/path/to/plugins/profile-sync
```

Open DSH Desktop once first so that its profile exists.

## State

`$DSH_HOME/plugins/profile-sync/desktop.json` holds a hash of each shared row
from the last sync. It contains no settings or secrets.

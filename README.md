# dsh-plugins

Plugins for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), in one pnpm workspace.

| Plugin | Build step |
| --- | --- |
| [agy-link](plugins/agy-link) | tsdown |
| [ask](plugins/ask) | none |
| [auto-limit](plugins/auto-limit) | none |
| [background](plugins/background) | tsdown |
| [badge](plugins/badge) | tsdown |
| [discord-rich-presence](plugins/discord-rich-presence) | none |
| [jev-reviewer](plugins/jev-reviewer) | none |
| [latex](plugins/latex) | none |
| [lid-pause](plugins/lid-pause) | swiftc |
| [mcp-discovery](plugins/mcp-discovery) | none |
| [media-input](plugins/media-input) | none |
| [mini-window](plugins/mini-window) | tsdown |
| [notify](plugins/notify) | tsdown |
| [open-in-editor](plugins/open-in-editor) | none |
| [opensky-bridge](plugins/opensky-bridge) | none |
| [pause](plugins/pause) | none |
| [profile-sync](plugins/profile-sync) | none |
| [push](plugins/push) | tsdown |
| [quickswitcher](plugins/quickswitcher) | tsdown |
| [schedule-send](plugins/schedule-send) | tsdown |
| [multi-search](plugins/multi-search) | tsdown |
| [pocketid-remote](plugins/pocketid-remote) | none |
| [ui-patches](plugins/ui-patches) | none |
| [undo](plugins/undo) | none |
| [usage-billing](plugins/usage-billing) | tsc and tsdown |
| [visualize](plugins/visualize) | tsdown |
| [wakatime](plugins/wakatime) | none |
| [wco](plugins/wco) | none |
| [workspace-recency](plugins/workspace-recency) | tsdown |

| App | What it is |
| --- | --- |
| [android](apps/android) | Native Android app |
| [heartbeat](apps/heartbeat) | Cloudflare Worker that alerts when the Mac drops off mid-run |
| [splash](apps/splash) | Loading window shown while DSH Desktop starts |

## Develop

```sh
pnpm install
pnpm build                                   # every plugin with a build step
pnpm test                                    # every plugin
pnpm --filter dsh-plugin-badge run test      # one plugin
```

## Shared configuration

- `pnpm-workspace.yaml` holds the dependency catalogs. Shared tools use `catalog:`. Every `@deepseek-ai/dsh-*` dev dependency uses `catalog:dsh`, pinned to the host version. Upgrading the host means editing that one list.
- `tsconfig.base.json` is the strict compiler base the TypeScript plugins extend.
- `tsdown.plugin.ts` builds the node half and the browser closure-factory half that the DSH client module loader expects. A plugin's `tsdown.config.ts` only names its id and client entry.

Runtime `dependencies` and `peerDependencies` keep plain semver ranges, because the DSH profile installs each plugin by path outside this workspace.

## Install into a DSH profile

The `web` profile installs each plugin from its directory, for example

```json
"dsh-plugin-badge": "file:/Users/halp/code/dsh/plugins/badge"
```

`file:` installs copy the package, so run `pnpm build` here and `pnpm install` in the profile after changes.

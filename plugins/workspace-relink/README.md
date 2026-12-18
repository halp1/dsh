# dsh-plugin-workspace-relink

Rename or move a project folder without losing its DSH sessions. The workspace
menu gets **Change folder…**. Pick the folder where the project lives now, and
the workspace and every session in it follow.

## Use

1. Rename the folder on disk, for example `~/code/old` to `~/code/new`.
2. In the sidebar, open the workspace's **…** menu and choose **Change folder…**.
3. Pick `~/code/new` in the folder chooser, or type the path.
4. Check the session count in the dialog and click **Move**.

If another workspace already uses the chosen folder, its sessions and this
workspace's sessions are merged into it, and this workspace is removed.

The plugin moves only DSH's records. Files on disk stay where they are, so
renaming the folder itself is up to you, either before or after the move.

## What it changes

For every session log whose header `cwd` is the old folder or below it:

- the header `cwd` and any `working-directory/change` events that point inside
  the old folder are rewritten to the new folder. Message text, tool output and
  every other record keep their exact bytes, and so do untouched Zstandard frames.
- the session directory moves from `~/.dsh/sessions/--<old>--/` to
  `~/.dsh/sessions/--<new>--/`.

The workspace record then takes the new path (`~/.dsh/storages/workspace.json`),
keeping its id, title, session order, pins and archive state.

A move refuses to start while any of those sessions is running a turn, a job,
a subagent or a schedule. Idle sessions that are loaded in memory are unloaded
first and reload from the moved log on their next use.

## Install

```bash
dsh plugin --profile web add file:/Users/halp/code/dsh/plugins/workspace-relink
```

`file:` installs copy the package, so run the same command again after edits.

## Limits

- Only the shipped JSONL session store is supported.
- The workspace registry has no public path API. The plugin calls a few of its
  private methods inside the registry's write queue and refuses with
  `unsupported-host` if a DSH upgrade renames any of them.
- The session search index and projection caches pick up the new `cwd` as they
  notice the changed logs. A page reload after a move refreshes the sidebar's
  session list.

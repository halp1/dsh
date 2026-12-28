# Upgrade DSH 0.2.2-rc.5 to 0.4.0-rc.1

Run everything in a normal terminal (Ghostty or Terminal), in order.

Before you start, quit DSH Desktop, Claude Code and Claude Desktop.

## 1. Stop DSH and back up

This takes the DSH web app offline. 0.4 converts your workspace list to a format 0.2.2 can't read, so you need the backup to roll back.

```sh
cd ~
pm2 delete dsh-web
pm2 save
pm2 kill
cp -cRp ~/.dsh ~/.dsh-backup-0.2.2
```

Check that the backup exists before going on:

```sh
ls ~/.dsh-backup-0.2.2/profiles
```

It should list `desktop`, `headless`, `node_modules` and `web`.

## 2. Turn on the permanent Node link

Add this line to `~/.zshrc`, above `export NVM_DIR`:

```sh
export NVM_SYMLINK_CURRENT=true
```

Then reload the shell:

```sh
exec zsh
```

## 3. Install Node and the global tools

```sh
nvm install 26.15.1
readlink ~/.nvm/current
```

The second command must print a path ending in `v26.15.1`. If it doesn't, stop here and recheck step 2.

```sh
npm install -g @deepseek-ai/dsh@0.4.0-rc.1 pm2@7.0.4 agent-browser@0.45.1 cf@1.0.0 n8n-mcp@2.99.2
dsh --version
```

It should print `0.4.0-rc.1`. npm will warn about skipped install scripts, and DSH and `agent-browser` ran without them in testing.

## 4. Point every config at the link

```sh
sed -i '' 's#/\.nvm/versions/node/v26\.[0-9]*\.[0-9]*#/.nvm/current#g' \
  ~/.dsh/profiles/web/cordis.patch.yml \
  ~/.dsh/profiles/desktop/cordis.patch.yml \
  ~/Library/LaunchAgents/pm2.halp.plist \
  ~/code/pkg/mcp/n8n-mcp.sh \
  ~/code/pkg/mcp/outlook-mcp.sh \
  ~/.claude.json \
  "$HOME/Library/Application Support/Claude/claude_desktop_config.json"
```

Check that no old paths are left. This should print nothing:

```sh
grep -l 'versions/node/v26' \
  ~/.dsh/profiles/web/cordis.patch.yml \
  ~/.dsh/profiles/desktop/cordis.patch.yml \
  ~/Library/LaunchAgents/pm2.halp.plist \
  ~/code/pkg/mcp/n8n-mcp.sh \
  ~/code/pkg/mcp/outlook-mcp.sh \
  ~/.claude.json \
  "$HOME/Library/Application Support/Claude/claude_desktop_config.json"
```

## 5. Update the plugins

The second `pnpm` command refreshes the copies of your own plugins.

```sh
cd ~/.dsh/profiles/web
pnpm add dsh-better-sidebar@0.37.0 dsh-bundle-antigravity-acp@3.0.1 @linxin666/dsh-client-ui-skill-explorer@0.4.41 dshmarket@1.89.1 dsh-context@0.101.2 @weibaohui/skills-management@0.9.5 beauticode-dsh@1.0.33 dsh-mermaid@0.6.0 billion-context@0.1.219
pnpm install
```

## 6. Start DSH

```sh
cd ~
pm2 resurrect
pm2 start ~/.nvm/current/bin/dsh --name dsh-web --interpreter ~/.nvm/current/bin/node -- web --no-open
pm2 save
```

Wait about 30 seconds, then look at the log:

```sh
pm2 logs dsh-web --lines 60 --nostream
```

Look for a line starting with `dsh web: http://127.0.0.1:3080/`. If the browser asks you to sign in, open the full link from that line. Reload any DSH tab or app window that was already open.

## 7. Update Desktop and test

1. Open DSH Desktop and update it to 0.4.0-rc.1.
2. Send a message to a model.
3. Use an MCP tool.
4. Click a DSH card in Open Island and check that it opens the right chat.
5. Try remote sign-in at <https://dsh.haelp.dev> while you're still at the Mac.
6. After your next reboot, check that DSH started by itself.

## 8. Rebuild Open Island

The fixed plugin is already installed. The app you're running still contains the old one, so rebuild it before reinstalling the plugin from its settings:

```sh
cd ~/code/open-island
zsh scripts/launch-dev-app.sh
```

## What to expect

- `billion-context` may warn that it hasn't been tested with this DSH version. It still loads.
- Computer use now comes from DSH itself, and it asks for permission the first time it touches each app.

## If something fails

With DSH down, run Claude Code in the repo and paste the error there:

```sh
cd ~/code/dsh
claude
```

## Roll back to 0.2.2

This sets the 0.4 data aside in `~/.dsh-from-0.4` instead of deleting it. Chats you started after the upgrade will only be in that folder.

Quit DSH Desktop first. If you already updated it in step 7, keep it closed after rolling back, because it would convert the restored data again.

```sh
cd ~
pm2 delete dsh-web
pm2 save
pm2 kill
mv ~/.dsh ~/.dsh-from-0.4
cp -cRp ~/.dsh-backup-0.2.2 ~/.dsh
nvm alias default 26.8.2
nvm use 26.8.2
readlink ~/.nvm/current
```

The last command must print a path ending in `v26.8.2`. Then repeat step 6.

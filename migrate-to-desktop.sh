#!/bin/bash
# Moves DSH from the pm2-hosted web profile to DSH Desktop. The web profile stays in place.
# Run from Ghostty or Terminal, not from a DSH chat: this stops the server that hosts it.
set -euo pipefail

H="${DSH_HOME:-$HOME/.dsh}"
WEB="$H/profiles/web"
DESK="$H/profiles/desktop"
BACKUP="$H-backup-pre-desktop-$(date +%Y%m%d-%H%M%S)"
APP="/Applications/DeepSeek Harness.app"
ISLAND="$HOME/Applications/Open Island Dev.app/Contents"
NODE_BIN="$HOME/.nvm/current/bin"
export PATH="$NODE_BIN:$HOME/Library/pnpm/bin:$PATH"

[ -f "$WEB/package.json" ] && [ -f "$DESK/package.json" ] || { echo "Expected web and desktop profiles in $H"; exit 1; }
if pgrep -f "$APP/Contents/MacOS/" >/dev/null; then
  echo "Quit DSH Desktop first (Cmd+Q), then run this again."
  exit 1
fi

start_web() { pm2 start "$NODE_BIN/dsh" --name dsh-web --interpreter "$NODE_BIN/node" -- web --no-open && pm2 save --force; }
backed_up=false
# An EXIT trap, because the bash 3.2 that macOS ships skips ERR traps when a subshell fails.
rollback() {
  trap - EXIT
  echo "Migration failed. Restoring the old Desktop profile and restarting web."
  if $backed_up; then
    rm -rf "${DESK:?}"
    cp -cRp "$BACKUP/profiles/desktop" "$DESK"
  fi
  (cd "$HOME" && start_web)
  exit 1
}

echo "Stopping web"
trap rollback EXIT
(cd "$HOME" && pm2 delete dsh-web && pm2 save --force)

echo "Backing up to $BACKUP"
cp -cRp "$H" "$BACKUP"
backed_up=true

echo "Building the Desktop profile"
rm -rf "${DESK:?}/node_modules"
cp "$WEB/pnpm-lock.yaml" "$WEB/pnpm-workspace.yaml" "$DESK/"
node - "$WEB" "$DESK" <<'JS'
const { chmodSync, readFileSync, writeFileSync } = require('node:fs');
const [web, desk] = process.argv.slice(2);

// wco draws a browser app's title bar, version-update manages the npm install, and profile-sync
// has nothing left to sync. Open Island is added by its own installer.
const skip = new Set(['dsh-plugin-wco', 'dsh-version-update', 'dsh-plugin-profile-sync', 'open-island-dsh']);
const manifest = JSON.parse(readFileSync(`${web}/package.json`, 'utf8'));
for (const name of skip) delete manifest.dependencies[name];
const bundles = manifest.dsh.profile.bundles.filter((name) => !skip.has(name));
bundles.splice(bundles.indexOf('@deepseek-ai/dsh-web-app') + 1, 0, '@deepseek-ai/dsh-desktop-host');
manifest.dsh.profile.bundles = bundles;
manifest.name = 'dsh-profile-desktop';
writeFileSync(`${desk}/package.json`, `${JSON.stringify(manifest, null, 2)}\n`);

// Keep the web address, which Opensky and other local tools point at.
const port = `
- id: webserver
  config:
    host: 127.0.0.1
    port: 3080
    compression: gzip
    compressionLevel: 1
    compressionThresholdBytes: 1024
`;
writeFileSync(`${desk}/cordis.patch.yml`, `${readFileSync(`${web}/cordis.patch.yml`, 'utf8').trimEnd()}\n${port}`);
chmodSync(`${desk}/cordis.patch.yml`, 0o600);
JS
(cd "$DESK" && CI=true pnpm install --no-frozen-lockfile --prefer-offline)

if [ -x "$ISLAND/Helpers/OpenIslandSetup" ]; then
  RES="$ISLAND/Resources/OpenIsland_OpenIslandApp.bundle/Contents/Resources"
  "$ISLAND/Helpers/OpenIslandSetup" installDsh --plugin-source "$RES/open-island-dsh.js" \
    --client-source "$RES/open-island-dsh-client.js" --dsh-profile-dir "$DESK"
fi
trap - EXIT

echo "Starting Desktop"
open -a "$APP"
for _ in $(seq 60); do
  if nc -z 127.0.0.1 3080 && nc -z 127.0.0.1 3081; then
    echo "Done. DSH is on 3080 and phone access is on 3081."
    exit 0
  fi
  sleep 1
done
cat <<EOF
Desktop did not open both ports within 60 seconds. To go back to web, quit Desktop and run:
  cd ~ && pm2 start ~/.nvm/current/bin/dsh --name dsh-web --interpreter ~/.nvm/current/bin/node -- web --no-open && pm2 save
The backup is in $BACKUP
EOF
exit 1

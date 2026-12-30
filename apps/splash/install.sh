#!/bin/bash
set -euo pipefail

LABEL=com.halp.dsh-splash
BIN="$HOME/.local/bin/dsh-splash"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = --uninstall ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$BIN" "$PLIST"
  exit
fi

cd "$(dirname "$0")/../.."
BUILD="$PWD/.build/splash"
mkdir -p "$BUILD" "$(dirname "$BIN")"
swiftc -O -swift-version 6 -module-cache-path "$BUILD/module-cache" apps/splash/main.swift -o "$BUILD/dsh-splash"

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
install -m 755 "$BUILD/dsh-splash" "$BIN"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>$LABEL</string>
	<key>ProgramArguments</key>
	<array>
		<string>$BIN</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<true/>
	<key>ProcessType</key>
	<string>Interactive</string>
</dict>
</plist>
EOF

# bootout returns before the old job is gone, and bootstrap fails until it is.
for _ in 1 2 3 4 5; do
  launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null && exit
  sleep 1
done
launchctl bootstrap "$DOMAIN" "$PLIST"

#!/bin/zsh
# Install (or reinstall) the scan-monitor LaunchAgent.
set -e

PLIST_SRC="$(dirname "$0")/com.kurnal.scan-monitor.plist"
PLIST_DST="$HOME/Library/LaunchAgents/com.kurnal.scan-monitor.plist"
LABEL="com.kurnal.scan-monitor"

mkdir -p "$HOME/Library/LaunchAgents"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
cp "$PLIST_SRC" "$PLIST_DST"
launchctl bootstrap "gui/$(id -u)" "$PLIST_DST"

echo "Installed. Check status with:  launchctl print gui/$(id -u)/$LABEL"
echo "Uninstall with:               launchctl bootout gui/$(id -u)/$LABEL && rm '$PLIST_DST'"

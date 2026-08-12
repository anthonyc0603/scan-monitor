# scan-monitor

Watches a folder for newly scanned documents, uploads them to dev.kurnal.ai,
and deletes each local file once kurnal confirms it is parsed and indexed.
Documents kurnal permanently rejects are moved to `<watchDir>/failed/`.

No dependencies — plain Node (18+) built-ins only. No always-running process:
macOS launchd watches the folder and runs `scan-monitor.js` as a single pass
whenever the folder changes, plus once at every login.

## Files

- `scan-monitor.js` — the single-pass processor
- `config.json` — watch folder, API details, tuning knobs
- `com.kurnal.scan-monitor.plist` — the launchd LaunchAgent
- `install.sh` — copies the plist into `~/Library/LaunchAgents` and loads it
- `logs/` — `scan-monitor.log` (one line per action) + launchd stdout/stderr

## Setup

1. Edit `config.json`:
   - set `apiKey`
   - confirm `watchDir` (default `~/Scans`)
   - **verify `uploadPath` / `statusPath` against the real kurnal API docs** —
     the client in `scan-monitor.js` (see the `Kurnal API client` section)
     assumes upload returns `{ id }` and status returns `{ status }` with
     values `indexed` / `failed`. Adjust if the API differs.
2. If `watchDir` changes, update `WatchPaths` in the plist to match.
3. Test one pass manually:  `node scan-monitor.js`
4. Install the LaunchAgent:  `./install.sh`

## Notes / caveats

- **Node path is pinned** in the plist to the current nvm install
  (`v22.20.0`). If you upgrade or reinstall Node via nvm, that path dies and
  the agent silently stops working — update the plist and re-run
  `install.sh`. (A Homebrew node at `/opt/homebrew/bin/node` is a more
  stable target if you ever want to switch.)
- Files are deleted **only after kurnal reports the document indexed**, never
  on upload success alone.
- Files modified in the last 30s are skipped (scanner may still be writing);
  they are picked up on the next trigger.
- Status: `launchctl print gui/$(id -u)/com.kurnal.scan-monitor`
- Uninstall: `launchctl bootout gui/$(id -u)/com.kurnal.scan-monitor && rm ~/Library/LaunchAgents/com.kurnal.scan-monitor.plist`

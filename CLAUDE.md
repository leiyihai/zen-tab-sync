# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

Zen Tab Sync is a **Firefox extension** (Manifest V2) that syncs Zen Browser workspaces, essential tabs, pinned tabs, and regular tabs via **Baidu Netdisk (百度网盘)**. It targets Zen Browser specifically (gecko id: `zen-tab-sync@local`, min Firefox 120).

## Build & load

This is a plain (unbundled) browser extension — no build step, no bundler, no package manager.

- **Load in Zen Browser**: Open `about:debugging` → This Firefox → Load Temporary Add-on → select `manifest.json`.
- **Lint**: `npx web-ext lint` (if installed).
- **Pack for distribution**: `npx web-ext build` produces a `.zip`.

There is no `package.json`, no `node_modules`, and no test framework configured.

## Architecture

### Script loading order (critical)

The background page loads scripts in this order (see `manifest.json` background.scripts):
1. `lib/storage.js` — defines global `Storage`
2. `lib/baidu-api.js` — defines global `BaiduApi`
3. `lib/sync-engine.js` — defines global `SyncEngine`
4. `background.js` — wires everything together

All four attach to `globalThis` so they're available to each other. There are no ES module imports — everything communicates through `globalThis` and `browser.runtime.sendMessage`.

### Communication pattern

UI pages (popup, options) are **not** privileged to call Zen experiment APIs or Baidu APIs directly. All privileged work flows through the background script via `browser.runtime.sendMessage`:

```
Popup/Options  --message-->  background.js  --calls-->  SyncEngine / BaiduApi / Storage
```

Message types are dispatched in `background.js:62` (`handleMessage`). Add new message types there.

### Data flow

- **Upload**: `SyncEngine.collectCurrentData()` calls `browser.zenWorkspaceSync.getAllWorkspaceData()` (experiment API) → computes SHA-256 hash for change detection → uploads JSON to `SYNC_FILE_PATH` on Baidu Netdisk.
- **Download**: downloads JSON from Baidu Netdisk → backsup local data to `last_restore_backup` → calls `browser.zenWorkspaceSync.restoreWorkspaceData()` which opens tabs in the current window.

### Experiment API (`experiments/zen-workspace-api/`)

This is a Firefox experiment API — privileged code running with ChromeWorker-level access (`ExtensionCommon.ExtensionAPI`). It reads Zen workspace/tab data from `SessionStore.getBrowserState()` and directly manipulates `gBrowser` to restore tabs. It also has a DOM-based fallback if `SessionStore` yields no workspaces.

The API exposes three functions:
- `getAllWorkspaceData()` — returns `{ workspaces, timestamp, zenVersion }`
- `restoreWorkspaceData(data)` — restores tabs, returns `{ tabsOpened, tabsFailed, errors }`
- `getVersion()` — returns Zen version string

### Baidu Netdisk auth

Uses OAuth 2.0 authorization code flow via `browser.identity.launchWebAuthFlow`. Tokens are stored in `browser.storage.local` and auto-refreshed 5 minutes before expiry. On token expiration during an API call, the client retries once.

### Sync conflict strategies

Two strategies (set in options): `last_write_wins` (default — uploads overwrite remote) and `remote_wins` (skips upload if remote data is newer and from a different device).

### Auto-sync

Two mechanisms in `background.js`:
1. **Periodic alarm** (`browser.alarms`): fires at the configured interval (default 30 min).
2. **Tab change debounce**: any `tabs.onUpdated`/`onCreated`/`onRemoved`/`onMoved` event triggers a 2-minute debounced upload (only if auto-sync is enabled and user is authenticated).

## Key notes

- The `restoreWorkspaceData` call opens tabs in the **current** browser window. It does not create new windows.
- Tab types in sync data: `essential`, `pinned`, `regular`. Essential tabs are Zen Browser's concept of "stay-open" tabs.
- Internal URLs (`about:`, `chrome:`, `moz-extension:`, etc.) are skipped during collection, except `about:newtab`, `about:home`, `about:blank`.
- The sync file is always stored at the hardcoded path defined by `SYNC_FILE_PATH` in `lib/sync-engine.js`. The user-configurable `baidu_sync_folder` setting is shown in options but `uploadSync`/`downloadSync` use the hardcoded constant.
- `confirmRestore` in `sync-engine.js` sends a message that the popup listens for. If the popup is not open, the restore proceeds without confirmation.

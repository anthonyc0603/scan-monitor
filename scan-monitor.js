#!/usr/bin/env node
'use strict';

/*
 * scan-monitor — single-pass processor for newly scanned documents.
 *
 * Each run: list files in the watch folder, upload each to kurnal,
 * wait until kurnal confirms the document is parsed & indexed, then
 * delete the local file. Documents kurnal rejects are moved to
 * <watchDir>/failed/ so they are not retried forever.
 *
 * The script runs to completion and exits — launchd re-runs it whenever
 * the watch folder changes (WatchPaths) and once at login (RunAtLoad).
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const CONFIG_PATH = path.join(__dirname, 'config.json');
const LOG_PATH = path.join(__dirname, 'logs', 'scan-monitor.log');

function expandHome(p) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

async function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  process.stdout.write(line);
  await fs.appendFile(LOG_PATH, line);
}

/* ── Kurnal API client ────────────────────────────────────────────────
 * Verified against corpus-api (cassia-corpus):
 *   - POST /api/upload with multipart form field "file" returns 202
 *     { fileId, ... }; 409 means duplicate content already in the corpus
 *     and carries { existing: { fileId } } — treat as already uploaded.
 *   - GET /api/uploads/{id} returns { status }: "complete" means parsed
 *     and indexed; "deadletter"/"failed" are permanent failures; anything
 *     else ("pending", "processing", "parsed", ...) is still in flight.
 *   - Auth is a Clerk API key as a Bearer token in the Authorization header.
 */

async function uploadDocument(config, filePath) {
  const buffer = await fs.readFile(filePath);
  const form = new FormData();
  form.append('file', new Blob([buffer]), path.basename(filePath));

  const res = await fetch(config.apiBaseUrl + config.uploadPath, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.apiKey}` },
    body: form,
  });

  if (res.status === 409) {
    // Duplicate content hash — the corpus already has this file. Poll the
    // existing document's status instead of treating this as a failure.
    const data = await res.json().catch(() => ({}));
    const existingId = data.existing?.fileId;
    if (existingId) return existingId;
    throw new Error(`duplicate upload but response missing existing.fileId: ${JSON.stringify(data).slice(0, 200)}`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`upload failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    err.permanent = res.status >= 400 && res.status < 500 && res.status !== 429;
    throw err;
  }

  const data = await res.json();
  if (!data.fileId) throw new Error(`upload response missing fileId: ${JSON.stringify(data).slice(0, 200)}`);
  return data.fileId;
}

async function waitUntilIndexed(config, documentId) {
  const statusUrl = config.apiBaseUrl + config.statusPath.replace('{id}', documentId);
  const deadline = Date.now() + config.pollTimeoutMinutes * 60_000;

  while (Date.now() < deadline) {
    const res = await fetch(statusUrl, {
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
    if (res.ok) {
      const { status } = await res.json();
      if (status === 'complete') return;
      if (status === 'deadletter' || status === 'failed') {
        const err = new Error(`kurnal reported parse/index failure for document ${documentId} (status: ${status})`);
        err.permanent = true;
        throw err;
      }
    }
    await new Promise((r) => setTimeout(r, config.pollIntervalSeconds * 1000));
  }
  throw new Error(`timed out waiting for document ${documentId} to be indexed`);
}

/* ── Folder processing ──────────────────────────────────────────────── */

async function listReadyFiles(config, watchDir) {
  const entries = await fs.readdir(watchDir, { withFileTypes: true });
  const ready = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    if (!config.fileExtensions.includes(path.extname(entry.name).toLowerCase())) continue;

    // Skip files modified too recently — the scanner may still be writing.
    const filePath = path.join(watchDir, entry.name);
    const stat = await fs.stat(filePath);
    if (Date.now() - stat.mtimeMs < config.minFileAgeSeconds * 1000) {
      await log(`SKIP  ${entry.name} (too new, will retry on next run)`);
      continue;
    }
    ready.push(filePath);
  }
  return ready;
}

async function processFile(config, failedDir, filePath) {
  const name = path.basename(filePath);
  try {
    await log(`UPLOAD  ${name}`);
    const documentId = await uploadDocument(config, filePath);
    await log(`WAIT    ${name} (document ${documentId})`);
    await waitUntilIndexed(config, documentId);
    await fs.unlink(filePath);
    await log(`DONE    ${name} — indexed and deleted locally`);
  } catch (err) {
    if (err.permanent) {
      await fs.rename(filePath, path.join(failedDir, name));
      await log(`FAILED  ${name} — moved to failed/: ${err.message}`);
    } else {
      await log(`RETRY   ${name} — left in place: ${err.message}`);
    }
  }
}

async function main() {
  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const watchDir = expandHome(config.watchDir);
  const failedDir = path.join(watchDir, 'failed');
  await fs.mkdir(watchDir, { recursive: true });
  await fs.mkdir(failedDir, { recursive: true });
  await fs.mkdir(path.dirname(LOG_PATH), { recursive: true });

  const files = await listReadyFiles(config, watchDir);
  if (files.length === 0) return;

  await log(`run started — ${files.length} file(s) to process`);
  for (const filePath of files) {
    await processFile(config, failedDir, filePath);
  }
  await log('run finished');
}

main().catch(async (err) => {
  await log(`FATAL  ${err.stack || err.message}`);
  process.exit(1);
});

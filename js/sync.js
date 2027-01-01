/* Cloud sync for signed-in users: planner data, conflicts, and daily cloud backups. */

import * as store from './store.js?v=4';
import { getSession, onAuthChange, authFetch } from './auth.js?v=13';
import { openModal, toast } from './ui.js';
import { dateKey, addDays } from './util.js';

const CLOUD_BACKUP_DAYS = 7;

const listeners = new Set();
let uid = null;
let status = 'signed-out';
let syncError = '';
let lastSyncedAt = 0;
let lastRemoteUpdatedAt = '';
let lastSyncedHash = '';
let applyingRemote = false;
let readyForSync = false;
let paused = false;
let initializing = false;
let saveTimer = null;
let lastPullAt = 0;
let cloudBackupKey = '';
let mergeOnNextInit = false;
let initPromise = null;

function getSyncInfo() {
  return {
    status,
    error: syncError,
    lastSyncedAt,
    paused,
    userId: uid,
  };
}

function setStatus(next, error = '') {
  status = next;
  syncError = error;
  const info = getSyncInfo();
  for (const fn of listeners) {
    try {
      fn(info);
    } catch (err) {
      console.error('Sync listener failed', err);
    }
  }
}

export function onSyncChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getSyncInfoState() {
  return getSyncInfo();
}

function stableStringify(value) {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function cleanNoteMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const text = raw[key];
    if (typeof text === 'string' && text) out[key] = text;
  }
  return out;
}

function normalizePayload(payload) {
  const d = payload && payload.data && typeof payload.data === 'object' ? payload.data : {};
  const settings = payload && payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
  return {
    data: {
      events: Array.isArray(d.events) ? d.events : [],
      tasks: Array.isArray(d.tasks) ? d.tasks : [],
      notes: cleanNoteMap(d.notes),
      categories: Array.isArray(d.categories) ? d.categories : [],
      focusSessions: Array.isArray(d.focusSessions) ? d.focusSessions : [],
    },
    settings,
  };
}

function hashPayload(payload) {
  return stableStringify(normalizePayload(payload));
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function mergeById(remoteList, localList) {
  const out = [];
  const seen = new Map();
  const put = (item) => {
    if (!item || typeof item !== 'object') return;
    const copy = cloneJson(item);
    if (copy.id == null) {
      out.push(copy);
      return;
    }
    const key = String(copy.id);
    if (seen.has(key)) out[seen.get(key)] = copy;
    else {
      seen.set(key, out.length);
      out.push(copy);
    }
  };
  for (const item of Array.isArray(remoteList) ? remoteList : []) put(item);
  for (const item of Array.isArray(localList) ? localList : []) put(item);
  return out;
}

function mergeNotes(remoteNotes, localNotes) {
  const out = { ...cleanNoteMap(remoteNotes) };
  for (const [key, value] of Object.entries(cleanNoteMap(localNotes))) {
    const localText = String(value ?? '');
    if (!localText.trim()) {
      if (!(key in out)) out[key] = localText;
      continue;
    }
    const remoteText = String(out[key] ?? '');
    if (!remoteText.trim() || remoteText === localText) out[key] = localText;
    else if (localText.includes(remoteText)) out[key] = localText;
    else if (remoteText.includes(localText)) out[key] = remoteText;
    else out[key] = `${remoteText}\n\n${localText}`;
  }
  return out;
}

/** Import this device's planner into the account without dropping cloud items. */
function mergeLocalIntoRemote(row, local) {
  const remote = normalizePayload({ data: row.data, settings: row.settings });
  const mine = normalizePayload(local);
  return {
    data: {
      events: mergeById(remote.data.events, mine.data.events),
      tasks: mergeById(remote.data.tasks, mine.data.tasks),
      categories: mergeById(remote.data.categories, mine.data.categories),
      focusSessions: mergeById(remote.data.focusSessions, mine.data.focusSessions),
      notes: mergeNotes(remote.data.notes, mine.data.notes),
    },
    settings: { ...cloneJson(remote.settings), ...cloneJson(mine.settings) },
  };
}

function localSnapshot() {
  const s = store.get();
  return JSON.parse(JSON.stringify({
    data: {
      events: s.events,
      tasks: s.tasks,
      notes: s.notes,
      categories: s.categories,
      focusSessions: s.focusSessions,
    },
    settings: s.settings,
  }));
}

function isEmptyPayload(payload) {
  const n = normalizePayload(payload);
  return n.data.events.length === 0
    && n.data.tasks.length === 0
    && n.data.focusSessions.length === 0
    && !Object.values(n.data.notes).some((text) => String(text || '').trim());
}

async function fetchRow() {
  if (!uid) return null;
  const rows = await authFetch(`/rest/v1/planner_data?select=user_id,data,settings,updated_at&user_id=eq.${encodeURIComponent(uid)}`);
  return Array.isArray(rows) ? rows[0] || null : null;
}

function applyRemote(row) {
  applyingRemote = true;
  try {
    const d = row && row.data && typeof row.data === 'object' ? row.data : {};
    store.replaceAll({
      events: Array.isArray(d.events) ? d.events : [],
      tasks: Array.isArray(d.tasks) ? d.tasks : [],
      notes: d.notes && typeof d.notes === 'object' && !Array.isArray(d.notes) ? d.notes : {},
      categories: Array.isArray(d.categories) ? d.categories : [],
      focusSessions: Array.isArray(d.focusSessions) ? d.focusSessions : [],
      settings: row && row.settings && typeof row.settings === 'object' ? row.settings : {},
      ui: store.ui(),
    });
    lastSyncedHash = hashPayload(localSnapshot());
    lastRemoteUpdatedAt = (row && row.updated_at) || '';
  } finally {
    applyingRemote = false;
  }
}

async function ensureCloudBackup(data, settings) {
  if (!uid) return;
  const today = dateKey(new Date());
  const key = `${uid}:${today}`;
  if (cloudBackupKey === key) return;
  const targetUid = uid;
  cloudBackupKey = key;
  try {
    await authFetch('/rest/v1/planner_backups?on_conflict=user_id,backup_date', {
      method: 'POST',
      body: {
        user_id: targetUid,
        backup_date: today,
        data: data || {},
        settings: settings || {},
      },
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
    try {
      const cutoff = dateKey(addDays(new Date(), -(CLOUD_BACKUP_DAYS - 1)));
      await authFetch(`/rest/v1/planner_backups?user_id=eq.${encodeURIComponent(targetUid)}&backup_date=lt.${cutoff}`, {
        method: 'DELETE',
      });
    } catch {
      /* old cloud backups are cleaned up on the next daily save */
    }
  } catch {
    if (cloudBackupKey === key) cloudBackupKey = '';
  }
}

async function pushPayload(payload, { manual = false } = {}) {
  if (!uid || applyingRemote) return;
  const targetUid = uid;
  const clean = normalizePayload(payload);
  const hash = hashPayload(clean);
  const updatedAt = new Date().toISOString();
  setStatus('saving');
  try {
    const rows = await authFetch('/rest/v1/planner_data?on_conflict=user_id', {
      method: 'POST',
      body: {
        user_id: targetUid,
        data: clean.data,
        settings: clean.settings,
        updated_at: updatedAt,
      },
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
    });
    if (uid !== targetUid) return;
    const saved = Array.isArray(rows) ? rows[0] : null;
    lastSyncedHash = hash;
    lastRemoteUpdatedAt = (saved && saved.updated_at) || updatedAt;
    lastSyncedAt = Date.now();
    paused = false;
    readyForSync = true;
    setStatus('synced');
    ensureCloudBackup(clean.data, clean.settings);
  } catch (err) {
    if (uid !== targetUid) return;
    setStatus('error', (err && err.message) || 'Sync failed');
    if (manual) toast(`Could not sync: ${(err && err.message) || 'Try again'}`, { type: 'warn' });
  }
}

function askSyncChoice() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    setTimeout(() => {
      if (settled) return;
      const modal = openModal({
        title: 'Sync this device?',
        subtitle: 'This account already has planner data in the cloud.',
        size: 'sm',
        body: '<p class="modal-text">This device also has planner data. Choose which copy to keep. The other copy will be replaced.</p>',
        footer: `<button type="button" class="btn btn-ghost" data-sync-cancel>Cancel</button>
                 <button type="button" class="btn" data-sync-local>Keep this device</button>
                 <button type="button" class="btn btn-primary" data-sync-cloud>Use cloud data</button>`,
        onClose: () => finish(null),
      });
      modal.el.querySelector('[data-sync-cancel]').addEventListener('click', () => {
        finish(null);
        modal.close();
      });
      modal.el.querySelector('[data-sync-local]').addEventListener('click', () => {
        finish('local');
        modal.close();
      });
      modal.el.querySelector('[data-sync-cloud]').addEventListener('click', () => {
        finish('cloud');
        modal.close();
      });
    }, 250);
  });
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!uid || paused || applyingRemote || !readyForSync || initializing) return;
    const payload = localSnapshot();
    if (hashPayload(payload) === lastSyncedHash) return;
    await pushPayload(payload);
  }, 900);
}

async function initializeForUser() {
  if (!uid || initializing) return;
  const shouldMerge = mergeOnNextInit;
  mergeOnNextInit = false;
  initializing = true;
  readyForSync = false;
  const targetUid = uid;
  setStatus('syncing');
  try {
    const row = await fetchRow();
    if (uid !== targetUid) return;
    const local = localSnapshot();
    if (!row) {
      await pushPayload(local);
    } else {
      const localHash = hashPayload(local);
      const remoteHash = hashPayload({ data: row.data, settings: row.settings });
      if (localHash === remoteHash) {
        lastSyncedHash = localHash;
        lastRemoteUpdatedAt = row.updated_at || '';
        lastSyncedAt = Date.now();
        paused = false;
        readyForSync = true;
        setStatus('synced');
        ensureCloudBackup(row.data, row.settings);
      } else if (shouldMerge && !isEmptyPayload(local)) {
        const merged = mergeLocalIntoRemote(row, local);
        applyingRemote = true;
        try {
          store.replaceAll({ ...merged.data, settings: merged.settings, ui: store.ui() });
        } finally {
          applyingRemote = false;
        }
        await pushPayload(localSnapshot());
      } else if (isEmptyPayload(local)) {
        applyRemote(row);
        lastSyncedAt = Date.now();
        paused = false;
        readyForSync = true;
        setStatus('synced');
        ensureCloudBackup(row.data, row.settings);
      } else if (lastSyncedHash && localHash === lastSyncedHash && (row.updated_at || '') !== lastRemoteUpdatedAt) {
        // This device has no unsaved changes, so take the newer cloud copy.
        applyRemote(row);
        lastSyncedAt = Date.now();
        paused = false;
        readyForSync = true;
        setStatus('synced');
        ensureCloudBackup(row.data, row.settings);
      } else {
        const choice = await askSyncChoice();
        if (uid !== targetUid) return;
        if (choice === 'cloud') {
          applyRemote(row);
          lastSyncedAt = Date.now();
          paused = false;
          readyForSync = true;
          setStatus('synced');
          ensureCloudBackup(row.data, row.settings);
        } else if (choice === 'local') {
          await pushPayload(localSnapshot());
        } else {
          paused = true;
          lastSyncedHash = hashPayload(localSnapshot());
          lastRemoteUpdatedAt = row.updated_at || '';
          readyForSync = true;
          setStatus('paused');
        }
      }
    }
  } catch (err) {
    if (uid !== targetUid) return;
    setStatus('error', (err && err.message) || 'Sync failed');
  } finally {
    if (uid === targetUid) {
      initializing = false;
      if (!paused && status === 'synced') {
        readyForSync = true;
        if (hashPayload(localSnapshot()) !== lastSyncedHash) scheduleSave();
      }
    }
  }
}

async function pullRemote() {
  if (!uid || !readyForSync || paused || applyingRemote || initializing) return;
  if (hashPayload(localSnapshot()) !== lastSyncedHash) return;
  if (Date.now() - lastPullAt < 15000) return;
  lastPullAt = Date.now();
  const targetUid = uid;
  try {
    const row = await fetchRow();
    if (uid !== targetUid || !row) return;
    const remoteUpdated = row.updated_at || '';
    if (remoteUpdated === lastRemoteUpdatedAt) return;
    if (hashPayload(localSnapshot()) === hashPayload({ data: row.data, settings: row.settings })) {
      lastRemoteUpdatedAt = remoteUpdated;
      lastSyncedAt = Date.now();
      setStatus('synced');
      return;
    }
    if (hashPayload(localSnapshot()) !== lastSyncedHash) return;
    applyRemote(row);
    lastSyncedAt = Date.now();
    setStatus('synced');
    ensureCloudBackup(row.data, row.settings);
    toast('Planner updated from another device', { type: 'info' });
  } catch {
    /* keep the current state; the next save or focus retries */
  }
}

export async function syncNow({ silent = false } = {}) {
  if (!uid || initializing) return;
  if (status === 'saving' || status === 'syncing') return;
  clearTimeout(saveTimer);
  paused = false;
  readyForSync = false;
  lastPullAt = Date.now();
  await initializeForUser();
  if (!silent && status === 'synced') toast('Planner synced', { type: 'success' });
}

function resetSyncState() {
  clearTimeout(saveTimer);
  uid = null;
  readyForSync = false;
  paused = false;
  initializing = false;
  applyingRemote = false;
  lastSyncedHash = '';
  lastRemoteUpdatedAt = '';
  lastSyncedAt = 0;
  cloudBackupKey = '';
  mergeOnNextInit = false;
  setStatus('signed-out');
}

function handleAuthChange(session, reason = 'init') {
  if (!session || !session.user || !session.user.id) {
    resetSyncState();
    return;
  }
  if (session.user.id === uid) return;
  clearTimeout(saveTimer);
  uid = session.user.id;
  readyForSync = false;
  paused = false;
  initializing = false;
  lastSyncedHash = '';
  lastRemoteUpdatedAt = '';
  lastSyncedAt = 0;
  cloudBackupKey = '';
  mergeOnNextInit = reason === 'signin' || reason === 'signup';
  initPromise = initializeForUser().catch(() => {});
}

/** Wait briefly for the first cloud sync, for example before a redirect. */
export async function waitForInitialSync(maxMs = 6000) {
  if (!uid || !initPromise) return;
  await Promise.race([initPromise, new Promise((resolve) => setTimeout(resolve, maxMs))]);
}

export function initSync() {
  onAuthChange(handleAuthChange);
  store.subscribe(() => {
    if (!uid || applyingRemote || paused || !readyForSync || initializing) return;
    if (hashPayload(localSnapshot()) === lastSyncedHash) return;
    scheduleSave();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pullRemote();
  });
  window.addEventListener('focus', () => pullRemote());
  window.addEventListener('online', () => {
    if (uid && !paused) syncNow({ silent: true });
  });
  const session = getSession();
  if (session && session.user && session.user.id) handleAuthChange(session);
}

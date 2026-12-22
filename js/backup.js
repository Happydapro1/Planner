/* One automatic local backup snapshot per day, kept for one week (7 days). */

import * as store from './store.js?v=3';
import { dateKey } from './util.js';

const BACKUP_KEY = 'tempo.backups.v1';
export const MAX_DAYS = 7;

function readBackups() {
  try {
    const list = JSON.parse(localStorage.getItem(BACKUP_KEY) || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter((b) => b && typeof b.date === 'string' && b.payload && typeof b.payload === 'object')
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .slice(0, MAX_DAYS);
  } catch {
    return [];
  }
}

export function getLocalBackups() {
  return readBackups();
}

export function getLatestBackup() {
  return readBackups()[0] || null;
}

function hasData(state) {
  return state.events.length > 0
    || state.tasks.length > 0
    || state.focusSessions.length > 0
    || Object.values(state.notes || {}).some((text) => String(text || '').trim());
}

function snapshot() {
  const s = store.get();
  return JSON.parse(JSON.stringify({
    app: 'Tempo',
    version: 1,
    exportedAt: new Date().toISOString(),
    events: s.events,
    tasks: s.tasks,
    notes: s.notes,
    categories: s.categories,
    focusSessions: s.focusSessions,
    settings: s.settings,
  }));
}

/** Create today's backup once, if there is data and today has no backup yet. */
export function saveDailyBackupIfNeeded() {
  const today = dateKey(new Date());
  const list = readBackups();
  if (list.some((b) => b.date === today)) return false;
  const state = store.get();
  if (!hasData(state)) return false;
  list.unshift({ date: today, savedAt: Date.now(), payload: snapshot() });
  const trimmed = list
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, MAX_DAYS);
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(trimmed));
  } catch {
    return false;
  }
  return true;
}

export function restoreBackup(backup) {
  if (!backup || !backup.payload) return false;
  store.replaceAll(JSON.parse(JSON.stringify(backup.payload)));
  return true;
}

function pruneStoredBackups() {
  try {
    const stored = JSON.parse(localStorage.getItem(BACKUP_KEY) || '[]');
    if (!Array.isArray(stored)) return;
    const kept = readBackups();
    if (stored.length !== kept.length) localStorage.setItem(BACKUP_KEY, JSON.stringify(kept));
  } catch {
    /* ignore storage errors */
  }
}

export function initBackup() {
  pruneStoredBackups();
  saveDailyBackupIfNeeded();
  store.subscribe(() => {
    saveDailyBackupIfNeeded();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) saveDailyBackupIfNeeded();
  });
  window.addEventListener('focus', () => saveDailyBackupIfNeeded());
  window.addEventListener('pagehide', () => saveDailyBackupIfNeeded());
  setInterval(() => saveDailyBackupIfNeeded(), 60000);
}

/* Music tab: search lofi and study playlists, import MP3s, keep a library, and play songs. */

import { icon, pageHead, toast, promptDialog } from '../ui.js';
import { esc } from '../util.js';
import * as store from '../store.js?v=3';

const API = 'https://api.audius.co/v1';
const APP = 'TempoPlanner';
const STORE_KEY = 'tempo.music.v1';
const MAX_LIBRARY = 16;
const MAX_IMPORT_MB = 150;
const MAX_RECENT = 12;
const SLEEP_STEPS = [15, 30, 45, 60];
const DB_NAME = 'tempo-music-files';
const DB_STORE = 'files';

/* ------------------------------------------------------------- storage */

function defaults() {
  return { library: [], volume: 0.8, shuffle: false, repeat: 'off', query: '', activeId: '', recent: [] };
}

function sanitize(parsed) {
  const base = defaults();
  if (!parsed || typeof parsed !== 'object') return base;
  const library = Array.isArray(parsed.library)
    ? parsed.library
        .filter((p) => p && p.id && p.title)
        .slice(0, MAX_LIBRARY)
        .map((p) => ({
          id: String(p.id),
          title: String(p.title),
          artist: String(p.artist || 'Audius'),
          artwork: String(p.artwork || ''),
          trackCount: Number(p.trackCount) || 0,
          addedAt: Number(p.addedAt) || Date.now(),
        }))
    : [];
  const recent = Array.isArray(parsed.recent)
    ? parsed.recent
        .filter((t) => t && t.id && t.title)
        .slice(0, MAX_RECENT)
        .map((t) => {
          const track = {
            id: String(t.id),
            title: String(t.title),
            artist: String(t.artist || 'Unknown artist'),
            duration: Number(t.duration) || 0,
            artwork: String(t.artwork || ''),
          };
          if (typeof t.fileId === 'string' && t.fileId) track.fileId = t.fileId;
          return track;
        })
    : [];
  return {
    library,
    volume: typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1 ? parsed.volume : base.volume,
    shuffle: !!parsed.shuffle,
    repeat: ['off', 'all', 'one'].includes(parsed.repeat) ? parsed.repeat : 'off',
    query: typeof parsed.query === 'string' ? parsed.query : '',
    activeId: typeof parsed.activeId === 'string' ? parsed.activeId : '',
    recent,
  };
}

function loadMem() {
  try {
    return sanitize(JSON.parse(localStorage.getItem(STORE_KEY) || 'null'));
  } catch {
    return defaults();
  }
}

const mem = loadMem();

function saveMem() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(mem));
  } catch {
    /* storage may be blocked — the music tab still works in memory */
  }
}

/* ----------------------------------------------------- IndexedDB (MP3s) */

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Could not open storage'));
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

async function idbAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function idbDelete(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------------------------------------------------------- run state */

let audio = null;
let rootRef = null;
let miniEl = null;
const sleep = { endsAt: 0, interval: null };
let mediaKey = '';
let mediaHandlersSet = false;
let seekDragging = false;
let lastErrorTrack = '';

const queue = { playlistId: '', name: '', tracks: [], index: -1 };
const search = { query: '', loading: false, error: '', results: [], ran: false };
const panel = { playlist: null, source: '', tracks: [], loading: false, error: '' };
const tracksCache = new Map();
let searchSeq = 0;
let panelSeq = 0;
let panelLoadingId = '';

const imported = [];
const fileBlobs = new Map();
const fileUrls = new Map();
let importedPromise = null;
let importBusy = false;

/* ------------------------------------------------------------- helpers */

function normalizePlaylist(p) {
  return {
    id: String(p.id),
    title: String(p.playlist_name || 'Untitled playlist'),
    artist: String((p.user && p.user.name) || 'Audius'),
    artwork: (p.artwork && (p.artwork['480x480'] || p.artwork['150x150'])) || '',
    trackCount: Number(p.track_count) || 0,
    addedAt: Date.now(),
  };
}

function usablePlaylist(p) {
  return !!(p && p.id && p.playlist_name && !p.is_private && !p.is_stream_gated && (Number(p.track_count) || 0) > 0);
}

function normalizeTrack(t, fallbackArt) {
  return {
    id: String(t.id),
    title: String(t.title || 'Untitled track'),
    artist: String((t.user && t.user.name) || 'Unknown artist'),
    duration: Number(t.duration) || 0,
    artwork: (t.artwork && (t.artwork['150x150'] || t.artwork['480x480'])) || fallbackArt || '',
  };
}

function usableTrack(t) {
  return !!(t && t.id && t.title && !t.is_delete && !t.is_stream_gated && t.is_streamable !== false);
}

function fileUrlFor(id) {
  if (fileUrls.has(id)) return fileUrls.get(id);
  const blob = fileBlobs.get(id);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  fileUrls.set(id, url);
  return url;
}

function trackSrc(track) {
  if (track.fileId) return fileUrlFor(track.fileId);
  return `${API}/tracks/${encodeURIComponent(track.id)}/stream?app_name=${encodeURIComponent(APP)}`;
}

function importedTracks() {
  return imported.map((f) => ({
    id: `local:${f.id}`,
    fileId: f.id,
    title: f.name,
    artist: 'Your file',
    duration: f.duration || 0,
    artwork: '',
  }));
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function trackKey(track) {
  return track && track.fileId ? `local:${track.fileId}` : String((track && track.id) || '');
}

function inLibrary(id) {
  return mem.library.some((p) => p.id === id);
}

function findPlaylist(id) {
  return (
    mem.library.find((p) => p.id === id) ||
    (panel.playlist && panel.playlist.id === id ? panel.playlist : null) ||
    search.results.find((p) => p.id === id) ||
    null
  );
}

async function fetchJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------- imported MP3s */

function isMp3(file) {
  return !!(file && (/audio\/mpeg/i.test(file.type || '') || /\.mp3$/i.test(file.name || '')));
}

function cleanName(filename) {
  const name = String(filename || '').replace(/\.mp3$/i, '').trim();
  return name || 'Untitled';
}

function probeDuration(url) {
  return new Promise((resolve) => {
    const probe = new Audio();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      probe.removeAttribute('src');
      resolve(value);
    };
    probe.preload = 'metadata';
    probe.addEventListener('loadedmetadata', () => finish(isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 0), { once: true });
    probe.addEventListener('error', () => finish(0), { once: true });
    setTimeout(() => finish(0), 6000);
    probe.src = url;
  });
}

function loadImported() {
  if (!importedPromise) {
    importedPromise = (async () => {
      try {
        const records = await idbAll();
        const fresh = records
          .filter((rec) => rec && rec.id && rec.blob)
          .map((rec) => ({
            id: String(rec.id),
            name: String(rec.name || 'Untitled'),
            size: Number(rec.size) || rec.blob.size || 0,
            duration: Number(rec.duration) || 0,
            addedAt: Number(rec.addedAt) || 0,
            blob: rec.blob,
          }));
        fresh.sort((a, b) => a.addedAt - b.addedAt);
        for (const rec of fresh) {
          if (imported.some((f) => f.id === rec.id)) continue;
          imported.push({ id: rec.id, name: rec.name, size: rec.size, duration: rec.duration, addedAt: rec.addedAt });
          fileBlobs.set(rec.id, rec.blob);
        }
      } catch {
        /* IndexedDB unavailable — imported files work for this session only */
      }
      paintImported();
      paintTracks();
      paintRecent();
    })();
  }
  return importedPromise;
}

async function importFiles(fileList) {
  await loadImported();
  const all = Array.from(fileList || []);
  const files = all.filter(isMp3);
  const rejected = all.length - files.length;
  if (!files.length) {
    toast('Choose MP3 files to import.', { type: 'warn' });
    return;
  }
  if (importBusy) return;
  importBusy = true;
  paintImported();
  let added = 0;
  let tooBig = 0;
  for (const file of files) {
    if (file.size > MAX_IMPORT_MB * 1024 * 1024) {
      tooBig += 1;
      continue;
    }
    try {
      const id = `file_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const blob = file.slice(0, file.size, 'audio/mpeg');
      const probeUrl = URL.createObjectURL(blob);
      const duration = await probeDuration(probeUrl);
      URL.revokeObjectURL(probeUrl);
      const rec = {
        id,
        name: cleanName(file.name),
        size: file.size,
        duration,
        addedAt: Date.now() + added,
        blob,
      };
      fileBlobs.set(id, blob);
      try {
        await idbPut(rec);
      } catch {
        /* keep in memory when storage is blocked */
      }
      imported.push({ id, name: rec.name, size: rec.size, duration: rec.duration, addedAt: rec.addedAt });
      added += 1;
    } catch {
      /* skip a file that could not be read */
    }
  }
  importBusy = false;
  if (added) toast(`Imported ${added} MP3 file${added === 1 ? '' : 's'}`, { type: 'success' });
  if (rejected) toast(`${rejected} file${rejected === 1 ? '' : 's'} skipped — only MP3 files can be imported.`, { type: 'info' });
  if (tooBig) toast(`${tooBig} file${tooBig === 1 ? '' : 's'} skipped — each file must be under ${MAX_IMPORT_MB} MB.`, { type: 'warn' });
  paintImported();
}

export function openMp3Picker() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.mp3,audio/mpeg';
  input.multiple = true;
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    if (files.length) importFiles(files);
  });
  input.click();
}

function playImported(id) {
  const tracks = importedTracks();
  const idx = tracks.findIndex((t) => t.fileId === id);
  if (idx < 0) return;
  playFrom({ id: 'imported', title: 'Your MP3s' }, tracks, idx);
}

async function renameImported(id) {
  const item = imported.find((f) => f.id === id);
  if (!item) return;
  const name = await promptDialog({
    title: 'Rename track',
    label: 'Track name',
    value: item.name,
    placeholder: 'Track name',
    confirmText: 'Rename',
  });
  if (!name) return;
  item.name = name;
  queue.tracks.forEach((t) => {
    if (t.fileId === id) t.title = name;
  });
  mem.recent.forEach((t) => {
    if (t.fileId === id) t.title = name;
  });
  saveMem();
  try {
    await idbPut({ id, name, size: item.size, duration: item.duration, addedAt: item.addedAt, blob: fileBlobs.get(id) });
  } catch {
    /* renamed in memory only */
  }
  paintImported();
  paintPlayer();
  toast('Track renamed', { type: 'success' });
}

async function removeImported(id) {
  const idx = imported.findIndex((f) => f.id === id);
  if (idx < 0) return;
  imported.splice(idx, 1);
  const url = fileUrls.get(id);
  if (url) {
    URL.revokeObjectURL(url);
    fileUrls.delete(id);
  }
  fileBlobs.delete(id);
  try {
    await idbDelete(id);
  } catch {
    /* ignore */
  }
  mem.recent = mem.recent.filter((t) => t.fileId !== id);
  saveMem();
  const qIdx = queue.tracks.findIndex((t) => t.fileId === id);
  if (qIdx >= 0) {
    if (qIdx === queue.index) {
      queue.playlistId = '';
      queue.name = '';
      queue.tracks = [];
      queue.index = -1;
      stopPlayback();
    } else {
      queue.tracks.splice(qIdx, 1);
      if (qIdx < queue.index) queue.index -= 1;
    }
  }
  paintImported();
  paintPlayer();
  paintProgress();
  toast('File removed', { type: 'success' });
}

/* ------------------------------------------------------------ playback */

function stopPlayback() {
  if (audio) {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  document.body.classList.remove('is-music-playing');
  paintMini(null, false);
}

function ensureAudio() {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = mem.volume;
  audio.addEventListener('timeupdate', paintProgress);
  audio.addEventListener('durationchange', paintProgress);
  audio.addEventListener('loadedmetadata', paintProgress);
  audio.addEventListener('play', () => {
    paintPlayer();
  });
  audio.addEventListener('pause', () => {
    paintPlayer();
  });
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('error', onAudioError);
  return audio;
}

function onAudioError() {
  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;
  if (!track || lastErrorTrack === track.id) return;
  lastErrorTrack = track.id;
  if (track.fileId) toast('Could not play this file. Try importing it again.', { type: 'warn' });
  else toast('Could not play this song. Try another one.', { type: 'warn' });
  paintPlayer();
}

function onEnded() {
  if (mem.repeat === 'one' && audio) {
    audio.currentTime = 0;
    const attempt = audio.play();
    if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
    return;
  }
  nextTrack();
}

function recentTracks() {
  return mem.recent.filter((t) => !t.fileId || fileBlobs.has(t.fileId));
}

function rememberPlayed(track) {
  if (!track || !track.id) return;
  const entry = {
    id: String(track.id),
    title: track.title,
    artist: track.artist,
    duration: track.duration || 0,
    artwork: track.artwork || '',
  };
  if (track.fileId) entry.fileId = track.fileId;
  const key = trackKey(entry);
  mem.recent = [entry, ...mem.recent.filter((t) => trackKey(t) !== key)].slice(0, MAX_RECENT);
  saveMem();
}

function playRecent(index) {
  const tracks = recentTracks();
  if (!tracks[index]) return;
  playFrom({ id: 'recent', title: 'Recently played' }, tracks, index);
}

function playIndex(i) {
  const track = queue.tracks[i];
  if (!track) return;
  const src = trackSrc(track);
  if (!src) {
    toast('This file is not available any more.', { type: 'warn' });
    return;
  }
  queue.index = i;
  rememberPlayed(track);
  const a = ensureAudio();
  a.src = src;
  a.volume = mem.volume;
  const attempt = a.play();
  if (attempt && typeof attempt.catch === 'function') {
    attempt.catch(() => {
      toast('Playback could not start. Press play to try again.', { type: 'info' });
      paintPlayer();
    });
  }
  paintPlayer();
  paintProgress();
}

function playFrom(playlist, tracks, index = 0, shuffleFirst = false) {
  if (!playlist || !tracks || !tracks.length) return;
  queue.playlistId = playlist.id;
  queue.name = playlist.title;
  queue.tracks = tracks;
  let start = Math.min(Math.max(0, index), tracks.length - 1);
  if (shuffleFirst && tracks.length > 1) start = Math.floor(Math.random() * tracks.length);
  playIndex(start);
}

function nextIndex() {
  const n = queue.tracks.length;
  if (!n) return -1;
  if (mem.shuffle && n > 1) {
    let idx = queue.index;
    for (let tries = 0; tries < 12 && idx === queue.index; tries += 1) idx = Math.floor(Math.random() * n);
    return idx === queue.index ? (queue.index + 1) % n : idx;
  }
  const next = queue.index + 1;
  if (next < n) return next;
  return mem.repeat === 'all' ? 0 : -1;
}

function nextTrack() {
  if (!queue.tracks.length) return;
  const idx = nextIndex();
  if (idx < 0) {
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    paintPlayer();
    paintProgress();
    return;
  }
  playIndex(idx);
}

function prevTrack() {
  if (!queue.tracks.length) return;
  if (audio && !audio.paused && audio.currentTime > 3) {
    audio.currentTime = 0;
    paintProgress();
    return;
  }
  let idx = queue.index - 1;
  if (idx < 0) idx = mem.repeat === 'all' ? queue.tracks.length - 1 : 0;
  playIndex(idx);
}

function togglePlay() {
  if (!queue.tracks.length) {
    if (panel.playlist && panel.tracks.length) {
      playFrom(panel.playlist, panel.tracks, 0);
      return;
    }
    if (imported.length) {
      playImported(imported[0].id);
      return;
    }
    return;
  }
  if (queue.index < 0) {
    playIndex(0);
    return;
  }
  const a = ensureAudio();
  if (a.paused) {
    const attempt = a.play();
    if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {});
  } else {
    a.pause();
  }
}

export function toggleMusicPlayback() {
  togglePlay();
}

/* ------------------------------------------------------------- library */

function addToLibrary(playlist) {
  if (!playlist) return;
  if (inLibrary(playlist.id)) {
    openPlaylist(playlist, 'library');
    return;
  }
  if (mem.library.length >= MAX_LIBRARY) {
    toast(`Your library is full (${MAX_LIBRARY} playlists). Remove one first.`, { type: 'warn' });
    return;
  }
  const entry = { ...playlist, addedAt: Date.now() };
  mem.library.unshift(entry);
  saveMem();
  toast(`Added “${entry.title}” to your library`, { type: 'success' });
  paintLibrary();
  paintSearch();
  openPlaylist(entry, 'library');
}

function removeFromLibrary(id) {
  mem.library = mem.library.filter((p) => p.id !== id);
  if (panel.playlist && panel.playlist.id === id) {
    panel.playlist = null;
    panel.tracks = [];
    panel.error = '';
    panel.loading = false;
    panel.source = '';
  }
  if (mem.activeId === id) mem.activeId = '';
  saveMem();
  paintLibrary();
  paintSearch();
  paintPanel();
}

function openPlaylist(playlist, source, { scroll = true } = {}) {
  if (!playlist) return;
  const cached = tracksCache.get(playlist.id);
  panel.playlist = playlist;
  panel.source = source;
  panel.error = '';
  mem.activeId = playlist.id;
  saveMem();
  if (cached) {
    panel.tracks = cached;
    panel.loading = false;
    paintPanel();
  } else {
    panel.tracks = [];
    panel.loading = true;
    paintPanel();
    loadTracks(playlist);
  }
  paintLibrary();
  paintSearch();
  if (scroll && rootRef) {
    requestAnimationFrame(() => {
      rootRef.querySelector('[data-panel]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }
}

async function loadTracks(playlist) {
  if (!playlist) return;
  if (panelLoadingId === playlist.id) return;
  panelLoadingId = playlist.id;
  const seq = ++panelSeq;
  try {
    const res = await fetchJson(
      `${API}/playlists/${encodeURIComponent(playlist.id)}/tracks?app_name=${encodeURIComponent(APP)}&limit=100`,
    );
    const tracks = (Array.isArray(res.data) ? res.data : [])
      .filter(usableTrack)
      .map((t) => normalizeTrack(t, playlist.artwork));
    tracksCache.set(playlist.id, tracks);
    if (seq === panelSeq && panel.playlist && panel.playlist.id === playlist.id) {
      panel.tracks = tracks;
      panel.loading = false;
      panel.error = tracks.length ? '' : 'This playlist has no playable songs right now.';
      paintPanel();
    }
  } catch {
    if (seq === panelSeq && panel.playlist && panel.playlist.id === playlist.id) {
      panel.loading = false;
      panel.error = 'Could not load this playlist. Check your connection and try again.';
      paintPanel();
    }
  } finally {
    if (panelLoadingId === playlist.id) panelLoadingId = '';
  }
}

async function runSearch(raw) {
  const query = String(raw || '').trim();
  if (!query) return;
  mem.query = query;
  saveMem();
  const seq = ++searchSeq;
  search.query = query;
  search.loading = true;
  search.error = '';
  search.results = [];
  search.ran = true;
  paintSearch();
  try {
    const res = await fetchJson(
      `${API}/playlists/search?query=${encodeURIComponent(query)}&limit=12&app_name=${encodeURIComponent(APP)}`,
    );
    if (seq !== searchSeq) return;
    const results = (Array.isArray(res.data) ? res.data : []).filter(usablePlaylist).map(normalizePlaylist);
    search.results = results;
    search.loading = false;
    search.error = results.length ? '' : 'No playlists matched that search. Try “lofi”, “study” or “chillhop”.';
  } catch {
    if (seq !== searchSeq) return;
    search.loading = false;
    search.error = 'Could not reach the music service. Check your connection and try again.';
  }
  paintSearch();
}

/* -------------------------------------------------- sleep timer & media keys */

function sleepRemainingMin() {
  return sleep.endsAt ? Math.max(1, Math.ceil((sleep.endsAt - Date.now()) / 60000)) : 0;
}

function updateSleepLabel() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const btn = root.querySelector('[data-mp-sleep]');
  if (!btn) return;
  const active = sleep.endsAt > 0;
  const left = active ? sleepRemainingMin() : 0;
  const label = active ? `Sleep timer: ${left} min left` : 'Sleep timer: off';
  btn.classList.toggle('is-on', active);
  btn.title = label;
  btn.setAttribute('aria-label', label);
  const badge = btn.querySelector('.mp-sleep-left');
  if (active) {
    if (badge) badge.textContent = `${left}m`;
    else btn.insertAdjacentHTML('beforeend', `<b class="mp-sleep-left">${left}m</b>`);
  } else if (badge) {
    badge.remove();
  }
}

function tickSleep() {
  if (!sleep.endsAt) return;
  if (Date.now() >= sleep.endsAt) {
    if (sleep.interval) clearInterval(sleep.interval);
    sleep.interval = null;
    sleep.endsAt = 0;
    const wasPlaying = !!(audio && !audio.paused && !audio.ended);
    if (wasPlaying) audio.pause();
    toast(wasPlaying ? 'Sleep timer ended — music paused' : 'Sleep timer ended', { type: 'info' });
    paintPlayer();
    paintProgress();
    return;
  }
  updateSleepLabel();
}

function setSleep(minutes) {
  if (sleep.interval) clearInterval(sleep.interval);
  sleep.interval = null;
  sleep.endsAt = minutes > 0 ? Date.now() + minutes * 60000 : 0;
  if (sleep.endsAt) sleep.interval = setInterval(tickSleep, 1000);
  updateSleepLabel();
}

function cycleSleep() {
  const left = sleep.endsAt ? (sleep.endsAt - Date.now()) / 60000 : 0;
  const next = !sleep.endsAt ? SLEEP_STEPS[0] : (SLEEP_STEPS.find((m) => m > left + 0.05) ?? 0);
  setSleep(next);
  toast(next ? `Sleep timer set for ${next} minutes` : 'Sleep timer off', { type: 'info' });
}

function syncMediaSession(track, playing) {
  if (!('mediaSession' in navigator)) return;
  try {
    const ms = navigator.mediaSession;
    if (!mediaHandlersSet) {
      mediaHandlersSet = true;
      const set = (name, fn) => {
        try {
          ms.setActionHandler(name, fn);
        } catch {
          /* this browser does not support the action */
        }
      };
      set('play', () => {
        if (audio && audio.paused) togglePlay();
      });
      set('pause', () => {
        if (audio && !audio.paused) audio.pause();
      });
      set('previoustrack', () => prevTrack());
      set('nexttrack', () => nextTrack());
      set('seekto', (d) => {
        if (audio && d && typeof d.seekTime === 'number') audio.currentTime = d.seekTime;
      });
      set('seekforward', () => {
        if (audio && isFinite(audio.duration)) audio.currentTime = Math.min(audio.duration, audio.currentTime + 10);
      });
      set('seekbackward', () => {
        if (audio) audio.currentTime = Math.max(0, audio.currentTime - 10);
      });
    }
    const key = track ? `${trackKey(track)}|${track.title}|${queue.name}` : '';
    if (key !== mediaKey) {
      mediaKey = key;
      if (track && typeof MediaMetadata === 'function') {
        ms.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: queue.name || 'Tempo',
          artwork: track.artwork ? [{ src: track.artwork, sizes: '480x480' }] : [],
        });
      } else if (!track) {
        ms.metadata = null;
      }
    }
    ms.playbackState = track ? (playing ? 'playing' : 'paused') : 'none';
  } catch {
    /* media keys are a nice-to-have */
  }
}

/* ----------------------------------------------------------- rendering */

function bindImgFallback(container) {
  container.querySelectorAll('img.mc-img, img.mt-img').forEach((img) => {
    img.addEventListener('error', () => img.remove());
  });
}

function playlistCard(p, source) {
  const added = inLibrary(p.id);
  const playing = queue.playlistId === p.id && queue.index >= 0;
  const art = p.artwork
    ? `<img class="mc-img" src="${esc(p.artwork)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  const action = source === 'library'
    ? `<button type="button" class="btn btn-sm btn-ghost btn-danger-text" data-remove="${esc(p.id)}" title="Remove from library">${icon('trash')} Remove</button>`
    : added
      ? `<span class="mc-added">${icon('check')} In library</span>`
      : `<button type="button" class="btn btn-sm btn-primary" data-add="${esc(p.id)}">${icon('plus')} Add</button>`;
  return `
    <article class="music-card ${playing ? 'is-playing' : ''}">
      <button type="button" class="mc-open" data-open="${esc(p.id)}" data-source="${source}" title="Open ${esc(p.title)}">
        <span class="mc-art">${icon('music')}${art}</span>
        <span class="mc-info">
          <span class="mc-title">${esc(p.title)}</span>
          <span class="mc-artist">${esc(p.artist)}</span>
          <span class="mc-count">${p.trackCount ? `${p.trackCount} songs` : 'Playlist'}${playing ? ' · playing' : ''}</span>
        </span>
      </button>
      <div class="mc-actions">${action}</div>
    </article>`;
}

function paintChips() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const input = root.querySelector('[data-search-input]');
  const q = String(input ? input.value : '').trim().toLowerCase();
  const ran = search.query.trim().toLowerCase();
  root.querySelectorAll('[data-chip]').forEach((chip) => {
    const active = search.ran && chip.dataset.chip === q && chip.dataset.chip === ran;
    chip.classList.toggle('is-active', active);
    chip.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function paintSearch() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const section = root.querySelector('[data-search-section]');
  const resultsEl = root.querySelector('[data-search-results]');
  if (!section || !resultsEl) return;
  section.hidden = !search.ran;
  paintChips();
  if (!search.ran) return;
  const title = root.querySelector('[data-search-title]');
  if (title) title.textContent = `Results for “${search.query}”`;
  if (search.loading) {
    resultsEl.innerHTML = `<div class="music-note">${icon('music')} <span>Searching playlists…</span></div>`;
    return;
  }
  if (search.error) {
    resultsEl.innerHTML = `<div class="music-note is-error">${icon('alert')} <span>${esc(search.error)}</span><button type="button" class="btn btn-sm" data-search-retry>Try again</button></div>`;
    return;
  }
  resultsEl.innerHTML = search.results.map((p) => playlistCard(p, 'search')).join('');
  bindImgFallback(resultsEl);
}

function paintLibrary() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const libEl = root.querySelector('[data-library]');
  const countEl = root.querySelector('[data-library-count]');
  if (countEl) countEl.textContent = mem.library.length ? `${mem.library.length} saved` : '';
  if (!libEl) return;
  if (!mem.library.length) {
    libEl.innerHTML = `<div class="music-empty card">${icon('music')}<p>No playlists saved yet. Search for lofi or study playlists above and press <strong>Add</strong>.</p></div>`;
    return;
  }
  libEl.innerHTML = mem.library.map((p) => playlistCard(p, 'library')).join('');
  bindImgFallback(libEl);
}

function paintImported() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const zone = root.querySelector('[data-import-zone]');
  const countEl = root.querySelector('[data-imported-count]');
  const btn = root.querySelector('[data-import-btn]');
  if (countEl) countEl.textContent = imported.length ? `${imported.length} file${imported.length === 1 ? '' : 's'}` : '';
  if (btn) {
    btn.disabled = importBusy;
    const label = btn.querySelector('[data-import-label]');
    if (label) label.textContent = importBusy ? 'Importing…' : 'Import MP3';
  }
  if (!zone) return;
  if (!imported.length) {
    zone.innerHTML = `<div class="music-note">${icon('upload')}<span>No MP3s yet. Press <strong>Import MP3</strong> above, or drop MP3 files here.</span></div>`;
    return;
  }
  const curTrack = queue.index >= 0 ? queue.tracks[queue.index] : null;
  const playing = !!(audio && !audio.paused && !audio.ended);
  zone.innerHTML = `
    <div class="music-file-list">
      ${imported
        .map((f) => {
          const current = !!(curTrack && curTrack.fileId === f.id && queue.playlistId === 'imported');
          return `
        <div class="music-file ${current ? 'is-current' : ''} ${current && playing ? 'is-playing' : ''}">
          <button type="button" class="mf-main" data-file-play="${esc(f.id)}" title="Play ${esc(f.name)}">
            <span class="mf-icon">${current ? '<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : icon('music')}</span>
            <span class="mf-info">
              <span class="mf-title">${esc(f.name)}</span>
              <span class="mf-sub">MP3${f.duration ? ` · ${fmtTime(f.duration)}` : ''}</span>
            </span>
          </button>
          <button type="button" class="icon-btn icon-btn-sm" data-file-rename="${esc(f.id)}" title="Rename" aria-label="Rename ${esc(f.name)}">${icon('edit')}</button>
          <button type="button" class="icon-btn icon-btn-sm" data-file-remove="${esc(f.id)}" title="Remove" aria-label="Remove ${esc(f.name)}">${icon('trash')}</button>
        </div>`;
        })
        .join('')}
      <div class="music-drop-hint">Drop more MP3 files here to import them</div>
    </div>`;
}

function paintRecent() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const section = root.querySelector('[data-recent-section]');
  const list = root.querySelector('[data-recent]');
  const countEl = root.querySelector('[data-recent-count]');
  if (!section || !list) return;
  const tracks = recentTracks();
  if (countEl) countEl.textContent = tracks.length ? `${tracks.length} song${tracks.length === 1 ? '' : 's'}` : '';
  section.hidden = !tracks.length;
  if (!tracks.length) {
    list.innerHTML = '';
    return;
  }
  const curTrack = queue.index >= 0 ? queue.tracks[queue.index] : null;
  const curKey = curTrack ? trackKey(curTrack) : '';
  const playing = !!(audio && !audio.paused && !audio.ended);
  list.innerHTML = tracks
    .map((t, i) => {
      const current = curKey === trackKey(t);
      return `
        <button type="button" class="music-track ${current ? 'is-current' : ''} ${current && playing ? 'is-playing' : ''}" data-recent-play="${i}" role="listitem" title="Play ${esc(t.title)}">
          <span class="mt-num">${current ? '<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : i + 1}</span>
          <span class="mt-art">${t.artwork ? `<img class="mt-img" src="${esc(t.artwork)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('music')}</span>
          <span class="mt-info">
            <span class="mt-title">${esc(t.title)}</span>
            <span class="mt-artist">${esc(t.artist)}</span>
          </span>
          <span class="mt-dur">${t.duration ? fmtTime(t.duration) : ''}</span>
        </button>`;
    })
    .join('');
  bindImgFallback(list);
}

function paintPanel() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const host = root.querySelector('[data-panel]');
  if (!host) return;
  const p = panel.playlist;
  if (!p) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  host.hidden = false;
  const total = panel.tracks.reduce((sum, t) => sum + (t.duration || 0), 0);
  const added = inLibrary(p.id);
  const art = p.artwork
    ? `<img class="mp-cover-img" src="${esc(p.artwork)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : '';
  let body = '';
  if (panel.loading) {
    body = `<div class="music-note">${icon('music')} <span>Loading songs…</span></div>`;
  } else if (panel.error) {
    body = `<div class="music-note is-error">${icon('alert')} <span>${esc(panel.error)}</span><button type="button" class="btn btn-sm" data-panel-retry>Retry</button></div>`;
  } else if (!panel.tracks.length) {
    body = `<div class="music-note">${icon('music')} <span>No playable songs in this playlist.</span></div>`;
  } else {
    body = `
      <div class="music-tracks" role="list">
        ${panel.tracks
          .map((t, i) => {
            const current = queue.playlistId === p.id && queue.index === i;
            return `
            <button type="button" class="music-track ${current ? 'is-current' : ''}" data-play="${i}" role="listitem" title="Play ${esc(t.title)}">
              <span class="mt-num">${current ? '<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>' : i + 1}</span>
              <span class="mt-art">${t.artwork ? `<img class="mt-img" src="${esc(t.artwork)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : icon('music')}</span>
              <span class="mt-info">
                <span class="mt-title">${esc(t.title)}</span>
                <span class="mt-artist">${esc(t.artist)}</span>
              </span>
              <span class="mt-dur">${fmtTime(t.duration)}</span>
            </button>`;
          })
          .join('')}
      </div>`;
  }
  host.innerHTML = `
    <div class="music-panel card">
      <div class="mp-hero">
        <div class="mp-cover">${icon('music')}${art}</div>
        <div class="mp-hero-text">
          <span class="mp-eyebrow">${panel.source === 'library' ? 'In your library' : 'From search'}</span>
          <h2 class="mp-name">${esc(p.title)}</h2>
          <p class="mp-by">${esc(p.artist)} · ${panel.tracks.length || p.trackCount || 0} songs${total ? ` · ${Math.round(total / 60)} min` : ''}</p>
          <div class="mp-hero-actions">
            <button type="button" class="btn btn-primary btn-sm" data-play-all ${panel.tracks.length ? '' : 'disabled'}>${icon('play')} Play all</button>
            <button type="button" class="btn btn-sm" data-shuffle-play ${panel.tracks.length ? '' : 'disabled'}>${icon('shuffle')} Shuffle</button>
            ${added
              ? `<button type="button" class="btn btn-sm btn-ghost" data-remove="${esc(p.id)}">${icon('trash')} Remove</button>`
              : `<button type="button" class="btn btn-sm" data-add="${esc(p.id)}">${icon('plus')} Add to library</button>`}
            <button type="button" class="icon-btn" data-panel-close aria-label="Close playlist" title="Close playlist">${icon('x')}</button>
          </div>
        </div>
      </div>
      ${body}
    </div>`;
  bindImgFallback(host);
  paintTracks();
}

function paintPlayer() {
  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;
  const playing = !!(track && audio && !audio.paused && !audio.ended);
  document.body.classList.toggle('is-music-playing', playing);
  syncMediaSession(track, playing);
  paintMini(track, playing);
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const bar = root.querySelector('[data-player]');
  if (!bar) return;
  const titleEl = bar.querySelector('[data-mp-title]');
  const artistEl = bar.querySelector('[data-mp-artist]');
  const artEl = bar.querySelector('[data-mp-art]');
  if (titleEl) titleEl.textContent = track ? track.title : 'Nothing playing';
  if (artistEl) artistEl.textContent = track ? `${track.artist}${queue.name ? ` · ${queue.name}` : ''}` : 'Pick a playlist or import an MP3';
  if (artEl) {
    artEl.style.backgroundImage = track && track.artwork ? `url("${track.artwork.replace(/"/g, '%22')}")` : '';
    artEl.classList.toggle('has-art', !!(track && track.artwork));
  }
  bar.classList.toggle('is-live', !!track);
  updateSleepLabel();
  paintRecent();
  const playBtn = bar.querySelector('[data-mp-play]');
  if (playBtn) {
    playBtn.innerHTML = playing ? icon('pause') : icon('play');
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    playBtn.title = playing ? 'Pause' : 'Play';
    playBtn.disabled = !track && !(panel.playlist && panel.tracks.length) && !imported.length;
  }
  const has = queue.tracks.length > 0;
  const prevBtn = bar.querySelector('[data-mp-prev]');
  const nextBtn = bar.querySelector('[data-mp-next]');
  if (prevBtn) prevBtn.disabled = !has;
  if (nextBtn) nextBtn.disabled = !has;
  const shuf = bar.querySelector('[data-mp-shuffle]');
  if (shuf) {
    shuf.classList.toggle('is-on', mem.shuffle);
    shuf.title = mem.shuffle ? 'Shuffle: on' : 'Shuffle: off';
  }
  const rep = bar.querySelector('[data-mp-repeat]');
  if (rep) {
    rep.classList.toggle('is-on', mem.repeat !== 'off');
    rep.dataset.mode = mem.repeat;
    rep.title = mem.repeat === 'one' ? 'Repeat: this song' : mem.repeat === 'all' ? 'Repeat: playlist' : 'Repeat: off';
    rep.innerHTML = `${icon('repeat')}${mem.repeat === 'one' ? '<b class="mp-rep-one">1</b>' : ''}`;
  }
  const vol = bar.querySelector('[data-mp-volume]');
  if (vol) {
    if (document.activeElement !== vol) vol.value = String(Math.round(mem.volume * 100));
    vol.style.setProperty('--vol', `${vol.value}%`);
  }
  paintTracks();
}

function paintTracks() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const playing = !!(audio && !audio.paused && !audio.ended);
  root.querySelectorAll('[data-play]').forEach((row) => {
    const i = Number(row.dataset.play);
    const current = !!(panel.playlist && queue.playlistId === panel.playlist.id && queue.index === i);
    row.classList.toggle('is-current', current);
    row.classList.toggle('is-playing', current && playing);
    const num = row.querySelector('.mt-num');
    if (num) {
      if (current) {
        if (!num.querySelector('.mt-eq')) num.innerHTML = '<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>';
      } else if (num.querySelector('.mt-eq')) {
        num.textContent = String(i + 1);
      }
    }
  });
  const curTrack = queue.index >= 0 ? queue.tracks[queue.index] : null;
  root.querySelectorAll('[data-file-play]').forEach((row) => {
    const current = !!(curTrack && curTrack.fileId === row.dataset.filePlay && queue.playlistId === 'imported');
    const wrap = row.closest('.music-file');
    if (wrap) {
      wrap.classList.toggle('is-current', current);
      wrap.classList.toggle('is-playing', current && playing);
    }
    const ic = row.querySelector('.mf-icon');
    if (ic) {
      if (current) {
        if (!ic.querySelector('.mt-eq')) ic.innerHTML = '<span class="mt-eq" aria-hidden="true"><i></i><i></i><i></i></span>';
      } else if (ic.querySelector('.mt-eq')) {
        ic.innerHTML = icon('music');
      }
    }
  });
  root.querySelectorAll('.music-card').forEach((card) => {
    const open = card.querySelector('[data-open]');
    if (open) card.classList.toggle('is-playing', queue.playlistId === open.dataset.open && queue.index >= 0);
  });
}

function paintProgress() {
  const a = audio;
  const dur = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  const cur = a ? Math.min(a.currentTime || 0, dur || 0) : 0;
  paintMiniProgress(cur, dur);
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const bar = root.querySelector('[data-player]');
  if (!bar) return;
  const seek = bar.querySelector('[data-mp-seek]');
  const curEl = bar.querySelector('[data-mp-cur]');
  const durEl = bar.querySelector('[data-mp-dur]');
  if (curEl) curEl.textContent = fmtTime(a ? a.currentTime || 0 : 0);
  if (durEl) durEl.textContent = dur ? fmtTime(dur) : '0:00';
  if (seek) {
    seek.disabled = !dur || !queue.tracks.length;
    if (!seekDragging) seek.value = dur ? String(Math.round((cur / dur) * 1000)) : '0';
    const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
    seek.style.setProperty('--seek', `${pct}%`);
  }
}

/* ----------------------------------------------------------- mini player */

function onMiniClick(e) {
  if (e.target.closest('[data-mini-play]')) togglePlay();
  else if (e.target.closest('[data-mini-prev]')) prevTrack();
  else if (e.target.closest('[data-mini-next]')) nextTrack();
  else if (e.target.closest('[data-mini-open]')) store.setUi({ view: 'music' });
}

function ensureMiniPlayer() {
  if (miniEl && miniEl.isConnected) return miniEl;
  miniEl = document.createElement('div');
  miniEl.className = 'mini-music';
  miniEl.setAttribute('data-mini-player', '');
  miniEl.hidden = true;
  miniEl.innerHTML = `
    <div class="mini-progress" aria-hidden="true"><span data-mini-fill></span></div>
    <button type="button" class="mini-now" data-mini-open title="Open Music" aria-label="Open Music tab">
      <span class="mini-art" data-mini-art>${icon('music')}</span>
      <span class="mini-meta">
        <span class="mini-title" data-mini-title>Nothing playing</span>
        <span class="mini-artist" data-mini-artist></span>
      </span>
    </button>
    <div class="mini-controls">
      <button type="button" class="icon-btn mini-btn" data-mini-prev title="Previous song" aria-label="Previous song">${icon('skipBack')}</button>
      <button type="button" class="mini-play" data-mini-play title="Play" aria-label="Play">${icon('play')}</button>
      <button type="button" class="icon-btn mini-btn" data-mini-next title="Next song" aria-label="Next song">${icon('skipForward')}</button>
    </div>`;
  miniEl.addEventListener('click', onMiniClick);
  document.body.appendChild(miniEl);
  return miniEl;
}

function paintMiniProgress(cur, dur) {
  if (!miniEl) return;
  const fill = miniEl.querySelector('[data-mini-fill]');
  if (fill) fill.style.width = dur ? `${Math.min(100, (cur / dur) * 100)}%` : '0%';
}

function paintMini(track, playing) {
  if (typeof document === 'undefined' || !document.body) return;
  const root = rootRef;
  const musicOpen = !!(root && root.isConnected && root.querySelector('[data-player]'));
  if (!track || musicOpen) {
    if (miniEl) miniEl.hidden = true;
    document.body.classList.remove('has-mini-music');
    return;
  }
  const el = ensureMiniPlayer();
  el.hidden = false;
  document.body.classList.add('has-mini-music');
  const titleEl = el.querySelector('[data-mini-title]');
  const artistEl = el.querySelector('[data-mini-artist]');
  const artEl = el.querySelector('[data-mini-art]');
  if (titleEl) titleEl.textContent = track.title;
  if (artistEl) artistEl.textContent = `${track.artist}${queue.name ? ` · ${queue.name}` : ''}`;
  if (artEl) {
    artEl.style.backgroundImage = track.artwork ? `url("${track.artwork.replace(/"/g, '%22')}")` : '';
    artEl.classList.toggle('has-art', !!track.artwork);
  }
  const playBtn = el.querySelector('[data-mini-play]');
  if (playBtn) {
    playBtn.innerHTML = playing ? icon('pause') : icon('play');
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    playBtn.title = playing ? 'Pause' : 'Play';
  }
  const prevBtn = el.querySelector('[data-mini-prev]');
  const nextBtn = el.querySelector('[data-mini-next]');
  if (prevBtn) prevBtn.disabled = !queue.tracks.length;
  if (nextBtn) nextBtn.disabled = queue.tracks.length < 2;
  const a = audio;
  const dur = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  paintMiniProgress(a ? Math.min(a.currentTime || 0, dur || 0) : 0, dur);
}

export function syncMusicMini() {
  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;
  const playing = !!(track && audio && !audio.paused && !audio.ended);
  paintMini(track, playing);
}

/* ----------------------------------------------------------------- view */

export function renderMusic(root, state) {
  rootRef = root;
  if (!panel.playlist && mem.activeId) {
    const entry = mem.library.find((p) => p.id === mem.activeId);
    if (entry) {
      const cached = tracksCache.get(entry.id);
      panel.playlist = entry;
      panel.source = 'library';
      panel.tracks = cached || [];
      panel.error = '';
      panel.loading = !cached;
      if (!cached) loadTracks(entry);
    }
  }
  root.innerHTML = `
    <section class="page page-music">
      ${pageHead({
        eyebrow: 'Focus soundtrack',
        title: 'Music',
        subtitle: 'Search lofi and study playlists, import your own MP3s and play songs while you work.',
        actions: '',
      })}
      <div class="music-search card">
        <form class="music-search-form" data-search-form role="search">
          ${icon('search')}
          <input class="input music-search-input" type="search" data-search-input placeholder="Search lofi, study beats, chillhop…" value="${esc(mem.query)}" autocomplete="off" aria-label="Search playlists">
          <button type="submit" class="btn btn-primary btn-sm">Search</button>
        </form>
        <div class="music-chips" aria-label="Suggested searches">
          <span class="music-chips-label">Try</span>
          ${[
            ['lofi', 'Lofi'],
            ['study', 'Study'],
            ['chillhop', 'Chillhop'],
            ['jazz', 'Jazz'],
            ['piano', 'Piano'],
            ['ambient', 'Ambient'],
            ['nature', 'Nature'],
          ]
            .map(([q, label]) => `<button type="button" class="music-chip" data-chip="${q}" aria-pressed="false">${label}</button>`)
            .join('')}
        </div>
        <div class="music-search-foot">
          <button type="button" class="btn btn-sm" data-import-btn>${icon('upload')} <span data-import-label>Import MP3</span></button>
          <span class="music-import-hint">Your MP3s stay on this device. You can also drop MP3 files on the list below.</span>
          <input type="file" accept=".mp3,audio/mpeg" multiple hidden data-import-input>
        </div>
      </div>

      <section class="music-section" data-search-section hidden>
        <div class="music-section-head">
          <h2 data-search-title>Search results</h2>
          <button type="button" class="btn btn-sm btn-ghost" data-search-close>${icon('x')} Close</button>
        </div>
        <div class="music-cards" data-search-results></div>
      </section>

      <section class="music-section">
        <div class="music-section-head">
          <h2>Your library <span class="music-count" data-library-count></span></h2>
        </div>
        <div class="music-cards" data-library></div>
      </section>

      <section class="music-section" data-recent-section hidden>
        <div class="music-section-head">
          <h2>Recently played <span class="music-count" data-recent-count></span></h2>
          <button type="button" class="btn btn-sm btn-ghost" data-recent-clear>${icon('x')} Clear</button>
        </div>
        <div class="music-tracks music-recent-tracks" data-recent role="list"></div>
      </section>

      <section class="music-section">
        <div class="music-section-head">
          <h2>Your MP3s <span class="music-count" data-imported-count></span></h2>
        </div>
        <div class="music-import" data-import-zone></div>
      </section>

      <section class="music-section" data-panel hidden></section>

      <div class="music-player" data-player>
        <div class="mp-now">
          <div class="mp-art" data-mp-art>${icon('music')}</div>
          <div class="mp-meta">
            <div class="mp-title" data-mp-title>Nothing playing</div>
            <div class="mp-artist" data-mp-artist>Pick a playlist or import an MP3</div>
          </div>
        </div>
        <div class="mp-center">
          <div class="mp-controls">
            <button type="button" class="icon-btn mp-toggle" data-mp-shuffle title="Shuffle: off" aria-label="Shuffle">${icon('shuffle')}</button>
            <button type="button" class="icon-btn" data-mp-prev title="Previous song" aria-label="Previous song">${icon('skipBack')}</button>
            <button type="button" class="mp-play" data-mp-play title="Play" aria-label="Play">${icon('play')}</button>
            <button type="button" class="icon-btn" data-mp-next title="Next song" aria-label="Next song">${icon('skipForward')}</button>
            <button type="button" class="icon-btn mp-toggle" data-mp-repeat title="Repeat: off" aria-label="Repeat">${icon('repeat')}</button>
            <button type="button" class="icon-btn mp-toggle mp-sleep" data-mp-sleep title="Sleep timer: off" aria-label="Sleep timer: off">${icon('moon')}</button>
          </div>
          <div class="mp-progress">
            <span class="mp-time" data-mp-cur>0:00</span>
            <input type="range" class="mp-seek" data-mp-seek min="0" max="1000" step="1" value="0" aria-label="Seek">
            <span class="mp-time" data-mp-dur>0:00</span>
          </div>
        </div>
        <div class="mp-side">
          <span class="mp-vol-ico" aria-hidden="true">${icon('volume')}</span>
          <input type="range" class="mp-volume" data-mp-volume min="0" max="100" step="1" value="${Math.round(mem.volume * 100)}" aria-label="Volume">
        </div>
      </div>
    </section>`;
  mount(root);
  paintSearch();
  paintLibrary();
  paintImported();
  loadImported();
  paintPanel();
  paintPlayer();
  paintProgress();
}

function mount(root) {
  const form = root.querySelector('[data-search-form]');
  const input = root.querySelector('[data-search-input]');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    runSearch(input ? input.value : '');
  });

  input?.addEventListener('input', () => {
    mem.query = input.value;
    saveMem();
    if (!input.value.trim()) {
      // Clearing the box also clears the old search and its results.
      searchSeq += 1;
      search.ran = false;
      search.query = '';
      search.results = [];
      search.error = '';
      search.loading = false;
      paintSearch();
    } else {
      paintChips();
    }
  });

  root.querySelectorAll('[data-chip]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const q = chip.dataset.chip || '';
      if (input) input.value = q;
      runSearch(q);
    });
  });

  root.querySelector('[data-search-close]')?.addEventListener('click', () => {
    search.ran = false;
    search.results = [];
    search.error = '';
    search.loading = false;
    paintSearch();
  });

  root.querySelector('[data-search-results]')?.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    if (add) {
      const p = findPlaylist(add.dataset.add);
      if (p) addToLibrary(p);
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      const p = findPlaylist(open.dataset.open);
      if (p) openPlaylist(p, open.dataset.source || 'search');
      return;
    }
    if (e.target.closest('[data-search-retry]')) runSearch(search.query);
  });

  root.querySelector('[data-library]')?.addEventListener('click', (e) => {
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      removeFromLibrary(remove.dataset.remove);
      return;
    }
    const add = e.target.closest('[data-add]');
    if (add) {
      const p = findPlaylist(add.dataset.add);
      if (p) addToLibrary(p);
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      const p = findPlaylist(open.dataset.open);
      if (p) openPlaylist(p, 'library');
    }
  });

  root.querySelector('[data-recent]')?.addEventListener('click', (e) => {
    const play = e.target.closest('[data-recent-play]');
    if (play) playRecent(Number(play.dataset.recentPlay));
  });
  root.querySelector('[data-recent-clear]')?.addEventListener('click', () => {
    mem.recent = [];
    saveMem();
    paintRecent();
    toast('Recently played cleared', { type: 'info' });
  });

  // Imported MP3 files
  const importInput = root.querySelector('[data-import-input]');
  root.querySelector('[data-import-btn]')?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', () => {
    const files = Array.from(importInput.files || []);
    importInput.value = '';
    if (files.length) importFiles(files);
  });
  const zone = root.querySelector('[data-import-zone]');
  zone?.addEventListener('click', (e) => {
    const play = e.target.closest('[data-file-play]');
    if (play) {
      playImported(play.dataset.filePlay);
      return;
    }
    const rename = e.target.closest('[data-file-rename]');
    if (rename) {
      renameImported(rename.dataset.fileRename);
      return;
    }
    const remove = e.target.closest('[data-file-remove]');
    if (remove) removeImported(remove.dataset.fileRemove);
  });
  if (zone) {
    let dragDepth = 0;
    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    zone.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    zone.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) zone.classList.remove('is-dragover');
    });
    zone.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth = 0;
      zone.classList.remove('is-dragover');
      const files = Array.from(e.dataTransfer.files || []);
      if (files.length) importFiles(files);
    });
  }

  root.querySelector('[data-panel]')?.addEventListener('click', (e) => {
    const play = e.target.closest('[data-play]');
    if (play) {
      if (panel.playlist) playFrom(panel.playlist, panel.tracks, Number(play.dataset.play));
      return;
    }
    if (e.target.closest('[data-play-all]')) {
      if (panel.playlist) playFrom(panel.playlist, panel.tracks, 0);
      return;
    }
    if (e.target.closest('[data-shuffle-play]')) {
      if (panel.playlist) {
        mem.shuffle = true;
        saveMem();
        playFrom(panel.playlist, panel.tracks, 0, true);
        paintPlayer();
      }
      return;
    }
    const add = e.target.closest('[data-add]');
    if (add) {
      const p = findPlaylist(add.dataset.add);
      if (p) addToLibrary(p);
      return;
    }
    const remove = e.target.closest('[data-remove]');
    if (remove) {
      removeFromLibrary(remove.dataset.remove);
      return;
    }
    if (e.target.closest('[data-panel-close]')) {
      panel.playlist = null;
      panel.tracks = [];
      panel.error = '';
      panel.loading = false;
      panel.source = '';
      mem.activeId = '';
      saveMem();
      paintPanel();
      paintLibrary();
      paintSearch();
      return;
    }
    if (e.target.closest('[data-panel-retry]')) {
      if (panel.playlist) {
        panel.error = '';
        panel.loading = true;
        paintPanel();
        loadTracks(panel.playlist);
      }
    }
  });

  const bar = root.querySelector('[data-player]');
  bar?.addEventListener('click', (e) => {
    if (e.target.closest('[data-mp-play]')) togglePlay();
    else if (e.target.closest('[data-mp-prev]')) prevTrack();
    else if (e.target.closest('[data-mp-next]')) nextTrack();
    else if (e.target.closest('[data-mp-shuffle]')) {
      mem.shuffle = !mem.shuffle;
      saveMem();
      paintPlayer();
    } else if (e.target.closest('[data-mp-repeat]')) {
      mem.repeat = mem.repeat === 'off' ? 'all' : mem.repeat === 'all' ? 'one' : 'off';
      saveMem();
      paintPlayer();
    } else if (e.target.closest('[data-mp-sleep]')) {
      cycleSleep();
    }
  });

  const seek = bar?.querySelector('[data-mp-seek]');
  if (seek) {
    const applySeek = () => {
      const a = audio;
      if (!a || !isFinite(a.duration) || a.duration <= 0) return;
      a.currentTime = (Number(seek.value) / 1000) * a.duration;
      paintProgress();
    };
    seek.addEventListener('pointerdown', () => {
      seekDragging = true;
    });
    seek.addEventListener('input', applySeek);
    const endSeek = () => {
      seekDragging = false;
      paintProgress();
    };
    seek.addEventListener('change', endSeek);
    seek.addEventListener('pointerup', endSeek);
    seek.addEventListener('pointercancel', endSeek);
  }

  const vol = bar?.querySelector('[data-mp-volume]');
  if (vol) {
    vol.addEventListener('input', () => {
      mem.volume = Math.max(0, Math.min(1, Number(vol.value) / 100));
      vol.style.setProperty('--vol', `${vol.value}%`);
      if (audio) audio.volume = mem.volume;
    });
    vol.addEventListener('change', () => {
      saveMem();
      paintPlayer();
    });
  }
}

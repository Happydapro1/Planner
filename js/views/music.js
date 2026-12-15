/* Music tab: search lofi and study playlists, keep a library, and play songs. */

import { icon, pageHead, toast } from '../ui.js';
import { esc } from '../util.js';

const API = 'https://api.audius.co/v1';
const APP = 'TempoPlanner';
const STORE_KEY = 'tempo.music.v1';
const MAX_LIBRARY = 16;

const GENRES = [
  { id: 'lofi', label: 'Lofi', query: 'lofi' },
  { id: 'study', label: 'Study', query: 'study lofi' },
  { id: 'chillhop', label: 'Chillhop', query: 'chillhop' },
  { id: 'beats', label: 'Beats', query: 'lofi beats' },
  { id: 'jazz', label: 'Jazz', query: 'lofi jazz' },
  { id: 'ambient', label: 'Ambient', query: 'ambient' },
  { id: 'piano', label: 'Piano', query: 'relaxing piano' },
];

/* ------------------------------------------------------------- storage */

function defaults() {
  return { library: [], volume: 0.8, shuffle: false, repeat: 'off', query: '', genre: 'lofi', activeId: '' };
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
  return {
    library,
    volume: typeof parsed.volume === 'number' && parsed.volume >= 0 && parsed.volume <= 1 ? parsed.volume : base.volume,
    shuffle: !!parsed.shuffle,
    repeat: ['off', 'all', 'one'].includes(parsed.repeat) ? parsed.repeat : 'off',
    query: typeof parsed.query === 'string' ? parsed.query : '',
    genre: typeof parsed.genre === 'string' ? parsed.genre : base.genre,
    activeId: typeof parsed.activeId === 'string' ? parsed.activeId : '',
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

/* ---------------------------------------------------------- run state */

let audio = null;
let rootRef = null;
let seekDragging = false;
let lastErrorTrack = '';

const queue = { playlistId: '', name: '', tracks: [], index: -1 };
const search = { query: '', loading: false, error: '', results: [], ran: false };
const panel = { playlist: null, source: '', tracks: [], loading: false, error: '' };
const tracksCache = new Map();
let searchSeq = 0;
let panelSeq = 0;
let panelLoadingId = '';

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

function streamUrl(id) {
  return `${API}/tracks/${encodeURIComponent(id)}/stream?app_name=${encodeURIComponent(APP)}`;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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

/* ------------------------------------------------------------ playback */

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
  toast('Could not play this song. Try another one.', { type: 'warn' });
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

function playIndex(i) {
  const track = queue.tracks[i];
  if (!track) return;
  queue.index = i;
  const a = ensureAudio();
  a.src = streamUrl(track.id);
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
    if (panel.playlist && panel.tracks.length) playFrom(panel.playlist, panel.tracks, 0);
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
  const matched = GENRES.find((g) => g.query === query || g.label.toLowerCase() === query.toLowerCase());
  if (matched) mem.genre = matched.id;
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

function paintSearch() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const section = root.querySelector('[data-search-section]');
  const resultsEl = root.querySelector('[data-search-results]');
  if (!section || !resultsEl) return;
  section.hidden = !search.ran;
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
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const bar = root.querySelector('[data-player]');
  if (!bar) return;
  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;
  const playing = !!(track && audio && !audio.paused && !audio.ended);
  const titleEl = bar.querySelector('[data-mp-title]');
  const artistEl = bar.querySelector('[data-mp-artist]');
  const artEl = bar.querySelector('[data-mp-art]');
  if (titleEl) titleEl.textContent = track ? track.title : 'Nothing playing';
  if (artistEl) artistEl.textContent = track ? `${track.artist}${queue.name ? ` · ${queue.name}` : ''}` : 'Pick a playlist to start';
  if (artEl) {
    artEl.style.backgroundImage = track && track.artwork ? `url("${track.artwork.replace(/"/g, '%22')}")` : '';
    artEl.classList.toggle('has-art', !!(track && track.artwork));
  }
  bar.classList.toggle('is-live', !!track);
  const playBtn = bar.querySelector('[data-mp-play]');
  if (playBtn) {
    playBtn.innerHTML = playing ? icon('pause') : icon('play');
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    playBtn.title = playing ? 'Pause' : 'Play';
    playBtn.disabled = !track && !(panel.playlist && panel.tracks.length);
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
  root.querySelectorAll('.music-card').forEach((card) => {
    const open = card.querySelector('[data-open]');
    if (open) card.classList.toggle('is-playing', queue.playlistId === open.dataset.open && queue.index >= 0);
  });
}

function paintProgress() {
  const root = rootRef;
  if (!root || !root.isConnected) return;
  const bar = root.querySelector('[data-player]');
  if (!bar) return;
  const seek = bar.querySelector('[data-mp-seek]');
  const curEl = bar.querySelector('[data-mp-cur]');
  const durEl = bar.querySelector('[data-mp-dur]');
  const a = audio;
  const dur = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  const cur = a ? Math.min(a.currentTime || 0, dur || 0) : 0;
  if (curEl) curEl.textContent = fmtTime(a ? a.currentTime || 0 : 0);
  if (durEl) durEl.textContent = dur ? fmtTime(dur) : '0:00';
  if (seek) {
    seek.disabled = !dur || !queue.tracks.length;
    if (!seekDragging) seek.value = dur ? String(Math.round((cur / dur) * 1000)) : '0';
    const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
    seek.style.setProperty('--seek', `${pct}%`);
  }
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
  const activeGenre = GENRES.some((g) => g.id === mem.genre) ? mem.genre : 'lofi';
  root.innerHTML = `
    <section class="page page-music">
      ${pageHead({
        eyebrow: 'Focus soundtrack',
        title: 'Music',
        subtitle: 'Search lofi and study playlists, keep your favourites and play songs while you work.',
        actions: '',
      })}
      <div class="music-search card">
        <form class="music-search-form" data-search-form role="search">
          ${icon('search')}
          <input class="input music-search-input" type="search" data-search-input placeholder="Search lofi, study beats, chillhop…" value="${esc(mem.query)}" autocomplete="off" aria-label="Search playlists">
          <button type="submit" class="btn btn-primary btn-sm">Search</button>
        </form>
        <div class="music-genres">
          <span class="music-genres-label">Try</span>
          ${GENRES.map((g) => `<button type="button" class="chip ${g.id === activeGenre ? 'is-active' : ''}" data-genre="${g.id}">${esc(g.label)}</button>`).join('')}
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

      <section class="music-section" data-panel hidden></section>

      <div class="music-player" data-player>
        <div class="mp-now">
          <div class="mp-art" data-mp-art>${icon('music')}</div>
          <div class="mp-meta">
            <div class="mp-title" data-mp-title>Nothing playing</div>
            <div class="mp-artist" data-mp-artist>Pick a playlist to start</div>
          </div>
        </div>
        <div class="mp-center">
          <div class="mp-controls">
            <button type="button" class="icon-btn mp-toggle" data-mp-shuffle title="Shuffle: off" aria-label="Shuffle">${icon('shuffle')}</button>
            <button type="button" class="icon-btn" data-mp-prev title="Previous song" aria-label="Previous song">${icon('skipBack')}</button>
            <button type="button" class="mp-play" data-mp-play title="Play" aria-label="Play">${icon('play')}</button>
            <button type="button" class="icon-btn" data-mp-next title="Next song" aria-label="Next song">${icon('skipForward')}</button>
            <button type="button" class="icon-btn mp-toggle" data-mp-repeat title="Repeat: off" aria-label="Repeat">${icon('repeat')}</button>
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
  root.querySelectorAll('[data-genre]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = GENRES.find((x) => x.id === btn.dataset.genre);
      if (!g) return;
      mem.genre = g.id;
      mem.query = g.query;
      saveMem();
      if (input) input.value = g.query;
      root.querySelectorAll('[data-genre]').forEach((b) => b.classList.toggle('is-active', b === btn));
      runSearch(g.query);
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

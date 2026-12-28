import { readFileSync, writeFileSync } from 'node:fs';

function swap(file, a, b) {
  let t = readFileSync(file, 'utf8');
  const count = t.split(a).length - 1;
  if (count !== 1) throw new Error(`Anchor count ${count} in ${file}: ${a.slice(0, 70)}`);
  writeFileSync(file, t.replace(a, () => b));
}

const file = 'js/views/music.js';
swap(file, "import { esc } from '../util.js';", "import { esc } from '../util.js';\nimport * as store from '../store.js?v=3';");
swap(file, "let audio = null;\nlet rootRef = null;", "let audio = null;\nlet rootRef = null;\nlet miniEl = null;");
swap(file, "  document.body.classList.remove('is-music-playing');\n}\n\nfunction ensureAudio() {", "  document.body.classList.remove('is-music-playing');\n  paintMini(null, false);\n}\n\nfunction ensureAudio() {");
swap(file, "function paintPlayer() {\n  const root = rootRef;\n  if (!root || !root.isConnected) return;\n  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;\n  const playing = !!(track && audio && !audio.paused && !audio.ended);\n  document.body.classList.toggle('is-music-playing', playing);\n  const bar = root.querySelector('[data-player]');\n  if (!bar) return;", "function paintPlayer() {\n  const track = queue.index >= 0 ? queue.tracks[queue.index] : null;\n  const playing = !!(track && audio && !audio.paused && !audio.ended);\n  document.body.classList.toggle('is-music-playing', playing);\n  syncMediaSession(track, playing);\n  paintMini(track, playing);\n  const root = rootRef;\n  if (!root || !root.isConnected) return;\n  const bar = root.querySelector('[data-player]');\n  if (!bar) return;");
swap(file, "  bar.classList.toggle('is-live', !!track);\n  syncMediaSession(track, playing);\n  updateSleepLabel();", "  bar.classList.toggle('is-live', !!track);\n  updateSleepLabel();");
swap(file, "function paintProgress() {\n  const root = rootRef;\n  if (!root || !root.isConnected) return;\n  const bar = root.querySelector('[data-player]');\n  if (!bar) return;\n  const seek = bar.querySelector('[data-mp-seek]');\n  const curEl = bar.querySelector('[data-mp-cur]');\n  const durEl = bar.querySelector('[data-mp-dur]');\n  const a = audio;\n  const dur = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;\n  const cur = a ? Math.min(a.currentTime || 0, dur || 0) : 0;\n  if (curEl) curEl.textContent = fmtTime(a ? a.currentTime || 0 : 0);", "function paintProgress() {\n  const a = audio;\n  const dur = a && isFinite(a.duration) && a.duration > 0 ? a.duration : 0;\n  const cur = a ? Math.min(a.currentTime || 0, dur || 0) : 0;\n  paintMiniProgress(cur, dur);\n  const root = rootRef;\n  if (!root || !root.isConnected) return;\n  const bar = root.querySelector('[data-player]');\n  if (!bar) return;\n  const seek = bar.querySelector('[data-mp-seek]');\n  const curEl = bar.querySelector('[data-mp-cur]');\n  const durEl = bar.querySelector('[data-mp-dur]');\n  if (curEl) curEl.textContent = fmtTime(a ? a.currentTime || 0 : 0);");
const block = readFileSync('.github/music-mini.txt', 'utf8').trimEnd();
let t = readFileSync(file, 'utf8');
const marker = '/* ----------------------------------------------------------------- view */';
const i = t.indexOf(marker);
if (i < 0) throw new Error('Missing view marker');
t = t.slice(0, i) + block + '\n\n' + t.slice(i);
writeFileSync(file, t);
console.log('patched ' + file);

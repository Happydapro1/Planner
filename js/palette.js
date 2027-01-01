/* ⌘K command palette: jump anywhere, create things, search everything. */

import * as store from './store.js?v=5';
import { ICON, icon, openModal, toast } from './ui.js';
import { openEventModal } from './event-modal.js?v=14';
import { openTaskModal } from './task-modal.js?v=4';
import { scheduleTask } from './schedule.js?v=4';
import { importIcsFile } from './ics.js?v=5';
import { openMp3Picker } from './views/music.js?v=10';
import {
  dateKey, parseKey, addDays, startOfWeek, timeLabel, esc, clamp, snapMinutes,
  formatShortDate, formatLongDate, downloadFile, DAY_SHORT,
} from './util.js';

const PRIO_TEXT = ['Low', 'Medium', 'High'];

function nextDateFor(event) {
  if (event.repeat === 'daily') return new Date();
  if (event.repeat !== 'weekly') return parseKey(event.date) || new Date();
  const today = new Date();
  const delta = ((event.weekday - today.getDay() + 7) % 7);
  return addDays(today, delta);
}

function newEventNow() {
  const s = store.get().settings;
  const now = new Date();
  const start = clamp(
    snapMinutes(now.getHours() * 60 + now.getMinutes(), s.slot),
    s.dayStart,
    s.dayEnd - s.defaultDuration,
  );
  openEventModal({ date: now, start, end: Math.min(s.dayEnd, start + s.defaultDuration) });
}

function commands() {
  return [
    { id: 'new-event', icon: 'plus', label: 'New event', hint: 'Add a timetable block', keys: 'N', run: newEventNow },
    { id: 'new-task', icon: 'tasks', label: 'New task', hint: 'Capture something to do', keys: '⇧N', run: () => openTaskModal({}) },
    { id: 'planner', icon: 'calendar', label: 'Go to planner', hint: 'Week view', run: () => store.setUi({ view: 'week' }) },
    { id: 'booking', icon: 'external', label: 'Open bookings', hint: 'Share your booking link and see bookings', run: () => store.setUi({ view: 'booking', bookSlug: '' }) },
    { id: 'whiteboard', icon: 'board', label: 'Go to whiteboard', hint: 'Draw, write notes and work together', run: () => store.setUi({ view: 'whiteboard' }) },
    { id: 'tasks', icon: 'tasks', label: 'Go to tasks', hint: 'Task inbox', run: () => store.setUi({ view: 'tasks' }) },
    { id: 'notes', icon: 'note', label: 'Go to notes', hint: 'Daily journal', run: () => store.setUi({ view: 'notes' }) },
    { id: 'focus', icon: 'timer', label: 'Go to focus', hint: 'Start a deep work block', run: () => store.setUi({ view: 'focus' }) },
    { id: 'music', icon: 'music', label: 'Go to music', hint: 'Lofi and study playlists', run: () => store.setUi({ view: 'music' }) },
    { id: 'stats', icon: 'chart', label: 'Go to insights', hint: 'Your week in numbers', run: () => store.setUi({ view: 'stats' }) },
    { id: 'settings', icon: 'settings', label: 'Go to settings', hint: 'Preferences and data tools', run: () => store.setUi({ view: 'settings' }) },
    { id: 'today', icon: 'target', label: 'Jump to today', hint: 'Reset the planner to this week', run: () => {
      const s = store.get();
      store.setUi({
        weekStart: dateKey(startOfWeek(new Date(), s.settings.weekStart)),
        dayDate: dateKey(new Date()),
        view: 'week',
      });
    } },
    { id: 'next-week', icon: 'chevronRight', label: 'Next week', hint: 'Move the planner forward', run: () => {
      const s = store.get();
      const start = parseKey(s.ui.weekStart) || startOfWeek(new Date(), s.settings.weekStart);
      store.setUi({ weekStart: dateKey(addDays(start, 7)) });
    } },
    { id: 'prev-week', icon: 'chevronLeft', label: 'Previous week', hint: 'Move the planner back', run: () => {
      const s = store.get();
      const start = parseKey(s.ui.weekStart) || startOfWeek(new Date(), s.settings.weekStart);
      store.setUi({ weekStart: dateKey(addDays(start, -7)) });
    } },
    { id: 'theme', icon: 'moon', label: 'Toggle theme', hint: 'Light ↔ dark', run: () => {
      const s = store.get();
      const resolved = s.settings.theme === 'system'
        ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        : s.settings.theme;
      store.mutate((st) => {
        st.settings.theme = resolved === 'light' ? 'dark' : 'light';
        st.settings.themeChosen = true;
      }, { history: false });
    } },
    { id: 'auto-schedule', icon: 'sparkles', label: 'Auto-schedule next task', hint: 'Drop the next unscheduled task into a free slot', run: () => {
      const task = store.unscheduledTasks(store.get()).find((t) => !t.done);
      if (task) scheduleTask(task.id);
      else toast('Nothing left to schedule', { type: 'info' });
    } },
    { id: 'print', icon: 'printer', label: 'Print week', hint: 'Show the timetable on paper', run: () => {
      store.setUi({ view: 'week' });
      setTimeout(() => window.print(), 250);
    } },
    { id: 'export', icon: 'download', label: 'Export backup', hint: 'Download all data as JSON', run: () => {
      downloadFile(`tempo-backup-${dateKey(new Date())}.json`, store.exportPayload(), 'application/json');
      toast('Backup downloaded', { type: 'success' });
    } },
    { id: 'import-ics', icon: 'upload', label: 'Import Google Calendar (.ics)', hint: 'Add events from a Google Calendar file to Tempo', run: () => importIcsFile() },
    { id: 'import-mp3', icon: 'music', label: 'Import MP3 files', hint: 'Add local songs to the music tab', run: () => {
      store.setUi({ view: 'music' });
      setTimeout(() => openMp3Picker(), 260);
    } },
    { id: 'shortcuts', icon: 'command', label: 'Keyboard shortcuts', hint: 'See every shortcut', run: openShortcuts },
  ];
}

function textScore(value, q) {
  const text = String(value || '').toLowerCase();
  if (!text) return 3;
  if (text === q) return 0;
  if (text.startsWith(q)) return 1;
  if (text.includes(q)) return 2;
  return 3;
}

function noteSnippet(text, q) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const at = clean.toLowerCase().indexOf(q);
  if (at <= 24) {
    const head = clean.slice(0, 64);
    return head.length < clean.length ? `${head}…` : head;
  }
  const start = Math.max(0, at - 24);
  const end = Math.min(clean.length, start + 72);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function searchRecords(query) {
  const state = store.get();
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const results = [];
  const catName = (id) => store.categoryById(id)?.name || '';

  const events = state.events
    .map((event) => ({
      event,
      score: Math.min(
        textScore(event.title, q),
        textScore(event.location, q),
        textScore(event.notes, q),
        textScore(catName(event.catId), q),
      ),
    }))
    .filter((x) => x.score < 3)
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);
  for (const { event } of events) {
    const date = nextDateFor(event);
    const when = event.repeat === 'weekly'
      ? `Every ${DAY_SHORT[event.weekday]}`
      : event.repeat === 'daily'
        ? 'Every day'
        : formatShortDate(date);
    const category = catName(event.catId);
    results.push({
      section: 'Events',
      icon: 'calendar',
      label: event.title,
      hint: `${when} · ${timeLabel(event.start, state.settings.hour24)}${event.location ? ` · ${event.location}` : ''}${category ? ` · ${category}` : ''}`,
      run: () => openEventModal({ event, date }),
    });
  }

  const tasks = state.tasks
    .map((task) => {
      const subText = (task.subtasks || []).map((s) => s.title).join(' ');
      return {
        task,
        score: Math.min(
          textScore(task.title, q),
          textScore(task.notes, q),
          textScore(subText, q),
          textScore(catName(task.catId), q),
        ),
      };
    })
    .filter((x) => x.score < 3)
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);
  for (const { task } of tasks) {
    const status = task.done
      ? 'Completed'
      : task.due
        ? `Due ${formatShortDate(parseKey(task.due))}`
        : 'No due date';
    const priority = PRIO_TEXT[Number(task.priority) || 0] || 'Low';
    results.push({
      section: 'Tasks',
      icon: 'tasks',
      label: task.title,
      hint: `${status} · ${priority} priority`,
      run: () => openTaskModal({ task }),
    });
  }

  const notes = Object.entries(state.notes)
    .map(([key, text]) => {
      const raw = String(text || '');
      const date = parseKey(key);
      const dateText = date ? formatLongDate(date) : '';
      return { key, raw, score: Math.min(textScore(raw, q), textScore(dateText, q), textScore(key, q)) };
    })
    .filter((x) => x.score < 3 && x.raw.trim())
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);
  for (const { key, raw } of notes) {
    const date = parseKey(key);
    results.push({
      section: 'Notes',
      icon: 'note',
      label: `Note · ${date ? formatLongDate(date) : key}`,
      hint: noteSnippet(raw, q),
      run: () => store.setUi({ view: 'notes', noteDate: key }),
    });
  }
  return results;
}

export function openShortcuts() {
  const rows = [
    ['⌘ K', 'Command palette'],
    ['1…9', 'Switch tabs: Planner, Bookings, Whiteboard, Tasks, Notes, Focus, Music, Insights, Settings'],
    ['V H P M E T N S C', 'Whiteboard tools: select, hand, pen, highlighter, eraser, text, note, shapes, code block'],
    ['⌘ D', 'Duplicate selected objects (Whiteboard)'],
    ['N', 'New event'],
    ['⇧ N', 'New task'],
    ['T', 'Jump to today'],
    ['D', 'Toggle dark / light theme'],
    ['← / →', 'Previous / next week'],
    ['Space', 'Play / pause music in the Music tab'],
    ['⌘ S', 'Save the board (Whiteboard) or sync now (signed in)'],
    ['⌘ Z', 'Undo'],
    ['⇧ ⌘ Z', 'Redo'],
    ['?', 'This help'],
    ['Esc', 'Close dialogs'],
  ];
  openModal({
    title: 'Keyboard shortcuts',
    subtitle: 'Work faster without the mouse',
    size: 'sm',
    body: `<div class="shortcut-list">${rows
      .map(([keys, label]) => `<div class="shortcut-row"><span class="shortcut-keys">${keys
        .split(' ')
        .map((k) => `<kbd>${esc(k)}</kbd>`)
        .join('')}</span><span>${esc(label)}</span></div>`)
      .join('')}</div>`,
    footer: '',
  });
}

export function openPalette() {
  if (document.querySelector('.palette-backdrop')) return;
  const wrap = document.createElement('div');
  wrap.className = 'palette-backdrop';
  wrap.innerHTML = `
    <div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="palette-input-row">
        ${icon('search')}
        <input class="palette-input" type="text" placeholder="Search events, tasks, notes — or run a command" autocomplete="off" spellcheck="false">
        <kbd class="palette-esc">esc</kbd>
      </div>
      <div class="palette-results"></div>
      <div class="palette-foot"><span>↑↓ navigate</span><span>↵ select</span><span class="palette-foot-brand">Tempo</span></div>
    </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-open'));

  const input = wrap.querySelector('.palette-input');
  const resultsEl = wrap.querySelector('.palette-results');
  let items = [];
  let selected = 0;

  const close = () => {
    wrap.classList.remove('is-open');
    setTimeout(() => wrap.remove(), 140);
    document.removeEventListener('keydown', onKey, true);
  };

  const runItem = (item) => {
    if (!item) return;
    close();
    setTimeout(() => item.run(), 10);
  };

  const recordMarkup = (rec, index) => `
    <button type="button" class="palette-item ${selected === index ? 'is-selected' : ''}" data-index="${index}">
      <span class="palette-icon">${ICON[rec.icon] || ''}</span>
      <span class="palette-text"><span class="palette-label">${esc(rec.label)}</span><span class="palette-hint">${esc(rec.hint)}</span></span>
    </button>`;

  const renderList = () => {
    const query = input.value.trim();
    const q = query.toLowerCase();
    const cmds = commands().filter((c) => !query || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q));
    const records = searchRecords(query);
    items = [...cmds, ...records];
    if (selected >= items.length) selected = Math.max(0, items.length - 1);
    const cmdCount = cmds.length;
    const cmdsHtml = cmds
      .map(
        (cmd, i) => `
        <button type="button" class="palette-item ${selected === i ? 'is-selected' : ''}" data-index="${i}">
          <span class="palette-icon">${ICON[cmd.icon] || ''}</span>
          <span class="palette-text"><span class="palette-label">${esc(cmd.label)}</span><span class="palette-hint">${esc(cmd.hint)}</span></span>
          ${cmd.keys ? `<kbd class="palette-key">${esc(cmd.keys)}</kbd>` : ''}
        </button>`,
      )
      .join('');
    let recordsHtml = '';
    let section = '';
    records.forEach((rec, j) => {
      if (rec.section !== section) {
        section = rec.section;
        recordsHtml += `<div class="palette-group">${esc(section)}</div>`;
      }
      recordsHtml += recordMarkup(rec, cmdCount + j);
    });
    resultsEl.innerHTML = items.length
      ? `${cmds.length ? `<div class="palette-group">Commands</div>${cmdsHtml}` : ''}${recordsHtml}`
      : `<div class="palette-empty">No matches for “${esc(query)}”</div>`;

    resultsEl.querySelectorAll('.palette-item').forEach((el) => {
      el.addEventListener('mouseenter', () => {
        selected = Number(el.dataset.index);
        resultsEl.querySelectorAll('.palette-item').forEach((x) => x.classList.toggle('is-selected', x === el));
      });
      el.addEventListener('click', () => runItem(items[Number(el.dataset.index)]));
    });
    const active = resultsEl.querySelector('.is-selected');
    if (active) active.scrollIntoView({ block: 'nearest' });
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selected = Math.min(items.length - 1, selected + 1);
      renderList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selected = Math.max(0, selected - 1);
      renderList();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runItem(items[selected]);
    }
  };

  input.addEventListener('input', () => {
    selected = 0;
    renderList();
  });
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) close();
  });
  document.addEventListener('keydown', onKey, true);
  renderList();
  input.focus();
}

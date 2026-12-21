/* Create / edit a timetable block. */

import * as store from './store.js?v=3';
import { openModal, toast, confirmDialog, icon } from './ui.js';
import {
  uid, dateKey, parseKey, timeLabel, timeInputValue, parseTimeValue, durationLabel,
  esc, snapMinutes, clamp, weekdayName, formatLongDate, DAY_SHORT,
} from './util.js';

const REMINDERS = [
  ['', 'No reminder'],
  ['0', 'At start time'],
  ['5', '5 minutes before'],
  ['10', '10 minutes before'],
  ['15', '15 minutes before'],
  ['30', '30 minutes before'],
  ['60', '1 hour before'],
];

/* ------------------------------------------------------- links in notes */

const URL_PATTERN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>"']*)?)/gi;

function trimLink(raw) {
  let url = raw;
  let trail = '';
  for (;;) {
    const last = url.slice(-1);
    if (!last) break;
    if ('.,;:!?'.includes(last)) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ']' && (url.match(/\[/g) || []).length < (url.match(/\]/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === '}' && (url.match(/\{/g) || []).length < (url.match(/\}/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return { url, trail };
}

function linkHref(url) {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** Turn URLs in plain notes into underlined links. */
export function linkifyNotes(text) {
  const source = String(text ?? '');
  let html = '';
  let last = 0;
  URL_PATTERN.lastIndex = 0;
  let match = URL_PATTERN.exec(source);
  while (match) {
    const raw = match[0];
    const start = match.index;
    const before = start > 0 ? source[start - 1] : '';
    const { url, trail } = trimLink(raw);
    if (url && before !== '@' && /[a-z0-9]/i.test(url.slice(-1))) {
      html += esc(source.slice(last, start));
      html += `<a class="notes-link" href="${esc(linkHref(url))}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
      html += esc(trail);
      last = start + raw.length;
    }
    match = URL_PATTERN.exec(source);
  }
  html += esc(source.slice(last));
  return html;
}

/** Linkified notes with an invisible end marker so a trailing newline keeps its caret. */
function editorNotesHtml(text) {
  const plain = String(text ?? '');
  if (!plain) return '';
  return `${linkifyNotes(plain)}\u200b`;
}

function caretOffset(el) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (range.startContainer !== el && !el.contains(range.startContainer)) return null;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(range.startContainer, range.startOffset);
  return pre.toString().length;
}

function editorPlainText(el) {
  let out = '';
  const blocks = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE']);
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue.replace(/\u200b/g, '').replace(/\u00a0/g, ' ');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;
    if (tag === 'BR') {
      out += '\n';
      return;
    }
    if (blocks.has(tag)) {
      if (out && !out.endsWith('\n')) out += '\n';
      Array.from(node.childNodes).forEach(walk);
      if (node.nextSibling && !out.endsWith('\n')) out += '\n';
      return;
    }
    Array.from(node.childNodes).forEach(walk);
  };
  Array.from(el.childNodes).forEach(walk);
  return out;
}

function setCaretOffset(el, offset) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  let remaining = Math.max(0, offset);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  let placed = false;
  while (node) {
    const len = node.nodeValue.length;
    if (remaining <= len) {
      range.setStart(node, remaining);
      range.collapse(true);
      placed = true;
      break;
    }
    remaining -= len;
    node = walker.nextNode();
  }
  if (!placed) {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

export function openEventModal({ event = null, date = new Date(), start = null, end = null } = {}) {
  const state = store.get();
  const s = state.settings;
  const editing = !!event;
  const baseEvent = editing ? (state.events.find((x) => x.id === event.id) || event) : null;
  const isRecurring = editing && (baseEvent.repeat === 'weekly' || baseEvent.repeat === 'daily');
  const repeatLabel = baseEvent && baseEvent.repeat === 'daily' ? 'Daily event' : 'Weekly event';
  const occurrenceDate = date instanceof Date ? date : parseKey(date) || new Date();
  const occurrenceKey = dateKey(occurrenceDate);
  const hasOverride = isRecurring && !!(baseEvent.overrides && baseEvent.overrides[occurrenceKey]);
  const isDaily = isRecurring && baseEvent.repeat === 'daily';
  // Daily boxes start as single-day edits. Weekly events update all weeks by default.
  let scope = isDaily ? 'occurrence' : 'series';
  const scopeOptions = isDaily
    ? [{ id: 'occurrence', label: 'This day only' }, { id: 'series', label: 'All days' }]
    : [{ id: 'series', label: 'All weeks' }, { id: 'occurrence', label: 'This week only' }];
  const effective = editing ? (isRecurring ? store.eventForOccurrence(baseEvent, occurrenceKey) : baseEvent) : null;
  const formDate = editing ? (isRecurring ? occurrenceDate : parseKey(baseEvent.date) || occurrenceDate) : occurrenceDate;

  const startMin = start != null ? start : editing ? effective.start : s.dayStart + 120;
  const endMin = end != null ? end : editing ? effective.end : Math.min(s.dayEnd, startMin + s.defaultDuration);
  const title = editing ? effective.title : '';
  const effectiveCat = editing
    ? effective.catId
    : (state.categories.some((c) => c.id === s.defaultCatId) ? s.defaultCatId : '');
  const catOptions = state.categories
    .map((c) => `<option value="${c.id}" ${effectiveCat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`)
    .join('');
  const defaultReminder = s.defaultReminder != null && REMINDERS.some(([v]) => v === String(s.defaultReminder))
    ? String(s.defaultReminder)
    : '';
  const reminderValue = editing
    ? (effective.reminder != null ? String(effective.reminder) : '')
    : defaultReminder;
  const defaultRepeat = ['weekly', 'daily', 'once'].includes(s.defaultEventRepeat) ? s.defaultEventRepeat : 'weekly';
  const repeatValue = editing ? baseEvent.repeat : defaultRepeat;

  const body = `
    <form class="form" id="event-form" novalidate>
      <label class="field">
        <span class="field-label">Title</span>
        <input class="input input-lg" name="title" maxlength="120" placeholder="e.g. Linear Algebra"
          value="${esc(title)}" data-autofocus autocomplete="off">
      </label>
      <div class="form-grid">
        <label class="field">
          <span class="field-label">Category</span>
          <select class="select" name="catId">${catOptions}</select>
        </label>
        <label class="field">
          <span class="field-label">Repeats</span>
          <select class="select" name="repeat">
            <option value="weekly" ${repeatValue === 'weekly' ? 'selected' : ''}>Every week</option>
            <option value="daily" ${repeatValue === 'daily' ? 'selected' : ''}>Every day</option>
            <option value="once" ${repeatValue === 'once' ? 'selected' : ''}>This date only</option>
          </select>
        </label>
      </div>
      <div class="form-grid">
        <label class="field">
          <span class="field-label">Date</span>
          <input class="input" type="date" name="date" value="${dateKey(formDate)}">
        </label>
        <div class="field">
          <span class="field-label">Time</span>
          <div class="time-row">
            <input class="input" type="time" name="start" step="300" value="${timeInputValue(startMin)}">
            <span class="time-dash">–</span>
            <input class="input" type="time" name="end" step="300" value="${timeInputValue(Math.min(endMin, 1439))}">
          </div>
        </div>
      </div>
      ${isRecurring ? `<div class="field" id="scope-field">
        <span class="field-label">Apply changes to</span>
        <div class="segmented" id="scope-control" role="group" aria-label="Apply changes to">
          ${scopeOptions.map((opt) => `<button type="button" class="${opt.id === scope ? 'is-active' : ''}" data-scope="${opt.id}" aria-pressed="${opt.id === scope ? 'true' : 'false'}">${opt.label}</button>`).join('')}
        </div>
      </div>` : ''}
      <div class="form-row-note" id="repeat-hint">${isRecurring ? (isDaily ? 'This day only. Other days keep the same event.' : `Repeats every ${weekdayName(baseEvent.weekday)}. Changes update every week.`) : 'A one-off block on this date.'}</div>
      <div class="form-grid">
        <label class="field">
          <span class="field-label">Location</span>
          <input class="input" name="location" maxlength="120" placeholder="Optional" value="${esc(editing ? effective.location : '')}">
        </label>
        <label class="field">
          <span class="field-label">Reminder</span>
          <select class="select" name="reminder">
            ${REMINDERS.map(([v, label]) => `<option value="${v}" ${reminderValue === v ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
      </div>
      <div class="field">
        <span class="field-label">Notes</span>
        <div class="textarea notes-editor" contenteditable="true" role="textbox" aria-multiline="true"
          aria-label="Event notes" spellcheck="true" data-notes-editor
          data-placeholder="Anything to remember…">${editorNotesHtml(editing ? effective.notes : '')}</div>
        <span class="form-row-note">Type a link to make it clickable. Click a link to open it in a new tab.</span>
      </div>
      <p class="form-error" id="event-error" hidden></p>
      <div class="form-hint-row"><span class="duration-chip" id="duration-chip">${durationLabel(Math.max(0, endMin - startMin))}</span></div>
    </form>`;

  const deleteLabel = isRecurring
    ? (scope === 'occurrence' ? (isDaily ? 'Delete this day' : 'Delete this week') : 'Delete series')
    : 'Delete';
  const left = editing
    ? `<button type="button" class="btn btn-ghost btn-danger-text" data-delete>${icon('trash')} <span data-delete-label>${deleteLabel}</span></button>
       ${isRecurring && !hasOverride ? `<button type="button" class="btn btn-ghost" data-skip>${isDaily ? 'Skip this day' : 'Skip this week'}</button>` : ''}
       ${hasOverride ? `<button type="button" class="btn btn-ghost" data-reset-day>${isDaily ? 'Reset this day' : 'Reset this week'}</button>` : ''}
       <button type="button" class="btn btn-ghost" data-duplicate>${icon('copy')} Duplicate</button>`
    : '';

  const footer = `
    <div class="modal-foot-row">
      <div class="modal-foot-left">${left}</div>
      <div class="modal-foot-right">
        <button type="button" class="btn" data-cancel>Cancel</button>
        <button type="submit" form="event-form" class="btn btn-primary">${editing ? 'Save changes' : 'Add event'}</button>
      </div>
    </div>`;

  const modalTitle = editing ? 'Edit event' : 'New event';
  const subtitle = editing
    ? (isRecurring
      ? `${formatLongDate(occurrenceDate)} · ${repeatLabel.toLowerCase()}`
      : formatLongDate(formDate))
    : formatLongDate(formDate);

  const modal = openModal({
    title: modalTitle,
    subtitle,
    body,
    footer,
    size: 'md',
    className: 'modal-event',
  });

  const form = modal.el.querySelector('#event-form');
  const errorEl = modal.el.querySelector('#event-error');
  const repeatSelect = form.elements.repeat;
  const dateInput = form.elements.date;
  const startInput = form.elements.start;
  const endInput = form.elements.end;
  const hint = modal.el.querySelector('#repeat-hint');
  const durationChip = modal.el.querySelector('#duration-chip');
  const notesEditor = modal.el.querySelector('[data-notes-editor]');
  const scopeField = modal.el.querySelector('#scope-field');
  const scopeButtons = Array.from(modal.el.querySelectorAll('[data-scope]'));
  const deleteLabelEl = modal.el.querySelector('[data-delete-label]');

  const notesPlain = () => (notesEditor ? editorPlainText(notesEditor) : '');

  function refreshNotes() {
    if (!notesEditor) return;
    const caret = caretOffset(notesEditor);
    const plain = notesPlain();
    notesEditor.innerHTML = editorNotesHtml(plain);
    if (caret != null && document.activeElement === notesEditor) setCaretOffset(notesEditor, caret);
  }

  function insertPlain(text) {
    if (!notesEditor) return;
    const sel = window.getSelection();
    if (!sel) return;
    if (!sel.rangeCount || (!notesEditor.contains(sel.getRangeAt(0).commonAncestorContainer) && sel.getRangeAt(0).commonAncestorContainer !== notesEditor)) {
      notesEditor.focus();
      const end = document.createRange();
      end.selectNodeContents(notesEditor);
      end.collapse(false);
      sel.removeAllRanges();
      sel.addRange(end);
    }
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    refreshNotes();
  }

  let composing = false;
  notesEditor?.addEventListener('compositionstart', () => { composing = true; });
  notesEditor?.addEventListener('compositionend', () => { composing = false; refreshNotes(); });
  notesEditor?.addEventListener('input', () => { if (!composing) refreshNotes(); });
  notesEditor?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      insertPlain('\n');
    }
  });
  notesEditor?.addEventListener('beforeinput', (e) => {
    if (!e.isComposing && (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak')) {
      e.preventDefault();
      insertPlain('\n');
    }
  });
  notesEditor?.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    insertPlain(text.replace(/\r\n?/g, '\n'));
  });
  notesEditor?.addEventListener('click', (e) => {
    const link = e.target.closest ? e.target.closest('a.notes-link') : null;
    if (!link) return;
    e.preventDefault();
    e.stopPropagation();
    window.open(link.href, '_blank', 'noopener,noreferrer');
  });

  function setScope(next) {
    scope = next;
    scopeButtons.forEach((btn) => {
      const on = btn.dataset.scope === scope;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (!isRecurring) return;
    const occurrence = scope === 'occurrence';
    dateInput.disabled = occurrence;
    repeatSelect.disabled = occurrence;
    if (deleteLabelEl) {
      deleteLabelEl.textContent = occurrence
        ? (isDaily ? 'Delete this day' : 'Delete this week')
        : 'Delete series';
    }
    if (scopeField) scopeField.style.display = !occurrence && repeatSelect.value === 'once' ? 'none' : '';
  }

  function refreshDerived() {
    const mode = isRecurring && scope === 'occurrence' ? baseEvent.repeat : repeatSelect.value;
    if (scopeField) scopeField.style.display = mode === 'once' ? 'none' : '';
    if (mode === 'weekly') {
      const d = parseKey(dateInput.value) || occurrenceDate;
      if (isRecurring && scope === 'occurrence') {
        hint.textContent = 'This week only. Other weeks keep the same event.';
      } else if (isRecurring) {
        hint.textContent = `Repeats every ${DAY_SHORT[d.getDay()]}. Changes update every week.`;
      } else {
        hint.textContent = `Repeats every ${DAY_SHORT[d.getDay()]}.`;
      }
    } else if (mode === 'daily') {
      if (isRecurring && scope === 'occurrence') {
        hint.textContent = 'This day only. Other days keep the same event.';
      } else if (isRecurring) {
        hint.textContent = 'Repeats every day. Changes update every day.';
      } else {
        hint.textContent = 'Repeats every day at this time.';
      }
    } else {
      hint.textContent = isRecurring ? 'Changes make this a one-off block on this date.' : 'A one-off block on this date.';
    }
    const st = parseTimeValue(startInput.value);
    const en = parseTimeValue(endInput.value);
    if (st != null && en != null) durationChip.textContent = durationLabel(Math.max(0, en - st));
  }

  scopeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setScope(btn.dataset.scope);
      refreshDerived();
    });
  });

  repeatSelect.addEventListener('change', () => {
    setScope(scope);
    refreshDerived();
  });
  dateInput.addEventListener('change', refreshDerived);
  startInput.addEventListener('input', refreshDerived);
  endInput.addEventListener('input', refreshDerived);

  // Keep the end time sensible when the start moves.
  startInput.addEventListener('change', () => {
    const st = parseTimeValue(startInput.value);
    const en = parseTimeValue(endInput.value);
    if (st != null && en != null && en <= st) {
      endInput.value = timeInputValue(Math.min(1439, st + (s.defaultDuration || 60)));
      refreshDerived();
    }
  });

  const fail = (msg) => {
    errorEl.hidden = false;
    errorEl.textContent = msg;
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    errorEl.hidden = true;
    const data = new FormData(form);
    const titleValue = String(data.get('title') || '').trim();
    if (!titleValue) {
      fail('Give the event a title.');
      form.elements.title.focus();
      return;
    }
    const startVal = parseTimeValue(data.get('start'));
    let endVal = parseTimeValue(data.get('end'));
    if (startVal == null || endVal == null) {
      fail('Set a start and end time.');
      return;
    }
    if (endVal === 0) endVal = 1440;
    if (endVal <= startVal) {
      fail('The end time must be after the start time.');
      return;
    }
    const dateVal = dateInput.value || dateKey(formDate);
    if (!dateVal) {
      fail('Pick a date.');
      return;
    }
    const repeat = isRecurring && scope === 'occurrence' ? baseEvent.repeat : String(data.get('repeat') || 'weekly');
    const reminderRaw = data.get('reminder');
    const weekday = (parseKey(dateVal) || new Date()).getDay();

    const payload = {
      title: titleValue,
      catId: data.get('catId') || '',
      repeat,
      weekday,
      start: startVal,
      end: endVal,
      location: String(data.get('location') || '').trim(),
      notes: notesPlain(),
      reminder: reminderRaw === '' ? null : Number(reminderRaw),
    };

    if (editing) {
      if (isRecurring && scope === 'occurrence') {
        store.mutate((st) => {
          const target = st.events.find((x) => x.id === baseEvent.id);
          if (!target) return;
          target.overrides = target.overrides || {};
          target.overrides[occurrenceKey] = {
            title: payload.title,
            catId: payload.catId,
            start: payload.start,
            end: payload.end,
            location: payload.location,
            notes: payload.notes,
            reminder: payload.reminder,
          };
        });
        toast(isDaily ? 'This day updated' : 'This week updated', {
          type: 'success',
          action: { label: 'Undo', onClick: () => store.undo() },
        });
      } else {
        store.mutate((st) => {
          const target = st.events.find((x) => x.id === baseEvent.id);
          if (!target) return;
          const prevWeekday = target.weekday;
          const prevRepeat = target.repeat;
          Object.assign(target, payload);
          if (repeat === 'weekly' || repeat === 'daily') {
            target.date = null;
            target.exdates = target.exdates || [];
            if (repeat === 'daily' && prevRepeat === 'daily') {
              // A daily series has no weekday. Keep other days' individual edits.
              target.weekday = prevWeekday;
              target.originDate = target.originDate || dateVal;
            } else {
              target.weekday = weekday;
              target.originDate = dateVal;
            }
            if (repeat !== prevRepeat || (repeat === 'weekly' && weekday !== prevWeekday)) {
              target.overrides = {};
            } else if (target.overrides) {
              delete target.overrides[occurrenceKey];
            }
          } else {
            target.date = dateVal;
            delete target.originDate;
            delete target.overrides;
          }
        });
        toast(
          isRecurring && repeat !== 'once'
            ? (isDaily ? 'Updated every day' : 'Updated every week')
            : 'Event updated',
          { type: 'success', action: { label: 'Undo', onClick: () => store.undo() } },
        );
      }
    } else {
      const recurring = repeat === 'weekly' || repeat === 'daily';
      store.mutate((st) => {
        st.events.push({
          id: uid('ev'),
          ...payload,
          date: recurring ? null : dateVal,
          ...(recurring ? { originDate: dateVal, overrides: {} } : {}),
          exdates: [],
        });
      });
      toast('Event added', { type: 'success' });
    }
    modal.close();
  });

  modal.el.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  const deleteBtn = modal.el.querySelector('[data-delete]');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      const occurrenceOnly = isRecurring && scope === 'occurrence';
      const ok = await confirmDialog({
        title: occurrenceOnly
          ? (isDaily ? 'Delete this day?' : 'Delete this week?')
          : isRecurring
            ? (isDaily ? 'Delete daily event?' : 'Delete weekly event?')
            : 'Delete event?',
        message: occurrenceOnly
          ? `“${esc(effective.title)}” will be removed from this ${isDaily ? 'day' : 'week'} only.`
          : isRecurring
            ? `“${esc(effective.title)}” will be removed from ${isDaily ? 'every day' : 'every week'}.`
            : `“${esc(effective.title)}” will be deleted.`,
        confirmText: 'Delete',
        danger: true,
      });
      if (!ok) return;
      store.mutate((st) => {
        const target = st.events.find((x) => x.id === baseEvent.id);
        if (!target) return;
        if (occurrenceOnly) {
          target.exdates = Array.from(new Set([...(target.exdates || []), occurrenceKey]));
          if (target.overrides) delete target.overrides[occurrenceKey];
        } else {
          st.events = st.events.filter((x) => x.id !== baseEvent.id);
        }
      });
      toast(occurrenceOnly ? (isDaily ? 'Removed this day' : 'Removed this week') : 'Event deleted', {
        type: 'success',
        action: { label: 'Undo', onClick: () => store.undo() },
      });
      modal.close();
    });
  }

  const skipBtn = modal.el.querySelector('[data-skip]');
  if (skipBtn) {
    skipBtn.addEventListener('click', () => {
      store.mutate((st) => {
        const target = st.events.find((x) => x.id === baseEvent.id);
        if (!target) return;
        target.exdates = Array.from(new Set([...(target.exdates || []), occurrenceKey]));
        if (target.overrides) delete target.overrides[occurrenceKey];
      });
      toast(isDaily ? 'Skipped this day' : 'Skipped this week', {
        type: 'success',
        action: { label: 'Undo', onClick: () => store.undo() },
      });
      modal.close();
    });
  }

  const resetDayBtn = modal.el.querySelector('[data-reset-day]');
  if (resetDayBtn) {
    resetDayBtn.addEventListener('click', () => {
      store.mutate((st) => {
        const target = st.events.find((x) => x.id === baseEvent.id);
        if (!target || !target.overrides) return;
        delete target.overrides[occurrenceKey];
      });
      toast('Reset to original', { type: 'success', action: { label: 'Undo', onClick: () => store.undo() } });
      modal.close();
    });
  }

  const duplicateBtn = modal.el.querySelector('[data-duplicate]');
  if (duplicateBtn) {
    duplicateBtn.addEventListener('click', () => {
      const source = baseEvent || event;
      const copy = {
        ...JSON.parse(JSON.stringify(source)),
        id: uid('ev'),
        exdates: [],
        overrides: {},
      };
      if (copy.repeat === 'weekly' || copy.repeat === 'daily') {
        copy.date = null;
        copy.originDate = occurrenceKey;
      }
      store.mutate((st) => {
        st.events.push(copy);
      });
      modal.close();
      toast('Event duplicated', { type: 'success' });
      setTimeout(() => openEventModal({
        event: copy,
        date: copy.repeat === 'weekly' || copy.repeat === 'daily' ? occurrenceDate : parseKey(copy.date),
      }), 60);
    });
  }

  setScope(scope);
  refreshDerived();
}

/* Calendar import: read .ics files into timetable blocks. */

import * as store from './store.js?v=3';
import { uid, dateKey } from './util.js';
import { toast, confirmDialog } from './ui.js';

const DAY_CODE = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const MAX_EVENTS = 600;

function unescapeIcs(value) {
  return String(value || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseIcsDate(value) {
  const raw = String(value || '').trim();
  if (/^\d{8}$/.test(raw)) return { allDay: true, date: null };
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
  if (!match) return null;
  const [, year, month, day, hour, minute, , utc] = match;
  const date = utc
    ? new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)))
    : new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  return { allDay: false, date };
}

/** Parse raw .ics text into plain VEVENT records. */
export function parseIcs(text) {
  const unfolded = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '');

  const records = [];
  let current = null;

  for (const line of unfolded.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === 'BEGIN:VEVENT') {
      current = { summary: '', location: '', description: '', rrule: '', start: null, end: null };
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      if (current) records.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const split = trimmed.indexOf(':');
    if (split < 0) continue;
    const head = trimmed.slice(0, split);
    const value = trimmed.slice(split + 1);
    const name = head.split(';')[0].toUpperCase();

    if (name === 'SUMMARY') current.summary = value;
    else if (name === 'LOCATION') current.location = value;
    else if (name === 'DESCRIPTION') current.description = value;
    else if (name === 'RRULE') current.rrule = value;
    else if (name === 'DTSTART') current.start = parseIcsDate(value);
    else if (name === 'DTEND') current.end = parseIcsDate(value);
  }

  return records;
}

/** Turn parsed VEVENTs into Tempo events, skipping duplicates and all-day rows. */
export function icsToEvents(records, state) {
  const seen = new Set(
    state.events.map(
      (e) => `${e.title}|${e.repeat}|${e.repeat === 'weekly' ? e.weekday : e.repeat === 'daily' ? 'daily' : e.date}|${e.start}|${e.end}`,
    ),
  );

  const events = [];
  let skipped = 0;

  for (const record of records) {
    if (events.length >= MAX_EVENTS) break;
    const title = unescapeIcs(record.summary) || 'Untitled block';
    const start = record.start;
    if (!start || start.allDay || !start.date) {
      skipped += 1;
      continue;
    }

    const startMin = start.date.getHours() * 60 + start.date.getMinutes();
    let endMin = startMin + 60;
    if (record.end && !record.end.allDay && record.end.date) {
      const raw = record.end.date.getHours() * 60 + record.end.date.getMinutes();
      endMin = raw > startMin ? raw : startMin + 60;
    }
    endMin = Math.min(1440, endMin);

    const slots = [];
    const weekly = /FREQ=WEEKLY/i.test(record.rrule);
    const daily = /FREQ=DAILY/i.test(record.rrule);
    if (daily) {
      slots.push({ repeat: 'daily', weekday: start.date.getDay(), date: '' });
    } else if (weekly) {
      const byDay = /BYDAY=([A-Z,]+)/i.exec(record.rrule);
      const codes = byDay
        ? byDay[1]
            .toUpperCase()
            .split(',')
            .map((code) => DAY_CODE[code.slice(-2)])
            .filter((day) => day != null)
        : [start.date.getDay()];
      for (const day of new Set(codes)) slots.push({ repeat: 'weekly', weekday: day, date: '' });
    } else {
      slots.push({ repeat: 'once', weekday: start.date.getDay(), date: dateKey(start.date) });
    }

    for (const slot of slots) {
      if (events.length >= MAX_EVENTS) break;
      const fingerprint = `${title}|${slot.repeat}|${slot.repeat === 'weekly' ? slot.weekday : slot.repeat === 'daily' ? 'daily' : slot.date}|${startMin}|${endMin}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      events.push({
        id: uid('ev'),
        title,
        catId: '',
        start: startMin,
        end: endMin,
        reminder: null,
        location: unescapeIcs(record.location),
        notes: unescapeIcs(record.description),
        exdates: [],
        ...(slot.repeat === 'weekly' || slot.repeat === 'daily'
          ? { originDate: dateKey(start.date), overrides: {} }
          : {}),
        ...slot,
      });
    }
  }

  return { events, skipped };
}

/** Ask for a file, import its blocks, and report what happened. */
export async function importIcsFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.ics,text/calendar';

  const file = await new Promise((resolve) => {
    input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
    input.click();
  });
  if (!file) return;

  let text = '';
  try {
    text = await file.text();
  } catch {
    toast('Could not read that file', { type: 'warn' });
    return;
  }

  const records = parseIcs(text);
  if (!records.length) {
    toast('No calendar events found in that file', { type: 'warn' });
    return;
  }

  const { events, skipped } = icsToEvents(records, store.get());
  if (!events.length) {
    toast(skipped ? 'Those events are already in your planner' : 'Nothing importable in that file', {
      type: 'info',
    });
    return;
  }

  const ok = await confirmDialog({
    title: `Import ${events.length} block${events.length === 1 ? '' : 's'}?`,
    message: `From “${file.name}”.${skipped ? ` ${skipped} all-day or unreadable row(s) will be skipped.` : ''} Times are read as your local time and existing blocks are kept.`,
    confirmText: 'Import blocks',
  });
  if (!ok) return;

  store.mutate((st) => {
    st.events.push(...events);
  });
  toast(`Imported ${events.length} block${events.length === 1 ? '' : 's'}`, {
    type: 'success',
    action: { label: 'Undo', onClick: () => store.undo() },
  });
}

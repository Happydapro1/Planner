/* Calendar import: read Google Calendar and other .ics files into timetable blocks. */

import * as store from './store.js?v=5';
import { uid, dateKey, esc } from './util.js';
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

/** Difference between a named time zone and UTC at one instant, in milliseconds. */
function timeZoneOffset(timeZone, utcMs) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = {};
  for (const part of format.formatToParts(new Date(utcMs))) parts[part.type] = part.value;
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second),
  );
  return wall - utcMs;
}

/** Turn a date and clock time in a time zone into the correct instant. */
function zonedDate(year, month, day, hour, minute, timeZone) {
  if (!timeZone) return new Date(year, month - 1, day, hour, minute);
  try {
    const guess = Date.UTC(year, month - 1, day, hour, minute);
    let offset = timeZoneOffset(timeZone, guess);
    offset = timeZoneOffset(timeZone, guess - offset);
    return new Date(guess - offset);
  } catch {
    return new Date(year, month - 1, day, hour, minute);
  }
}

function parseIcsDate(value, params = {}) {
  const raw = String(value || '').trim();
  if (params.VALUE === 'DATE' || /^\d{8}$/.test(raw)) return { allDay: true, date: null };
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (!match) return null;
  const [, year, month, day, hour, minute, , utc] = match;
  if (utc) {
    return { allDay: false, date: new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))) };
  }
  return {
    allDay: false,
    date: zonedDate(Number(year), Number(month), Number(day), Number(hour), Number(minute), params.TZID || ''),
  };
}

function parseIcsDuration(value) {
  const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(String(value || '').trim());
  if (!match) return 0;
  const weeks = Number(match[1]) || 0;
  const days = Number(match[2]) || 0;
  const hours = Number(match[3]) || 0;
  const minutes = Number(match[4]) || 0;
  const seconds = Number(match[5]) || 0;
  return weeks * 7 * 1440 + days * 1440 + hours * 60 + minutes + Math.floor(seconds / 60);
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
      current = {
        summary: '',
        location: '',
        description: '',
        rrule: '',
        start: null,
        end: null,
        duration: '',
        status: '',
        uid: '',
        recurrenceId: null,
        exdates: [],
      };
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
    const pieces = head.split(';');
    const name = pieces[0].toUpperCase();
    const params = {};
    for (let i = 1; i < pieces.length; i += 1) {
      const eq = pieces[i].indexOf('=');
      if (eq > 0) params[pieces[i].slice(0, eq).toUpperCase()] = pieces[i].slice(eq + 1).replace(/^"|"$/g, '');
    }

    if (name === 'SUMMARY') current.summary = value;
    else if (name === 'LOCATION') current.location = value;
    else if (name === 'DESCRIPTION') current.description = value;
    else if (name === 'RRULE') current.rrule = value;
    else if (name === 'DTSTART') current.start = parseIcsDate(value, params);
    else if (name === 'DTEND') current.end = parseIcsDate(value, params);
    else if (name === 'DURATION') current.duration = value;
    else if (name === 'STATUS') current.status = value.trim().toUpperCase();
    else if (name === 'UID') current.uid = value.trim();
    else if (name === 'RECURRENCE-ID') current.recurrenceId = parseIcsDate(value, params);
    else if (name === 'EXDATE') {
      for (const item of String(value).split(',')) {
        const parsed = parseIcsDate(item, params);
        if (parsed && !parsed.allDay && parsed.date) current.exdates.push(dateKey(parsed.date));
      }
    }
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

  // Dates where a repeating event has a moved or cancelled instance in the file.
  const changedDates = new Map();
  for (const record of records) {
    if (!record.uid || !record.recurrenceId || record.recurrenceId.allDay || !record.recurrenceId.date) continue;
    if (!changedDates.has(record.uid)) changedDates.set(record.uid, new Set());
    changedDates.get(record.uid).add(dateKey(record.recurrenceId.date));
  }

  const events = [];
  let skipped = 0;

  for (const record of records) {
    if (events.length >= MAX_EVENTS) break;
    if (record.status === 'CANCELLED') {
      skipped += 1;
      continue;
    }
    const title = unescapeIcs(record.summary) || 'Untitled block';
    const start = record.start;
    if (!start || start.allDay || !start.date) {
      skipped += 1;
      continue;
    }

    const startMin = start.date.getHours() * 60 + start.date.getMinutes();
    let lengthMin = 0;
    if (record.end && !record.end.allDay && record.end.date) {
      lengthMin = Math.round((record.end.date.getTime() - start.date.getTime()) / 60000);
    }
    if (lengthMin <= 0 && record.duration) lengthMin = parseIcsDuration(record.duration);
    if (lengthMin <= 0) lengthMin = 60;
    const endMin = Math.min(1440, startMin + lengthMin);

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

    const excluded = new Set(record.exdates || []);
    if (record.uid && changedDates.has(record.uid)) {
      for (const key of changedDates.get(record.uid)) excluded.add(key);
    }

    for (const slot of slots) {
      if (events.length >= MAX_EVENTS) break;
      const fingerprint = `${title}|${slot.repeat}|${slot.repeat === 'weekly' ? slot.weekday : slot.repeat === 'daily' ? 'daily' : slot.date}|${startMin}|${endMin}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      const repeating = slot.repeat === 'weekly' || slot.repeat === 'daily';
      events.push({
        id: uid('ev'),
        title,
        catId: '',
        start: startMin,
        end: endMin,
        reminder: null,
        location: unescapeIcs(record.location),
        notes: unescapeIcs(record.description),
        exdates: repeating ? Array.from(excluded) : [],
        ...(repeating ? { originDate: dateKey(start.date), overrides: {} } : {}),
        ...slot,
      });
    }
  }

  return { events, skipped };
}

/** Ask for a Google Calendar .ics file, import its blocks, and report what happened. */
export async function importIcsFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.ics,text/calendar';

  const file = await new Promise((resolve) => {
    input.addEventListener('change', () => resolve(input.files?.[0] || null), { once: true });
    input.click();
  });
  if (!file) return;

  if (/\.zip$/i.test(file.name || '')) {
    toast('That is a .zip file. Unzip it first, then choose the Google Calendar .ics file', { type: 'warn', duration: 6000 });
    return;
  }

  let text = '';
  try {
    text = await file.text();
  } catch {
    toast('Could not read that file', { type: 'warn' });
    return;
  }

  const records = parseIcs(text);
  if (!records.length) {
    toast('No calendar events found. Choose a Google Calendar .ics file', { type: 'warn', duration: 5000 });
    return;
  }

  const { events, skipped } = icsToEvents(records, store.get());
  if (!events.length) {
    toast(skipped ? 'Nothing new to import. All-day, cancelled or duplicate rows were skipped' : 'Nothing importable in that file', {
      type: 'info',
      duration: 5000,
    });
    return;
  }

  const ok = await confirmDialog({
    title: `Import ${events.length} block${events.length === 1 ? '' : 's'}?`,
    message: `From Google Calendar file “${esc(file.name)}”.${skipped ? ` ${skipped} all-day, cancelled or unreadable row(s) will be skipped.` : ''} Times are converted to your local time zone and existing blocks are kept. Repeating events repeat every week or day.`,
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

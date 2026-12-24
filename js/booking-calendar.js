/* Confirmed bookings as read-only blocks on the planner timetable. */

import { getSession, bookingRequest, onAuthChange } from './auth.js?v=10';
import * as store from './store.js?v=3';
import { dateKey, parseKey } from './util.js';

const EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 15000;

let calendarUserId = '';
let calendarListKey = '';
let calendarMap = new Map();
let revision = 0;
let loadSeq = 0;

/** True after a booking has been over for more than 24 hours. */
export function isBookingGone(booking, now = Date.now()) {
  const ends = new Date(booking && booking.ends_at).getTime();
  return Number.isFinite(ends) && ends < now - EXPIRE_AFTER_MS;
}

function eventsFromBookings(list, userId) {
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    if (!b || !b.id || !userId) continue;
    const start = new Date(b.starts_at);
    const end = new Date(b.ends_at);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;
    const isHost = String(b.host_id) === String(userId);
    const other = isHost ? b.client : b.host;
    const startMin = start.getHours() * 60 + start.getMinutes();
    const duration = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60000));
    const endMin = Math.min(1440, startMin + duration);
    out.push({
      id: `booking_${b.id}`,
      bookingId: String(b.id),
      bookingRef: b.ref || '',
      bookingRole: isHost ? 'host' : 'client',
      title: `Booking: ${(other && other.name) || 'Tempo user'}`,
      catId: '',
      repeat: 'once',
      date: dateKey(start),
      weekday: start.getDay(),
      start: startMin,
      end: endMin > startMin ? endMin : Math.min(1440, startMin + 1),
      exdates: [],
      reminder: null,
      location: '',
      notes: '',
    });
  }
  return out;
}

function buildMap(events) {
  const map = new Map();
  for (const event of events) {
    const date = parseKey(event.date) || new Date(event.date);
    const inst = {
      key: `${event.id}@${event.date}`,
      id: event.id,
      event,
      date,
      dateKey: event.date,
      start: event.start,
      end: event.end,
    };
    if (!map.has(event.date)) map.set(event.date, []);
    map.get(event.date).push(inst);
  }
  for (const list of map.values()) list.sort((a, b) => a.start - b.start || a.end - b.end);
  return map;
}

function applyList(list, userId) {
  const uid = String(userId || '');
  const now = Date.now();
  const clean = (Array.isArray(list) ? list : []).filter((b) => b && !isBookingGone(b, now));
  const events = eventsFromBookings(clean, uid);
  const statuses = clean.map((b) => (new Date(b.ends_at).getTime() <= now ? 'e' : 'u')).join('');
  const key = `${uid}|${JSON.stringify(events)}|${statuses}`;
  if (key === calendarListKey) return false;
  calendarListKey = key;
  calendarUserId = uid;
  calendarMap = buildMap(events);
  return true;
}

/** Update timetable blocks from a booking list that the page already loaded. */
export function setBookingCalendarList(list, userId) {
  revision += 1;
  if (applyList(list, userId)) store.setUi({});
}

async function loadCalendar() {
  const session = getSession();
  const uid = session && session.user ? String(session.user.id) : '';
  if (!uid) {
    if (calendarListKey || calendarUserId) {
      calendarUserId = '';
      calendarListKey = '';
      calendarMap = new Map();
      revision += 1;
      store.setUi({});
    }
    return;
  }
  const seenRevision = revision;
  const seq = ++loadSeq;
  try {
    const res = await bookingRequest({ action: 'dashboard' }, { auth: true });
    const current = getSession();
    const currentUid = current && current.user ? String(current.user.id) : '';
    if (currentUid !== uid || seq !== loadSeq || seenRevision !== revision) return;
    if (applyList(res.bookings || [], uid)) store.setUi({});
  } catch {
    /* Keep the last timetable bookings when the network fails. */
  }
}

/** Fetch fresh booking blocks. */
export function refreshBookingCalendar() {
  return loadCalendar();
}

export function bookingInstancesForDate(date) {
  return calendarMap.get(dateKey(date)) || [];
}

export function initBookingCalendar() {
  const syncAuth = () => {
    const session = getSession();
    const uid = session && session.user ? String(session.user.id) : '';
    if (uid !== calendarUserId) {
      revision += 1;
      if (!uid) {
        calendarUserId = '';
        calendarListKey = '';
        calendarMap = new Map();
        store.setUi({});
      }
    }
    if (uid) loadCalendar();
  };
  onAuthChange(syncAuth);
  syncAuth();
  setInterval(() => {
    if (!document.hidden && getSession()?.user) loadCalendar();
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && getSession()?.user) loadCalendar();
  });
  window.addEventListener('focus', () => {
    if (getSession()?.user) loadCalendar();
  });
  window.addEventListener('pageshow', () => {
    if (getSession()?.user) loadCalendar();
  });
}

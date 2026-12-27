/* Booking links: host availability, shareable links, open slots and reservations. */

import * as store from '../store.js?v=3';
import { getSession, bookingRequest } from '../auth.js?v=10';
import { openAuthModal } from '../account.js?v=16';
import { setBookingCalendarList, refreshBookingCalendar, isBookingGone } from '../booking-calendar.js?v=1';
import { icon, pageHead, toast, confirmDialog } from '../ui.js';
import { esc, timeInputValue, parseTimeValue, DAY_NAMES } from '../util.js';

const PENDING_KEY = 'tempo.booking.pending.v1';
const AVATAR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/></svg>`;

const localTz = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

let sessionUserId = '';
let activeSlug = '';
let dashboardKey = '';
let dashboardLoading = false;
let dashboardError = '';
let dashboardPollTimer = null;
let dashboardPollUser = '';
let availability = null;
let bookings = [];
let form = { weekdays: [1, 2, 3, 4, 5], start_min: 540, end_min: 1020, slot_minutes: 30 };
let saving = false;
let clearingId = '';
let cancellingId = '';
let cancelAskId = '';
let clearingAll = false;
let searching = false;
let searchMode = 'id';
let searchQuery = '';
let searchError = '';

let clientKey = '';
let clientLoading = false;
let clientError = '';
let clientHost = null;
let clientDate = '';
let hostToday = '';
let slots = [];
let slotMinutes = 30;
let selectedStart = null;
let confirming = false;
let confirmError = '';
let confirmed = null;
let clientSeq = 0;

function refresh() {
  store.setUi({});
}

function readPending() {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (!p || !p.slug || !p.date || !Number.isFinite(Number(p.start_min))) return null;
    return p;
  } catch {
    return null;
  }
}
function writePending(p) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(p));
  } catch {
    /* storage may be blocked; the selection still works in this tab */
  }
}
function clearPending() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}

function linkFor(slug) {
  try {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('book', slug);
    return url.toString();
  } catch {
    return `?book=${encodeURIComponent(slug)}`;
  }
}

function resetFormFromAvailability(row) {
  if (!row) {
    form = { weekdays: [1, 2, 3, 4, 5], start_min: 540, end_min: 1020, slot_minutes: 30 };
    return;
  }
  form = {
    weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(Number).filter((n) => n >= 0 && n <= 6) : [1, 2, 3, 4, 5],
    start_min: Number(row.start_min) || 540,
    end_min: Number(row.end_min) || 1020,
    slot_minutes: Number(row.slot_minutes) || 30,
  };
}

function avatarMarkup(url) {
  const clean = String(url || '').trim();
  if (/^(https?:\/\/|data:image\/)/i.test(clean)) {
    return `<span class="account-avatar account-avatar-lg booking-host-avatar"><img src="${esc(clean)}" alt="" referrerpolicy="no-referrer"></span>`;
  }
  return `<span class="account-avatar account-avatar-lg booking-host-avatar">${AVATAR_ICON}</span>`;
}

function isBookingEnded(b, now = Date.now()) {
  const ends = new Date(b && b.ends_at).getTime();
  return Number.isFinite(ends) && ends <= now;
}

function sortBookingsByDate(list) {
  const now = Date.now();
  const time = (b, field) => {
    const value = new Date(b[field]).getTime();
    return Number.isNaN(value) ? 0 : value;
  };
  return [...list].sort((a, b) => {
    const aPast = isBookingEnded(a, now);
    const bPast = isBookingEnded(b, now);
    if (aPast !== bPast) return aPast ? 1 : -1;
    if (!aPast) {
      return time(a, 'starts_at') - time(b, 'starts_at') || Number(a.start_min || 0) - Number(b.start_min || 0);
    }
    return time(b, 'starts_at') - time(a, 'starts_at') || Number(b.start_min || 0) - Number(a.start_min || 0);
  });
}

function formatBookingRange(booking) {
  const start = new Date(booking.starts_at);
  const end = new Date(booking.ends_at);
  if (Number.isNaN(start.getTime())) {
    return {
      date: String(booking.host_date || ''),
      time: '',
    };
  }
  const date = start.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = `${start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}–${end.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  return { date, time };
}

/** Format a slot with the browser clock so each user sees their own local time. */
function formatSlotLocal(slot, { long = false } = {}) {
  const start = new Date(slot && (slot.client_start || slot.start));
  if (Number.isNaN(start.getTime())) {
    return {
      date: String((slot && slot.client_date) || ''),
      time: String((slot && slot.client_time) || ''),
      range: String((slot && slot.client_time) || ''),
    };
  }
  const end = new Date(slot.client_end || slot.end);
  const timeOpts = { hour: 'numeric', minute: '2-digit' };
  const dateOpts = long
    ? { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }
    : { weekday: 'short', month: 'short', day: 'numeric' };
  const time = start.toLocaleTimeString(undefined, timeOpts);
  const range = !Number.isNaN(end.getTime()) && end.getTime() > start.getTime()
    ? `${time}–${end.toLocaleTimeString(undefined, timeOpts)}`
    : time;
  return { date: start.toLocaleDateString(undefined, dateOpts), time, range };
}

/* -------------------------------------------------------------- host side */

function ensureDashboard(userId, { force = false, resetForm = false } = {}) {
  if (!userId) return;
  const key = `dash|${userId}`;
  if (!force && (dashboardLoading || dashboardKey === key)) return;
  const tokenUser = userId;
  const hadRow = !!availability;
  dashboardLoading = true;
  dashboardError = '';
  bookingRequest({ action: 'dashboard' }, { auth: true })
    .then((res) => {
      if (sessionUserId !== tokenUser) return;
      availability = res.availability || null;
      bookings = sortBookingsByDate(
        (Array.isArray(res.bookings) ? res.bookings : []).filter((b) => !isBookingGone(b)),
      );
      setBookingCalendarList(bookings, tokenUser);
      if (!hadRow || resetForm) resetFormFromAvailability(availability);
      dashboardKey = key;
    })
    .catch((err) => {
      if (sessionUserId !== tokenUser) return;
      dashboardError = (err && err.message) || 'Could not load your bookings.';
    })
    .finally(() => {
      if (sessionUserId !== tokenUser) return;
      dashboardLoading = false;
      refresh();
    });
}

function dashboardSnapshot(list) {
  return JSON.stringify((Array.isArray(list) ? list : []).map((b) => ({
    id: b.id,
    ref: b.ref,
    status: b.status,
    starts_at: b.starts_at,
    ends_at: b.ends_at,
    host_date: b.host_date,
    start_min: b.start_min,
    end_min: b.end_min,
    host_name: b.host && b.host.name,
    host_email: b.host && b.host.email,
    client_name: b.client && b.client.name,
    client_email: b.client && b.client.email,
  })));
}

function stopDashboardPoll() {
  if (dashboardPollTimer) clearInterval(dashboardPollTimer);
  dashboardPollTimer = null;
  dashboardPollUser = '';
}

function startDashboardPoll(userId) {
  if (!userId) {
    stopDashboardPoll();
    return;
  }
  if (dashboardPollTimer && dashboardPollUser === userId) return;
  stopDashboardPoll();
  dashboardPollUser = userId;
  dashboardPollTimer = setInterval(() => {
    if (document.hidden) return;
    if (store.get().ui.view !== 'booking' || store.get().ui.bookSlug) return;
    const current = getSession();
    if (!current || !current.user || String(current.user.id) !== String(userId)) {
      stopDashboardPoll();
      return;
    }
    pollDashboard(userId);
  }, 1000);
}

async function pollDashboard(userId) {
  if (dashboardLoading || saving || clearingId || cancellingId || cancelAskId || clearingAll || searching) return;
  if (document.querySelector('.modal-backdrop')) return;
  const tokenUser = userId;
  try {
    const res = await bookingRequest({ action: 'dashboard' }, { auth: true });
    if (sessionUserId !== tokenUser) return;
    if (store.get().ui.view !== 'booking' || store.get().ui.bookSlug) return;
    if (document.querySelector('.modal-backdrop')) return;
    const nextAvailability = res.availability || null;
    const nextBookings = sortBookingsByDate(
      (Array.isArray(res.bookings) ? res.bookings : []).filter((b) => !isBookingGone(b)),
    );
    const availabilityChanged = JSON.stringify(nextAvailability) !== JSON.stringify(availability);
    const bookingsChanged = dashboardSnapshot(nextBookings) !== dashboardSnapshot(bookings);
    if (!availabilityChanged && !bookingsChanged) return;
    const active = document.activeElement;
    const searchFocused = !!(active && active.hasAttribute && active.hasAttribute('data-booking-search'));
    const modeFocused = !!(active && active.hasAttribute && active.hasAttribute('data-booking-search-mode'));
    const focusKey = searchFocused ? '[data-booking-search]' : modeFocused ? '[data-booking-search-mode]' : '';
    const selStart = searchFocused ? active.selectionStart : null;
    const selEnd = searchFocused ? active.selectionEnd : null;
    const hadRow = !!availability;
    availability = nextAvailability;
    bookings = nextBookings;
    setBookingCalendarList(bookings, tokenUser);
    if (!hadRow) resetFormFromAvailability(availability);
    dashboardKey = `dash|${tokenUser}`;
    dashboardError = '';
    refresh();
    if (focusKey) {
      const el = document.querySelector(focusKey);
      if (el) {
        el.focus();
        if (selStart != null && typeof el.setSelectionRange === 'function') {
          try {
            el.setSelectionRange(selStart, selEnd);
          } catch {
            /* ignore selection errors */
          }
        }
      }
    }
  } catch {
    /* Keep the last bookings when a background refresh fails. */
  }
}

function bookingListMarkup(session) {
  const rows = sortBookingsByDate(bookings.filter((b) => !isBookingGone(b)));
  if (!session || !session.user || !rows.length) {
    return `<div class="booking-empty-inline">${icon('calendar')} No confirmed bookings yet. They appear here after a client confirms a slot.</div>`;
  }
  const now = Date.now();
  const upcoming = rows.filter((b) => !isBookingEnded(b, now));
  const expired = rows.filter((b) => isBookingEnded(b, now));
  const item = (b) => {
    const isHost = String(b.host_id) === String(session.user.id);
    const other = isHost ? b.client : b.host;
    const range = formatBookingRange(b);
    const isExpired = isBookingEnded(b, now);
    const isClearing = String(clearingId) === String(b.id);
    const isCancelling = String(cancellingId) === String(b.id);
    const clearTitle = isExpired
      ? 'Remove this expired booking from your list.'
      : 'Remove from your list. Search by ID, email address or date to restore it while it is still upcoming.';
    return `<div class="booking-item ${isExpired ? 'is-expired' : ''}">
      <div class="booking-item-main">
        <div class="booking-item-title">${esc((other && other.name) || 'Tempo user')}
          <span class="booking-role">${isHost ? 'You are the host' : 'You are the client'}</span>
        </div>
        <div class="booking-item-meta">${esc(range.date)}${range.time ? ` · ${esc(range.time)}` : ''}</div>
        ${other && other.email ? `<div class="booking-item-sub">${esc(other.email)}</div>` : ''}
      </div>
      <div class="booking-item-side">
        <div class="booking-item-ref">
          <span>${esc(b.ref || '')}</span>
          <em>${isExpired ? 'Expired' : 'Confirmed'}</em>
        </div>
        <div class="booking-item-actions">
          ${isExpired ? '' : `<button type="button" class="btn btn-sm btn-danger booking-cancel-btn" data-cancel-booking="${esc(b.id)}" ${isCancelling ? 'disabled' : ''} title="Cancel this booking. Both sides get a cancellation email and the slot opens again.">${icon('x')} ${isCancelling ? 'Cancelling…' : 'Cancel'}</button>`}
          <button type="button" class="btn btn-sm btn-ghost booking-clear-btn" data-clear-booking="${esc(b.id)}" ${isClearing || isCancelling ? 'disabled' : ''} title="${clearTitle}">${icon('trash')} ${isClearing ? 'Clearing…' : 'Clear'}</button>
        </div>
      </div>
    </div>`;
  };
  return `<div class="booking-items">${upcoming.map(item).join('')}${expired.map(item).join('')}</div>`;
}

function hostMarkup(session) {
  const title = pageHead({
    eyebrow: 'Booking links',
    title: 'Bookings',
    subtitle: 'Share open times and receive confirmed bookings from clients',
    actions: '',
  });
  if (!session || !session.user) {
    return `<section class="page page-booking">
      ${title}
      <div class="card empty-state booking-empty">
        ${icon('calendar')}
        <h2>Sign in to share booking times</h2>
        <p>Create an account or log in to set your weekly hours, generate your link and receive bookings.</p>
        <button type="button" class="btn btn-primary" data-booking-signin>${icon('logout')} Log in or sign up</button>
      </div>
    </section>`;
  }
  if (dashboardLoading && !availability && !dashboardKey) {
    return `<section class="page page-booking">
      ${title}
      <div class="card booking-loading">${icon('clock')} Loading your booking settings…</div>
    </section>`;
  }
  if (dashboardError && !availability && !dashboardKey) {
    return `<section class="page page-booking">
      ${title}
      <div class="card booking-empty">
        ${icon('alert')}
        <p>${esc(dashboardError)}</p>
        <button type="button" class="btn" data-booking-retry>${icon('reset')} Try again</button>
      </div>
    </section>`;
  }

  const hasLink = !!(availability && availability.slug);
  const hasVisibleBookings = bookings.some((b) => !isBookingGone(b));
  const url = hasLink ? linkFor(availability.slug) : '';
  const dayButtons = DAY_NAMES.map((day, index) => {
    const on = form.weekdays.includes(index);
    return `<label class="booking-day ${on ? 'is-on' : ''}" title="${esc(day)}">
      <input type="checkbox" data-booking-day="${index}" ${on ? 'checked' : ''}>
      <span>${esc(day.slice(0, 3))}</span>
    </label>`;
  }).join('');
  const slotOptions = [15, 30, 45, 60, 90, 120]
    .map((m) => `<option value="${m}" ${Number(form.slot_minutes) === m ? 'selected' : ''}>${m} minutes</option>`)
    .join('');
  const searchType = searchMode === 'email' ? 'email' : searchMode === 'date' ? 'date' : 'text';
  const searchPlaceholder = searchMode === 'email' ? 'name@example.com' : searchMode === 'date' ? '' : 'Booking ID (for example BK-72BDA436)';
  const searchLabel = searchMode === 'email' ? 'Email address' : searchMode === 'date' ? 'Booking date' : 'Booking ID';

  return `<section class="page page-booking">
    ${title}
    <div class="booking-grid">
      <div class="card booking-card">
        <div class="card-head"><h2>${icon('calendar')} Weekly availability</h2></div>
        <form class="form booking-form" id="booking-availability-form" novalidate>
          <div class="field">
            <span class="field-label">Bookable days</span>
            <div class="booking-days">${dayButtons}</div>
          </div>
          <div class="form-grid">
            <label class="field">
              <span class="field-label">Start time</span>
              <input class="input" type="time" step="900" data-booking-time="start" value="${timeInputValue(form.start_min)}">
            </label>
            <label class="field">
              <span class="field-label">End time</span>
              <input class="input" type="time" step="900" data-booking-time="end" value="${timeInputValue(form.end_min)}">
            </label>
          </div>
          <div class="form-grid">
            <label class="field">
              <span class="field-label">Slot duration</span>
              <select class="select" data-booking-slot>${slotOptions}</select>
            </label>
            <div class="field">
              <span class="field-label">Your time zone</span>
              <div class="booking-tz">${esc(localTz)}</div>
            </div>
          </div>
          <p class="form-row-note">Clients see open times in their own time zone. Tempo removes your personal events and confirmed bookings from the open slots automatically.</p>
          <div class="inline-actions">
            <button type="submit" class="btn btn-primary" data-save-availability ${saving ? 'disabled' : ''}>${saving ? 'Saving…' : `${icon('check')} Save availability`}</button>
          </div>
        </form>
      </div>

      <div class="card booking-card">
        <div class="card-head"><h2>${icon('external')} Your booking link</h2></div>
        ${hasLink
          ? `<p class="settings-note">Share this link with clients. They must log in or create an account before they confirm a slot. The link never expires. When you update your availability, this same link shows the new times.</p>
             <div class="booking-link-row">
               <input class="input booking-link-value" type="text" readonly tabindex="-1" value="${esc(url)}" data-booking-link aria-label="Booking link (read only)">
               <button type="button" class="btn btn-primary booking-copy-btn" data-copy-link>${icon('copy')} Copy link</button>
             </div>`
          : `<p class="settings-note">Save your availability and generate one unique link for your account. Tempo copies the link to your clipboard. The link never expires and updates when you change your availability.</p>
             <button type="button" class="btn btn-primary booking-copy-btn" data-generate-link ${saving ? 'disabled' : ''}>${icon('copy')} Generate & copy booking link</button>`}
      </div>

      <div class="card booking-card booking-wide">
        <div class="card-head booking-card-head">
          <h2>${icon('tasks')} Confirmed bookings</h2>
          <div class="booking-card-actions">
            <button type="button" class="btn btn-sm btn-primary booking-clear-all-btn" data-clear-all-bookings ${clearingAll || !hasVisibleBookings ? 'disabled' : ''} title="Remove all bookings from your list. Search by ID, email address or date to restore one while it is still upcoming.">${icon('trash')} ${clearingAll ? 'Clearing…' : 'Clear all'}</button>
            <button type="button" class="btn btn-sm btn-ghost" data-refresh-bookings>${icon('reset')} Refresh</button>
          </div>
        </div>
        <form class="booking-search" id="booking-search-form" novalidate>
          <div class="booking-search-row">
            <select class="select booking-search-mode" data-booking-search-mode aria-label="Search bookings by">
              <option value="id" ${searchMode === 'id' ? 'selected' : ''}>Booking ID</option>
              <option value="email" ${searchMode === 'email' ? 'selected' : ''}>Email address</option>
              <option value="date" ${searchMode === 'date' ? 'selected' : ''}>Date</option>
            </select>
            <div class="booking-search-field">
              <input class="input" type="${searchType}" data-booking-search placeholder="${esc(searchPlaceholder)}" aria-label="${searchLabel}" value="${esc(searchQuery)}" autocomplete="off" spellcheck="false">
              <button type="button" class="booking-search-clear" data-clear-booking-search aria-label="Clear search" title="Clear search"${searchQuery ? '' : ' hidden'}>${icon('x')}</button>
            </div>
            <button type="submit" class="btn" data-search-booking ${searching ? 'disabled' : ''}>${icon('search')} ${searching ? 'Searching…' : 'Search'}</button>
          </div>
          <p class="form-row-note">Search by booking ID, email address or date. Cleared a booking by mistake? Search it to restore it while the booking date is still upcoming.</p>
          ${searchError ? `<p class="form-error">${esc(searchError)}</p>` : ''}
        </form>
        ${bookingListMarkup(session)}
      </div>
    </div>
  </section>`;
}

async function saveAvailability(copyAfter = false) {
  if (saving) return;
  if (!form.weekdays.length) {
    toast('Pick at least one bookable day.', { type: 'warn' });
    return;
  }
  if (!(form.end_min > form.start_min)) {
    toast('End time must be after start time.', { type: 'warn' });
    return;
  }
  if (form.end_min - form.start_min < form.slot_minutes) {
    toast('Working hours are too short for that slot.', { type: 'warn' });
    return;
  }
  saving = true;
  refresh();
  try {
    const res = await bookingRequest({
      action: 'save-availability',
      weekdays: form.weekdays,
      start_min: form.start_min,
      end_min: form.end_min,
      slot_minutes: form.slot_minutes,
      timezone: localTz,
    }, { auth: true });
    availability = res.availability || availability;
    resetFormFromAvailability(availability);
    if (sessionUserId) dashboardKey = `dash|${sessionUserId}`;
    saving = false;
    refresh();
    toast(copyAfter ? 'Booking link is ready' : 'Availability saved', { type: 'success' });
    if (copyAfter && availability && availability.slug) {
      const url = linkFor(availability.slug);
      setTimeout(() => {
        copyLink(url, document.querySelector('[data-copy-link]'));
      }, 30);
    }
  } catch (err) {
    saving = false;
    refresh();
    toast((err && err.message) || 'Could not save your availability.', { type: 'warn' });
  }
}

async function copyLink(text, btn) {
  if (!text) return;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    ok = false;
  }
  if (!ok) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
  }
  if (ok) {
    if (btn) {
      btn.classList.add('is-copied');
      btn.innerHTML = `${icon('check')} Copied!`;
      const label = btn.hasAttribute('data-generate-link') ? 'Generate & copy booking link' : 'Copy link';
      setTimeout(() => {
        if (!btn.isConnected) return;
        btn.classList.remove('is-copied');
        btn.innerHTML = `${icon('copy')} ${label}`;
      }, 1800);
    }
    toast('Booking link copied to clipboard', { type: 'success' });
  } else {
    const input = document.querySelector('[data-booking-link]');
    if (input) {
      input.focus();
      input.select();
    }
    toast('Press Ctrl/Cmd+C to copy your booking link', { type: 'info', duration: 5000 });
  }
}

async function clearBooking(id) {
  if (!id || clearingId || cancellingId) return;
  clearingId = String(id);
  refresh();
  try {
    await bookingRequest({ action: 'clear-booking', id: String(id) }, { auth: true });
    bookings = bookings.filter((b) => String(b.id) !== String(id));
    setBookingCalendarList(bookings, sessionUserId);
    toast('Booking cleared from your list. Search by ID, email address or date to restore it.', { type: 'success', duration: 5000 });
  } catch (err) {
    toast((err && err.message) || 'Could not clear this booking.', { type: 'warn' });
  } finally {
    clearingId = '';
    dashboardKey = '';
    refresh();
  }
}

async function cancelBooking(id) {
  if (!id || cancellingId || clearingId || cancelAskId) return;
  const booking = bookings.find((b) => String(b.id) === String(id));
  if (!booking) return;
  cancelAskId = String(id);
  let ok = false;
  try {
    const isHost = String(booking.host_id) === String(sessionUserId);
    const other = isHost ? booking.client : booking.host;
    const range = formatBookingRange(booking);
    const when = [range.date, range.time].filter(Boolean).join(' at ');
    ok = await confirmDialog({
      title: 'Cancel this booking?',
      message: `Booking ${esc(booking.ref || 'this booking')} with ${esc((other && other.name) || 'the other side')}${when ? ` on ${esc(when)}` : ''} will be cancelled and the slot opens again. Both sides get a cancellation email. This cannot be undone.`,
      confirmText: 'Cancel booking',
      cancelText: 'Keep booking',
      danger: true,
    });
  } finally {
    cancelAskId = '';
  }
  if (!ok) return;
  cancellingId = String(id);
  refresh();
  try {
    const res = await bookingRequest({ action: 'cancel-booking', id: String(id) }, { auth: true });
    bookings = bookings.filter((b) => String(b.id) !== String(id));
    setBookingCalendarList(bookings, sessionUserId);
    const mail = (res && res.emails) || {};
    toast(mail.sender && mail.receiver
      ? 'Booking cancelled. Cancellation emails are on their way to both sides.'
      : 'Booking cancelled. A cancellation email may be delayed.', { type: 'success', duration: 5000 });
  } catch (err) {
    toast((err && err.message) || 'Could not cancel this booking.', { type: 'warn' });
  } finally {
    cancellingId = '';
    dashboardKey = '';
    refresh();
  }
}

async function clearAllBookings() {
  if (clearingAll || !bookings.length) return;
  clearingAll = true;
  refresh();
  try {
    await bookingRequest({ action: 'clear-all-bookings' }, { auth: true });
    bookings = [];
    searchError = '';
    setBookingCalendarList([], sessionUserId);
    toast('All bookings cleared from your list. Search by ID, email address or date to restore one while it is still upcoming.', { type: 'success', duration: 6000 });
  } catch (err) {
    toast((err && err.message) || 'Could not clear your bookings.', { type: 'warn' });
  } finally {
    clearingAll = false;
    dashboardKey = '';
    refresh();
  }
}

async function searchBooking() {
  if (searching) return;
  const query = searchQuery.trim();
  if (!query) {
    searchError = searchMode === 'email' ? 'Enter an email address.' : searchMode === 'date' ? 'Choose a date.' : 'Enter a booking ID.';
    refresh();
    return;
  }
  if (searchMode === 'email' && !/^[^\s@]+@[^\s@]+$/.test(query)) {
    searchError = 'Enter a valid email address.';
    refresh();
    return;
  }
  searching = true;
  searchError = '';
  refresh();
  try {
    const res = await bookingRequest({
      action: 'search-booking',
      query,
      mode: searchMode,
      id: searchMode === 'id' ? query : undefined,
      tz: localTz,
    }, { auth: true });
    const foundList = Array.isArray(res.bookings) ? res.bookings : (res.booking ? [res.booking] : []);
    if (!foundList.length) {
      searchError = searchMode === 'email'
        ? 'No booking found with that email address.'
        : searchMode === 'date'
          ? 'No booking found on that date.'
          : 'No booking found with that ID.';
    } else {
      let restoredCount = 0;
      for (const found of foundList) {
        const exists = bookings.some((b) => String(b.id) === String(found.id));
        if (!exists) {
          bookings = sortBookingsByDate([...bookings, found]);
          restoredCount += 1;
        }
      }
      setBookingCalendarList(bookings, sessionUserId);
      if (restoredCount > 0) {
        const label = restoredCount === 1 ? 'booking' : 'bookings';
        toast(searchMode === 'id' ? 'Booking restored to your list.' : `${restoredCount} ${label} restored to your list.`, { type: 'success' });
      } else if (searchMode === 'id') {
        toast('This booking is already in your list.', { type: 'info' });
      } else {
        const label = foundList.length === 1 ? 'booking' : 'bookings';
        toast(`Found ${foundList.length} matching ${label} in your list.`, { type: 'info' });
      }
      searchQuery = '';
    }
  } catch (err) {
    searchError = (err && err.message) || 'Could not find that booking.';
  } finally {
    searching = false;
    refresh();
  }
}

function mountHost(root, session) {
  root.querySelector('[data-booking-signin]')?.addEventListener('click', () => {
    openAuthModal('login', '', 'Log in or create an account to share booking times.');
  });
  if (!session || !session.user) return;

  root.querySelector('[data-booking-retry]')?.addEventListener('click', () => {
    dashboardKey = '';
    refresh();
  });

  root.querySelectorAll('[data-booking-day]').forEach((box) => {
    box.addEventListener('change', () => {
      const day = Number(box.dataset.bookingDay);
      if (box.checked) {
        if (!form.weekdays.includes(day)) form.weekdays.push(day);
      } else {
        form.weekdays = form.weekdays.filter((d) => d !== day);
      }
      form.weekdays.sort((a, b) => a - b);
      box.closest('.booking-day')?.classList.toggle('is-on', box.checked);
    });
  });
  root.querySelectorAll('[data-booking-time]').forEach((input) => {
    input.addEventListener('change', () => {
      const value = parseTimeValue(input.value);
      if (value == null) return;
      if (input.dataset.bookingTime === 'start') form.start_min = value;
      else form.end_min = value;
    });
  });
  root.querySelector('[data-booking-slot]')?.addEventListener('change', (e) => {
    form.slot_minutes = Number(e.target.value) || 30;
  });
  root.querySelector('#booking-availability-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    saveAvailability(false);
  });
  root.querySelector('[data-generate-link]')?.addEventListener('click', () => {
    saveAvailability(true);
  });
  root.querySelector('[data-copy-link]')?.addEventListener('click', (e) => {
    if (!availability || !availability.slug) return;
    copyLink(linkFor(availability.slug), e.currentTarget);
  });
  root.querySelector('[data-refresh-bookings]')?.addEventListener('click', () => {
    if (!sessionUserId) return;
    ensureDashboard(sessionUserId, { force: true });
    refresh();
  });
  root.querySelector('[data-booking-search-mode]')?.addEventListener('change', (e) => {
    const value = String(e.target.value || 'id');
    searchMode = ['id', 'email', 'date'].includes(value) ? value : 'id';
    searchQuery = '';
    searchError = '';
    refresh();
  });
  const searchInput = root.querySelector('[data-booking-search]');
  const searchClear = root.querySelector('[data-clear-booking-search]');
  const syncSearchClear = () => {
    if (searchClear) searchClear.hidden = !searchInput || !searchInput.value;
  };
  searchInput?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    if (searchError) searchError = '';
    syncSearchClear();
  });
  searchClear?.addEventListener('click', () => {
    searchQuery = '';
    searchError = '';
    if (searchInput) {
      searchInput.value = '';
      searchInput.focus();
    }
    syncSearchClear();
    root.querySelector('.booking-search .form-error')?.remove();
  });
  root.querySelector('#booking-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    searchBooking();
  });
  root.querySelectorAll('[data-clear-booking]').forEach((btn) => {
    btn.addEventListener('click', () => clearBooking(btn.dataset.clearBooking));
  });
  root.querySelectorAll('[data-cancel-booking]').forEach((btn) => {
    btn.addEventListener('click', () => cancelBooking(btn.dataset.cancelBooking));
  });
  root.querySelector('[data-clear-all-bookings]')?.addEventListener('click', clearAllBookings);
}

/* ------------------------------------------------------------ client side */

function ensureClient(slug, userId) {
  const requestDate = clientDate || '';
  const key = `${slug}|${requestDate}|${userId ? 'in' : 'out'}`;
  if (clientLoading || clientKey === key) return;
  clientLoading = true;
  clientError = '';
  const seq = ++clientSeq;
  bookingRequest({ action: 'availability', slug, date: requestDate, tz: localTz })
    .then((res) => {
      if (seq !== clientSeq) return;
      clientHost = res.host || null;
      hostToday = res.host_today || '';
      clientDate = res.date || clientDate || '';
      slots = Array.isArray(res.slots) ? res.slots : [];
      slotMinutes = Number(res.slot_minutes) || 30;

      const pending = readPending();
      if (pending && pending.slug === slug && pending.date === clientDate) {
        const found = slots.find((s) => Number(s.host_start_min) === Number(pending.start_min));
        if (userId) {
          if (found) {
            selectedStart = Number(found.host_start_min);
            clearPending();
            toast('Your slot is back. Press Confirm booking to finish.', { type: 'info', duration: 5000 });
          } else {
            selectedStart = null;
            clearPending();
            toast('That slot is no longer open. Choose another time.', { type: 'warn', duration: 5000 });
          }
        } else {
          selectedStart = found ? Number(found.host_start_min) : null;
        }
      } else if (selectedStart != null) {
        const stillThere = slots.some((s) => Number(s.host_start_min) === Number(selectedStart));
        if (!stillThere) selectedStart = null;
      }
      clientKey = `${slug}|${clientDate}|${userId ? 'in' : 'out'}`;
    })
    .catch((err) => {
      if (seq !== clientSeq) return;
      clientError = (err && err.message) || 'Could not load open times. Try again.';
      clientKey = key;
    })
    .finally(() => {
      if (seq !== clientSeq) return;
      clientLoading = false;
      refresh();
    });
}

function currentSlot() {
  if (selectedStart == null) return null;
  return slots.find((s) => Number(s.host_start_min) === Number(selectedStart)) || null;
}

function selectedPanelMarkup(session) {
  if (confirmed) {
    const range = formatBookingRange(confirmed);
    const emails = confirmed._emails || {};
    const mailNote = (emails.sender || emails.receiver)
      ? 'Confirmation emails are on their way to both of you.'
      : 'Booking saved. The confirmation email may be delayed.';
    return `<div class="booking-confirmed">
      <div class="booking-confirmed-icon">${icon('check')}</div>
      <h3>Booking confirmed</h3>
      <p class="booking-confirmed-ref">Reference: <strong>${esc(confirmed.ref || '')}</strong></p>
      <div class="booking-summary">
        <div><span>Host</span><strong>${esc((confirmed.host && confirmed.host.name) || 'Tempo host')}</strong></div>
        <div><span>Date</span><strong>${esc(range.date)}</strong></div>
        <div><span>Time</span><strong>${esc(range.time)}</strong></div>
      </div>
      <p class="form-row-note">${esc(mailNote)} Your booking is saved in your Bookings tab.</p>
      <button type="button" class="btn btn-primary btn-block" data-clear-confirm>${icon('calendar')} Book another time</button>
      <button type="button" class="btn btn-ghost btn-block" data-return-dashboard>${icon('arrowRight')} Return to booking dashboard</button>
    </div>`;
  }

  const slot = currentSlot();
  if (!slot) {
    return `<div class="booking-empty-inline">${icon('clock')} Pick an open time to continue.</div>`;
  }

  const when = formatSlotLocal(slot, { long: true });
  const summary = `<div class="booking-summary">
    <div><span>Host</span><strong>${esc((clientHost && clientHost.name) || 'Tempo host')}</strong></div>
    <div><span>Date</span><strong>${esc(when.date)}</strong></div>
    <div><span>Time</span><strong>${esc(when.range)}</strong></div>
  </div>`;

  if (!session || !session.user) {
    return `<div class="booking-selected">
      <div class="booking-selected-label">Selected time</div>
      ${summary}
      <p class="form-row-note">Your choice is saved while you sign in. You will come back to it in this same page.</p>
      <button type="button" class="btn btn-primary btn-block" data-booking-auth>${icon('logout')} Log in or sign up to confirm</button>
    </div>`;
  }
  if (clientHost && String(session.user.id) === String(clientHost.id)) {
    return `<div class="booking-selected">
      <div class="booking-selected-label">Your own booking link</div>
      ${summary}
      <p class="form-row-note">This is the link you share with clients. Open it in a private window or send it to a client to test a booking.</p>
    </div>`;
  }
  return `<div class="booking-selected">
    <div class="booking-selected-label">Selected time</div>
    ${summary}
    ${confirmError ? `<p class="form-error">${esc(confirmError)}</p>` : ''}
    <p class="form-row-note">Both you and ${esc((clientHost && clientHost.name) || 'the host')} will get a confirmation email.</p>
    <button type="button" class="btn btn-primary btn-block" data-confirm-booking ${confirming ? 'disabled' : ''}>${confirming ? 'Confirming…' : `${icon('check')} Confirm booking`}</button>
    <button type="button" class="btn btn-ghost btn-block" data-cancel-selection>Choose another time</button>
  </div>`;
}

function sharedMarkup(session, slug) {
  if (clientLoading && !clientHost && !clientError) {
    return `<section class="page page-booking">
      ${pageHead({ eyebrow: 'Book a time', title: 'Booking', subtitle: 'Loading open times', actions: '' })}
      <div class="card booking-loading">${icon('clock')} Loading open times…</div>
    </section>`;
  }
  if (clientError && !clientHost) {
    return `<section class="page page-booking">
      ${pageHead({ eyebrow: 'Book a time', title: 'Booking', subtitle: 'Open a shareable booking link', actions: '' })}
      <div class="card booking-empty">
        ${icon('alert')}
        <p>${esc(clientError)}</p>
        <button type="button" class="btn" data-retry-booking>${icon('reset')} Try again</button>
      </div>
    </section>`;
  }

  const host = clientHost || { name: 'Tempo host', avatar_url: '', timezone: 'UTC' };
  const slotButtons = slots.map((slot) => {
    const active = selectedStart != null && Number(slot.host_start_min) === Number(selectedStart);
    const when = formatSlotLocal(slot);
    return `<button type="button" class="booking-slot ${active ? 'is-selected' : ''}" data-slot-start="${slot.host_start_min}">
      <strong>${esc(when.time)}</strong>
      <span>${esc(when.date)}</span>
    </button>`;
  }).join('');

  const slotsHtml = clientLoading
    ? `<div class="booking-loading booking-loading-sm">${icon('clock')} Loading open times…</div>`
    : slots.length
      ? `<div class="booking-slots">${slotButtons}</div>`
      : `<div class="booking-empty-inline">${icon('calendar')} No open times on this date. Try another date.</div>`;

  const dateValue = clientDate || '';
  const minDate = hostToday || undefined;
  return `<section class="page page-booking page-booking-client">
    ${pageHead({
      eyebrow: 'Book a time',
      title: `Book with ${host.name || 'Tempo host'}`,
      subtitle: 'Times are converted to your local time. Both sides must be signed in to confirm.',
      actions: session && session.user ? `<span class="booking-signed-in">${icon('check')} Signed in as ${esc(session.user.display_name || session.user.email || 'Tempo user')}</span>` : '',
    })}
    <div class="booking-grid booking-grid-client">
      <div class="card booking-card">
        <div class="booking-host-head">
          ${avatarMarkup(host.avatar_url)}
          <div>
            <strong>${esc(host.name || 'Tempo host')}</strong>
            <small>Open times are shown in your local time.</small>
          </div>
        </div>
        <label class="field booking-date-field">
          <span class="field-label">Choose a date</span>
          <input class="input" type="date" data-booking-date value="${esc(dateValue)}" ${minDate ? `min="${esc(minDate)}"` : ''}>
        </label>
        <div class="field">
          <span class="field-label">Open times in your local time</span>
          ${slotsHtml}
        </div>
        <p class="form-row-note">Slots already booked or blocked by the host's personal events are hidden.</p>
      </div>
      <div class="card booking-card booking-confirm-card">
        <div class="card-head"><h2>${icon('clock')} Your booking</h2></div>
        ${selectedPanelMarkup(session)}
      </div>
    </div>
  </section>`;
}

function handleBookingAuthSuccess() {
  const pending = readPending();
  if (pending && pending.slug === activeSlug) {
    clientDate = pending.date || clientDate;
  }
  clientKey = '';
  refresh();
}

function openBookingAuth(notice) {
  openAuthModal('login', '', notice || 'Log in or create an account to confirm your slot. Your choice is saved.', {
    onSuccess: handleBookingAuthSuccess,
  });
}

function mountShared(root, session, slug) {
  root.querySelector('[data-retry-booking]')?.addEventListener('click', () => {
    clientKey = '';
    clientError = '';
    refresh();
  });
  root.querySelector('[data-booking-date]')?.addEventListener('change', (e) => {
    const value = e.target.value;
    if (!value) return;
    clientDate = value;
    selectedStart = null;
    confirmed = null;
    confirmError = '';
    clearPending();
    clientKey = '';
    refresh();
  });
  root.querySelectorAll('[data-slot-start]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const start = Number(btn.dataset.slotStart);
      const slot = slots.find((s) => Number(s.host_start_min) === start);
      if (!slot) return;
      selectedStart = start;
      confirmed = null;
      confirmError = '';
      const current = getSession();
      if (!current || !current.user) {
        writePending({
          slug,
          date: clientDate,
          start_min: start,
          end_min: slot.host_end_min,
          label: slot.client_time,
          created_at: Date.now(),
        });
        refresh();
        openBookingAuth('Log in or create an account to confirm this slot. Your choice is saved.');
      } else {
        clearPending();
        refresh();
      }
    });
  });
  root.querySelector('[data-booking-auth]')?.addEventListener('click', () => {
    const slot = currentSlot();
    if (!slot) return;
    writePending({
      slug,
      date: clientDate,
      start_min: Number(slot.host_start_min),
      end_min: slot.host_end_min,
      label: slot.client_time,
      created_at: Date.now(),
    });
    openBookingAuth('Log in or create an account to confirm this slot. Your choice is saved.');
  });
  root.querySelector('[data-confirm-booking]')?.addEventListener('click', async () => {
    if (confirming) return;
    const slot = currentSlot();
    if (!slot) return;
    const current = getSession();
    if (!current || !current.user) {
      openBookingAuth('Log in or create an account to confirm this slot. Your choice is saved.');
      return;
    }
    confirming = true;
    confirmError = '';
    refresh();
    try {
      const res = await bookingRequest({
        action: 'reserve',
        slug,
        date: clientDate,
        start_min: Number(slot.host_start_min),
        tz: localTz,
      }, { auth: true });
      confirmed = { ...(res.booking || {}), _emails: res.emails || {} };
      selectedStart = null;
      clearPending();
      clientKey = '';
      dashboardKey = '';
      refreshBookingCalendar();
      toast('Booking confirmed', { type: 'success' });
    } catch (err) {
      confirmError = (err && err.message) || 'Could not confirm the booking. Try again.';
      toast(confirmError, { type: 'warn', duration: 5000 });
      if (err && err.status === 409) clientKey = '';
    } finally {
      confirming = false;
      refresh();
    }
  });
  root.querySelector('[data-cancel-selection]')?.addEventListener('click', () => {
    selectedStart = null;
    confirmError = '';
    clearPending();
    refresh();
  });
  root.querySelector('[data-clear-confirm]')?.addEventListener('click', () => {
    confirmed = null;
    selectedStart = null;
    confirmError = '';
    refresh();
  });
  root.querySelector('[data-return-dashboard]')?.addEventListener('click', () => {
    confirmed = null;
    selectedStart = null;
    confirmError = '';
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('book');
      window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
    } catch {
      /* ignore URL errors */
    }
    store.setUi({ view: 'booking', bookSlug: '' });
  });
}

/* ------------------------------------------------------------------- view */

export function renderBooking(root, state) {
  const session = getSession();
  const userId = session && session.user ? String(session.user.id) : '';
  const slug = String(state.ui.bookSlug || '').trim().toLowerCase();

  if (slug !== activeSlug) {
    activeSlug = slug;
    clientKey = '';
    clientLoading = false;
    clientError = '';
    clientHost = null;
    clientDate = '';
    hostToday = '';
    slots = [];
    selectedStart = null;
    confirming = false;
    confirmError = '';
    confirmed = null;
    clientSeq += 1;
  }
  if (userId !== sessionUserId) {
    sessionUserId = userId;
    dashboardKey = '';
    dashboardLoading = false;
    dashboardError = '';
    availability = null;
    bookings = [];
    clearingId = '';
    cancellingId = '';
    cancelAskId = '';
    clearingAll = false;
    searching = false;
    searchMode = 'id';
    searchQuery = '';
    searchError = '';
    resetFormFromAvailability(null);
    clientKey = '';
    clientLoading = false;
    clientError = '';
    clientSeq += 1;
    if (!slug) clientDate = '';
  }

  if (slug) {
    stopDashboardPoll();
    ensureClient(slug, userId);
    root.innerHTML = sharedMarkup(session, slug);
    mountShared(root, session, slug);
  } else {
    ensureDashboard(userId);
    root.innerHTML = hostMarkup(session);
    mountHost(root, session);
    if (userId) startDashboardPoll(userId);
    else stopDashboardPoll();
  }
}

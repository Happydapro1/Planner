// Tempo booking service: host availability, open slots, reservations and confirmation emails.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || 'https://pmnhsancjmkmtdotdejt.supabase.co').replace(/\/$/, '');
function resolveServiceKey() {
  const candidates = [];
  const rawKeys = Deno.env.get('SUPABASE_SECRET_KEYS') || '';
  if (rawKeys) {
    try {
      const parsed = JSON.parse(rawKeys);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.default === 'string') candidates.push(parsed.default);
        for (const value of Object.values(parsed)) {
          if (typeof value === 'string') candidates.push(value);
        }
      }
    } catch {
      /* ignore malformed environment JSON */
    }
  }
  candidates.push(
    Deno.env.get('TEMPO_SERVICE_KEY'),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    Deno.env.get('SUPABASE_SECRET_KEY'),
  );
  return candidates.find((key) => key && !key.startsWith('sb_publishable_')) || '';
}
const SERVICE_KEY = resolveServiceKey();
const SERVICE_KEY_IS_OPAQUE = SERVICE_KEY.startsWith('sb_');
function serviceHeaders(extra = {}) {
  const headers = { ...extra, apikey: SERVICE_KEY };
  if (!SERVICE_KEY_IS_OPAQUE) headers.Authorization = `Bearer ${SERVICE_KEY}`;
  return headers;
}

const EMAILJS_BOOKING_SERVICE_ID = Deno.env.get('EMAILJS_BOOKING_SERVICE_ID') || 'service_4nu9w1a';
const EMAILJS_BOOKING_TO_RECEIVER_TEMPLATE_ID = Deno.env.get('EMAILJS_BOOKING_TO_RECEIVER_TEMPLATE_ID') || 'template_fhelvqi';
const EMAILJS_BOOKING_TO_SENDER_TEMPLATE_ID = Deno.env.get('EMAILJS_BOOKING_TO_SENDER_TEMPLATE_ID') || 'template_hk1vzeb';
const EMAILJS_BOOKING_PUBLIC_KEY = Deno.env.get('EMAILJS_BOOKING_PUBLIC_KEY') || 'N40cfkewl3imyzd4f';
const EMAILJS_BOOKING_PRIVATE_KEY = Deno.env.get('EMAILJS_BOOKING_PRIVATE_KEY') || '';
/* Second EmailJS account for booking cancellation emails. */
const EMAILJS_CANCEL_SERVICE_ID = Deno.env.get('EMAILJS_CANCEL_SERVICE_ID') || 'service_wgh60va';
const EMAILJS_CANCEL_TO_RECEIVER_TEMPLATE_ID = Deno.env.get('EMAILJS_CANCEL_TO_RECEIVER_TEMPLATE_ID') || 'template_c5webff';
const EMAILJS_CANCEL_TO_SENDER_TEMPLATE_ID = Deno.env.get('EMAILJS_CANCEL_TO_SENDER_TEMPLATE_ID') || 'template_dfd0stn';
const EMAILJS_CANCEL_PUBLIC_KEY = Deno.env.get('EMAILJS_CANCEL_PUBLIC_KEY') || 'XJejvmzGodu4EdfI9';
const EMAILJS_CANCEL_PRIVATE_KEY = Deno.env.get('EMAILJS_CANCEL_PRIVATE_KEY') || '';
const APP_URL = Deno.env.get('TEMPO_APP_URL') || 'https://planner-omega-five.vercel.app/';
const APP_ORIGIN = (() => {
  try { return new URL(APP_URL).origin; } catch { return 'https://planner-omega-five.vercel.app'; }
})();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^[a-z0-9-]{2,64}$/;
const SLOT_OPTIONS = [15, 30, 45, 60, 90, 120];
const EXPIRE_AFTER_MS = 24 * 60 * 60 * 1000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}
function fail(error, status = 400) {
  return json({ error }, status);
}
async function sb(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: serviceHeaders({
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
    }),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  return { ok: res.ok, status: res.status, data };
}
async function requireUser(req) {
  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  return user && user.id ? user : null;
}
function userName(user) {
  const md = (user && user.user_metadata) || {};
  const email = String((user && user.email) || '').trim();
  let name = md.display_name || md.full_name || md.name || (email ? email.split('@')[0] : '');
  name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  return name || 'Tempo user';
}
async function getProfile(userId) {
  const res = await sb(`/rest/v1/profiles?select=id,email,display_name,avatar_url&id=eq.${encodeURIComponent(userId)}&limit=1`);
  let row = res.ok && Array.isArray(res.data) ? res.data[0] : null;
  if (!row) {
    try {
      const admin = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        headers: serviceHeaders(),
      });
      if (admin.ok) {
        const u = await admin.json();
        row = {
          id: userId,
          email: String(u.email || ''),
          display_name: userName(u),
          avatar_url: String((u.user_metadata && u.user_metadata.avatar_url) || ''),
        };
      }
    } catch {
      /* use a safe fallback below */
    }
  }
  return row || { id: userId, email: '', display_name: 'Tempo user', avatar_url: '' };
}

/* -------------------------------------------------------------- calendar */

function validTimeZone(tz) {
  const value = String(tz || '').trim();
  if (!value || value.length > 80) return '';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return value;
  } catch {
    return '';
  }
}
function parseDateKey(value) {
  const text = String(value || '').trim();
  if (!DATE_RE.test(text)) return '';
  const [y, m, d] = text.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return '';
  return text;
}
function weekdayOf(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const map = {};
  for (const p of parts) if (p.type !== 'literal') map[p.type] = Number(p.value);
  if (map.hour === 24) map.hour = 0;
  return map;
}
function localDateKey(date, timeZone) {
  try {
    const p = zonedParts(date, validTimeZone(timeZone) || 'UTC');
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
/** Turn a host wall-clock date and minute value into a UTC Date. */
function zonedTimeToUtc(dateKey, minutes, timeZone) {
  const tz = validTimeZone(timeZone) || 'UTC';
  const [y, m, d] = dateKey.split('-').map(Number);
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  const wanted = Date.UTC(y, m - 1, d, h, min, 0, 0);
  let utc = wanted;
  for (let i = 0; i < 5; i += 1) {
    const p = zonedParts(new Date(utc), tz);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const diff = wanted - shown;
    if (diff === 0) break;
    utc += diff;
  }
  return new Date(utc);
}
function formatDateInZone(date, timeZone) {
  const tz = validTimeZone(timeZone) || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}
function formatTimeInZone(date, timeZone) {
  const tz = validTimeZone(timeZone) || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: 'numeric', minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

/* ------------------------------------------------------------------ slug */

function baseSlug(name) {
  const text = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return text || 'host';
}
function randomSuffix(length = 6) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = '';
  for (let i = 0; i < length; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}
function bookingRef(id) {
  const clean = String(id || '').replace(/-/g, '').toUpperCase();
  return `BK-${clean.slice(0, 8) || 'BOOKING'}`;
}
function normalizeBookingId(value) {
  const text = String(value || '').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) {
    return { column: 'id', value: text.toLowerCase() };
  }
  const compact = text
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/^BK[-_]?/, '')
    .replace(/[^A-F0-9]/g, '');
  if (/^[A-F0-9]{8}$/.test(compact)) return { column: 'booking_ref', value: `BK-${compact}` };
  return null;
}
async function findBookingForUser(value, userId) {
  const normalized = normalizeBookingId(value);
  if (!normalized) return null;
  const res = await sb(`/rest/v1/booking_reservations?select=*&${normalized.column}=eq.${encodeURIComponent(normalized.value)}&limit=1`);
  if (!res.ok || !Array.isArray(res.data)) return null;
  const row = res.data[0] || null;
  if (!row) return null;
  if (String(row.host_id) !== String(userId) && String(row.client_id) !== String(userId)) return null;
  return row;
}
function isExpiredBooking(row) {
  const endsAt = new Date(row && row.ends_at).getTime();
  return !Number.isFinite(endsAt) || endsAt <= Date.now();
}
function expirationCutoffIso() {
  return new Date(Date.now() - EXPIRE_AFTER_MS).toISOString();
}
async function purgeExpiredBookings() {
  const cutoff = encodeURIComponent(expirationCutoffIso());
  const res = await sb(`/rest/v1/booking_reservations?ends_at=lt.${cutoff}`, { method: 'DELETE' });
  if (!res.ok) console.error('booking cleanup failed', res.status, JSON.stringify(res.data));
}

/* --------------------------------------------------------- availability */

async function hostBusyIntervals(hostId, dateKey, weekday) {
  const out = [];
  const plan = await sb(`/rest/v1/planner_data?select=data&user_id=eq.${encodeURIComponent(hostId)}&limit=1`);
  if (plan.ok && Array.isArray(plan.data) && plan.data[0] && plan.data[0].data) {
    const data = plan.data[0].data;
    const events = Array.isArray(data.events) ? data.events : [];
    for (const event of events) {
      if (!event || typeof event !== 'object') continue;
      let active = false;
      const exdates = Array.isArray(event.exdates) ? event.exdates : [];
      if (event.repeat === 'weekly') active = Number(event.weekday) === weekday && !exdates.includes(dateKey);
      else if (event.repeat === 'daily') active = !exdates.includes(dateKey);
      else active = String(event.date || '') === dateKey;
      if (!active) continue;
      const override = event.overrides && typeof event.overrides === 'object' ? event.overrides[dateKey] : null;
      const start = Number(override && override.start != null ? override.start : event.start);
      const end = Number(override && override.end != null ? override.end : event.end);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) out.push({ start, end });
    }
  }
  const bookings = await sb(`/rest/v1/booking_reservations?select=start_min,end_min&host_id=eq.${encodeURIComponent(hostId)}&host_date=eq.${dateKey}&status=eq.confirmed`);
  if (bookings.ok && Array.isArray(bookings.data)) {
    for (const row of bookings.data) {
      const start = Number(row.start_min);
      const end = Number(row.end_min);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) out.push({ start, end });
    }
  }
  return out;
}
function overlaps(slotStart, slotEnd, busyStart, busyEnd) {
  return slotStart < busyEnd && slotEnd > busyStart;
}

async function findAvailability(slug) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(clean)) return null;
  const res = await sb(`/rest/v1/booking_availability?select=*&slug=eq.${encodeURIComponent(clean)}&limit=1`);
  return res.ok && Array.isArray(res.data) ? res.data[0] || null : null;
}

async function availability(req, body) {
  const row = await findAvailability(body?.slug);
  if (!row) return fail('This booking link is not valid.', 404);
  await purgeExpiredBookings();
  const host = await getProfile(row.host_id);
  const hostTz = validTimeZone(row.timezone) || 'UTC';
  const clientTz = validTimeZone(body?.tz) || 'UTC';
  const hostToday = localDateKey(new Date(), hostTz);
  const requested = parseDateKey(body?.date);
  const date = requested || hostToday;
  const weekdays = Array.isArray(row.weekdays) ? row.weekdays.map(Number) : [];
  const startMin = Number(row.start_min);
  const endMin = Number(row.end_min);
  const slotMinutes = Number(row.slot_minutes) || 30;
  const weekday = weekdayOf(date);
  const slots = [];

  if (date >= hostToday && weekdays.includes(weekday)) {
    const busy = await hostBusyIntervals(row.host_id, date, weekday);
    const now = Date.now();
    for (let start = startMin; start + slotMinutes <= endMin; start += slotMinutes) {
      const end = start + slotMinutes;
      if (busy.some((b) => overlaps(start, end, b.start, b.end))) continue;
      const startAt = zonedTimeToUtc(date, start, hostTz);
      const endAt = zonedTimeToUtc(date, end, hostTz);
      if (!(endAt.getTime() > startAt.getTime())) continue;
      if (startAt.getTime() <= now) continue;
      slots.push({
        start: startAt.toISOString(),
        end: endAt.toISOString(),
        host_start_min: start,
        host_end_min: end,
        start_min: start,
        end_min: end,
        host_date: date,
        client_date: formatDateInZone(startAt, clientTz),
        client_time: formatTimeInZone(startAt, clientTz),
        client_start: startAt.toISOString(),
        client_end: endAt.toISOString(),
      });
    }
  }

  return json({
    ok: true,
    host: {
      id: host.id,
      name: host.display_name || 'Tempo user',
      avatar_url: host.avatar_url || '',
      timezone: hostTz,
    },
    date,
    host_today: hostToday,
    client_timezone: clientTz,
    weekdays,
    start_min: startMin,
    end_min: endMin,
    slot_minutes: slotMinutes,
    slots,
  });
}

function cleanAvailabilityInput(body) {
  const weekdaysRaw = Array.isArray(body?.weekdays) ? body.weekdays : [];
  const weekdays = Array.from(new Set(
    weekdaysRaw.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
  )).sort((a, b) => a - b);
  const startMin = Number(body?.start_min);
  const endMin = Number(body?.end_min);
  const slotMinutes = Number(body?.slot_minutes);
  if (!weekdays.length) return { error: 'Pick at least one bookable day.' };
  if (!Number.isInteger(startMin) || startMin < 0 || startMin >= 1440) return { error: 'Choose a valid start time.' };
  if (!Number.isInteger(endMin) || endMin <= startMin || endMin > 1440) return { error: 'End time must be after start time.' };
  if (!SLOT_OPTIONS.includes(slotMinutes)) return { error: 'Choose a valid slot duration.' };
  const timezone = validTimeZone(body?.timezone) || 'UTC';
  return { weekdays, startMin, endMin, slotMinutes, timezone };
}

async function saveAvailability(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to save your booking settings.', 401);
  const input = cleanAvailabilityInput(body);
  if (input.error) return fail(input.error, 400);

  const existingRes = await sb(`/rest/v1/booking_availability?select=slug&host_id=eq.${encodeURIComponent(user.id)}&limit=1`);
  const existing = existingRes.ok && Array.isArray(existingRes.data) ? existingRes.data[0] : null;
  const fields = {
    timezone: input.timezone,
    weekdays: input.weekdays,
    start_min: input.startMin,
    end_min: input.endMin,
    slot_minutes: input.slotMinutes,
    updated_at: new Date().toISOString(),
  };

  let saved = null;
  if (existing && existing.slug) {
    const res = await sb('/rest/v1/booking_availability?on_conflict=host_id', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: { host_id: user.id, slug: existing.slug, ...fields },
    });
    if (!res.ok) {
      console.error('booking availability save failed', res.status, JSON.stringify(res.data));
      return fail('Could not save your availability. Try again.', 500);
    }
    saved = Array.isArray(res.data) ? res.data[0] : res.data;
  } else {
    for (let attempt = 0; attempt < 8 && !saved; attempt += 1) {
      const slug = `${baseSlug(userName(user))}-${randomSuffix(6)}`;
      const res = await sb('/rest/v1/booking_availability', {
        method: 'POST',
        prefer: 'return=representation',
        body: { host_id: user.id, slug, ...fields },
      });
      if (res.ok) {
        saved = Array.isArray(res.data) ? res.data[0] : res.data;
      } else if (res.status !== 409) {
        console.error('booking availability insert failed', res.status, JSON.stringify(res.data));
        return fail('Could not create your booking link. Try again.', 500);
      }
    }
    if (!saved) return fail('Could not create a unique booking link. Try again.', 500);
  }
  return json({ ok: true, availability: saved });
}

/* --------------------------------------------------------------- bookings */

async function enrichBookings(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const ids = Array.from(new Set(list.flatMap((b) => [b.host_id, b.client_id]).filter(Boolean)));
  const profiles = new Map();
  if (ids.length) {
    const res = await sb(`/rest/v1/profiles?select=id,email,display_name,avatar_url&id=in.(${ids.map(encodeURIComponent).join(',')})`);
    if (res.ok && Array.isArray(res.data)) {
      for (const row of res.data) profiles.set(String(row.id), row);
    }
  }
  for (const id of ids) {
    if (!profiles.has(String(id))) profiles.set(String(id), await getProfile(id));
  }
  return list.map((row) => {
    const host = profiles.get(String(row.host_id)) || { id: row.host_id, display_name: 'Tempo user', email: '', avatar_url: '' };
    const client = profiles.get(String(row.client_id)) || { id: row.client_id, display_name: 'Tempo user', email: '', avatar_url: '' };
    return {
      id: row.id,
      ref: bookingRef(row.id),
      host_id: row.host_id,
      client_id: row.client_id,
      host_date: row.host_date,
      start_min: row.start_min,
      end_min: row.end_min,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      host_timezone: row.host_timezone,
      client_timezone: row.client_timezone,
      status: row.status,
      created_at: row.created_at,
      host: {
        id: host.id || row.host_id,
        name: host.display_name || 'Tempo user',
        email: host.email || '',
        avatar_url: host.avatar_url || '',
      },
      client: {
        id: client.id || row.client_id,
        name: client.display_name || 'Tempo user',
        email: client.email || '',
        avatar_url: client.avatar_url || '',
      },
    };
  });
}

async function dashboard(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to view your bookings.', 401);
  await purgeExpiredBookings();
  const cutoff = Date.now() - EXPIRE_AFTER_MS;
  const uid = encodeURIComponent(user.id);
  const [availRes, bookingsRes] = await Promise.all([
    sb(`/rest/v1/booking_availability?select=*&host_id=eq.${uid}&limit=1`),
    sb(`/rest/v1/booking_reservations?select=*&or=(host_id.eq.${uid},client_id.eq.${uid})&order=starts_at.asc&limit=500`),
  ]);
  const availability = availRes.ok && Array.isArray(availRes.data) ? availRes.data[0] || null : null;
  const visibleRows = bookingsRes.ok && Array.isArray(bookingsRes.data)
    ? bookingsRes.data.filter((row) => {
        const isHost = String(row.host_id) === String(user.id);
        const endsAt = new Date(row.ends_at).getTime();
        if (Number.isFinite(endsAt) && endsAt < cutoff) return false;
        return !(isHost ? row.host_cleared : row.client_cleared);
      })
    : [];
  const bookings = await enrichBookings(visibleRows);
  return json({ ok: true, availability, bookings });
}

async function clearBooking(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to manage your bookings.', 401);
  const row = await findBookingForUser(body?.id, user.id);
  if (!row) return fail('No booking found with that ID.', 404);
  const isHost = String(row.host_id) === String(user.id);
  const updated = await sb(`/rest/v1/booking_reservations?id=eq.${encodeURIComponent(row.id)}`, {
    method: 'PATCH',
    body: isHost ? { host_cleared: true } : { client_cleared: true },
  });
  if (!updated.ok) {
    console.error('booking clear failed', updated.status, JSON.stringify(updated.data));
    return fail('Could not clear this booking. Try again.', 500);
  }
  return json({ ok: true, id: row.id });
}

async function clearAllBookings(req) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to manage your bookings.', 401);
  const uid = encodeURIComponent(user.id);
  const [asHost, asClient] = await Promise.all([
    sb(`/rest/v1/booking_reservations?host_id=eq.${uid}&host_cleared=eq.false`, {
      method: 'PATCH',
      body: { host_cleared: true },
    }),
    sb(`/rest/v1/booking_reservations?client_id=eq.${uid}&client_cleared=eq.false`, {
      method: 'PATCH',
      body: { client_cleared: true },
    }),
  ]);
  if (!asHost.ok || !asClient.ok) {
    console.error('booking clear all failed', asHost.status, JSON.stringify(asHost.data), asClient.status, JSON.stringify(asClient.data));
    return fail('Could not clear your bookings. Try again.', 500);
  }
  return json({ ok: true });
}

async function cancelBooking(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to manage your bookings.', 401);
  const row = await findBookingForUser(body?.id, user.id);
  if (!row) return fail('No booking found with that ID.', 404);
  if (isExpiredBooking(row)) return fail('This booking has already ended.', 409);
  const removed = await sb(`/rest/v1/booking_reservations?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
  if (!removed.ok) {
    console.error('booking cancel failed', removed.status, JSON.stringify(removed.data));
    return fail('Could not cancel this booking. Try again.', 500);
  }
  let emails = { sender: false, receiver: false };
  try {
    const [hostProfile, clientProfile] = await Promise.all([
      getProfile(row.host_id),
      getProfile(row.client_id),
    ]);
    const startsAt = new Date(row.starts_at);
    if (Number.isFinite(startsAt.getTime())) {
      emails = await sendCancellationEmails({ reservation: row, hostProfile, clientProfile, startsAt });
    }
  } catch (err) {
    console.error('booking cancel email failed', (err && err.message) || err);
  }
  return json({ ok: true, id: row.id, emails });
}

async function searchBooking(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to search your bookings.', 401);
  await purgeExpiredBookings();
  const rawQuery = String(body?.query ?? body?.id ?? '').trim();
  const requestedMode = String(body?.mode || '').trim().toLowerCase();
  const mode = ['id', 'email', 'date'].includes(requestedMode)
    ? requestedMode
    : (rawQuery.includes('@') ? 'email' : (parseDateKey(rawQuery) ? 'date' : 'id'));
  if (!rawQuery) {
    if (mode === 'email') return fail('Enter an email address.', 400);
    if (mode === 'date') return fail('Choose a date.', 400);
    return fail('Enter a booking ID.', 400);
  }
  if (mode === 'id') {
    const row = await findBookingForUser(rawQuery, user.id);
    if (!row) return fail('No booking found with that ID.', 404);
    if (isExpiredBooking(row)) {
      const endsAt = new Date(row.ends_at).getTime();
      if (!Number.isFinite(endsAt) || endsAt <= Date.now() - EXPIRE_AFTER_MS) {
        await sb(`/rest/v1/booking_reservations?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' });
        return fail('No booking found with that ID.', 404);
      }
      return fail('This booking has expired. Only upcoming bookings can be restored.', 410);
    }
    const isHost = String(row.host_id) === String(user.id);
    const updated = await sb(`/rest/v1/booking_reservations?id=eq.${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      prefer: 'return=representation',
      body: isHost ? { host_cleared: false } : { client_cleared: false },
    });
    if (!updated.ok) {
      console.error('booking restore failed', updated.status, JSON.stringify(updated.data));
      return fail('Could not restore this booking. Try again.', 500);
    }
    const saved = Array.isArray(updated.data) ? updated.data[0] : (updated.data || row);
    const [booking] = await enrichBookings([saved]);
    return json({ ok: true, booking: booking || null, bookings: booking ? [booking] : [] });
  }

  let emailNeedle = '';
  let dateKey = '';
  if (mode === 'email') {
    if (!/^[^\s@]+@[^\s@]+$/.test(rawQuery)) return fail('Enter a valid email address.', 400);
    emailNeedle = rawQuery.toLowerCase();
  } else {
    dateKey = parseDateKey(rawQuery);
    if (!dateKey) return fail('Choose a valid date.', 400);
  }

  const uid = encodeURIComponent(user.id);
  const res = await sb(`/rest/v1/booking_reservations?select=*&or=(host_id.eq.${uid},client_id.eq.${uid})&order=starts_at.asc&limit=500`);
  if (!res.ok || !Array.isArray(res.data)) {
    console.error('booking search failed', res.status, JSON.stringify(res.data));
    return fail('Could not search your bookings. Try again.', 500);
  }
  const cutoff = Date.now() - EXPIRE_AFTER_MS;
  const rows = res.data.filter((row) => {
    const endsAt = new Date(row.ends_at).getTime();
    return Number.isFinite(endsAt) && endsAt >= cutoff;
  });
  if (!rows.length) {
    return fail(mode === 'email' ? 'No booking found with that email address.' : 'No booking found on that date.', 404);
  }
  const enriched = await enrichBookings(rows);
  const requestTz = validTimeZone(body?.tz);
  const matched = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const booking = enriched[i];
    let isMatch = false;
    if (mode === 'email') {
      const emails = [booking?.host?.email, booking?.client?.email];
      isMatch = emails.some((email) => String(email || '').toLowerCase().includes(emailNeedle));
    } else {
      const shownTz = requestTz || validTimeZone(row.host_timezone) || 'UTC';
      isMatch = localDateKey(new Date(row.starts_at), shownTz) === dateKey;
    }
    if (isMatch) matched.push({ row, booking });
  }
  if (!matched.length) {
    return fail(mode === 'email' ? 'No booking found with that email address.' : 'No booking found on that date.', 404);
  }

  const now = Date.now();
  const hostRestoreIds = [];
  const clientRestoreIds = [];
  for (const { row } of matched) {
    const endsAt = new Date(row.ends_at).getTime();
    if (Number.isFinite(endsAt) && endsAt <= now) continue;
    if (String(row.host_id) === String(user.id) && row.host_cleared) hostRestoreIds.push(row.id);
    if (String(row.client_id) === String(user.id) && row.client_cleared) clientRestoreIds.push(row.id);
  }
  const restoreJobs = [];
  if (hostRestoreIds.length) {
    restoreJobs.push(sb(`/rest/v1/booking_reservations?id=in.(${hostRestoreIds.map(encodeURIComponent).join(',')})`, {
      method: 'PATCH',
      body: { host_cleared: false },
    }));
  }
  if (clientRestoreIds.length) {
    restoreJobs.push(sb(`/rest/v1/booking_reservations?id=in.(${clientRestoreIds.map(encodeURIComponent).join(',')})`, {
      method: 'PATCH',
      body: { client_cleared: false },
    }));
  }
  if (restoreJobs.length) {
    const restoredRes = await Promise.all(restoreJobs);
    if (restoredRes.some((r) => !r.ok)) {
      console.error('booking search restore failed', restoredRes.map((r) => `${r.status} ${JSON.stringify(r.data)}`).join(' | '));
      return fail('Could not restore matching bookings. Try again.', 500);
    }
  }
  const visible = matched.filter(({ row }) => {
    const endsAt = new Date(row.ends_at).getTime();
    if (!Number.isFinite(endsAt) || endsAt > now) return true;
    const isHost = String(row.host_id) === String(user.id);
    return !(isHost ? row.host_cleared : row.client_cleared);
  });
  if (!visible.length) {
    return fail('This booking has expired. Only upcoming bookings can be restored.', 410);
  }
  return json({ ok: true, bookings: visible.map((item) => item.booking) });
}

/* ----------------------------------------------------------------- emails */

async function emailJsSend(account, templateId, templateParams) {
  const payload = {
    service_id: account.serviceId,
    template_id: templateId,
    user_id: account.publicKey,
    template_params: templateParams,
  };
  if (account.privateKey) payload.accessToken = account.privateKey;
  try {
    const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(account.privateKey ? {} : { Origin: APP_ORIGIN }),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: (err && err.message) || 'network error' };
  }
}
const BOOKING_EMAIL_ACCOUNT = {
  serviceId: EMAILJS_BOOKING_SERVICE_ID,
  publicKey: EMAILJS_BOOKING_PUBLIC_KEY,
  privateKey: EMAILJS_BOOKING_PRIVATE_KEY,
};
const CANCEL_EMAIL_ACCOUNT = {
  serviceId: EMAILJS_CANCEL_SERVICE_ID,
  publicKey: EMAILJS_CANCEL_PUBLIC_KEY,
  privateKey: EMAILJS_CANCEL_PRIVATE_KEY,
};
function sendEmailJs(templateId, templateParams) {
  return emailJsSend(BOOKING_EMAIL_ACCOUNT, templateId, templateParams);
}
function sendCancelEmailJs(templateId, templateParams) {
  return emailJsSend(CANCEL_EMAIL_ACCOUNT, templateId, templateParams);
}

async function sendBookingEmails({ reservation, hostProfile, clientProfile, startsAt, endsAt, hostTz, clientTz }) {
  const ref = bookingRef(reservation.id);
  const senderName = hostProfile.display_name || 'Tempo user';
  const senderEmail = hostProfile.email || '';
  const receiverName = clientProfile.display_name || 'Tempo user';
  const receiverEmail = clientProfile.email || '';
  const hostDate = formatDateInZone(startsAt, hostTz);
  const hostTime = formatTimeInZone(startsAt, hostTz);
  const clientDate = formatDateInZone(startsAt, clientTz);
  const clientTime = formatTimeInZone(startsAt, clientTz);
  const common = {
    booking_id: ref,
    booking_reference: ref,
    booking_ref: ref,
    sender_name: senderName,
    sender_email: senderEmail,
    receiver_name: receiverName,
    receiver_email: receiverEmail,
    from_name: 'Tempo Planner',
    app_name: 'Tempo Planner',
    support_email: 'happytin7711@gmail.com',
  };
  const senderParams = {
    ...common,
    to_email: senderEmail,
    to_name: senderName,
    email: senderEmail,
    name: senderName,
    reply_to: common.support_email,
    subject: `Booking confirmed with ${receiverName}`,
    title: 'Your booking is confirmed',
    date: hostDate,
    time: hostTime,
    message: `Your booking with ${receiverName} is confirmed for ${hostDate} at ${hostTime}.`,
  };
  const receiverParams = {
    ...common,
    to_email: receiverEmail,
    to_name: receiverName,
    email: receiverEmail,
    name: receiverName,
    reply_to: common.support_email,
    subject: `Booking confirmed with ${senderName}`,
    title: 'Your booking is confirmed',
    date: clientDate,
    time: clientTime,
    message: `Your booking with ${senderName} is confirmed for ${clientDate} at ${clientTime}.`,
  };
  const [toSender, toReceiver] = await Promise.all([
    sendEmailJs(EMAILJS_BOOKING_TO_SENDER_TEMPLATE_ID, senderParams),
    sendEmailJs(EMAILJS_BOOKING_TO_RECEIVER_TEMPLATE_ID, receiverParams),
  ]);
  if (!toSender.ok) console.error('EmailJS booking sender mail failed', toSender.status, String(toSender.text || '').slice(0, 300));
  if (!toReceiver.ok) console.error('EmailJS booking receiver mail failed', toReceiver.status, String(toReceiver.text || '').slice(0, 300));
  return { sender: toSender.ok, receiver: toReceiver.ok };
}

async function sendCancellationEmails({ reservation, hostProfile, clientProfile, startsAt }) {
  const ref = bookingRef(reservation.id);
  const senderName = hostProfile.display_name || 'Tempo user';
  const senderEmail = hostProfile.email || '';
  const receiverName = clientProfile.display_name || 'Tempo user';
  const receiverEmail = clientProfile.email || '';
  const hostTz = validTimeZone(reservation.host_timezone) || 'UTC';
  const clientTz = validTimeZone(reservation.client_timezone) || 'UTC';
  const hostDate = formatDateInZone(startsAt, hostTz);
  const hostTime = formatTimeInZone(startsAt, hostTz);
  const clientDate = formatDateInZone(startsAt, clientTz);
  const clientTime = formatTimeInZone(startsAt, clientTz);
  const common = {
    booking_id: ref,
    booking_reference: ref,
    booking_ref: ref,
    sender_name: senderName,
    sender_email: senderEmail,
    receiver_name: receiverName,
    receiver_email: receiverEmail,
    from_name: 'Tempo Planner',
    app_name: 'Tempo Planner',
    support_email: 'happytin7711@gmail.com',
  };
  const senderParams = {
    ...common,
    to_email: senderEmail,
    to_name: senderName,
    email: senderEmail,
    name: senderName,
    reply_to: common.support_email,
    subject: `Booking cancelled: ${ref}`,
    title: 'Your booking is cancelled',
    date: hostDate,
    time: hostTime,
    message: `Your booking ${ref} with ${receiverName} on ${hostDate} at ${hostTime} has been cancelled.`,
  };
  const receiverParams = {
    ...common,
    to_email: receiverEmail,
    to_name: receiverName,
    email: receiverEmail,
    name: receiverName,
    reply_to: common.support_email,
    subject: `Booking cancelled: ${ref}`,
    title: 'Your booking is cancelled',
    date: clientDate,
    time: clientTime,
    message: `Your booking ${ref} with ${senderName} on ${clientDate} at ${clientTime} has been cancelled.`,
  };
  const [toSender, toReceiver] = await Promise.all([
    sendCancelEmailJs(EMAILJS_CANCEL_TO_SENDER_TEMPLATE_ID, senderParams),
    sendCancelEmailJs(EMAILJS_CANCEL_TO_RECEIVER_TEMPLATE_ID, receiverParams),
  ]);
  if (!toSender.ok) console.error('EmailJS cancel sender mail failed', toSender.status, String(toSender.text || '').slice(0, 300));
  if (!toReceiver.ok) console.error('EmailJS cancel receiver mail failed', toReceiver.status, String(toReceiver.text || '').slice(0, 300));
  return { sender: toSender.ok, receiver: toReceiver.ok };
}

/* ---------------------------------------------------------------- reserve */

async function reserve(req, body) {
  const user = await requireUser(req);
  if (!user) return fail('Log in to confirm this booking.', 401);
  await purgeExpiredBookings();
  const availabilityRow = await findAvailability(body?.slug);
  if (!availabilityRow) return fail('This booking link is not valid.', 404);
  if (String(availabilityRow.host_id) === String(user.id)) {
    return fail('This is your own booking link. Share it with clients.', 400);
  }
  const date = parseDateKey(body?.date);
  if (!date) return fail('Choose a valid date.', 400);
  const startMin = Number(body?.start_min);
  if (!Number.isInteger(startMin)) return fail('Choose a valid time slot.', 400);
  const weekday = weekdayOf(date);
  const weekdays = Array.isArray(availabilityRow.weekdays) ? availabilityRow.weekdays.map(Number) : [];
  if (!weekdays.includes(weekday)) return fail('The host is not available on this date.', 409);
  const workStart = Number(availabilityRow.start_min);
  const workEnd = Number(availabilityRow.end_min);
  const slotMinutes = Number(availabilityRow.slot_minutes) || 30;
  const endMin = startMin + slotMinutes;
  if (startMin < workStart || endMin > workEnd || (startMin - workStart) % slotMinutes !== 0) {
    return fail('That time is not an open slot. Choose another time.', 409);
  }
  const hostTz = validTimeZone(availabilityRow.timezone) || 'UTC';
  const clientTz = validTimeZone(body?.tz) || 'UTC';
  const hostToday = localDateKey(new Date(), hostTz);
  if (date < hostToday) return fail('That date has already passed. Choose another date.', 409);
  const startsAt = zonedTimeToUtc(date, startMin, hostTz);
  const endsAt = zonedTimeToUtc(date, endMin, hostTz);
  if (!(endsAt.getTime() > startsAt.getTime())) return fail('That time is not valid in the host time zone. Choose another slot.', 409);
  if (startsAt.getTime() <= Date.now()) return fail('That time has already passed. Choose another slot.', 409);

  const busy = await hostBusyIntervals(availabilityRow.host_id, date, weekday);
  if (busy.some((b) => overlaps(startMin, endMin, b.start, b.end))) {
    return fail('This slot is no longer open. Choose another time.', 409);
  }

  const inserted = await sb('/rest/v1/booking_reservations', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      host_id: availabilityRow.host_id,
      client_id: user.id,
      host_date: date,
      start_min: startMin,
      end_min: endMin,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      host_timezone: hostTz,
      client_timezone: clientTz,
      status: 'confirmed',
    },
  });
  if (!inserted.ok) {
    const code = inserted.data && inserted.data.code;
    if (inserted.status === 409 || code === '23P01' || code === '23505') {
      return fail('This slot was just booked. Choose another time.', 409);
    }
    console.error('booking insert failed', inserted.status, JSON.stringify(inserted.data));
    return fail('Could not save the booking. Try again.', 500);
  }
  const row = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
  const [hostProfile, clientProfile] = await Promise.all([
    getProfile(availabilityRow.host_id),
    getProfile(user.id),
  ]);
  const emails = await sendBookingEmails({
    reservation: row,
    hostProfile,
    clientProfile,
    startsAt,
    endsAt,
    hostTz,
    clientTz,
  });
  return json({
    ok: true,
    booking: {
      id: row.id,
      ref: bookingRef(row.id),
      host_id: row.host_id,
      client_id: row.client_id,
      host_date: row.host_date,
      start_min: row.start_min,
      end_min: row.end_min,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      host_timezone: hostTz,
      client_timezone: clientTz,
      status: row.status,
      host: {
        id: availabilityRow.host_id,
        name: hostProfile.display_name || 'Tempo user',
        email: hostProfile.email || '',
        avatar_url: hostProfile.avatar_url || '',
      },
      client: {
        id: user.id,
        name: clientProfile.display_name || userName(user),
        email: clientProfile.email || user.email || '',
        avatar_url: clientProfile.avatar_url || '',
      },
    },
    emails,
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return fail('Method not allowed.', 405);
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  const action = String(body?.action || '');
  try {
    if (action === 'availability') return await availability(req, body);
    if (action === 'save-availability') return await saveAvailability(req, body);
    if (action === 'dashboard') return await dashboard(req);
    if (action === 'clear-booking') return await clearBooking(req, body);
    if (action === 'cancel-booking') return await cancelBooking(req, body);
    if (action === 'clear-all-bookings') return await clearAllBookings(req);
    if (action === 'search-booking') return await searchBooking(req, body);
    if (action === 'reserve') return await reserve(req, body);
    return fail('This action is not available.', 410);
  } catch (err) {
    console.error('booking action failed', action, err?.message || err);
    return fail((err && err.message) || 'Something went wrong. Try again.', 500);
  }
});

/* Preferences, categories, notifications and data tools. */

import * as store from '../store.js?v=5';
import { icon, pageHead, toast, confirmDialog, beep, openModal } from '../ui.js';
import { importIcsFile } from '../ics.js?v=5';
import { getLocalBackups, restoreBackup } from '../backup.js?v=3';
import {
  getSession, updateDisplayName, updateAvatar, normalizeDisplayName, displayNameError, signOut, deleteAccount,
  getTwoFactorStatus, setTwoFactorEnabled, listTrustedDevices, removeTrustedDevice, getDeviceInfo, forgetTrustedDevice,
} from '../auth.js?v=13';
import { openForgotPasswordModal } from '../account.js?v=21';
import { LANGUAGES } from '../i18n.js?v=3';
import {
  dateKey, parseKey, timeInputValue, parseTimeValue, downloadFile, readFileText,
  esc, pad2, addDays, uid, DAY_NAMES, formatLongDate,
} from '../util.js';

const ACCENTS = ['indigo', 'violet', 'blue', 'teal', 'emerald', 'amber', 'rose'];
const REMINDER_OPTIONS = [
  ['', 'No reminder'],
  ['0', 'At start time'],
  ['5', '5 minutes before'],
  ['10', '10 minutes before'],
  ['15', '15 minutes before'],
  ['30', '30 minutes before'],
  ['60', '1 hour before'],
];

let nameUnlocked = false;
let twoFactor = { userId: undefined, enabled: false, loaded: false, busy: false, error: false };
let devices = { userId: undefined, loaded: false, busy: false, error: false, items: [] };
let devicesRequest = 0;
let devicesFetching = false;
let devicesRoot = null;
let devicesPollTimer = null;
let devicesPollUser = '';
const DEVICES_POLL_MS = 3000;
const GEO_CACHE_KEY = 'tempo.geo.v1';
const geoCache = readGeoCache();
const geoPending = new Set();
const geoFailed = new Set();

function readGeoCache() {
  try {
    const raw = JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeGeoCache() {
  try {
    localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(geoCache));
  } catch {
    /* ignore */
  }
}

function geoLabel(ip) {
  if (!ip) return '';
  if (Object.prototype.hasOwnProperty.call(geoCache, ip)) return geoCache[ip] || 'Unknown';
  if (geoFailed.has(ip)) return 'Unknown';
  return 'Checking…';
}

async function lookupGeo(ip) {
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country,city`);
    if (!res.ok) return '';
    const data = await res.json();
    if (!data || !data.success) return '';
    const city = String(data.city || '').trim();
    const country = String(data.country || '').trim();
    return [city, country].filter(Boolean).join(', ');
  } catch {
    return '';
  }
}

function fillDeviceGeo(scope) {
  const target = () => (scope && scope.isConnected ? scope : (devicesRoot && devicesRoot.isConnected ? devicesRoot : document));
  target().querySelectorAll('[data-geo-ip]').forEach((node) => {
    const ip = node.dataset.geoIp || '';
    if (!ip) return;
    if (Object.prototype.hasOwnProperty.call(geoCache, ip)) {
      node.textContent = geoCache[ip] || 'Unknown';
      return;
    }
    if (geoFailed.has(ip) || geoPending.has(ip)) return;
    geoPending.add(ip);
    lookupGeo(ip).then((label) => {
      geoPending.delete(ip);
      if (label) {
        geoCache[ip] = label;
        writeGeoCache();
      } else {
        geoFailed.add(ip);
      }
      target().querySelectorAll('[data-geo-ip]').forEach((el) => {
        if (el.dataset.geoIp === ip) el.textContent = label || 'Unknown';
      });
    });
  });
}

const USER_AVATAR_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/></svg>`;

function profileAvatarMarkup(url) {
  const clean = String(url || '').trim();
  if (/^(https?:\/\/|data:image\/)/i.test(clean)) {
    return `<span class="account-avatar account-avatar-lg"><img src="${esc(clean)}" alt="" referrerpolicy="no-referrer"></span>`;
  }
  return `<span class="account-avatar account-avatar-lg">${USER_AVATAR_ICON}</span>`;
}

function fileToAvatarDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          const size = 256;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Could not process that image.');
          const min = Math.min(img.width, img.height);
          const sx = (img.width - min) / 2;
          const sy = (img.height - min) / 2;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Could not read that file.'));
    reader.readAsDataURL(file);
  });
}

function twoFactorHintText(on) {
  return on
    ? 'On · Email code on new devices. Trusted devices skip it'
    : 'Off · Email a 6-digit code when you log in with your password';
}

function paintTwoFactor(root) {
  const scope = root && root.isConnected ? root : document;
  const toggle = scope.querySelector('[data-toggle-2fa]');
  if (!toggle) return;
  const hint = scope.querySelector('[data-two-factor-hint]');
  toggle.classList.toggle('is-on', twoFactor.enabled);
  toggle.setAttribute('aria-checked', String(twoFactor.enabled));
  toggle.disabled = !twoFactor.loaded || twoFactor.busy;
  if (hint) {
    hint.textContent = twoFactor.error
      ? 'Could not load 2FA status. Reopen Settings to try again.'
      : (twoFactor.loaded ? twoFactorHintText(twoFactor.enabled) : 'Loading…');
  }
}

function deviceWhen(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function deviceProfile(userAgent) {
  const ua = String(userAgent || '');
  const ipad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua));
  const iphone = /iPhone|iPod/i.test(ua);
  const android = /Android/i.test(ua);
  const androidTablet = android && !/Mobile/i.test(ua);
  let os = 'Unknown OS';
  let match = ua.match(/OS (\d+(?:[._]\d+){0,2})/);
  if (ipad || iphone) {
    os = match ? `iOS ${match[1].replace(/_/g, '.')}` : 'iOS';
  } else if (android) {
    match = ua.match(/Android\s+([\d.]+)/i);
    os = match ? `Android ${match[1]}` : 'Android';
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
  } else if (/Windows NT/i.test(ua)) {
    match = ua.match(/Windows NT ([\d.]+)/i);
    const names = { '10.0': 'Windows 10 or 11', '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' };
    os = (match && names[match[1]]) || 'Windows';
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    match = ua.match(/Mac OS X ([\d_]+)/i);
    os = match ? `macOS ${match[1].replace(/_/g, '.')}` : 'macOS';
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }
  let type = 'Device';
  if (iphone || (android && !androidTablet)) type = 'Phone';
  else if (ipad || androidTablet) type = 'Tablet';
  else if (/Macintosh|Mac OS X|CrOS/i.test(ua)) type = 'Laptop';
  else if (/Windows|Linux/i.test(ua)) type = 'PC';
  return { type, os };
}

function devicesMarkup() {
  if (devices.items.length) {
    const currentId = getDeviceInfo().device_id;
    return devices.items.map((d) => {
      const current = d.device_id === currentId;
      const profile = deviceProfile(d.user_agent);
      const ip = String(d.last_ip_address || d.ip_address || '').trim();
      return `<div class="device-item">
        <div class="device-main">
          <div class="device-title">${icon('check')}<strong>${esc(d.label || 'Unknown device')}</strong>${current ? '<span class="device-current">This device</span>' : ''}</div>
          <div class="device-facts">
            <span><em>Type:</em><strong>${esc(profile.type)}</strong></span>
            <span><em>OS:</em><strong>${esc(profile.os)}</strong></span>
            <span><em>IP address:</em><strong>${esc(ip || 'Not recorded yet')}</strong></span>
            ${ip ? `<span><em>Location:</em><strong data-geo-ip="${esc(ip)}">${esc(geoLabel(ip))}</strong></span>` : ''}
          </div>
          <span class="device-meta">Added ${esc(deviceWhen(d.created_at))} · Last used ${esc(deviceWhen(d.last_used_at))}</span>
        </div>
        <button type="button" class="btn btn-sm btn-ghost device-remove" data-remove-device="${esc(d.id)}" data-device-id="${esc(d.device_id || '')}" ${devices.busy ? 'disabled' : ''}>${icon('trash')} Remove</button>
      </div>`;
    }).join('');
  }
  if (!devices.loaded && !devices.error) {
    return '<p class="device-list-note">Loading devices…</p>';
  }
  return `<p class="device-list-note">No trusted devices yet.${twoFactor.loaded && twoFactor.enabled ? ' A device appears here after it passes two-factor login.' : ''}</p>`;
}

function paintDevices(root) {
  const scope = root && root.isConnected ? root : (devicesRoot && devicesRoot.isConnected ? devicesRoot : document);
  const box = scope.querySelector('[data-device-list]');
  if (!box) return;
  box.innerHTML = devicesMarkup();
  bindDeviceButtons(scope);
  fillDeviceGeo(scope);
}

function bindDeviceButtons(scope) {
  scope.querySelectorAll('[data-remove-device]').forEach((btn) => {
    if (btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      if (devices.busy) return;
      const id = btn.dataset.removeDevice;
      const deviceId = btn.dataset.deviceId || '';
      const isThis = deviceId === getDeviceInfo().device_id;
      const ok = await confirmDialog({
        title: 'Remove this device?',
        message: isThis
          ? 'This device must pass two-factor login again the next time you log in with your password.'
          : 'That device must pass two-factor login again the next time it logs in with your password.',
        confirmText: 'Remove device',
        danger: true,
      });
      if (!ok) return;
      devices.busy = true;
      paintDevices(scope);
      try {
        await removeTrustedDevice(id);
        if (isThis) forgetTrustedDevice();
        devices.items = devices.items.filter((d) => d.id !== id);
        toast(isThis ? 'Device removed. This device needs a 2FA code on next login.' : 'Device removed', { type: 'success', duration: 4500 });
      } catch (err) {
        toast((err && err.message) || 'Could not remove the device. Try again.', { type: 'warn' });
      } finally {
        devices.busy = false;
        paintDevices(scope);
      }
    });
  });
}

function devicesSignature(list) {
  return JSON.stringify((Array.isArray(list) ? list : []).map((d) => [d.id, d.device_id, d.label, d.user_agent, d.ip_address, d.last_ip_address, d.created_at, d.last_used_at]));
}

function refreshDevices(uid) {
  if (!uid || devices.userId !== uid) return;
  const request = ++devicesRequest;
  devicesFetching = true;
  listTrustedDevices()
    .then((items) => {
      if (devices.userId !== uid || request !== devicesRequest) return;
      const changed = !devices.loaded || devices.error || devicesSignature(items) !== devicesSignature(devices.items);
      devices.items = items;
      devices.loaded = true;
      devices.error = false;
      if (changed) paintDevices(devicesRoot);
    })
    .catch(() => {
      if (devices.userId !== uid || request !== devicesRequest) return;
      // A failed check never shows an error. Keep the last list, or show the plain empty note.
      const changed = !devices.error;
      devices.error = true;
      if (changed && !devices.items.length) paintDevices(devicesRoot);
    })
    .finally(() => {
      if (request === devicesRequest) devicesFetching = false;
    });
}

function stopDevicesPoll() {
  if (devicesPollTimer) clearInterval(devicesPollTimer);
  devicesPollTimer = null;
  devicesPollUser = '';
}

function startDevicesPoll(uid) {
  if (!uid) {
    stopDevicesPoll();
    return;
  }
  if (devicesPollTimer && devicesPollUser === uid) return;
  stopDevicesPoll();
  devicesPollUser = uid;
  devicesPollTimer = setInterval(() => {
    if (document.hidden) return;
    if (store.get().ui.view !== 'settings') {
      stopDevicesPoll();
      return;
    }
    const current = getSession();
    if (!current || !current.user || String(current.user.id) !== String(uid)) {
      stopDevicesPoll();
      return;
    }
    if (devices.busy || devicesFetching || document.querySelector('.modal-backdrop')) return;
    refreshDevices(uid);
  }, DEVICES_POLL_MS);
}

function nudgeDevices() {
  if (document.hidden || store.get().ui.view !== 'settings') return;
  const current = getSession();
  const uid = current && current.user ? String(current.user.id) : '';
  if (!uid || uid !== devices.userId || devices.busy || devicesFetching) return;
  if (document.querySelector('.modal-backdrop')) return;
  refreshDevices(uid);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) nudgeDevices();
});
window.addEventListener('focus', nudgeDevices);
window.addEventListener('pageshow', nudgeDevices);

function icsEscape(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function icsStamp(date = new Date()) {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

function icsDateTime(date, minutes) {
  const d = new Date(date);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}T${pad2(h)}${pad2(m)}00`;
}

function buildIcs(state) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tempo//Timetable Planner//EN',
    'CALSCALE:GREGORIAN',
  ];
  const today = new Date();
  for (const ev of state.events) {
    let startDate;
    if (ev.repeat === 'weekly') {
      const delta = ((ev.weekday - today.getDay() + 7) % 7);
      startDate = addDays(today, delta);
    } else if (ev.repeat === 'daily') {
      startDate = new Date(today);
    } else {
      startDate = parseKey(ev.date);
    }
    if (!startDate) continue;
    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${ev.id}@tempo-planner`);
    lines.push(`DTSTAMP:${icsStamp()}`);
    lines.push(`DTSTART:${icsDateTime(startDate, ev.start)}`);
    lines.push(`DTEND:${icsDateTime(startDate, ev.end)}`);
    if (ev.repeat === 'weekly') {
      const codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
      lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${codes[ev.weekday]}`);
    } else if (ev.repeat === 'daily') {
      lines.push('RRULE:FREQ=DAILY');
    }
    lines.push(`SUMMARY:${icsEscape(ev.title)}`);
    if (ev.location) lines.push(`LOCATION:${icsEscape(ev.location)}`);
    if (ev.notes) lines.push(`DESCRIPTION:${icsEscape(ev.notes)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function toggleRow({ label, hint, setting, value }) {
  return `
    <div class="setting-row">
      <div class="setting-text"><strong>${esc(label)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</div>
      <button type="button" class="switch ${value ? 'is-on' : ''}" role="switch" aria-checked="${value}" data-toggle="${setting}">
        <span class="switch-knob"></span>
      </button>
    </div>`;
}

export function renderSettings(root, state) {
  const s = state.settings;
  const storageBytes = (() => {
    try {
      return new Blob([localStorage.getItem('tempo.planner.v1') || '']).size;
    } catch {
      return 0;
    }
  })();
  const session = getSession();
  const backups = getLocalBackups();
  const latestBackup = backups[0] || null;
  const todayKey = dateKey(new Date());
  const backupOptions = backups.map((b) => {
    const when = new Date(b.savedAt || parseKey(b.date) || Date.now());
    const label = `${formatLongDate(when)}${b.date === todayKey ? ' (today)' : ''}`;
    return `<option value="${esc(b.date)}">${esc(label)}</option>`;
  }).join('');
  const accountName = session && session.user ? String(session.user.display_name || '') : '';
  const avatarUrl = session && session.user ? String(session.user.avatar_url || '') : '';
  const nameLocked = !!session && !nameUnlocked;
  const securityUid = session && session.user ? String(session.user.id) : '';
  if (twoFactor.userId !== securityUid) {
    twoFactor = { userId: securityUid, enabled: false, loaded: false, busy: false, error: false };
  }
  if (devices.userId !== securityUid) {
    devices = { userId: securityUid, loaded: false, busy: false, error: false, items: [] };
  }
  const html = `
    <section class="page page-settings">
      ${pageHead({
        eyebrow: 'Preferences',
        title: 'Settings',
        subtitle: 'Stored on this device and synced when you sign in',
        actions: '',
      })}

      <div class="settings-grid">
        <div class="card settings-card">
          <div class="card-head"><h2>${icon('settings')} General</h2></div>
          <div class="field">
            <label class="field-label" for="settings-name">Your name</label>
            ${session
              ? `<div class="name-edit-row">
                  <input class="input" id="settings-name" data-account-name value="${esc(accountName)}" placeholder="Your display name" maxlength="50" ${nameLocked ? 'disabled title="Press Change to edit your name"' : ''}>
                  ${nameLocked
                    ? `<button type="button" class="btn btn-sm" data-unlock-name title="Unlock to change your display name">${icon('edit')} Change</button>`
                    : `<button type="button" class="btn btn-sm btn-primary" data-save-name>Save name</button>`}
                </div>
                <span class="form-row-note">${nameLocked ? 'Locked to your Tempo account name. Press Change to edit it.' : 'This updates your account name and your greeting.'}</span>`
              : `<input class="input" id="settings-name" data-setting="name" value="${esc(s.name)}" placeholder="Used in your greeting" maxlength="40">`}
          </div>
          ${session
            ? `<div class="setting-row setting-row-col">
                <div class="setting-text"><strong>Profile picture</strong><small>Shown on your account and booking page</small></div>
                <div class="profile-photo-row">
                  ${profileAvatarMarkup(avatarUrl)}
                  <div class="inline-actions">
                    <input type="file" accept="image/png,image/jpeg,image/webp" hidden data-avatar-input>
                    <button type="button" class="btn btn-sm" data-avatar-upload>${icon('upload')} ${avatarUrl ? 'Change photo' : 'Upload photo'}</button>
                    ${avatarUrl ? `<button type="button" class="btn btn-sm btn-ghost" data-avatar-remove>Remove</button>` : ''}
                  </div>
                </div>
              </div>`
            : '<div class="setting-row"><div class="setting-text"><strong>Profile picture</strong><small>Sign in to upload a profile picture</small></div></div>'}
          <div class="setting-row">
            <div class="setting-text"><strong>Start tab</strong><small>Tab shown when you open Tempo</small></div>
            <select class="select select-sm" data-setting="startView">
              ${[['last', 'Last used tab'], ['week', 'Planner'], ['tasks', 'Tasks'], ['notes', 'Notes'], ['focus', 'Focus'], ['music', 'Music'], ['stats', 'Insights'], ['settings', 'Settings']]
                .map(([v, label]) => `<option value="${v}" ${s.startView === v ? 'selected' : ''}>${label}</option>`)
                .join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Week starts on</strong><small>First column of the planner</small></div>
            <select class="select select-sm" data-setting="weekStart" data-type="int">
              ${DAY_NAMES.map((d, i) => `<option value="${i}" ${s.weekStart === i ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </div>
          ${toggleRow({ label: '24-hour time', hint: '09:30 instead of 9:30 AM', setting: 'hour24', value: s.hour24 })}
          ${toggleRow({ label: 'Show weekends', hint: 'Hide Saturday and Sunday', setting: 'showWeekends', value: s.showWeekends })}
          <div class="setting-row">
            <div class="setting-text"><strong>Default event category</strong><small>New events start in this category</small></div>
            <select class="select select-sm" data-setting="defaultCatId">
              <option value="">First category</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${s.defaultCatId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default reminder</strong><small>For new events</small></div>
            <select class="select select-sm" data-setting="defaultReminder" data-type="nullable-int">
              ${REMINDER_OPTIONS.map(([v, label]) => `<option value="${v}" ${String(s.defaultReminder ?? '') === v ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="card settings-card">
          <div class="card-head"><h2>${icon('calendar')} Planner</h2></div>
          <div class="setting-row">
            <div class="setting-text"><strong>Visible hours</strong><small>The grid range</small></div>
            <div class="inline-inputs">
              <input class="input input-sm" type="time" step="900" data-setting="dayStart" data-type="time" value="${timeInputValue(s.dayStart)}">
              <span class="muted">to</span>
              <input class="input input-sm" type="time" step="900" data-setting="dayEnd" data-type="time" value="${timeInputValue(Math.min(s.dayEnd, 1439))}">
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Slot size</strong><small>Snap interval when dragging</small></div>
            <select class="select select-sm" data-setting="slot" data-type="int">
              ${[15, 20, 30, 60].map((m) => `<option value="${m}" ${Number(s.slot) === m ? 'selected' : ''}>${m} min</option>`).join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default event length</strong><small>New blocks start with this</small></div>
            <select class="select select-sm" data-setting="defaultDuration" data-type="int">
              ${[15, 30, 45, 60, 90, 120].map((m) => `<option value="${m}" ${Number(s.defaultDuration) === m ? 'selected' : ''}>${m} min</option>`).join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default repeat</strong><small>For new events</small></div>
            <select class="select select-sm" data-setting="defaultEventRepeat">
              ${[['weekly', 'Every week'], ['daily', 'Every day'], ['once', 'This date only']]
                .map(([v, label]) => `<option value="${v}" ${s.defaultEventRepeat === v ? 'selected' : ''}>${label}</option>`)
                .join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Overlap layout</strong><small>Conflicting blocks sit side by side</small></div>
            <span class="badge-soft">Automatic</span>
          </div>
          ${toggleRow({ label: 'Current time line', hint: 'Red line on today’s timetable', setting: 'showNowLine', value: s.showNowLine !== false })}
          ${toggleRow({ label: 'Scroll to current time', hint: 'Open the planner near now instead of 8:00', setting: 'scrollToNow', value: s.scrollToNow })}
        </div>

        <div class="card settings-card">
          <div class="card-head"><h2>${icon('tasks')} Tasks</h2></div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default task category</strong><small>New tasks start in this category</small></div>
            <select class="select select-sm" data-setting="defaultTaskCatId">
              <option value="">No category</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${s.defaultTaskCatId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default priority</strong><small>For new tasks</small></div>
            <select class="select select-sm" data-setting="defaultTaskPriority" data-type="int">
              ${[[0, 'Low'], [1, 'Medium'], [2, 'High']]
                .map(([v, label]) => `<option value="${v}" ${Number(s.defaultTaskPriority) === v ? 'selected' : ''}>${label}</option>`)
                .join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Default task length</strong><small>Used when a task is placed on the calendar</small></div>
            <select class="select select-sm" data-setting="defaultTaskMins" data-type="int">
              ${[15, 30, 45, 60, 90, 120]
                .map((m) => `<option value="${m}" ${Number(s.defaultTaskMins) === m ? 'selected' : ''}>${m} min</option>`)
                .join('')}
            </select>
          </div>
        </div>

        <div class="card settings-card">
          <div class="card-head"><h2>${icon('timer')} Focus timer</h2></div>
          <div class="setting-row">
            <div class="setting-text"><strong>Focus length</strong><small>Minutes per work block</small></div>
            <input class="input input-sm input-num" type="number" min="1" max="180" data-setting="workMins" data-type="int" value="${s.workMins}">
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Short break</strong><small>Minutes</small></div>
            <input class="input input-sm input-num" type="number" min="1" max="60" data-setting="breakMins" data-type="int" value="${s.breakMins}">
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Long break</strong><small>Minutes</small></div>
            <input class="input input-sm input-num" type="number" min="1" max="90" data-setting="longBreakMins" data-type="int" value="${s.longBreakMins}">
          </div>
          ${toggleRow({ label: 'Auto-start breaks', hint: 'Start the break when focus ends', setting: 'autoStartBreaks', value: s.autoStartBreaks })}
          ${toggleRow({ label: 'Auto-start next focus', hint: 'Start focus when a break ends', setting: 'autoStartFocus', value: s.autoStartFocus })}
          <div class="setting-row">
            <div class="setting-text"><strong>Default focus category</strong><small>Used when no task is linked</small></div>
            <select class="select select-sm" data-setting="defaultFocusCatId">
              <option value="">No category</option>
              ${state.categories.map((c) => `<option value="${c.id}" ${s.defaultFocusCatId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
            </select>
          </div>
          <div class="setting-row setting-row-col">
            <div class="setting-text"><strong>Notifications & sound</strong><small>Reminders and timer alerts</small></div>
            <div class="inline-actions">
              ${toggleRow({ label: 'Enable alerts', hint: '', setting: 'notifications', value: s.notifications })}
              <button type="button" class="btn btn-sm" data-permission>${icon('bell')} Browser permission</button>
              <button type="button" class="btn btn-sm" data-test-alert>Test</button>
            </div>
          </div>
        </div>

        <div class="card settings-card settings-card-wide">
          <div class="card-head">
            <h2>${icon('filter')} Categories</h2>
            <span class="card-sub">Colours and weekly hour targets</span>
          </div>
          <div class="category-table">
            ${state.categories
              .map(
                (cat) => `
              <div class="category-row" data-cat-row="${cat.id}">
                <span class="cat-dot" style="--cat:${store.COLORS[cat.color]}"></span>
                <input class="input input-sm" data-cat-name="${cat.id}" value="${esc(cat.name)}" maxlength="30" aria-label="Category name">
                <select class="select select-sm" data-cat-color="${cat.id}" aria-label="Category colour">
                  ${ACCENTS.concat('slate')
                    .map((c) => `<option value="${c}" ${cat.color === c ? 'selected' : ''}>${c[0].toUpperCase() + c.slice(1)}</option>`)
                    .join('')}
                </select>
                <label class="target-input">
                  <input class="input input-sm input-num" type="number" min="0" max="80" step="0.5" data-cat-target="${cat.id}" value="${cat.target || 0}">
                  <span>h / week</span>
                </label>
                <button type="button" class="icon-btn icon-btn-sm" data-cat-delete="${cat.id}" title="Delete category">${icon('trash')}</button>
              </div>`,
              )
              .join('')}
          </div>
          <div class="category-add">
            <input class="input input-sm" data-new-cat-name placeholder="New category name" maxlength="30">
            <select class="select select-sm" data-new-cat-color>
              ${ACCENTS.map((c) => `<option value="${c}">${c[0].toUpperCase() + c.slice(1)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-sm btn-primary" data-new-cat>${icon('plus')} Add</button>
          </div>
        </div>

        <div class="card settings-card">
          <div class="card-head"><h2>${icon('sun')} Appearance</h2></div>
          <div class="setting-row">
            <div class="setting-text"><strong>Language</strong><small>Changes the language of the whole app</small></div>
            <select class="select select-sm" data-setting="language" data-no-i18n aria-label="Language">
              ${LANGUAGES.map((l) => `<option value="${l.id}" ${s.language === l.id ? 'selected' : ''}>${l.label}</option>`).join('')}
            </select>
          </div>
          <div class="setting-row">
            <div class="setting-text"><strong>Theme</strong><small>Follow the system or pick one</small></div>
            <div class="segmented segmented-sm" data-theme-picker>
              ${['system', 'light', 'dark'].map((t) => `<button type="button" data-theme="${t}" class="${s.theme === t ? 'is-active' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}
            </div>
          </div>
          <div class="setting-row setting-row-col">
            <div class="setting-text"><strong>Accent</strong><small>Used for highlights and the timer</small></div>
            <div class="accent-row">
              ${ACCENTS.map((a) => `<button type="button" class="accent-swatch ${s.accent === a ? 'is-active' : ''}" data-accent="${a}" style="--swatch:${store.COLORS[a]}" aria-label="${a}">${s.accent === a ? icon('check') : ''}</button>`).join('')}
            </div>
          </div>
          ${toggleRow({ label: 'Reduce motion', hint: 'Turn off animations and transitions', setting: 'reduceMotion', value: s.reduceMotion })}
        </div>

        <div class="card settings-card">
          <div class="card-head"><h2>${icon('download')} Your data</h2></div>
          <p class="settings-note">Back up your planner as a JSON file, or sign in from the top bar to sync it across devices.</p>
          <div class="data-actions">
            <button type="button" class="btn btn-sm" data-export>${icon('download')} Export JSON</button>
            <button type="button" class="btn btn-sm" data-import>${icon('upload')} Import JSON</button>
            <button type="button" class="btn btn-sm" data-ics>${icon('calendar')} Export .ics</button>
            <button type="button" class="btn btn-sm" data-import-ics>${icon('upload')} Import Google Calendar (.ics)</button>
            <button type="button" class="btn btn-sm" data-install>${icon('plus')} Install app</button>
            <button type="button" class="btn btn-sm" data-print-week>${icon('printer')} Print week</button>
            <input type="file" accept="application/json,.json" hidden data-import-input>
          </div>
          <div class="data-meta">${(storageBytes / 1024).toFixed(1)} KB stored locally · ${state.events.length} events · ${state.tasks.length} tasks</div>
          <div class="setting-row backup-row">
            <div class="setting-text">
              <strong>Daily backup</strong>
              <small>${latestBackup
                ? `One copy each day · Keeps up to 7 days (${backups.length} saved)`
                : 'Saves one copy each day on this device · Keeps up to 7 days'}</small>
            </div>
            <div class="backup-controls">
              <select class="select select-sm" data-backup-day aria-label="Choose backup day" ${latestBackup ? '' : 'disabled'}>${backupOptions}</select>
              <button type="button" class="btn btn-sm" data-restore-backup ${latestBackup ? '' : 'disabled'}>${icon('reset')} Restore</button>
            </div>
          </div>
        </div>

        <div class="card settings-card settings-card-wide">
          <div class="card-head"><h2>${icon('alert')} Danger zone</h2></div>
          <div class="settings-group">
            <h3 class="settings-group-title">Account settings</h3>
            ${session
              ? `<div class="setting-row">
                  <div class="setting-text">
                    <strong>Two-factor authentication</strong>
                    <small data-two-factor-hint>${twoFactor.error ? 'Could not load 2FA status. Reopen Settings to try again.' : (twoFactor.loaded ? twoFactorHintText(twoFactor.enabled) : 'Loading…')}</small>
                  </div>
                  <button type="button" class="switch ${twoFactor.enabled ? 'is-on' : ''}" role="switch" aria-checked="${twoFactor.enabled}" aria-label="Two-factor authentication" data-toggle-2fa ${twoFactor.loaded && !twoFactor.busy ? '' : 'disabled'}>
                    <span class="switch-knob"></span>
                  </button>
                </div>
                <div class="device-block">
                  <div class="device-block-head">
                    <strong>My devices</strong>
                    <small>Devices that passed two-factor login do not ask for a code again. Remove one to ask for a code on its next login.</small>
                  </div>
                  <div class="device-list" data-device-list>${devicesMarkup()}</div>
                </div>
                <div class="data-actions">
                  <button type="button" class="btn btn-sm btn-ghost" data-reset-password>${icon('reset')} Reset password</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-account-logout>${icon('logout')} Log out</button>
                  <button type="button" class="btn btn-sm btn-danger-outline" data-delete-account>${icon('trash')} Delete account</button>
                </div>
                <p class="settings-note">Account actions affect every device. Delete account removes your account, synced planner and cloud backups for good.</p>`
              : '<p class="settings-note">Sign in to manage account settings, including two-factor authentication.</p>'}
          </div>
          <div class="settings-group">
            <h3 class="settings-group-title">This device</h3>
            <p class="settings-note">Reset clears everything on this device. Load demo data first to explore.</p>
            <div class="data-actions">
              <button type="button" class="btn btn-sm btn-ghost" data-sample>${icon('sparkles')} Load demo data</button>
              <button type="button" class="btn btn-sm btn-danger-outline" data-reset>${icon('trash')} Reset everything</button>
            </div>
          </div>
        </div>

        <div class="card settings-card settings-card-wide">
          <div class="card-head"><h2>${icon('command')} Keyboard shortcuts</h2></div>
          <div class="shortcut-grid">
            <div><kbd>⌘</kbd><kbd>K</kbd><span>Command palette</span></div>
            <div><kbd>1</kbd>–<kbd>9</kbd><span>Switch tabs (1 Planner, 2 Bookings, 3 Whiteboard … 9 Settings)</span></div>
            <div><kbd>N</kbd><span>New event</span></div>
            <div><kbd>⇧</kbd><kbd>N</kbd><span>New task</span></div>
            <div><kbd>T</kbd><span>Jump to today</span></div>
            <div><kbd>D</kbd><span>Toggle dark / light theme</span></div>
            <div><kbd>←</kbd><kbd>→</kbd><span>Previous / next week</span></div>
            <div><kbd>Space</kbd><span>Play / pause music (Music tab)</span></div>
            <div><kbd>⌘</kbd><kbd>S</kbd><span>Save the board (Whiteboard) or sync now (signed in)</span></div>
            <div><kbd>V</kbd><kbd>H</kbd><kbd>P</kbd><kbd>M</kbd><kbd>E</kbd><kbd>T</kbd><kbd>N</kbd><kbd>S</kbd><kbd>C</kbd><span>Whiteboard tools: select, hand, pen, highlighter, eraser, text, note, shapes, code block</span></div>
            <div><kbd>⌘</kbd><kbd>D</kbd><span>Duplicate selected objects (Whiteboard)</span></div>
            <div><kbd>+</kbd><kbd>−</kbd><kbd>!</kbd><span>Zoom in or out and fit all content (Whiteboard)</span></div>
            <div><kbd>⌘</kbd><kbd>Z</kbd><span>Undo</span></div>
            <div><kbd>⇧</kbd><kbd>⌘</kbd><kbd>Z</kbd><span>Redo</span></div>
            <div><kbd>?</kbd><span>Shortcut help</span></div>
            <div><kbd>Esc</kbd><span>Close dialogs</span></div>
          </div>
        </div>
      </div>
    </section>`;

  root.innerHTML = html;
  mount(root);
}

function applySetting(key, value) {
  store.mutate((st) => {
    if (key === 'dayEnd' && value <= st.settings.dayStart + 30) {
      value = st.settings.dayStart + 60;
    }
    if (key === 'dayStart' && value >= st.settings.dayEnd - 30) {
      value = st.settings.dayEnd - 60;
    }
    st.settings[key] = value;
    if (key === 'theme') st.settings.themeChosen = true;
  }, { history: false });
}

function mount(root) {
  root.querySelectorAll('[data-setting]').forEach((el) => {
    const commit = () => {
      const key = el.dataset.setting;
      const type = el.dataset.type;
      let value = el.value;
      if (type === 'int' || type === 'number') value = Number(value);
      if (type === 'nullable-int') value = value === '' ? null : Number(value);
      if (type === 'time') value = parseTimeValue(value);
      if (value == null || (typeof value === 'number' && Number.isNaN(value))) return;
      applySetting(key, value);
    };
    if (el.tagName === 'INPUT' && el.type === 'text') {
      el.addEventListener('change', commit);
      el.addEventListener('blur', commit);
    } else {
      el.addEventListener('change', commit);
    }
  });

  const avatarInput = root.querySelector('[data-avatar-input]');
  const avatarUploadBtn = root.querySelector('[data-avatar-upload]');
  avatarUploadBtn?.addEventListener('click', () => avatarInput?.click());
  avatarInput?.addEventListener('change', async () => {
    const file = avatarInput.files?.[0];
    if (!file) return;
    if (avatarUploadBtn) avatarUploadBtn.disabled = true;
    const oldLabel = avatarUploadBtn ? avatarUploadBtn.innerHTML : '';
    if (avatarUploadBtn) avatarUploadBtn.textContent = 'Uploading…';
    try {
      if (!file.type.startsWith('image/')) throw new Error('Choose an image file.');
      if (file.size > 8 * 1024 * 1024) throw new Error('Image must be 8 MB or smaller.');
      const dataUrl = await fileToAvatarDataUrl(file);
      await updateAvatar(dataUrl);
      toast('Profile picture updated', { type: 'success' });
      renderSettings(root, store.get());
    } catch (err) {
      toast((err && err.message) || 'Could not update the profile picture.', { type: 'warn' });
      if (avatarUploadBtn) {
        avatarUploadBtn.disabled = false;
        avatarUploadBtn.innerHTML = oldLabel;
      }
    } finally {
      avatarInput.value = '';
    }
  });
  root.querySelector('[data-avatar-remove]')?.addEventListener('click', async () => {
    const removeBtn = root.querySelector('[data-avatar-remove]');
    if (removeBtn) removeBtn.disabled = true;
    try {
      await updateAvatar('');
      toast('Profile picture removed', { type: 'success' });
      renderSettings(root, store.get());
    } catch (err) {
      if (removeBtn) removeBtn.disabled = false;
      toast((err && err.message) || 'Could not remove the profile picture.', { type: 'warn' });
    }
  });

  const accountNameInput = root.querySelector('[data-account-name]');
  const saveNameBtn = root.querySelector('[data-save-name]');
  root.querySelector('[data-unlock-name]')?.addEventListener('click', () => {
    nameUnlocked = true;
    renderSettings(root, store.get());
    setTimeout(() => root.querySelector('[data-account-name]')?.focus(), 30);
  });
  const commitAccountName = async () => {
    if (!accountNameInput || !saveNameBtn || saveNameBtn.disabled) return;
    const name = normalizeDisplayName(accountNameInput.value);
    const problem = displayNameError(name);
    if (problem) {
      toast(problem, { type: 'warn' });
      accountNameInput.focus();
      return;
    }
    const session = getSession();
    if (!session || !session.user) return;
    if (name === session.user.display_name) {
      nameUnlocked = false;
      renderSettings(root, store.get());
      return;
    }
    saveNameBtn.disabled = true;
    saveNameBtn.textContent = 'Saving…';
    nameUnlocked = false;
    try {
      await updateDisplayName(name);
      store.mutate((st) => {
        st.settings.name = name;
      }, { history: false });
      toast('Display name updated', { type: 'success' });
    } catch (err) {
      nameUnlocked = true;
      renderSettings(root, store.get());
      toast((err && err.message) || 'Could not update the name. Try again.', { type: 'warn' });
    }
  };
  saveNameBtn?.addEventListener('click', commitAccountName);
  accountNameInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitAccountName();
    }
  });

  const toggle2fa = root.querySelector('[data-toggle-2fa]');
  if (toggle2fa) {
    if (!twoFactor.loaded && !twoFactor.busy && !twoFactor.error) {
      const uid = twoFactor.userId;
      twoFactor.busy = true;
      getTwoFactorStatus().then((enabled) => {
        if (twoFactor.userId !== uid) return;
        twoFactor.enabled = enabled;
        twoFactor.loaded = true;
        twoFactor.error = false;
        twoFactor.busy = false;
        paintTwoFactor(root);
        paintDevices(root);
      }).catch(() => {
        if (twoFactor.userId !== uid) return;
        twoFactor.error = true;
        twoFactor.busy = false;
        paintTwoFactor(root);
      });
    }
    toggle2fa.addEventListener('click', async () => {
      if (!twoFactor.loaded || twoFactor.busy) return;
      const next = !twoFactor.enabled;
      twoFactor.busy = true;
      paintTwoFactor(root);
      try {
        const saved = await setTwoFactorEnabled(next);
        twoFactor.enabled = saved;
        paintTwoFactor(root);
        devicesRequest += 1;
        devicesFetching = false;
        devices.loaded = false;
        devices.error = false;
        devices.busy = false;
        devices.items = [];
        paintDevices(root);
        if (twoFactor.userId) {
          refreshDevices(twoFactor.userId);
          startDevicesPoll(twoFactor.userId);
        }
        toast(saved
          ? 'Two-factor authentication is on. New devices get a 6-digit code by email.'
          : 'Two-factor authentication is off.', { type: 'success', duration: 5000 });
      } catch (err) {
        paintTwoFactor(root);
        toast((err && err.message) || 'Could not update two-factor authentication. Try again.', { type: 'warn' });
      } finally {
        twoFactor.busy = false;
        paintTwoFactor(root);
      }
    });
  }

  devicesRoot = root;
  bindDeviceButtons(root);
  fillDeviceGeo(root);
  if (twoFactor.userId) {
    if (!devices.loaded || devices.error) refreshDevices(twoFactor.userId);
    startDevicesPoll(twoFactor.userId);
  } else {
    stopDevicesPoll();
  }

  root.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.dataset.toggle;
      const next = !store.get().settings[key];
      if (key === 'notifications' && next && window.Notification && Notification.permission !== 'granted') {
        try {
          await Notification.requestPermission();
        } catch {
          /* ignore */
        }
      }
      applySetting(key, next);
    });
  });

  root.querySelectorAll('[data-theme]').forEach((btn) => {
    btn.addEventListener('click', () => applySetting('theme', btn.dataset.theme));
  });
  root.querySelectorAll('[data-accent]').forEach((btn) => {
    btn.addEventListener('click', () => applySetting('accent', btn.dataset.accent));
  });

  root.querySelector('[data-permission]')?.addEventListener('click', async () => {
    if (!window.Notification) {
      toast('This browser does not expose notifications', { type: 'warn' });
      return;
    }
    try {
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        applySetting('notifications', true);
        toast('Notifications enabled', { type: 'success' });
      } else {
        toast('Permission was not granted', { type: 'warn' });
      }
    } catch {
      toast('Could not request permission', { type: 'warn' });
    }
  });
  root.querySelector('[data-test-alert]')?.addEventListener('click', () => {
    beep(780, 0.16);
    toast('This is how reminders look', { type: 'info' });
    try {
      if (window.Notification && Notification.permission === 'granted') {
        new Notification('Tempo', { body: 'This is a test reminder.' });
      }
    } catch {
      /* ignore */
    }
  });

  // Category editing
  root.querySelectorAll('[data-cat-name]').forEach((input) => {
    input.addEventListener('change', () => {
      const id = input.dataset.catName;
      const name = input.value.trim();
      if (!name) {
        input.value = store.categoryById(id)?.name || '';
        return;
      }
      store.mutate((st) => {
        const cat = st.categories.find((c) => c.id === id);
        if (cat) cat.name = name;
      });
    });
  });
  root.querySelectorAll('[data-cat-color]').forEach((select) => {
    select.addEventListener('change', () => {
      const id = select.dataset.catColor;
      store.mutate((st) => {
        const cat = st.categories.find((c) => c.id === id);
        if (cat) cat.color = select.value;
      });
    });
  });
  root.querySelectorAll('[data-cat-target]').forEach((input) => {
    input.addEventListener('change', () => {
      const id = input.dataset.catTarget;
      const value = Math.max(0, Number(input.value) || 0);
      store.mutate((st) => {
        const cat = st.categories.find((c) => c.id === id);
        if (cat) cat.target = value;
      });
    });
  });
  root.querySelectorAll('[data-cat-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.catDelete;
      const cat = store.categoryById(id);
      if (!cat) return;
      if (store.get().categories.length <= 1) {
        toast('Keep at least one category', { type: 'warn' });
        return;
      }
      const affected = store.get().events.filter((e) => e.catId === id).length;
      const ok = await confirmDialog({
        title: `Delete “${esc(cat.name)}”?`,
        message: `${affected ? `${affected} calendar blocks will become uncategorised. ` : ''}This cannot be undone unless you undo immediately.`,
        confirmText: 'Delete category',
        danger: true,
      });
      if (!ok) return;
      store.mutate((st) => {
        st.categories = st.categories.filter((c) => c.id !== id);
        st.events.forEach((e) => {
          if (e.catId === id) e.catId = '';
        });
        st.tasks.forEach((t) => {
          if (t.catId === id) t.catId = '';
        });
      });
      toast('Category deleted', { type: 'success', action: { label: 'Undo', onClick: () => store.undo() } });
    });
  });
  root.querySelector('[data-new-cat]')?.addEventListener('click', () => {
    const nameInput = root.querySelector('[data-new-cat-name]');
    const colorSelect = root.querySelector('[data-new-cat-color]');
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.focus();
      return;
    }
    store.mutate((st) => {
      st.categories.push({
        id: uid('cat'),
        name,
        color: colorSelect.value,
        target: 0,
      });
    });
    toast('Category added', { type: 'success' });
  });

  // Data tools
  root.querySelector('[data-export]')?.addEventListener('click', () => {
    downloadFile(`tempo-backup-${dateKey(new Date())}.json`, store.exportPayload(), 'application/json');
    toast('Backup downloaded', { type: 'success' });
  });

  root.querySelector('[data-restore-backup]')?.addEventListener('click', async () => {
    const list = getLocalBackups();
    const picked = root.querySelector('[data-backup-day]')?.value;
    const backup = list.find((b) => b.date === picked) || list[0];
    if (!backup) {
      toast('No backup is saved yet', { type: 'warn' });
      return;
    }
    const when = new Date(backup.savedAt || parseKey(backup.date) || Date.now());
    const ok = await confirmDialog({
      title: 'Restore daily backup?',
      message: `Restore the planner saved on ${formatLongDate(when)}? Current events, tasks, notes and categories will be replaced.`,
      confirmText: 'Restore',
      danger: true,
    });
    if (!ok) return;
    const before = store.exportPayload();
    restoreBackup(backup);
    toast('Backup restored', {
      type: 'success',
      action: { label: 'Undo', onClick: () => store.replaceAll(JSON.parse(before)) },
    });
  });

  const importInput = root.querySelector('[data-import-input]');
  root.querySelector('[data-import]')?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const text = await readFileText(file);
      const data = JSON.parse(text);
      if (!Array.isArray(data.events) && !Array.isArray(data.tasks)) {
        toast('That file does not look like a Tempo backup', { type: 'warn' });
        return;
      }
      const ok = await confirmDialog({
        title: 'Replace current planner?',
        message: 'Importing replaces your current events, tasks, notes and categories with the file contents.',
        confirmText: 'Import',
        danger: true,
      });
      if (!ok) return;
      store.replaceAll(data);
      toast('Planner imported', { type: 'success' });
    } catch {
      toast('Could not read that file', { type: 'warn' });
    } finally {
      importInput.value = '';
    }
  });

  root.querySelector('[data-ics]')?.addEventListener('click', () => {
    const state = store.get();
    if (!state.events.length) {
      toast('No events to export yet', { type: 'warn' });
      return;
    }
    downloadFile('tempo-calendar.ics', buildIcs(state), 'text/calendar');
    toast('Calendar file downloaded', { type: 'success' });
  });

  root.querySelector('[data-import-ics]')?.addEventListener('click', () => {
    importIcsFile();
  });

  root.querySelector('[data-install]')?.addEventListener('click', async () => {
    const prompt = window.__tempoInstallPrompt;
    if (!prompt) {
      toast('Open your browser menu and choose “Install app” or “Add to Home Screen”', {
        type: 'info',
        duration: 6500,
      });
      return;
    }
    prompt.prompt();
    try {
      const { outcome } = await prompt.userChoice;
      window.__tempoInstallPrompt = null;
      toast(outcome === 'accepted' ? 'Tempo installed' : 'Install dismissed', {
        type: outcome === 'accepted' ? 'success' : 'info',
      });
    } catch {
      window.__tempoInstallPrompt = null;
    }
  });

  root.querySelector('[data-print-week]')?.addEventListener('click', () => {
    store.setUi({ view: 'week' });
    setTimeout(() => window.print(), 250);
  });

  root.querySelector('[data-sample]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Load demo data?',
      message: 'Your current planner will be replaced with the demo timetable, tasks and notes.',
      confirmText: 'Load demo',
      danger: true,
    });
    if (!ok) return;
    store.resetAllSample();
    toast('Demo data loaded', { type: 'success' });
  });

  root.querySelector('[data-reset]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Reset everything?',
      message: 'All events, tasks, notes, categories and focus sessions on this device will be erased.',
      confirmText: 'Erase everything',
      danger: true,
    });
    if (!ok) return;
    store.resetAll(false);
    toast('Planner reset', { type: 'success' });
  });

  root.querySelector('[data-reset-password]')?.addEventListener('click', () => {
    const session = getSession();
    if (!session || !session.user) return;
    openForgotPasswordModal(session.user.email || '');
  });

  root.querySelector('[data-account-logout]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Log out?',
      message: 'Your planner stays on this device. Log in again to sync new changes.',
      confirmText: 'Log out',
    });
    if (!ok) return;
    await signOut();
    toast('Logged out', { type: 'info' });
  });

  root.querySelector('[data-delete-account]')?.addEventListener('click', async () => {
    const confirmed = await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const modal = openModal({
        title: 'Delete your account?',
        subtitle: 'This action cannot be undone',
        size: 'sm',
        body: `
          <p class="modal-text">This removes your Tempo account, synced planner data and cloud backups. Your planner on this device stays.</p>
          <form class="form" id="delete-account-form" novalidate>
            <label class="field">
              <span class="field-label">Type "Confirm" to continue</span>
              <input class="input" type="text" name="confirm" placeholder="Confirm" autocomplete="off" autocapitalize="words" spellcheck="false" data-delete-confirm>
            </label>
            <p class="form-error" data-form-error hidden></p>
          </form>`,
        footer: `<button type="button" class="btn" data-delete-cancel>Cancel</button>
                 <button type="button" class="btn btn-danger" data-delete-confirm-btn disabled>Delete account</button>`,
        onClose: () => finish(false),
      });
      const input = modal.el.querySelector('[data-delete-confirm]');
      const delBtn = modal.el.querySelector('[data-delete-confirm-btn]');
      const cancelBtn = modal.el.querySelector('[data-delete-cancel]');
      const errBox = modal.el.querySelector('[data-form-error]');
      const matches = () => input.value.trim() === 'Confirm';
      input.addEventListener('input', () => {
        delBtn.disabled = !matches();
        if (errBox) {
          errBox.hidden = true;
          errBox.textContent = '';
        }
      });
      cancelBtn.addEventListener('click', () => {
        finish(false);
        modal.close();
      });
      const submit = () => {
        if (!matches()) {
          if (errBox) {
            errBox.hidden = false;
            errBox.textContent = 'Type "Confirm" to delete your account.';
          }
          input.focus();
          return;
        }
        finish(true);
        modal.close();
      };
      delBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      });
    });
    if (!confirmed) return;
    try {
      await deleteAccount();
      toast('Account deleted', { type: 'success' });
    } catch (err) {
      toast((err && err.message) || 'Could not delete the account. Try again.', { type: 'warn' });
    }
  });
}

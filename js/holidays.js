/* Public holidays (by country) and special days for planner date boxes. */

const SPECIAL_DAYS = {
  '01-01': "New Year's Day",
  '02-14': "Valentine's Day",
  '03-08': "International Women's Day",
  '03-20': 'International Day of Happiness',
  '04-22': 'Earth Day',
  '05-01': 'Labour Day',
  '06-05': 'World Environment Day',
  '06-21': 'International Yoga Day',
  '07-30': 'International Friendship Day',
  '09-21': 'International Day of Peace',
  '10-01': 'International Coffee Day',
  '10-31': 'Halloween',
  '12-25': 'Christmas Day',
  '12-31': "New Year's Eve",
};

const CACHE_KEY = 'tempo.holidays.v1';
const COUNTRY_KEY = 'tempo.holiday-country.v1';

let cache = {};
try {
  const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) cache = saved;
} catch {
  cache = {};
}

let country = '';
try {
  country = localStorage.getItem(COUNTRY_KEY) || '';
} catch {
  country = '';
}
let countryTried = !!country;
let detecting = false;
const pending = new Set();
const listeners = new Set();
let lastYears = [];

function countryFromLanguage() {
  try {
    const loc = String(navigator.language || '');
    const match = loc.match(/[-_]([A-Za-z]{2})$/);
    return match ? match[1].toUpperCase() : '';
  } catch {
    return '';
  }
}

function saveCache() {
  try {
    const keys = Object.keys(cache);
    for (const key of keys.slice(0, Math.max(0, keys.length - 16))) delete cache[key];
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* ignore */
  }
}

function notify() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* ignore */
    }
  });
}

function setCountry(code) {
  const next = /^[A-Z]{2}$/.test(code || '') ? code : '';
  if (next === country) return;
  country = next;
  try {
    localStorage.setItem(COUNTRY_KEY, country);
  } catch {
    /* ignore */
  }
  if (country) {
    for (const year of lastYears) fetchYear(year);
  }
}

function detectCountry() {
  if (countryTried || detecting) return;
  countryTried = true;
  detecting = true;
  const guess = countryFromLanguage();
  fetch('https://ipwho.is/?fields=success,country_code')
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const code = data && data.success ? String(data.country_code || '').toUpperCase() : '';
      setCountry(code || guess);
    })
    .catch(() => {
      setCountry(guess);
    })
    .finally(() => {
      detecting = false;
    });
}

async function fetchYear(year) {
  if (!country) return;
  const key = `${country}-${year}`;
  if (Object.prototype.hasOwnProperty.call(cache, key) || pending.has(key)) return;
  pending.add(key);
  let changed = false;
  try {
    const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/${country}`);
    const map = {};
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item.date === 'string' && (item.name || item.localName)) {
            map[item.date] = String(item.localName || item.name);
          }
        }
      }
    }
    cache[key] = map;
    saveCache();
    changed = true;
  } catch {
    // Offline: remember the miss for this session so we do not fetch on every render.
    cache[key] = {};
    changed = true;
  } finally {
    pending.delete(key);
    if (changed) notify();
  }
}

/** Load holidays for the given years. onChange runs again when new data arrives. */
export function ensureHolidays(years, onChange) {
  if (typeof onChange === 'function') listeners.add(onChange);
  const list = (Array.isArray(years) ? years : [years]).filter((y) => Number.isFinite(y));
  if (!list.length) return;
  lastYears = list;
  if (!country) detectCountry();
  if (country) {
    for (const year of list) fetchYear(year);
  }
}

/** Short label for a date key (YYYY-MM-DD), or '' when the day is not special. */
export function holidayLabel(key) {
  const text = String(key || '');
  if (text.length < 10) return '';
  const special = SPECIAL_DAYS[text.slice(5)] || '';
  const year = text.slice(0, 4);
  const local = (country && cache[`${country}-${year}`] && cache[`${country}-${year}`][text]) || '';
  return local || special;
}

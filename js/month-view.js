/* Month calendar view for the planner. */

import * as store from './store.js?v=3';
import { icon, pageHead } from './ui.js';
import { bookingInstancesForDate } from './booking-calendar.js?v=1';
import {
  dateKey, parseKey, addDays, startOfWeek, timeLabel, durationLabel, esc,
  DAY_SHORT, formatLongDate, MONTH_SHORT,
} from './util.js';
import { ensureHolidays, holidayLabel } from './holidays.js?v=1';

function anchorDate(state) {
  return parseKey(state.ui.monthDate) || new Date();
}

export function monthGridDates(state) {
  const anchor = anchorDate(state);
  const weekStartsOn = state.settings.weekStart ?? 1;
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const gridStart = startOfWeek(first, weekStartsOn);
  const gridEnd = addDays(startOfWeek(last, weekStartsOn), 6);
  const dates = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) dates.push(new Date(d));
  return dates;
}

function onHolidaysUpdated() {
  if (store.get().ui.view === 'month') store.setUi({});
}

export function renderMonth(root, state) {
  const s = state.settings;
  const anchor = anchorDate(state);
  const dates = monthGridDates(state);
  ensureHolidays(Array.from(new Set(dates.map((d) => d.getFullYear()))), onHolidaysUpdated);
  const todayKey = dateKey(new Date());
  const monthIndex = anchor.getMonth();
  const monthLabel = anchor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const weekStartsOn = s.weekStart ?? 1;
  const dow = Array.from({ length: 7 }, (_, i) => DAY_SHORT[(weekStartsOn + i) % 7]);
  let totalBlocks = 0;
  let totalMinutes = 0;

  const cells = dates
    .map((d) => {
      const key = dateKey(d);
      const inMonth = d.getMonth() === monthIndex;
      const list = [...store.instancesForDate(state, d), ...bookingInstancesForDate(d)]
        .filter((i) => i.event.bookingId || !state.ui.hiddenCats.includes(i.event.catId))
        .sort((a, b) => a.start - b.start || a.end - b.end);
      if (inMonth) {
        totalBlocks += list.length;
        totalMinutes += list.reduce((sum, i) => sum + (i.end - i.start), 0);
      }
      const holiday = holidayLabel(key);
      const shown = list.slice(0, 3);
      const classes = [
        'month-cell',
        inMonth ? '' : 'is-outside',
        key === todayKey ? 'is-today' : '',
        [0, 6].includes(d.getDay()) ? 'is-weekend' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `
      <div class="${classes}" data-month-day="${key}" role="button" tabindex="0" aria-label="Open ${esc(formatLongDate(d))}">
        <div class="month-cell-head">
          <span class="month-daynum">${d.getDate()}</span>
          ${d.getDate() === 1 ? `<span class="month-cell-mon">${MONTH_SHORT[d.getMonth()]}</span>` : ''}
        </div>
        ${holiday ? `<span class="month-cell-holiday" title="${esc(holiday)}">${esc(holiday)}</span>` : ''}
        <div class="month-cell-events">
          ${shown
            .map((inst) => {
              const isBooking = !!inst.event.bookingId;
              const color = isBooking ? '#0ea5e9' : store.catColor(inst.event.catId);
              return `<span class="month-ev ${isBooking ? 'is-booking' : ''}" style="--cat:${color}" title="${esc(timeLabel(inst.start, s.hour24))} ${esc(inst.event.title)}"><i class="dot"></i><span>${esc(inst.event.title)}</span></span>`;
            })
            .join('')}
          ${list.length > shown.length ? `<span class="month-more">+${list.length - shown.length} more</span>` : ''}
        </div>
      </div>`;
    })
    .join('');

  const html = `
    <section class="page page-month">
      <header class="print-head">
        <div class="print-brand">
          <span class="print-wordmark">Tempo</span>
        </div>
        <div class="print-title-block">
          <h1>Month</h1>
          <p class="print-range">${esc(monthLabel)}</p>
        </div>
      </header>

      ${pageHead({
        eyebrow: 'Planner',
        title: 'Month',
        subtitle: `${totalBlocks} ${totalBlocks === 1 ? 'block' : 'blocks'} · ${durationLabel(totalMinutes) || '0m'} scheduled in ${esc(monthLabel)}`,
        actions: `<button type="button" class="btn btn-ghost" data-month-print>${icon('printer')} <span class="hide-sm">Print</span></button>`,
      })}

      <div class="week-toolbar">
        <div class="week-nav">
          <button type="button" class="icon-btn" data-month-prev aria-label="Previous month">${icon('chevronLeft')}</button>
          <button type="button" class="btn btn-sm" data-month-today>Today</button>
          <button type="button" class="icon-btn" data-month-next aria-label="Next month">${icon('chevronRight')}</button>
          <span class="week-label">${esc(monthLabel)}</span>
        </div>
        <div class="week-meta">
          <input class="input input-sm date-jump" type="date" value="${dateKey(anchor)}" data-month-jump aria-label="Jump to date">
          <div class="segmented segmented-sm">
            <button type="button" data-month-mode="day">Day</button>
            <button type="button" data-month-mode="week">Week</button>
            <button type="button" data-month-mode="month" class="is-active">Month</button>
            <button type="button" data-month-mode="agenda">Agenda</button>
          </div>
        </div>
      </div>

      <div class="card month-card">
        <div class="month-dow">${dow.map((name) => `<span>${name}</span>`).join('')}</div>
        <div class="month-grid">${cells}</div>
      </div>
    </section>`;

  root.innerHTML = html;

  const openDay = (key) => store.setUi({ view: 'day', dayDate: key });
  root.querySelectorAll('[data-month-day]').forEach((cell) => {
    cell.addEventListener('click', () => openDay(cell.dataset.monthDay));
    cell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDay(cell.dataset.monthDay);
      }
    });
  });
  const shiftMonth = (dir) => {
    const a = anchorDate(store.get());
    store.setUi({ monthDate: dateKey(new Date(a.getFullYear(), a.getMonth() + dir, 1)) });
  };
  root.querySelector('[data-month-prev]')?.addEventListener('click', () => shiftMonth(-1));
  root.querySelector('[data-month-next]')?.addEventListener('click', () => shiftMonth(1));
  root.querySelector('[data-month-today]')?.addEventListener('click', () => store.setUi({ monthDate: dateKey(new Date()) }));
  root.querySelector('[data-month-print]')?.addEventListener('click', () => window.print());
  root.querySelector('[data-month-jump]')?.addEventListener('change', (e) => {
    const d = parseKey(e.target.value);
    if (d) store.setUi({ monthDate: dateKey(d) });
  });
  root.querySelectorAll('[data-month-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const st = store.get();
      const mode = btn.dataset.monthMode;
      const base = anchorDate(st);
      const ws = st.settings.weekStart ?? 1;
      if (mode === 'week') store.setUi({ view: 'week', weekStart: dateKey(startOfWeek(base, ws)) });
      else if (mode === 'day') store.setUi({ view: 'day', dayDate: dateKey(base) });
      else if (mode === 'agenda') store.setUi({ view: 'agenda', weekStart: dateKey(startOfWeek(base, ws)) });
    });
  });
}

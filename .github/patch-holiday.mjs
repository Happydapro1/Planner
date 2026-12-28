import { readFileSync, writeFileSync } from 'node:fs';

function patch(file, pairs) {
  let text = readFileSync(file, 'utf8');
  for (const [a, b, all] of pairs) {
    const count = text.split(a).length - 1;
    if (all ? count < 1 : count !== 1) throw new Error(`Anchor count ${count} in ${file}: ${a.slice(0, 80)}`);
    text = all ? text.replaceAll(a, () => b) : text.replace(a, () => b);
  }
  writeFileSync(file, text);
  console.log('patched ' + file);
}

patch('js/store.js', [[
`    weekStart: dateKey(startOfWeek(new Date(), 1)),
    dayDate: dateKey(new Date()),`,
`    weekStart: dateKey(startOfWeek(new Date(), 1)),
    dayDate: dateKey(new Date()),
    monthDate: dateKey(new Date()),`,
]]);

patch('js/views/settings.js', [
  ['<em>Type</em>', '<em>Type:</em>'],
  ['<em>OS</em>', '<em>OS:</em>'],
  ['<em>IP address</em>', '<em>IP address:</em>'],
  ['<em>Location</em>', '<em>Location:</em>'],
]);

patch('js/views/week.js', [
  [
    `import { getSession } from '../auth.js?v=10';`,
    `import { getSession } from '../auth.js?v=10';
import { ensureHolidays, holidayLabel } from '../holidays.js?v=1';`,
  ],
  [
    `const DEFAULT_TITLE = document.title;`,
    `const DEFAULT_TITLE = document.title;
let holidaysTick = false;

function onHolidaysUpdated() {
  if (holidaysTick) return;
  holidaysTick = true;
  setTimeout(() => {
    holidaysTick = false;
    const view = store.get().ui.view;
    if (view === 'week' || view === 'day' || view === 'agenda') store.setUi({});
  }, 0);
}`,
  ],
  [
    `  const isAgenda = state.ui.view === 'agenda';
  const dates = store.displayedDates(state);
  const map = instancesMap(state, dates);`,
    `  const isAgenda = state.ui.view === 'agenda';
  const dates = store.displayedDates(state);
  ensureHolidays(Array.from(new Set(dates.map((d) => d.getFullYear()))), onHolidaysUpdated);
  const map = instancesMap(state, dates);`,
  ],
  [
    `      const dayBlocks = visible(map[key]).length;`,
    `      const dayBlocks = visible(map[key]).length;
      const holiday = holidayLabel(key);
      const holidayHtml = holiday ? '<span class="day-head-holiday" title="' + esc(holiday) + '">' + esc(holiday) + '</span>' : '';`,
  ],
  [
    `          <span class="day-head-date">\${d.getDate()}</span>`,
    `          <span class="day-head-date">\${d.getDate()}</span>
          \${holidayHtml}`,
  ],
  [
    `          <div class="segmented segmented-sm">
            <button type="button" data-mode="week" class="\${state.ui.view === 'week' ? 'is-active' : ''}">Week</button>
            <button type="button" data-mode="day" class="\${state.ui.view === 'day' ? 'is-active' : ''}">Day</button>
            <button type="button" data-mode="agenda" class="\${state.ui.view === 'agenda' ? 'is-active' : ''}">Agenda</button>
          </div>`,
    `          <div class="segmented segmented-sm">
            <button type="button" data-mode="week" class="\${state.ui.view === 'week' ? 'is-active' : ''}">Week</button>
            <button type="button" data-mode="month">Month</button>
            <button type="button" data-mode="day" class="\${state.ui.view === 'day' ? 'is-active' : ''}">Day</button>
            <button type="button" data-mode="agenda" class="\${state.ui.view === 'agenda' ? 'is-active' : ''}">Agenda</button>
          </div>`,
  ],
  [
    `      const mode = btn.dataset.mode;
      const patch = { view: mode };
      if (mode === 'day' && !parseKey(state.ui.dayDate)) patch.dayDate = dateKey(new Date());
      store.setUi(patch);`,
    `      const mode = btn.dataset.mode;
      const patch = { view: mode };
      if (mode === 'day' && !parseKey(state.ui.dayDate)) patch.dayDate = dateKey(new Date());
      if (mode === 'month') {
        const base = state.ui.view === 'day' ? parseKey(state.ui.dayDate) : parseKey(state.ui.weekStart);
        patch.monthDate = dateKey(base || new Date());
      }
      store.setUi(patch);`,
  ],
]);

patch('js/app.js', [
  [
    `import { renderWeek, refreshWeekNow } from './views/week.js?v=26';`,
    `import { renderWeek, refreshWeekNow } from './views/week.js?v=27';
import { renderMonth } from './month-view.js?v=1';`,
  ],
  [
    `import { renderSettings } from './views/settings.js?v=23';`,
    `import { renderSettings } from './views/settings.js?v=24';`,
  ],
  [
    `  { id: 'week', match: ['week', 'day', 'agenda'], label: 'Planner', icon: 'calendar' },`,
    `  { id: 'week', match: ['week', 'day', 'agenda', 'month'], label: 'Planner', icon: 'calendar' },`,
  ],
  [
    `    if (planner) renderWeek(viewRoot, state);
    else if (view === 'tasks') renderTasks(viewRoot, state);`,
    `    if (planner) renderWeek(viewRoot, state);
    else if (view === 'month') renderMonth(viewRoot, state);
    else if (view === 'tasks') renderTasks(viewRoot, state);`,
  ],
  [
    `  store.setUi({
    weekStart: dateKey(startOfWeek(new Date(), s.weekStart)),
    dayDate: dateKey(new Date()),
    view: ['day', 'agenda'].includes(store.get().ui.view) ? store.get().ui.view : 'week',
  });`,
    `  store.setUi({
    weekStart: dateKey(startOfWeek(new Date(), s.weekStart)),
    dayDate: dateKey(new Date()),
    monthDate: dateKey(new Date()),
    view: ['day', 'agenda', 'month'].includes(store.get().ui.view) ? store.get().ui.view : 'week',
  });`,
  ],
  [
    `function navigateWeek(dir) {
  const state = store.get();
  if (!['week', 'day', 'agenda', 'stats'].includes(state.ui.view)) return;
  if (state.ui.view === 'day') {
    store.setUi({ dayDate: dateKey(addDays(parseKey(state.ui.dayDate) || new Date(), dir)) });
    return;
  }
  const start = parseKey(state.ui.weekStart) || startOfWeek(new Date(), state.settings.weekStart);
  store.setUi({ weekStart: dateKey(addDays(start, dir * 7)) });
}`,
    `function navigateWeek(dir) {
  const state = store.get();
  if (!['week', 'day', 'agenda', 'stats', 'month'].includes(state.ui.view)) return;
  if (state.ui.view === 'day') {
    store.setUi({ dayDate: dateKey(addDays(parseKey(state.ui.dayDate) || new Date(), dir)) });
    return;
  }
  if (state.ui.view === 'month') {
    const anchor = parseKey(state.ui.monthDate) || new Date();
    store.setUi({ monthDate: dateKey(new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1)) });
    return;
  }
  const start = parseKey(state.ui.weekStart) || startOfWeek(new Date(), state.settings.weekStart);
  store.setUi({ weekStart: dateKey(addDays(start, dir * 7)) });
}`,
  ],
  [
    `if (['week', 'day', 'agenda', 'stats'].includes(store.get().ui.view)) navigateWeek(`,
    `if (['week', 'day', 'agenda', 'month', 'stats'].includes(store.get().ui.view)) navigateWeek(`,
    true,
  ],
]);

patch('index.html', [
  ['css/ui-updates.css?v=7', 'css/ui-updates.css?v=8'],
  ['js/app.js?v=55', 'js/app.js?v=56'],
]);

patch('sw.js', [
  [`const CACHE = 'tempo-shell-v42';`, `const CACHE = 'tempo-shell-v43';`],
]);

import { readFileSync, writeFileSync } from 'node:fs';

function swap(file, a, b) {
  let t = readFileSync(file, 'utf8');
  const count = t.split(a).length - 1;
  if (count !== 1) throw new Error(`Anchor count ${count} in ${file}: ${a.slice(0, 70)}`);
  writeFileSync(file, t.replace(a, () => b));
}

/* Planner view order: Day, Week, Month, Agenda. */
{
  const file = 'js/views/week.js';
  const lines = readFileSync(file, 'utf8').split('\n');
  const iw = lines.findIndex((l) => l.includes('data-mode="week" class='));
  const im = lines.findIndex((l) => l.includes('data-mode="month">Month'));
  const id = lines.findIndex((l) => l.includes('data-mode="day" class='));
  if (iw < 0 || im !== iw + 1 || id !== iw + 2) throw new Error('Unexpected week toolbar order');
  const [weekLine, monthLine, dayLine] = [lines[iw], lines[im], lines[id]];
  lines[iw] = dayLine;
  lines[iw + 1] = weekLine;
  lines[iw + 2] = monthLine;
  writeFileSync(file, lines.join('\n'));
  console.log('patched ' + file);
}
{
  const file = 'js/month-view.js';
  const lines = readFileSync(file, 'utf8').split('\n');
  const iw = lines.findIndex((l) => l.includes('data-month-mode="week"'));
  const id = lines.findIndex((l) => l.includes('data-month-mode="day"'));
  if (iw < 0 || id !== iw + 1) throw new Error('Unexpected month toolbar order');
  [lines[iw], lines[id]] = [lines[id], lines[iw]];
  writeFileSync(file, lines.join('\n'));
  console.log('patched ' + file);
}

/* Google signup does not need the terms and privacy checkboxes. */
swap('js/account.js',
`  const googleSignupBtn = el.querySelector('[data-pane="signup"] [data-google]');
  const signupConsentOk = () => !!(termBox && termBox.checked && privacyBox && privacyBox.checked);
  const syncSignupConsent = () => {
    const blocked = !signupConsentOk();
    if (signupBtn) signupBtn.disabled = blocked || !!signupBtn.dataset.label;
    if (googleSignupBtn) googleSignupBtn.disabled = blocked || !!googleSignupBtn.dataset.label;
  };`,
`  const signupConsentOk = () => !!(termBox && termBox.checked && privacyBox && privacyBox.checked);
  const syncSignupConsent = () => {
    const blocked = !signupConsentOk();
    if (signupBtn) signupBtn.disabled = blocked || !!signupBtn.dataset.label;
  };`);
swap('js/account.js',
`      showFormError(form, null);
      if (pane && pane.dataset.pane === 'signup') {
        if (!termBox?.checked) {
          showFormError(signupForm, { field: 'terms', message: 'You must agree to the Terms of Service.' });
          return;
        }
        if (!privacyBox?.checked) {
          showFormError(signupForm, { field: 'privacy', message: 'You must agree to the Privacy Policy to create an account.' });
          return;
        }
      }
      setButtonBusy(btn, true, 'Opening Google…');`,
`      showFormError(form, null);
      setButtonBusy(btn, true, 'Opening Google…');`);

swap('js/app.js', "import { renderWeek, refreshWeekNow } from './views/week.js?v=27';\nimport { renderMonth } from './month-view.js?v=1';", "import { renderWeek, refreshWeekNow } from './views/week.js?v=28';\nimport { renderMonth } from './month-view.js?v=2';");
swap('js/app.js', "import { renderMusic, toggleMusicPlayback } from './views/music.js?v=8';", "import { renderMusic, toggleMusicPlayback, syncMusicMini } from './views/music.js?v=9';");
swap('js/app.js', "import { initAccount } from './account.js?v=17';", "import { initAccount } from './account.js?v=18';");
{
  const file = 'js/app.js';
  const lines = readFileSync(file, 'utf8').split('\n');
  const hits = lines.filter((l) => l === '  if (lastView !== view) {').length;
  const idx = lines.findIndex((l) => l === '  if (lastView !== view) {');
  if (idx < 0 || hits !== 1) throw new Error('Unexpected render anchor');
  lines.splice(idx, 0, '  syncMusicMini();');
  writeFileSync(file, lines.join('\n'));
  console.log('patched ' + file);
}

swap('index.html', 'css/ui-updates.css?v=9', 'css/ui-updates.css?v=10');
swap('index.html', 'js/app.js?v=57', 'js/app.js?v=58');
swap('sw.js', "const CACHE = 'tempo-shell-v44';", "const CACHE = 'tempo-shell-v45';");

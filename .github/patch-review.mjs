import { readFileSync, writeFileSync } from 'node:fs';

function cut(text, startAnchor, endAnchor) {
  const start = text.indexOf(startAnchor);
  if (start < 0) throw new Error('Missing start: ' + startAnchor.slice(0, 60));
  const end = text.indexOf(endAnchor, start);
  if (end < 0) throw new Error('Missing end: ' + endAnchor.slice(0, 60));
  return text.slice(0, start) + text.slice(end);
}

let s = readFileSync('js/views/stats.js', 'utf8');
s = cut(s, '\n  const prevEnd = prevDates[prevDates.length - 1];', '\n  const focusByDay = dates.map');
const ti = s.indexOf('\n  const targeted = byCat.filter((c) => c.target > 0);');
const ii = s.indexOf('\n  const insights = [];', ti);
if (ti < 0 || ii < 0) throw new Error('Missing targeted block');
s = s.slice(0, ti) + '\n' + s.slice(ii);
s = cut(s, '\n  const focusTrend = focusMinutes === prevFocus', '\n  const html = ');
s = cut(s, '\n\n      <div class="card review-card">', '\n    </section>');
s = cut(s, "\n  root.querySelector('[data-plan-next]')", "\n  root.querySelectorAll('[data-goto]')");
writeFileSync('js/views/stats.js', s);

let c = readFileSync('css/ui-updates.css', 'utf8');
c = cut(c, '/* Weekly review card on Insights. */', '/* Focus minutes per day');
const media = '@media (max-width: 700px) {\n  .review-grid { grid-template-columns: minmax(0, 1fr); }\n}\n\n';
if (!c.includes(media)) throw new Error('Missing review media block');
c = c.replace(media, () => '');
writeFileSync('css/ui-updates.css', c);

function swap(file, a, b) {
  let t = readFileSync(file, 'utf8');
  if (t.split(a).length !== 2) throw new Error('Bad anchor in ' + file + ': ' + a);
  t = t.replace(a, () => b);
  writeFileSync(file, t);
}
swap('js/app.js', "stats.js?v=4'", "stats.js?v=5'");
swap('index.html', 'css/ui-updates.css?v=8', 'css/ui-updates.css?v=9');
swap('index.html', 'js/app.js?v=56', 'js/app.js?v=57');
swap('sw.js', "const CACHE = 'tempo-shell-v43';", "const CACHE = 'tempo-shell-v44';");
console.log('patched');

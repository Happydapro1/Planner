import { readFileSync, writeFileSync } from 'node:fs';

function patch(path, edits) {
  let s = readFileSync(path, 'utf8');
  for (const [a, b] of edits) {
    if (s.includes(b)) continue;
    if (!s.includes(a)) throw new Error('missing anchor in ' + path + ': ' + a);
    s = s.replace(a, b);
  }
  writeFileSync(path, s);
}

patch('js/app.js', [
  ["'./views/focus.js?v=3'", "'./views/focus.js?v=4'"],
  ["'./views/stats.js?v=3'", "'./views/stats.js?v=4'"],
]);
patch('index.html', [
  ['css/ui-updates.css?v=6', 'css/ui-updates.css?v=7'],
  ['js/app.js?v=54', 'js/app.js?v=55'],
]);
patch('sw.js', [["tempo-shell-v41", 'tempo-shell-v42']]);

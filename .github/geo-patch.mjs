import { readFileSync, writeFileSync } from 'node:fs';

const insert = readFileSync('.github/geo/insert.txt', 'utf8');
const markup = readFileSync('.github/geo/markup.txt', 'utf8');

function patch(path, edits) {
  let s = readFileSync(path, 'utf8');
  for (const [a, b] of edits) {
    if (s.includes(b)) continue;
    if (!s.includes(a)) throw new Error('missing anchor in ' + path + ': ' + a.slice(0, 60));
    s = s.replace(a, b);
  }
  writeFileSync(path, s);
}

patch('js/views/settings.js', [
  ['const DEVICES_POLL_MS = 3000;\n', 'const DEVICES_POLL_MS = 3000;\n' + insert + '\n'],
  ["            <span><em>IP address</em><strong>${esc(ip || 'Not recorded yet')}</strong></span>\n", "            <span><em>IP address</em><strong>${esc(ip || 'Not recorded yet')}</strong></span>\n" + markup + '\n'],
  ['  box.innerHTML = devicesMarkup();\n  bindDeviceButtons(scope);\n}', '  box.innerHTML = devicesMarkup();\n  bindDeviceButtons(scope);\n  fillDeviceGeo(scope);\n}'],
  ['  devicesRoot = root;\n  bindDeviceButtons(root);\n', '  devicesRoot = root;\n  bindDeviceButtons(root);\n  fillDeviceGeo(root);\n'],
]);
patch('js/app.js', [["'./views/settings.js?v=22'", "'./views/settings.js?v=23'"]]);
patch('index.html', [['js/app.js?v=53', 'js/app.js?v=54']]);
patch('sw.js', [['tempo-shell-v40', 'tempo-shell-v41']]);

import { readFileSync, writeFileSync } from 'node:fs';

const p = 'js/views/settings.js';
let s = readFileSync(p, 'utf8');

const edits = [
  [
    "} from '../auth.js?v=10';\nimport {\n  dateKey,",
    "} from '../auth.js?v=10';\nimport { openForgotPasswordModal } from '../account.js?v=17';\nimport {\n  dateKey,",
  ],
  [
    '                <div class="data-actions">\n                  <button type="button" class="btn btn-sm btn-ghost" data-account-logout>',
    '                <div class="data-actions">\n                  <button type="button" class="btn btn-sm btn-ghost" data-reset-password>${icon(\'reset\')} Reset password</button>\n                  <button type="button" class="btn btn-sm btn-ghost" data-account-logout>',
  ],
  [
    "  root.querySelector('[data-account-logout]')?.addEventListener('click', async () => {",
    "  root.querySelector('[data-reset-password]')?.addEventListener('click', () => {\n    const session = getSession();\n    if (!session || !session.user) return;\n    openForgotPasswordModal(session.user.email || '');\n  });\n\n  root.querySelector('[data-account-logout]')?.addEventListener('click', async () => {",
  ],
];

for (const [a, b] of edits) {
  if (s.includes(b)) continue;
  if (!s.includes(a)) throw new Error('missing text: ' + a.slice(0, 60));
  s = s.replace(a, b);
}

writeFileSync(p, s);
console.log('patched');

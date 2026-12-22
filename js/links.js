/* Turn URLs in plain notes into safe links. Shared by event notes and the Notes tab. */

import { esc } from './util.js';

const URL_PATTERN = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s<>"']*)?)/gi;

function trimLink(raw) {
  let url = raw;
  let trail = '';
  for (;;) {
    const last = url.slice(-1);
    if (!last) break;
    if ('.,;:!?'.includes(last)) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === ']' && (url.match(/\[/g) || []).length < (url.match(/\]/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    if (last === '}' && (url.match(/\{/g) || []).length < (url.match(/\}/g) || []).length) {
      trail = last + trail;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return { url, trail };
}

function linkHref(url) {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

/** Turn URLs in plain notes into underlined links. */
export function linkifyNotes(text) {
  const source = String(text ?? '');
  let html = '';
  let last = 0;
  URL_PATTERN.lastIndex = 0;
  let match = URL_PATTERN.exec(source);
  while (match) {
    const raw = match[0];
    const start = match.index;
    const before = start > 0 ? source[start - 1] : '';
    const { url, trail } = trimLink(raw);
    if (url && before !== '@' && /[a-z0-9]/i.test(url.slice(-1))) {
      html += esc(source.slice(last, start));
      html += `<a class="notes-link" href="${esc(linkHref(url))}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
      html += esc(trail);
      last = start + raw.length;
    }
    match = URL_PATTERN.exec(source);
  }
  html += esc(source.slice(last));
  return html;
}

/* App language: static dictionaries (loaded on demand) and DOM translation for every view. */

export const LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Español' },
  { id: 'fr', label: 'Français' },
  { id: 'de', label: 'Deutsch' },
  { id: 'pt', label: 'Português' },
  { id: 'zh', label: '中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'vi', label: 'Tiếng Việt' },
];
export const LANG_IDS = LANGUAGES.map((l) => l.id);

const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT', 'CODE', 'PRE']);

let current = 'en';
let applied = false;
let dict = null;
let templates = [];
let token = 0;
let observer = null;
let originalTitle = '';
const textSrc = new WeakMap();
const attrSrc = new WeakMap();

function norm(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

export function language() {
  return current;
}

/** Locale code for Intl date and number formatting. */
export function locale() {
  return current || 'en';
}

function compileTemplates(data) {
  const list = [];
  for (const [key, value] of Object.entries(data)) {
    if (!/\{[a-z]\}/.test(key)) continue;
    const names = [];
    const token = /\{[a-z]\}|\(s\)|[.*+?^${}()|[\]\\]/g;
    let re = '';
    let last = 0;
    let m;
    while ((m = token.exec(key))) {
      re += key.slice(last, m.index);
      if (m[0] === '(s)') re += 's?';
      else if (/^\{[a-z]\}$/.test(m[0])) {
        const name = m[0].slice(1, -1);
        names.push(name);
        re += name === 't' ? '(.+?)' : '(\\d+)';
      } else re += `\\${m[0]}`;
      last = m.index + m[0].length;
    }
    re += key.slice(last);
    list.push({ re: new RegExp(`^${re}$`), names, value });
  }
  return list;
}

function lookup(raw) {
  if (!dict) return '';
  const key = norm(raw);
  if (dict[key]) return dict[key];
  const m = key.match(/^(.+?)\s*(\([A-Za-z0-9 +⌘⇧⌥⌃]+\))$/);
  if (m && dict[m[1]]) return `${dict[m[1]]} ${m[2]}`;
  for (const tpl of templates) {
    const hit = key.match(tpl.re);
    if (!hit) continue;
    const vars = {};
    tpl.names.forEach((name, i) => { vars[name] = hit[i + 1]; });
    return tpl.value.replace(/\{([a-z])\}/g, (_, name) => vars[name] ?? '');
  }
  const num = key.match(/^(\d+)(.*)$/);
  if (num) {
    const zero = `0${num[2]}`;
    if (dict[zero]) return dict[zero].replace('0', num[1]);
  }
  return '';
}

/** Translate one plain string (for canvas text and other non-DOM text). */
export function t(text) {
  const hit = lookup(text);
  return hit || text;
}

async function loadDict(lang) {
  if (lang === 'en') return null;
  try {
    const mod = await import(`./i18n/${lang}.js?v=4`);
    return mod && mod.default ? mod.default : null;
  } catch (err) {
    console.error('Could not load language', lang, err);
    return null;
  }
}

function blocked(node) {
  let el = node && node.nodeType === 1 ? node : node && node.parentElement;
  while (el && el !== document.body) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.hasAttribute && el.hasAttribute('data-no-i18n')) return true;
    if (el.isContentEditable) return true;
    el = el.parentElement;
  }
  return false;
}

function translateTextNode(node) {
  if (!node) return;
  const raw = textSrc.has(node) ? textSrc.get(node) : node.nodeValue;
  if (raw == null) return;
  if (!textSrc.has(node)) textSrc.set(node, raw);
  let next = raw;
  if (dict) {
    const hit = lookup(raw);
    if (hit) {
      const lead = (raw.match(/^\s*/) || [''])[0];
      const trail = (raw.match(/\s*$/) || [''])[0];
      next = `${lead}${hit}${trail}`;
    }
  }
  if (node.nodeValue !== next) node.nodeValue = next;
}

function translateAttr(el, name) {
  if (!el || !el.getAttribute || !el.hasAttribute(name)) return;
  const value = el.getAttribute(name);
  let store = attrSrc.get(el);
  if (!store) {
    store = {};
    attrSrc.set(el, store);
  }
  if (!(name in store)) store[name] = value;
  const raw = store[name];
  const hit = lookup(raw);
  const next = hit || raw;
  if (value !== next) el.setAttribute(name, next);
}

function walk(node) {
  if (!node) return;
  if (node.nodeType === 3) {
    if (!blocked(node)) translateTextNode(node);
    return;
  }
  if (node.nodeType !== 1) return;
  if (SKIP_TAGS.has(node.tagName)) {
    if (node.tagName === 'TEXTAREA' && !node.hasAttribute('data-no-i18n')) {
      for (const name of ATTRS) translateAttr(node, name);
    }
    return;
  }
  if (node.hasAttribute && node.hasAttribute('data-no-i18n')) return;
  if (node.isContentEditable) return;
  for (const name of ATTRS) translateAttr(node, name);
  for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
}

function translateTitle() {
  if (!originalTitle) originalTitle = document.title;
  const hit = lookup(originalTitle);
  document.title = hit || originalTitle;
}

function startObserver() {
  if (observer || !document.body) return;
  observer = new MutationObserver((mutations) => {
    if (!dict) return;
    for (const m of mutations) {
      if (m.type === 'childList') {
        for (const added of m.addedNodes) {
          if (added.nodeType === 3) {
            if (!blocked(added)) translateTextNode(added);
          } else {
            walk(added);
          }
        }
      } else if (m.type === 'characterData') {
        if (!blocked(m.target)) translateTextNode(m.target);
      } else if (m.type === 'attributes' && m.target && m.target.nodeType === 1) {
        if (!blocked(m.target)) translateAttr(m.target, m.attributeName);
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
}

function stopObserver() {
  if (!observer) return;
  observer.disconnect();
  observer = null;
}

/** Apply a language code to the whole document. Safe to call on every render. */
export async function applyLanguage(lang) {
  const next = LANG_IDS.includes(lang) ? lang : 'en';
  if (applied && next === current) return;
  applied = true;
  const my = ++token;
  current = next;
  document.documentElement.lang = next;
  if (next === 'en') {
    dict = null;
    templates = [];
    stopObserver();
    if (document.body) walk(document.body);
    translateTitle();
    return;
  }
  const data = await loadDict(next);
  if (my !== token) return;
  dict = data || {};
  templates = compileTemplates(dict);
  if (document.body) walk(document.body);
  translateTitle();
  startObserver();
}

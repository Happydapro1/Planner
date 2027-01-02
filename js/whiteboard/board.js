/* Figma-style infinite whiteboard editor: tools, widgets, realtime collaboration and autosave. */

import { icon, toast, confirmDialog, openModal } from '../ui.js';
import { esc, downloadFile, initials, clamp, uid } from '../util.js';
import { getSession } from '../auth.js?v=13';
import * as api from './api.js?v=2';
import { createRoom } from './realtime.js?v=2';
import {
  highlightLines, wrapCodeLines, measureCode, paletteOf, langLabel, LANG_LIST,
  CODE_SIZE, CODE_LINE, CODE_PAD, CODE_HEAD, CODE_FONT,
} from './highlight.js?v=4';
import { openPdfDocument, parsePageRange, renderPdfPage } from './pdf.js?v=1';
import { t, locale } from '../i18n.js?v=2';

const PAPER = '#f6f7fb';
const COLORS = ['#1e293b', '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#ffffff'];
const NOTE_COLORS = ['#fef08a', '#fbcfe8', '#bfdbfe', '#bbf7d0', '#ddd6fe', '#fed7aa'];
const PEN_SIZES = [2.5, 4.5, 8, 14];
const HL_SIZES = [14, 24, 36, 52];
const SHAPE_SIZES = [2, 4, 8, 14];
const ERASER_SIZES = [10, 18, 30, 46];
const ZOOM_STEP = 1.5;
const WHEEL_ZOOM = 0.008;
const CODE_MIN_W = 200;
const OBJECT_TYPES = new Set(['stroke', 'text', 'note', 'rect', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'line', 'arrow', 'doubleArrow', 'code', 'img', 'calendar', 'sticker']);
const CLOSED_SHAPES = new Set(['rect', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star']);
const SHAPES = [
  ['rect', 'Rectangle', '<rect x="4" y="5" width="16" height="14" rx="1.5"/>'],
  ['ellipse', 'Ellipse', '<ellipse cx="12" cy="12" rx="8.5" ry="7"/>'],
  ['triangle', 'Triangle', '<path d="M12 4l8.5 15h-17L12 4z"/>'],
  ['diamond', 'Diamond', '<path d="M12 3l9 9-9 9-9-9 9-9z"/>'],
  ['pentagon', 'Pentagon', '<path d="M12 3l8.6 6.2-3.3 10H6.7L3 9.2 12 3z"/>'],
  ['hexagon', 'Hexagon', '<path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9L12 3z"/>'],
  ['star', 'Star', '<path d="M12 3l2.7 5.9 6.4.7-4.7 4.4 1.2 6.3L12 17.2 6.4 20.3l1.2-6.3L2.9 9.6l6.4-.7L12 3z"/>'],
  ['line', 'Line', '<path d="M5 19L19 5"/>'],
  ['arrow', 'Arrow', '<path d="M5 19L19 5M19 5h-7M19 5v7"/>'],
  ['doubleArrow', 'Double arrow', '<path d="M4 12h16M4 12l4-4M4 12l4 4M20 12l-4-4M20 12l-4 4"/>'],
];
const SHAPE_KINDS = new Set(SHAPES.map((s) => s[0]));
const SHAPES_ICON = '<rect x="3" y="3" width="8" height="8" rx="1.5"/><circle cx="17" cy="7" r="4"/><path d="M7 13l4.5 8h-9L7 13z"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>';
const WIDGETS_ICON = '<circle cx="12" cy="12" r="9" fill="currentColor" stroke="none" opacity=".16"/><path d="M12 8.5v7M8.5 12h7"/>';
const STICKERS = ['⭐', '❤️', '😀', '🔥', '👍', '🎉', '✅', '💡', '📌', '⚠️'];
const STICKER_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';
const svgIcon = (paths) => `<span class="ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg></span>`;
const USER_COLORS = ['#6366f1', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#8b5cf6', '#ef4444', '#14b8a6'];
const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif';
const FONT_CHOICES = ['Inter', 'Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Verdana', 'Trebuchet MS', 'Comic Sans MS', 'monospace'];
function cleanFontFamily(v) {
  return String(v ?? '').replace(/["\\;{}<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}
function textFontFamily(family) {
  const fam = cleanFontFamily(family);
  return fam ? `"${fam}", ${FONT_STACK}` : FONT_STACK;
}
const STICKER_ICON = '<circle cx="12" cy="12" r="8.5"/><path d="M8.2 13.5c1 1.3 2.3 2 3.8 2s2.8-.7 3.8-2"/><circle cx="9" cy="9.8" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="9.8" r="1" fill="currentColor" stroke="none"/>';
const TOOL_BUTTONS = [
  ['select', 'Select', 'V', 'cursor'],
  ['hand', 'Move canvas', 'H', 'hand'],
  ['pen', 'Pen', 'P', 'pen'],
  ['highlighter', 'Highlighter', 'M', 'highlighter'],
  ['eraser', 'Eraser', 'E', 'eraser'],
  ['text', 'Text', 'T', 'text'],
  ['note', 'Sticky note', 'N', 'note'],
  ['shapes', 'Shapes', 'S', 'shapes'],
  ['widgets', 'Widgets', '', 'widgets'],
];
const TOOL_IDS = new Set([...TOOL_BUTTONS.map((b) => b[0]), 'code']);
const WIDGET_ITEMS = [
  ['code', 'Code block', icon('code')],
  ['calendar', 'Calendar', icon('calendar')],
  ['sticker', 'Sticker', svgIcon(STICKER_ICON)],
  ['image', 'Image', icon('image')],
  ['pdf', 'PDF', icon('pdf')],
];

function fontFor(weight, size, family) {
  return `${weight} ${size}px ${textFontFamily(family)}`;
}

function colorForUser(id) {
  let h = 0;
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return USER_COLORS[h % USER_COLORS.length];
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function cleanTitle(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled board';
}

function cleanName(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Guest';
}

function safeFileName(v) {
  return cleanTitle(v).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'board';
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

/** Rounded rectangle path on a context (or Path2D-like). */
function rr(c, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function mountBoard(hostEl, { page, onExit, onData }) {
  const session = getSession();
  const user = session && session.user ? session.user : { id: '', display_name: 'Guest' };
  const me = { id: String(user.id || ''), name: cleanName(user.display_name || 'Guest') };
  const pageId = String(page.id);
  const isOwner = String(page.owner_id) === me.id;
  const roomKey = String(page.room_key || '');
  let title = cleanTitle(page.title);
  let shareToken = String(page.share_token || '');

  let objects = [];
  const tomb = new Map();
  const selectedIds = new Set();
  let tool = 'select';
  let lastShape = 'rect';
  let color = COLORS[0];
  let noteColor = NOTE_COLORS[0];
  let sizeIdx = 1;
  let textSize = 14;
  let textFont = '';
  let lastLang = 'javascript';
  try {
    lastLang = localStorage.getItem('tempo.wb.lang') || 'javascript';
  } catch {
    /* storage may be blocked */
  }
  if (!LANG_LIST.some((l) => l.id === lastLang)) lastLang = 'javascript';

  const liveObjs = new Map();
  const liveTimers = new Map();
  const assetCache = new Map();
  const codeCache = new Map();
  const wrapCache = new Map();
  const strokeCache = new WeakMap();
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');

  function codeMetrics(o) {
    const sc = clamp(Number(o.sc) || 1, 0.2, 6);
    const w = Math.max(80, Number(o.w) || 320);
    const logical = highlightLines(o.code || '', o.lang);
    const showGutter = logical.length > 1;
    const digits = String(Math.max(1, logical.length)).length;
    const gutter = showGutter ? (digits * 8 + 14) * sc : 0;
    const avail = Math.max(0, w - 2 * CODE_PAD * sc - gutter);
    mctx.font = `${CODE_SIZE * sc}px ${CODE_FONT}`;
    const cw = Math.max(1, mctx.measureText('0').width);
    const cols = Math.max(8, Math.floor(avail / cw));
    const visual = wrapCodeLines(logical, cols);
    const height = Math.max(30, Math.round((CODE_HEAD + CODE_PAD * 2) * sc + Math.max(1, visual.length) * CODE_LINE * sc));
    return { sc, w, logical, showGutter, digits, gutter, visual, height };
  }

  function codeRequiredHeight(o) {
    return codeMetrics(o).height;
  }

  const undoStack = [];
  const redoStack = [];
  const HISTORY_MAX = 40;

  hostEl.innerHTML = `
    <div class="wb-editor" tabindex="0">
      <canvas class="wb-canvas" aria-label="Whiteboard canvas"></canvas>
      <div class="wb-cursors" aria-hidden="true"></div>
      <div class="wb-topbar">
        <button type="button" class="wb-tbtn" data-wb-back title="Back to all boards">${icon('chevronLeft')}<span>Boards</span></button>
        <input class="wb-title-input" data-wb-title maxlength="80" value="${esc(title)}" aria-label="Board name" spellcheck="false" autocomplete="off">
        <span class="wb-save" data-wb-save><span class="wb-save-dot"></span><span data-wb-save-text>Saved</span></span>
        <div class="wb-topbar-spacer"></div>
        <div class="wb-online" data-wb-online></div>
        <button type="button" class="wb-tbtn wb-icon" data-wb-undo title="Undo (Ctrl+Z)" aria-label="Undo">${icon('undo')}</button>
        <button type="button" class="wb-tbtn wb-icon" data-wb-redo title="Redo (Shift+Ctrl+Z)" aria-label="Redo">${icon('redo')}</button>
        <button type="button" class="wb-tbtn" data-wb-share>${icon('share')}<span>Share</span></button>
        <div class="wb-menu-wrap">
          <button type="button" class="wb-tbtn wb-primary" data-wb-saveas>${icon('download')}<span>Save as…</span></button>
          <div class="wb-menu" data-wb-menu hidden>
            <button type="button" data-save-png>Image (.png)</button>
            <button type="button" data-save-pdf>PDF (.pdf)</button>
            <button type="button" data-save-json>Board file (.json)</button>
          </div>
        </div>
      </div>
      <div class="wb-props" data-wb-props hidden></div>
      <div class="wb-tools" role="toolbar" aria-label="Whiteboard tools">
        ${TOOL_BUTTONS.map(([id, label, key, ico]) => {
          if (id === 'shapes') return `<button type="button" class="wb-tool" data-tool="shapes" title="${label}${key ? ` (${key})` : ''}" aria-label="${label}" aria-haspopup="true" aria-expanded="false">${svgIcon(SHAPES_ICON)}</button>`;
          if (id === 'widgets') return `<button type="button" class="wb-tool" data-tool="widgets" title="Widgets" aria-label="Widgets" aria-haspopup="true" aria-expanded="false">${svgIcon(WIDGETS_ICON)}</button>`;
          return `<button type="button" class="wb-tool" data-tool="${id}" title="${label}${key ? ` (${key})` : ''}" aria-label="${label}">${icon(ico)}</button>`;
        }).join('')}
      </div>
      <div class="wb-shapes-menu" data-shape-menu role="menu" aria-label="Shapes" hidden>
        ${SHAPES.map(([id, label, svg]) => `<button type="button" class="wb-shape-item" data-shape="${id}" title="${label}" aria-label="${label}" role="menuitem">${svgIcon(svg)}<span>${label}</span></button>`).join('')}
      </div>
      <div class="wb-shapes-menu wb-widgets-menu" data-widget-menu role="menu" aria-label="Widgets" hidden>
        ${WIDGET_ITEMS.map(([id, label, icoMarkup]) => `<button type="button" class="wb-shape-item" data-widget="${id}" role="menuitem" title="${label}" aria-label="${label}">${icoMarkup}<span>${label}</span></button>`).join('')}
      </div>
      <div class="wb-zoom">
        <button type="button" data-zoom-out title="Zoom out" aria-label="Zoom out">${icon('zoomOut')}</button>
        <button type="button" class="wb-zoom-val" data-zoom-fit title="Fit all content">100%</button>
        <button type="button" data-zoom-in title="Zoom in" aria-label="Zoom in">${icon('zoomIn')}</button>
      </div>
      <div class="wb-overlay" data-wb-overlay></div>
      <input type="file" accept="image/*" data-wb-img hidden>
      <input type="file" accept="application/pdf,.pdf" data-wb-pdf hidden>
      <div class="wb-hint">Scroll to move · Ctrl + scroll to zoom</div>
    </div>`;

  const editor = hostEl.firstElementChild;
  const canvas = editor.querySelector('.wb-canvas');
  const ctx = canvas.getContext('2d');
  const cursorsEl = editor.querySelector('.wb-cursors');
  const titleInput = editor.querySelector('[data-wb-title]');
  const saveEl = editor.querySelector('[data-wb-save]');
  const saveTextEl = editor.querySelector('[data-wb-save-text]');
  const onlineEl = editor.querySelector('[data-wb-online]');
  const propsEl = editor.querySelector('[data-wb-props]');
  const toolsEl = editor.querySelector('.wb-tools');
  const overlayEl = editor.querySelector('[data-wb-overlay]');
  const zoomValEl = editor.querySelector('[data-zoom-fit]');
  const menuEl = editor.querySelector('[data-wb-menu]');
  const shapeMenuEl = editor.querySelector('[data-shape-menu]');
  const shapesBtn = toolsEl.querySelector('[data-tool="shapes"]');
  const widgetMenuEl = editor.querySelector('[data-widget-menu]');
  const widgetsBtn = toolsEl.querySelector('[data-tool="widgets"]');
  const imgInput = editor.querySelector('[data-wb-img]');
  const pdfInput = editor.querySelector('[data-wb-pdf]');
  const undoBtn = editor.querySelector('[data-wb-undo]');
  const redoBtn = editor.querySelector('[data-wb-redo]');
  const backBtn = editor.querySelector('[data-wb-back]');

  let W = 800;
  let H = 600;
  let DPR = 1;
  let camReady = false;
  const cam = { x: -400, y: -300, zoom: 1 };
  const pointers = new Map();
  let spaceHeld = false;
  let interaction = null;
  let eraserCursor = null;
  let tempShape = null;
  let editing = null;
  let destroyed = false;

  const parsedData = sanitizeData(page.data);
  objects = parsedData.out;
  for (const [id, m] of parsedData.tombMap) tomb.set(id, m);
  let chainsNeedSave = false;
  {
    const chains = new Set(objects.filter((o) => o.t === 'img' && o.chain).map((o) => o.chain));
    for (const cid of chains) {
      if (layoutChain(objects.filter((o) => o.t === 'img' && o.chain === cid))) chainsNeedSave = true;
    }
  }

  function sanitizeObject(o, m) {
    const n = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const obj = { ...o, m };
    if (obj.t === 'stroke') {
      obj.pts = (Array.isArray(obj.pts) ? obj.pts : [])
        .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
        .map((p) => [n(p[0]), n(p[1]), clamp(n(p[2], 0.5), 0.05, 1)]);
      obj.color = typeof obj.color === 'string' ? obj.color.slice(0, 32) : COLORS[0];
      obj.size = clamp(n(obj.size, 4), 0.5, 100);
      obj.tool = obj.tool === 'highlighter' ? 'highlighter' : 'pen';
    } else {
      obj.x = n(obj.x);
      obj.y = n(obj.y);
      obj.color = typeof obj.color === 'string' ? obj.color.slice(0, 32) : COLORS[0];
      if (obj.t === 'text') {
        obj.w = clamp(n(obj.w, 320), 60, 2400);
        obj.size = clamp(n(obj.size, 14), 8, 160);
        obj.font = cleanFontFamily(obj.font);
        if (!obj.font) delete obj.font;
        obj.text = String(obj.text ?? '').slice(0, 20000);
      } else if (obj.t === 'note') {
        obj.w = clamp(n(obj.w, 220), 80, 1600);
        obj.h = clamp(n(obj.h, 180), 60, 1600);
        obj.text = String(obj.text ?? '').slice(0, 20000);
      } else if (obj.t === 'code') {
        obj.w = clamp(n(obj.w, 320), 80, 2400);
        obj.h = clamp(n(obj.h, 120), 30, 4000);
        obj.lang = LANG_LIST.some((l) => l.id === obj.lang) ? obj.lang : 'javascript';
        obj.sc = clamp(n(obj.sc, 1), 0.2, 6);
        if (obj.fx) obj.fx = true;
        else delete obj.fx;
        obj.code = String(obj.code ?? '').slice(0, 40000);
        obj.h = Math.max(obj.h, codeRequiredHeight(obj));
      } else if (obj.t === 'img') {
        obj.w = clamp(n(obj.w, 320), 20, 4000);
        obj.h = clamp(n(obj.h, 240), 20, 4000);
        obj.asset = typeof obj.asset === 'string' ? obj.asset.slice(0, 80) : '';
        if (obj.label != null) obj.label = String(obj.label).slice(0, 60);
        if (obj.pdfName != null) obj.pdfName = String(obj.pdfName).slice(0, 120);
        if (obj.importer != null) obj.importer = String(obj.importer).slice(0, 60);
        if (obj.chain != null) obj.chain = String(obj.chain).slice(0, 80);
        obj.ci = clamp(n(obj.ci, 0), 0, 999);
        obj.cn = clamp(n(obj.cn, 0), 0, 999);
        if (obj.frame)         obj.frame = true;
        else delete obj.frame;
      } else if (obj.t === 'calendar') {
        obj.w = clamp(n(obj.w, 300), 200, 1200);
        obj.h = clamp(n(obj.h, 300), 180, 1200);
      } else if (obj.t === 'sticker') {
        obj.w = clamp(n(obj.w, 120), 40, 800);
        obj.h = clamp(n(obj.h, 120), 40, 800);
        obj.emoji = STICKERS.includes(obj.emoji) ? obj.emoji : STICKERS[0];
      } else {
        obj.w = n(obj.w);
        obj.h = n(obj.h);
        obj.size = clamp(n(obj.size, 3), 0.5, 60);
      }
    }
    return obj;
  }

  function sanitizeData(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const tombMap = new Map();
    for (const t of Array.isArray(src.tomb) ? src.tomb : []) {
      if (Array.isArray(t) && typeof t[0] === 'string' && t[0].length <= 80 && Number.isFinite(Number(t[1]))) {
        tombMap.set(t[0], Number(t[1]));
      }
    }
    const out = [];
    const seen = new Set();
    for (const o of Array.isArray(src.objects) ? src.objects : []) {
      if (!o || typeof o !== 'object' || typeof o.id !== 'string' || o.id.length > 80 || !OBJECT_TYPES.has(o.t)) continue;
      if (seen.has(o.id)) continue;
      const m = Number(o.m) || 0;
      if ((tombMap.get(o.id) || 0) > m) continue;
      seen.add(o.id);
      out.push(sanitizeObject(o, m));
    }
    return { out, tombMap };
  }

  /* ------------------------------------------------ stroke geometry */

  function strokeKey(o) {
    return `${o.m || 0}:${o.pts ? o.pts.length : 0}:${o.color}:${o.size}:${o.tool}`;
  }

  /** Smooth curved centre line through the points, with round ends like a pen. */
  function buildStroke(o) {
    const raw = o.pts || [];
    const size = Math.max(0.5, Number(o.size) || 4);
    const path = new Path2D();
    const key = strokeKey(o);
    if (!raw.length) return { key, path: null, bounds: null, single: false };
    const X = [];
    const Y = [];
    for (const p of raw) {
      const x = Number(p[0]);
      const y = Number(p[1]);
      const len = X.length;
      if (len && Math.abs(x - X[len - 1]) < 0.01 && Math.abs(y - Y[len - 1]) < 0.01) continue;
      X.push(x);
      Y.push(y);
    }
    const n = X.length;
    if (!n) return { key, path: null, bounds: null, single: false };
    const r = size / 2 + 1;
    if (n === 1) {
      const x = X[0];
      const y = Y[0];
      path.arc(x, y, Math.max(0.3, size / 2), 0, Math.PI * 2);
      return { key, path, bounds: { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r }, single: true };
    }
    if (n > 2) {
      // Ease hand jitter out; the first and last points stay fixed.
      for (let pass = 0; pass < 2; pass += 1) {
        const px = X.slice();
        const py = Y.slice();
        for (let i = 1; i < n - 1; i += 1) {
          X[i] = (px[i - 1] + px[i] * 2 + px[i + 1]) * 0.25;
          Y[i] = (py[i - 1] + py[i] * 2 + py[i + 1]) * 0.25;
        }
      }
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i += 1) {
      minX = Math.min(minX, X[i]);
      maxX = Math.max(maxX, X[i]);
      minY = Math.min(minY, Y[i]);
      maxY = Math.max(maxY, Y[i]);
    }
    // Catmull-Rom spline: every point lies on the curve and joins stay smooth.
    path.moveTo(X[0], Y[0]);
    for (let i = 0; i < n - 1; i += 1) {
      const x0 = i > 0 ? X[i - 1] : X[i];
      const y0 = i > 0 ? Y[i - 1] : Y[i];
      const x1 = X[i];
      const y1 = Y[i];
      const x2 = X[i + 1];
      const y2 = Y[i + 1];
      const x3 = i + 2 < n ? X[i + 2] : x2;
      const y3 = i + 2 < n ? Y[i + 2] : y2;
      const c1x = x1 + (x2 - x0) / 6;
      const c1y = y1 + (y2 - y0) / 6;
      const c2x = x2 - (x3 - x1) / 6;
      const c2y = y2 - (y3 - y1) / 6;
      path.bezierCurveTo(c1x, c1y, c2x, c2y, x2, y2);
    }
    return { key, path, bounds: { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r }, single: false };
  }

  function strokeGeom(o) {
    const key = strokeKey(o);
    const hit = strokeCache.get(o);
    if (hit && hit.key === key) return hit;
    const g = buildStroke(o);
    strokeCache.set(o, g);
    return g;
  }

  /* ---------------------------------------------------- measure / wrap */

  function wrapLines(text, font, maxWidth) {
    const key = `${font}|${Math.round(maxWidth)}|${text}`;
    const hit = wrapCache.get(key);
    if (hit) return hit;
    mctx.font = font;
    const lines = [];
    for (const para of String(text ?? '').split('\n')) {
      if (!para) {
        lines.push('');
        continue;
      }
      const words = para.split(/(\s+)/);
      let line = '';
      for (const word of words) {
        if (!word) continue;
        const test = line + word;
        if (line && mctx.measureText(test).width > maxWidth) {
          lines.push(line.replace(/\s+$/, ''));
          line = word.replace(/^\s+/, '');
        } else {
          line = test;
        }
      }
      lines.push(line);
    }
    if (wrapCache.size > 500) wrapCache.clear();
    wrapCache.set(key, lines);
    return lines;
  }

  function textLines(o) {
    const size = Number(o.size) || 14;
    return wrapLines(o.text, fontFor(500, size, o.font), Math.max(80, Number(o.w) || 320));
  }

  function objById(id) {
    return objects.find((o) => o.id === id) || null;
  }

  function selectedObjects() {
    return objects.filter((o) => selectedIds.has(o.id));
  }

  function selectOnly(id) {
    selectedIds.clear();
    if (id) selectedIds.add(id);
  }

  /** Every page of the same imported PDF chain, or just the object itself. */
  function chainMembers(o) {
    if (!o || o.t !== 'img' || !o.chain) return [o];
    const arr = objects.filter((x) => x.t === 'img' && x.chain === o.chain);
    return arr.length ? arr : [o];
  }

  function pruneSelection() {
    for (const id of Array.from(selectedIds)) {
      if (!objects.some((o) => o.id === id)) selectedIds.delete(id);
    }
    for (const o of objects) {
      if (!selectedIds.has(o.id) || o.t !== 'img' || !o.chain) continue;
      for (const g of chainMembers(o)) selectedIds.add(g.id);
    }
  }

  function canResize(o) {
    if (!o) return false;
    if (o.t === 'img' && o.chain && chainMembers(o).length > 1) return false;
    return o.t === 'img' || o.t === 'note' || o.t === 'code' || o.t === 'text' || o.t === 'calendar' || o.t === 'sticker';
  }

  function nearResizeHandle(o, sx, sy, radius = 16) {
    if (!o || !canResize(o)) return false;
    const b = bboxOf(o);
    if (!b) return false;
    const pad = 6 / cam.zoom;
    const hx = (b.x + b.w + pad - cam.x) * cam.zoom;
    const hy = (b.y + b.h + pad - cam.y) * cam.zoom;
    return Math.hypot(sx - hx, sy - hy) <= radius;
  }

  function placeEditHandle(el, obj) {
    if (!el) return;
    const b = bboxOf(obj);
    if (!b) return;
    const hs = 16 / cam.zoom;
    const pad = 6 / cam.zoom;
    el.style.width = `${hs}px`;
    el.style.height = `${hs}px`;
    el.style.left = `${b.w + pad - hs / 2}px`;
    el.style.top = `${b.h + pad - hs / 2}px`;
  }

  function placeEditSideHandles(leftEl, rightEl, obj) {
    if (!leftEl && !rightEl) return;
    const b = bboxOf(obj);
    if (!b) return;
    const bw = 12 / cam.zoom;
    const off = 6 / cam.zoom;
    if (leftEl) {
      leftEl.style.width = `${bw}px`;
      leftEl.style.height = `${b.h}px`;
      leftEl.style.left = `${-off}px`;
      leftEl.style.top = '0px';
    }
    if (rightEl) {
      rightEl.style.width = `${bw}px`;
      rightEl.style.height = `${b.h}px`;
      rightEl.style.left = `${b.w - off}px`;
      rightEl.style.top = '0px';
    }
  }

  function sideHit(w) {
    const m = 7 / cam.zoom;
    for (let i = objects.length - 1; i >= 0; i -= 1) {
      const o = objects[i];
      if (!o || (o.t !== 'code' && o.t !== 'text')) continue;
      const b = bboxOf(o);
      if (!b) continue;
      if (w.y < b.y - m || w.y > b.y + b.h + m) continue;
      if (w.x >= b.x - m && w.x <= b.x + m) return { obj: o, side: 'left' };
      if (w.x >= b.x + b.w - m && w.x <= b.x + b.w + m) return { obj: o, side: 'right' };
    }
    return null;
  }

  function bboxOf(o) {
    if (!o) return null;
    if (o.t === 'stroke') {
      const g = strokeGeom(o);
      if (!g || !g.bounds) return null;
      return { x: g.bounds.minX, y: g.bounds.minY, w: g.bounds.maxX - g.bounds.minX, h: g.bounds.maxY - g.bounds.minY };
    }
    if (o.t === 'text') {
      const size = Number(o.size) || 14;
      const lines = textLines(o);
      return { x: o.x, y: o.y, w: Math.max(40, Number(o.w) || 320), h: Math.max(size, lines.length * size * 1.35) };
    }
    if (o.t === 'note' || o.t === 'img' || o.t === 'code' || o.t === 'calendar' || o.t === 'sticker') {
      return { x: o.x, y: o.y, w: o.w, h: o.h };
    }
    return {
      x: Math.min(o.x, o.x + o.w), y: Math.min(o.y, o.y + o.h),
      w: Math.abs(o.w), h: Math.abs(o.h),
    };
  }

  function objHeight(o) {
    const b = bboxOf(o);
    return Math.max(1, b ? b.h : Number(o.h) || 1);
  }

  function hitObject(o, wx, wy, radius) {
    if (o.t === 'stroke') {
      const g = strokeGeom(o);
      if (!g || !g.bounds) return false;
      if (wx < g.bounds.minX - radius || wx > g.bounds.maxX + radius || wy < g.bounds.minY - radius || wy > g.bounds.maxY + radius) return false;
      const rad = (Number(o.size) || 4) / 2 + radius + 3 / cam.zoom;
      const pts = o.pts || [];
      if (pts.length === 1) return Math.hypot(wx - pts[0][0], wy - pts[0][1]) <= rad;
      for (let i = 1; i < pts.length; i += 1) {
        if (distToSegment(wx, wy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= rad) return true;
      }
      return false;
    }
    const b = bboxOf(o);
    if (!b) return false;
    const edge = o.t === 'img' && o.chain ? frameWidth(o) / 2 : 0;
    const pad = radius + 2 / cam.zoom + edge;
    return wx >= b.x - pad && wx <= b.x + b.w + pad && wy >= b.y - pad && wy <= b.y + b.h + pad;
  }

  function hitTest(wx, wy, radius = 0, skip = null) {
    for (let i = objects.length - 1; i >= 0; i -= 1) {
      const o = objects[i];
      if (skip && skip(o)) continue;
      if (hitObject(o, wx, wy, radius)) return o;
    }
    return null;
  }

  /* -------------------------------------------------------- drawing */

  const peers = new Map();

  function drawStroke(c, o) {
    const g = strokeGeom(o);
    if (!g || !g.path) return;
    const size = Math.max(0.5, Number(o.size) || 4);
    c.save();
    if (o.tool === 'highlighter') {
      c.globalAlpha = 0.32;
      c.globalCompositeOperation = 'multiply';
    }
    c.strokeStyle = o.color;
    c.fillStyle = o.color;
    if (g.single) {
      c.fill(g.path);
    } else {
      c.lineWidth = size;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.stroke(g.path);
    }
    c.restore();
  }

  function drawText(c, o) {
    if (editing && editing.obj === o) return;
    const size = Number(o.size) || 14;
    const lines = textLines(o);
    const lh = size * 1.35;
    c.font = fontFor(500, size, o.font);
    c.fillStyle = o.color;
    c.textBaseline = 'top';
    c.textAlign = 'left';
    let y = o.y;
    for (const line of lines) {
      c.fillText(line, o.x, y);
      y += lh;
    }
  }

  function drawNote(c, o) {
    const w = Math.max(40, Number(o.w) || 220);
    const h = Math.max(30, Number(o.h) || 180);
    c.save();
    c.shadowColor = 'rgba(15,23,42,0.18)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 5;
    c.fillStyle = o.color || NOTE_COLORS[0];
    rr(c, o.x, o.y, w, h, 10);
    c.fill();
    c.restore();
    if (editing && editing.obj === o) return;
    const font = fontFor(500, 15);
    const lines = wrapLines(o.text, font, Math.max(40, w - 28));
    c.font = font;
    c.fillStyle = '#1e293b';
    c.textBaseline = 'top';
    c.textAlign = 'left';
    const lh = 21;
    const maxLines = Math.max(1, Math.floor((h - 24) / lh));
    let y = o.y + 14;
    for (let i = 0; i < Math.min(lines.length, maxLines); i += 1) {
      c.fillText(lines[i], o.x + 14, y);
      y += lh;
    }
  }

  function drawCalendar(c, o) {
    const w = Math.max(180, Number(o.w) || 300);
    const h = Math.max(160, Number(o.h) || 300);
    const x = o.x;
    const y = o.y;
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const today = now.getDate();
    const rad = Math.min(16, Math.max(8, Math.min(w, h) * 0.055));
    c.save();
    c.shadowColor = 'rgba(15,23,42,0.16)';
    c.shadowBlur = 18;
    c.shadowOffsetY = 6;
    c.fillStyle = '#ffffff';
    rr(c, x, y, w, h, rad);
    c.fill();
    c.restore();
    const headH = clamp(h * 0.19, 36, 64);
    c.save();
    rr(c, x, y, w, h, rad);
    c.clip();
    c.fillStyle = '#4f46e5';
    c.fillRect(x, y, w, headH);
    c.restore();
    let monthName = '';
    try {
      monthName = now.toLocaleDateString(locale() || undefined, { month: 'long' });
    } catch {
      monthName = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][month];
    }
    c.save();
    c.fillStyle = '#ffffff';
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    const titleSize = clamp(headH * 0.38, 12, 26);
    c.font = fontFor(700, titleSize);
    c.fillText(`${monthName} ${year}`, x + Math.max(10, w * 0.05), y + headH / 2 + 0.5);
    const padX = Math.max(6, Math.min(14, w * 0.04));
    const gridTop = y + headH + Math.max(4, h * 0.02);
    const gridH = Math.max(60, h - headH - Math.max(8, h * 0.04));
    const cellW = (w - padX * 2) / 7;
    const cellH = gridH / 7;
    let weekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    try {
      const wdFmt = new Intl.DateTimeFormat(locale() || undefined, { weekday: 'narrow' });
      weekdays = Array.from({ length: 7 }, (_, i) => wdFmt.format(new Date(2023, 0, 1 + i)));
    } catch {
      /* keep the English letters */
    }
    const small = clamp(cellH * 0.44, 7, 15);
    const numSize = clamp(cellH * 0.48, 8, 18);
    const first = new Date(year, month, 1);
    const startDay = first.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    c.font = fontFor(700, small);
    c.fillStyle = '#94a3b8';
    c.textAlign = 'center';
    for (let i = 0; i < 7; i += 1) {
      c.fillText(weekdays[i], x + padX + cellW * (i + 0.5), gridTop + cellH * 0.5);
    }
    c.font = fontFor(500, numSize);
    for (let row = 0; row < 6; row += 1) {
      for (let col = 0; col < 7; col += 1) {
        const day = row * 7 + col - startDay + 1;
        if (day < 1 || day > daysInMonth) continue;
        const cx = x + padX + cellW * (col + 0.5);
        const cy = gridTop + cellH * (row + 1.5);
        const isToday = day === today;
        if (isToday) {
          c.fillStyle = '#4f46e5';
          c.beginPath();
          c.arc(cx, cy, Math.min(cellW, cellH) * 0.37, 0, Math.PI * 2);
          c.fill();
        }
        c.fillStyle = isToday ? '#ffffff' : (col === 0 || col === 6 ? '#94a3b8' : '#334155');
        c.fillText(String(day), cx, cy + 0.5);
      }
    }
    c.strokeStyle = 'rgba(148,163,184,0.35)';
    c.lineWidth = 1;
    rr(c, x + 0.5, y + 0.5, w - 1, h - 1, rad);
    c.stroke();
    c.restore();
  }

  function drawSticker(c, o) {
    const w = Math.max(40, Number(o.w) || 120);
    const h = Math.max(40, Number(o.h) || 120);
    const glyph = STICKERS.includes(o.emoji) ? o.emoji : STICKERS[0];
    const fs = Math.min(w, h) * 0.94;
    c.save();
    c.font = `${fs}px ${STICKER_FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(glyph, o.x + w / 2, o.y + h / 2);
    c.restore();
  }

  function polygonPath(c, sides, cx, cy, rx, ry, rotation) {
    c.beginPath();
    for (let i = 0; i < sides; i += 1) {
      const a = rotation + (i * Math.PI * 2) / sides;
      const px = cx + Math.cos(a) * rx;
      const py = cy + Math.sin(a) * ry;
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.closePath();
    c.stroke();
  }

  function drawShape(c, o) {
    const x = Math.min(o.x, o.x + o.w);
    const y = Math.min(o.y, o.y + o.h);
    const w = Math.abs(o.w);
    const h = Math.abs(o.h);
    const size = Number(o.size) || 3;
    c.strokeStyle = o.color;
    c.lineWidth = size;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (o.t === 'rect') {
      rr(c, x, y, w, h, 6);
      c.stroke();
    } else if (o.t === 'ellipse') {
      c.beginPath();
      c.ellipse(x + w / 2, y + h / 2, Math.max(0.1, w / 2), Math.max(0.1, h / 2), 0, 0, Math.PI * 2);
      c.stroke();
    } else if (o.t === 'triangle') {
      polygonPath(c, 3, x + w / 2, y + h / 2, w / 2, h / 2, -Math.PI / 2);
    } else if (o.t === 'diamond') {
      c.beginPath();
      c.moveTo(x + w / 2, y);
      c.lineTo(x + w, y + h / 2);
      c.lineTo(x + w / 2, y + h);
      c.lineTo(x, y + h / 2);
      c.closePath();
      c.stroke();
    } else if (o.t === 'pentagon') {
      polygonPath(c, 5, x + w / 2, y + h / 2, w / 2, h / 2, -Math.PI / 2);
    } else if (o.t === 'hexagon') {
      polygonPath(c, 6, x + w / 2, y + h / 2, w / 2, h / 2, 0);
    } else if (o.t === 'star') {
      c.beginPath();
      for (let i = 0; i < 10; i += 1) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const k = i % 2 === 0 ? 1 : 0.45;
        const px = x + w / 2 + Math.cos(a) * (w / 2) * k;
        const py = y + h / 2 + Math.sin(a) * (h / 2) * k;
        if (i === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.closePath();
      c.stroke();
    } else if (o.t === 'line') {
      c.beginPath();
      c.moveTo(o.x, o.y);
      c.lineTo(o.x + o.w, o.y + o.h);
      c.stroke();
    } else if (o.t === 'arrow' || o.t === 'doubleArrow') {
      const x1 = o.x;
      const y1 = o.y;
      const x2 = o.x + o.w;
      const y2 = o.y + o.h;
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();
      const ang = Math.atan2(o.h, o.w);
      const head = Math.max(10, size * 3.5);
      c.beginPath();
      c.moveTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
      c.lineTo(x2, y2);
      c.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
      if (o.t === 'doubleArrow') {
        c.moveTo(x1 + head * Math.cos(ang - 0.45), y1 + head * Math.sin(ang - 0.45));
        c.lineTo(x1, y1);
        c.lineTo(x1 + head * Math.cos(ang + 0.45), y1 + head * Math.sin(ang + 0.45));
      }
      c.stroke();
    }
  }

  function codeBitmap(o) {
    const w0 = Math.max(80, Number(o.w) || 320);
    const h0 = Math.max(30, Number(o.h) || 120);
    const want = Math.max(2, cam.zoom * DPR);
    const cap = Math.sqrt(12000000 / Math.max(1, w0 * h0));
    const res = clamp(Math.min(Math.ceil(want * 2) / 2, cap), 1, 8);
    const key = [o.lang, o.w, o.h, o.sc || 1, o.code, res.toFixed(2)].join('\u0001');
    const hit = codeCache.get(o.id);
    if (hit && hit.key === key) return hit.canvas;
    const info = codeMetrics(o);
    const w = info.w;
    const h = h0;
    const sc = info.sc;
    const scale = res;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * scale));
    cv.height = Math.max(1, Math.round(h * scale));
    const c = cv.getContext('2d');
    c.scale(scale, scale);
    const pal = paletteOf(o.lang);
    const headH = CODE_HEAD * sc;
    const pad = CODE_PAD * sc;
    const rad = 12 * sc;
    rr(c, 0, 0, w, h, rad);
    c.fillStyle = pal.bg;
    c.fill();
    c.save();
    rr(c, 0, 0, w, h, rad);
    c.clip();
    c.fillStyle = pal.bar;
    c.fillRect(0, 0, w, headH);
    c.restore();
    c.fillStyle = pal.accent;
    c.beginPath();
    c.arc(16 * sc, headH / 2, 4 * sc, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = pal.fg;
    c.globalAlpha = 0.78;
    c.font = `600 ${10 * sc}px ${FONT_STACK}`;
    c.textBaseline = 'middle';
    c.textAlign = 'left';
    c.fillText(langLabel(o.lang).toUpperCase(), 27 * sc, headH / 2 + 0.5 * sc);
    c.globalAlpha = 1;
    const { visual, gutter, digits } = info;
    c.font = `${CODE_SIZE * sc}px ${CODE_FONT}`;
    c.textBaseline = 'top';
    c.save();
    c.beginPath();
    c.rect(0, headH, w, h - headH);
    c.clip();
    let y = headH + pad - 3 * sc;
    const left = pad + gutter;
    for (let i = 0; i < visual.length; i += 1) {
      if (y > h) break;
      const line = visual[i];
      if (gutter && line.num) {
        c.fillStyle = pal.com;
        c.fillText(String(line.num).padStart(digits, ' '), pad, y);
      }
      let x = left;
      for (const tok of line.tokens) {
        c.fillStyle = tok.c;
        c.fillText(tok.t, x, y);
        x += c.measureText(tok.t).width;
      }
      y += CODE_LINE * sc;
    }
    c.restore();
    c.lineWidth = 1;
    rr(c, 0.5, 0.5, w - 1, h - 1, rad);
    c.strokeStyle = 'rgba(148,163,184,0.35)';
    c.stroke();
    if (codeCache.size > 60) codeCache.clear();
    codeCache.set(o.id, { key, canvas: cv });
    return cv;
  }

  function drawCodeBlock(c, o) {
    c.drawImage(codeBitmap(o), o.x, o.y, o.w, o.h);
  }

  function drawPdfHeader(c, o) {
    const hh = 34;
    const pad = 14;
    const fw = o.frame ? frameWidth(o) : 0;
    const hx = o.x - fw;
    const hw = o.w + fw * 2;
    c.save();
    c.fillStyle = '#0b0d12';
    c.fillRect(hx, o.y - hh, hw, hh);
    c.font = '600 13px ' + FONT_STACK;
    c.textBaseline = 'middle';
    const ty = o.y - hh / 2 + 0.5;
    c.fillStyle = '#ffffff';
    c.textAlign = 'left';
    const name = String(o.pdfName || 'document.pdf').trim();
    const right = `Imported By ${String(o.importer || 'Guest')}`;
    const rw = c.measureText(right).width;
    const maxLeft = Math.max(40, hw - pad * 2 - rw - 18);
    let shown = name;
    if (c.measureText(shown).width > maxLeft) {
      while (shown.length > 4 && c.measureText(shown + '…').width > maxLeft) shown = shown.slice(0, -1);
      shown += '…';
    }
    c.fillText(shown, hx + pad, ty);
    c.textAlign = 'right';
    c.fillText(right, hx + hw - pad, ty);
    c.restore();
  }

  function drawImg(c, o) {
    const isPdfPage = !!(o.chain || o.frame);
    const showLabel = o.label && !isPdfPage;
    if (showLabel) {
      c.font = '600 11px ' + FONT_STACK;
      c.fillStyle = 'rgba(71,85,105,0.9)';
      c.textBaseline = 'bottom';
      c.textAlign = 'left';
      c.fillText(o.label, o.x, o.y - 6);
    }
    const a = assetCache.get(o.asset);
    if (a && a.status === 'ok') {
      c.save();
      c.shadowColor = 'rgba(15,23,42,0.14)';
      c.shadowBlur = 16;
      c.shadowOffsetY = 4;
      c.fillStyle = '#ffffff';
      rr(c, o.x, o.y, o.w, o.h, 2);
      c.fill();
      c.restore();
      c.drawImage(a.img, o.x, o.y, o.w, o.h);
      c.strokeStyle = 'rgba(15,23,42,0.10)';
      c.lineWidth = 1 / cam.zoom;
      c.strokeRect(o.x + 0.5, o.y + 0.5, o.w - 1, o.h - 1);
      if (o.frame) {
        const fw = frameWidth(o);
        c.strokeStyle = '#1e293b';
        c.lineWidth = fw;
        c.lineJoin = 'miter';
        c.strokeRect(o.x - fw / 2, o.y - fw / 2, o.w + fw, o.h + fw);
      }
    } else {
      const failed = a && a.status === 'err';
      c.fillStyle = failed ? '#fee2e2' : '#e2e8f0';
      rr(c, o.x, o.y, o.w, o.h, 8);
      c.fill();
      c.fillStyle = failed ? '#b91c1c' : '#64748b';
      c.font = '600 14px ' + FONT_STACK;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(failed ? 'Image could not load' : 'Loading image…', o.x + o.w / 2, o.y + o.h / 2);
      c.textAlign = 'left';
    }
    if (o.chain && Number(o.ci) === 0 && o.pdfName) drawPdfHeader(c, o);
  }

  function frameWidth(o) {
    return Math.max(3, Math.min(16, Math.round(Math.max(80, Number(o.w) || 320) * 0.022)));
  }

  /** Line up PDF pages in a chain: same x, same width, no gaps between pages. */
  function layoutChain(list) {
    const pages = (list || [])
      .filter((o) => o && o.t === 'img' && o.chain)
      .sort((a, b) => (Number(a.ci) || 0) - (Number(b.ci) || 0));
    if (pages.length < 2) return false;
    const widths = pages.map((p) => Number(p.w) || 0).filter((v) => v > 0);
    const w = Math.round(widths.length ? Math.max(...widths) : 520);
    const x = Math.round(Math.min(...pages.map((p) => Number(p.x) || 0)));
    let y = Math.round(Math.min(...pages.map((p) => Number(p.y) || 0)));
    let changed = false;
    for (const p of pages) {
      const ratio = (Number(p.w) || 1) / Math.max(1, Number(p.h) || 1);
      const nh = Math.max(20, Math.round(w / ratio));
      if (p.x !== x || p.y !== y || p.w !== w || p.h !== nh) changed = true;
      p.x = x;
      p.y = y;
      p.w = w;
      p.h = nh;
      y += nh;
    }
    return changed;
  }

  function drawObject(c, o) {
    if (!o) return;
    if (o.t === 'stroke') drawStroke(c, o);
    else if (o.t === 'text') drawText(c, o);
    else if (o.t === 'note') drawNote(c, o);
    else if (o.t === 'code') drawCodeBlock(c, o);
    else if (o.t === 'img') drawImg(c, o);
    else if (o.t === 'calendar') drawCalendar(c, o);
    else if (o.t === 'sticker') drawSticker(c, o);
    else drawShape(c, o);
  }

  function drawSelection(c, o, withHandle) {
    const b = bboxOf(o);
    if (!b) return;
    const pad = 6 / cam.zoom;
    c.save();
    c.strokeStyle = '#6366f1';
    c.lineWidth = 1.6 / cam.zoom;
    c.setLineDash([6 / cam.zoom, 5 / cam.zoom]);
    rr(c, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2, 6 / cam.zoom);
    c.stroke();
    c.setLineDash([]);
    if (withHandle && canResize(o)) {
      const hs = 9 / cam.zoom;
      c.fillStyle = '#ffffff';
      c.lineWidth = 1.6 / cam.zoom;
      c.fillRect(b.x + b.w + pad - hs / 2, b.y + b.h + pad - hs / 2, hs, hs);
      c.strokeRect(b.x + b.w + pad - hs / 2, b.y + b.h + pad - hs / 2, hs, hs);
      if (o.t === 'code' || o.t === 'text') {
        const sw = 5 / cam.zoom;
        const sh = Math.min(28 / cam.zoom, b.h);
        const cy = b.y + b.h / 2;
        for (const hx of [b.x - pad, b.x + b.w + pad]) {
          c.fillRect(hx - sw / 2, cy - sh / 2, sw, sh);
          c.strokeRect(hx - sw / 2, cy - sh / 2, sw, sh);
        }
      }
    }
    c.restore();
  }

  function drawPeerEditing(c) {
    const now = Date.now();
    for (const p of peers.values()) {
      if (!p.editingId || now - p.lastSeen > 12000) continue;
      const o = objById(p.editingId);
      if (!o) continue;
      const b = bboxOf(o);
      if (!b) continue;
      const pad = 6 / cam.zoom;
      c.save();
      c.strokeStyle = p.color;
      c.lineWidth = 2 / cam.zoom;
      c.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
      rr(c, b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2, 6 / cam.zoom);
      c.stroke();
      c.setLineDash([]);
      const fs = 11 / cam.zoom;
      const label = `${p.name} is editing`;
      c.font = fontFor(600, fs);
      const tw = c.measureText(label).width;
      const bh = 18 / cam.zoom;
      const bx = b.x - pad;
      const by = b.y - pad - bh - 4 / cam.zoom;
      c.fillStyle = p.color;
      rr(c, bx, by, tw + 14 / cam.zoom, bh, 6 / cam.zoom);
      c.fill();
      c.fillStyle = '#ffffff';
      c.textBaseline = 'middle';
      c.textAlign = 'left';
      c.fillText(label, bx + 7 / cam.zoom, by + bh / 2);
      c.restore();
    }
  }

  function drawMarquee(c, it) {
    const x = Math.min(it.start.x, it.cur.x);
    const y = Math.min(it.start.y, it.cur.y);
    const w = Math.abs(it.cur.x - it.start.x);
    const h = Math.abs(it.cur.y - it.start.y);
    c.save();
    c.fillStyle = 'rgba(99,102,241,0.10)';
    c.fillRect(x, y, w, h);
    c.strokeStyle = '#6366f1';
    c.lineWidth = 1.2 / cam.zoom;
    c.setLineDash([5 / cam.zoom, 4 / cam.zoom]);
    c.strokeRect(x, y, w, h);
    c.restore();
  }

  /* ---------------------------------------------------- camera & draw */

  let drawQueued = false;

  function requestDraw() {
    if (drawQueued || destroyed) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      if (!destroyed) draw();
    });
  }

  const dotTile = document.createElement('canvas');
  let dotTileCell = 0;
  let dotTileDpr = 0;
  let dotPattern = null;

  function drawDots() {
    // One dot every 28 board units at every zoom. Zooming out keeps the dot size
    // and simply fits more dots on the screen. A pattern fill keeps it fast.
    const step = 28 * cam.zoom;
    const cell = Math.max(2, Math.round(step * DPR));
    if (dotTileCell !== cell || dotTileDpr !== DPR) {
      dotTileCell = cell;
      dotTileDpr = DPR;
      dotTile.width = cell;
      dotTile.height = cell;
      const tc = dotTile.getContext('2d');
      const ds = Math.min(cell, Math.max(1, Math.round(2 * DPR)));
      tc.fillStyle = 'rgba(100,116,139,0.30)';
      tc.fillRect(0, 0, ds, ds);
      dotPattern = ctx.createPattern(dotTile, 'repeat');
    }
    const ox = ((-cam.x * cam.zoom) % step + step) % step;
    const oy = ((-cam.y * cam.zoom) % step + step) % step;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(Math.round(ox * DPR), Math.round(oy * DPR));
    ctx.fillStyle = dotPattern;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function draw() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    drawDots();
    ctx.setTransform(DPR * cam.zoom, 0, 0, DPR * cam.zoom, -cam.x * cam.zoom * DPR, -cam.y * cam.zoom * DPR);
    for (const o of objects) drawObject(ctx, o);
    for (const o of liveObjs.values()) drawObject(ctx, o);
    if (tempShape) drawObject(ctx, tempShape);
    if (interaction && interaction.type === 'draw' && interaction.obj) drawObject(ctx, interaction.obj);
    if (interaction && interaction.type === 'marquee') drawMarquee(ctx, interaction);
    for (const id of selectedIds) {
      const sel = objById(id);
      if (sel) drawSelection(ctx, sel, selectedIds.size === 1);
    }
    drawPeerEditing(ctx);
    if (tool === 'eraser' && eraserCursor && !editing) {
      ctx.save();
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      const r = Math.max(4, (ERASER_SIZES[sizeIdx] / 2 + 2) * cam.zoom);
      ctx.beginPath();
      ctx.arc(eraserCursor.sx, eraserCursor.sy, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(148,163,184,0.16)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#334155';
      ctx.stroke();
      ctx.restore();
    }
    updateCursors();
    syncCodeLangSelects();
    if (zoomValEl) zoomValEl.textContent = `${Math.round(cam.zoom * 100)}%`;
  }

  function toWorld(sx, sy) {
    return { x: cam.x + sx / cam.zoom, y: cam.y + sy / cam.zoom };
  }

  function viewportCenterWorld() {
    return { x: cam.x + W / (2 * cam.zoom), y: cam.y + H / (2 * cam.zoom) };
  }

  function zoomAt(sx, sy, factor) {
    if (editing) closeEditor();
    const before = toWorld(sx, sy);
    cam.zoom = clamp(cam.zoom * factor, 0.1, 6);
    cam.x = before.x - sx / cam.zoom;
    cam.y = before.y - sy / cam.zoom;
    requestDraw();
  }

  function zoomStep(f) {
    zoomAt(W / 2, H / 2, f);
  }

  function fitBounds(list) {
    const objs = list && list.length ? list : objects;
    if (!objs.length) {
      cam.zoom = 1;
      cam.x = -W / 2;
      cam.y = -H / 2;
      requestDraw();
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const o of objs) {
      const b = bboxOf(o);
      if (!b) continue;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) return;
    const bw = Math.max(80, maxX - minX);
    const bh = Math.max(80, maxY - minY);
    const z = clamp(Math.min((W - 120) / bw, (H - 160) / bh), 0.1, 1.6);
    cam.zoom = z;
    cam.x = (minX + maxX) / 2 - W / (2 * z);
    cam.y = (minY + maxY) / 2 - H / (2 * z);
    requestDraw();
  }

  function cursorMarkup(color) {
    return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 3l14 8-6.4 1.6L9.6 19 5 3z" fill="${color}" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg><span class="wb-cursor-name"></span>`;
  }
  const HAND_MARKUP = '<span class="wb-hand-emoji" aria-hidden="true">✋</span><span class="wb-cursor-name"></span>';

  function positionCursor(p) {
    if (!p.cursor) return;
    if (!p.el) {
      const el = document.createElement('div');
      el.className = 'wb-cursor';
      el.innerHTML = cursorMarkup(p.color);
      const label = el.querySelector('.wb-cursor-name');
      label.textContent = p.name;
      label.style.background = p.color;
      cursorsEl.appendChild(el);
      p.el = el;
    }
    const hand = Date.now() < (p.handUntil || 0);
    setPeerHand(p, hand);
    const sx = (p.cursor.x - cam.x) * cam.zoom;
    const sy = (p.cursor.y - cam.y) * cam.zoom;
    const dancing = highFive && highFive.peerId === p.id;
    if (sx < -40 || sy < -40 || sx > W + 40 || sy > H + 40) {
      if (!hand && !dancing) p.el.style.display = 'none';
      return;
    }
    p.el.style.display = 'block';
    if (dancing) return;
    p.el.style.transform = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0)`;
  }

  /* Figma-style cursor play: shake a cursor to turn it into a hand, then touch two hands for a high five. */
  const HAND_MS = 2600;
  const SHAKE_WINDOW = 700;
  const HANDS_MEET_PX = 90;
  const selfSamples = [];
  const selfPos = { x: 0, y: 0, on: false };
  const hfCooldown = new Map();
  let selfHandUntil = 0;
  let selfHandEl = null;
  let handTimer = 0;
  let highFive = null;

  function selfHandActive() {
    return Date.now() < selfHandUntil;
  }

  function ensureSelfHand() {
    if (selfHandEl) return selfHandEl;
    selfHandEl = document.createElement('div');
    selfHandEl.className = 'wb-self-hand';
    selfHandEl.setAttribute('aria-hidden', 'true');
    selfHandEl.innerHTML = '<span class="wb-hand-emoji">✋</span>';
    selfHandEl.hidden = true;
    cursorsEl.appendChild(selfHandEl);
    return selfHandEl;
  }

  function clearSelfHand() {
    selfPos.on = false;
    selfHandUntil = 0;
    selfSamples.length = 0;
    if (selfHandEl) selfHandEl.hidden = true;
    editor.classList.remove('is-hand-cursor');
  }

  function setPeerHand(p, hand) {
    if (!p || !p.el) return;
    const on = !!hand;
    if (!!p.elHand === on) return;
    p.elHand = on;
    p.el.classList.toggle('is-hand', on);
    p.el.innerHTML = on ? HAND_MARKUP : cursorMarkup(p.color);
    const label = p.el.querySelector('.wb-cursor-name');
    if (label) {
      label.textContent = p.name;
      label.style.background = p.color;
    }
  }

  function shakeDetected(samples, nowPerf) {
    while (samples.length && nowPerf - samples[0].t > SHAKE_WINDOW) samples.shift();
    if (samples.length < 5) return false;
    let flips = 0;
    let lastDir = 0;
    let minX = samples[0].x;
    let maxX = samples[0].x;
    for (let i = 1; i < samples.length; i += 1) {
      const dx = samples[i].x - samples[i - 1].x;
      if (samples[i].x < minX) minX = samples[i].x;
      if (samples[i].x > maxX) maxX = samples[i].x;
      if (Math.abs(dx) < 4) continue;
      const dir = dx > 0 ? 1 : -1;
      if (lastDir && dir !== lastDir) flips += 1;
      lastDir = dir;
    }
    return flips >= 4 && maxX - minX >= 28;
  }

  function positionSelfHand() {
    if (!selfHandEl) return;
    const on = selfHandActive() && selfPos.on;
    selfHandEl.hidden = !on;
    if (!on || (highFive && highFive.selfEl === selfHandEl)) return;
    const sx = (selfPos.x - cam.x) * cam.zoom;
    const sy = (selfPos.y - cam.y) * cam.zoom;
    selfHandEl.style.transform = `translate3d(${Math.round(sx - 10)}px, ${Math.round(sy - 8)}px, 0)`;
  }

  function noteSelfCursor(wx, wy) {
    if (destroyed) return;
    const nowPerf = performance.now();
    selfPos.x = wx;
    selfPos.y = wy;
    selfPos.on = true;
    selfSamples.push({ x: (wx - cam.x) * cam.zoom, y: (wy - cam.y) * cam.zoom, t: nowPerf });
    if (selfHandActive()) return;
    if (!shakeDetected(selfSamples, nowPerf)) return;
    selfSamples.length = 0;
    selfHandUntil = Date.now() + HAND_MS;
    editor.classList.add('is-hand-cursor');
    ensureSelfHand().hidden = false;
    sendCursorNow(wx, wy);
    ensureHandLoop();
  }

  function ensureHandLoop() {
    if (handTimer || destroyed) return;
    handTimer = setInterval(updateHands, 60);
  }

  function startHighFive(p, px, py, now) {
    const sx = (selfPos.x - cam.x) * cam.zoom;
    const sy = (selfPos.y - cam.y) * cam.zoom;
    const mx = (sx + px) / 2;
    const my = (sy + py) / 2;
    const burst = document.createElement('div');
    burst.className = 'wb-hifive';
    burst.innerHTML = '<span class="wb-hifive-burst" aria-hidden="true">✨</span><span class="wb-hifive-text"></span>';
    const textEl = burst.querySelector('.wb-hifive-text');
    if (textEl) textEl.textContent = t('High five!');
    burst.style.left = `${Math.round(mx)}px`;
    burst.style.top = `${Math.round(my)}px`;
    cursorsEl.appendChild(burst);
    setPeerHand(p, true);
    editor.classList.add('is-hand-cursor');
    selfHandUntil = Math.max(selfHandUntil, Date.now() + 950);
    p.handUntil = Math.max(p.handUntil || 0, Date.now() + 950);
    highFive = {
      peerId: p.id,
      start: now,
      dur: 900,
      fromSelf: { x: sx - 10, y: sy - 8 },
      fromPeer: { x: px, y: py },
      mid: { x: mx, y: my },
      burstEl: burst,
      peerEl: p.el,
      selfEl: ensureSelfHand(),
    };
    ensureSelfHand().hidden = false;
  }

  function animateHighFive(k) {
    const hf = highFive;
    if (!hf) return;
    const grow = k < 0.32 ? k / 0.32 : k < 0.55 ? 1 : Math.max(0, 1 - (k - 0.55) / 0.45);
    const ease = grow * grow * (3 - 2 * grow);
    const place = (el, from, dir) => {
      if (!el) return;
      const x = from.x + (hf.mid.x - from.x) * 0.62 * ease;
      const y = from.y + (hf.mid.y - from.y) * 0.62 * ease;
      el.style.display = 'block';
      el.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) rotate(${(dir * 16 * ease).toFixed(1)}deg)`;
    };
    place(hf.selfEl, hf.fromSelf, 1);
    place(hf.peerEl, hf.fromPeer, -1);
  }

  function checkHandsMeet() {
    if (highFive || destroyed || !selfHandActive() || !selfPos.on) return;
    const now = Date.now();
    const sx = (selfPos.x - cam.x) * cam.zoom;
    const sy = (selfPos.y - cam.y) * cam.zoom;
    for (const p of peers.values()) {
      if (now >= (p.handUntil || 0) || !p.cursor || !p.el) continue;
      if (now - (hfCooldown.get(p.id) || 0) < 3000) continue;
      const px = (p.cursor.x - cam.x) * cam.zoom;
      const py = (p.cursor.y - cam.y) * cam.zoom;
      if (Math.hypot(sx - px, sy - py) > HANDS_MEET_PX) continue;
      hfCooldown.set(p.id, now);
      startHighFive(p, px, py, now);
      if (room && !destroyed) room.send('highfive', { from: me.id, to: p.id, name: me.name, x: round2(p.cursor.x), y: round2(p.cursor.y), at: now });
      break;
    }
  }

  function updateHands() {
    const now = Date.now();
    let busy = false;
    if (selfHandActive()) {
      busy = true;
      if (selfHandEl) selfHandEl.hidden = false;
    } else if (editor.classList.contains('is-hand-cursor')) {
      editor.classList.remove('is-hand-cursor');
      if (selfHandEl) selfHandEl.hidden = true;
      if (selfPos.on && room && !destroyed) sendCursorNow(selfPos.x, selfPos.y);
    }
    for (const p of peers.values()) {
      const on = now < (p.handUntil || 0);
      setPeerHand(p, on);
      if (on) busy = true;
    }
    if (!highFive) checkHandsMeet();
    if (highFive) {
      const k = (Date.now() - highFive.start) / highFive.dur;
      if (k >= 1) {
        if (highFive.burstEl) highFive.burstEl.remove();
        highFive = null;
        requestDraw();
        updateCursors();
      } else {
        animateHighFive(k);
        busy = true;
      }
    }
    if (!highFive && selfPos.on) positionSelfHand();
    if (!busy && !highFive && handTimer) {
      clearInterval(handTimer);
      handTimer = 0;
    }
  }

  function updateCursors() {
    for (const p of peers.values()) positionCursor(p);
  }

  const codeLangEls = new Map();

  function syncCodeLangSelects() {
    const alive = new Set();
    for (let oi = 0; oi < objects.length; oi += 1) {
      const o = objects[oi];
      if (!o || o.t !== 'code') continue;
      alive.add(o.id);
      let el = codeLangEls.get(o.id);
      if (!el) {
        el = document.createElement('select');
        el.className = 'wb-code-lang';
        el.setAttribute('data-no-i18n', '');
        el.setAttribute('aria-label', 'Code language');
        el.innerHTML = LANG_LIST.map((l) => `<option value="${l.id}">${esc(l.label)}</option>`).join('');
        el.value = o.lang;
        el.addEventListener('pointerdown', (e) => e.stopPropagation());
        el.addEventListener('click', (e) => e.stopPropagation());
        el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
        el.addEventListener('change', () => {
          const cur = objById(o.id);
          if (!cur) return;
          const next = LANG_LIST.some((l) => l.id === el.value) ? el.value : 'javascript';
          if (next !== cur.lang) {
            const pre = JSON.stringify(serialize());
            cur.lang = next;
            cur.m = Date.now();
            lastLang = next;
            try {
              localStorage.setItem('tempo.wb.lang', lastLang);
            } catch {
              /* ignore */
            }
            remember(pre);
            setLocalObject(cur);
            broadcastOp({ k: 'put', o: cur });
            scheduleSave();
            requestDraw();
          }
          el.blur();
        });
        overlayEl.appendChild(el);
        codeLangEls.set(o.id, el);
      }
      if (editing && editing.obj === o) {
        el.hidden = true;
        continue;
      }
      if (o.lang !== el.value) el.value = o.lang;
      const lock = peerEditing(o.id);
      el.disabled = !!lock;
      el.title = lock ? `${lock.name} is editing` : 'Code language';
      const sc = clamp(Number(o.sc) || 1, 0.2, 6);
      const sx = (o.x - cam.x) * cam.zoom;
      const sy = (o.y - cam.y) * cam.zoom;
      const sw = o.w * cam.zoom;
      const sh = o.h * cam.zoom;
      if (sx + sw < -40 || sy + sh < -40 || sx > W + 40 || sy > H + 40) {
        el.hidden = true;
        continue;
      }
      const pal = paletteOf(o.lang);
      const headH = CODE_HEAD * sc * cam.zoom;
      const h = Math.max(12, headH - 6 * sc * cam.zoom);
      const maxW = Math.max(50, Math.round((o.w - 44 * sc) * cam.zoom));
      el.hidden = false;
      el.style.left = `${Math.round(sx + 27 * sc * cam.zoom)}px`;
      el.style.top = `${Math.round(sy + 3 * sc * cam.zoom)}px`;
      el.style.height = `${Math.round(h)}px`;
      el.style.maxWidth = `${maxW}px`;
      el.style.fontSize = `${Math.max(7, 10 * sc * cam.zoom)}px`;
      el.style.background = pal.bar;
      el.style.color = pal.fg;
      // An image or another object above the code block also covers its language selector.
      const rx = o.x + 27 * sc;
      const ry = o.y + 3 * sc;
      const rw = Math.min(maxW, el.offsetWidth || 72) / cam.zoom;
      const rh = h / cam.zoom;
      const overlaps = (b) => b && rx < b.x + b.w && rx + rw > b.x && ry < b.y + b.h && ry + rh > b.y;
      let covered = false;
      for (let j = oi + 1; j < objects.length && !covered; j += 1) {
        const other = objects[j];
        if (!other || other.id === o.id || other.t === 'stroke') continue;
        if (overlaps(bboxOf(other))) covered = true;
      }
      if (!covered) {
        for (const other of liveObjs.values()) {
          if (other && other.id !== o.id && other.t !== 'stroke' && overlaps(bboxOf(other))) {
            covered = true;
            break;
          }
        }
      }
      if (covered) {
        el.hidden = true;
        el.style.pointerEvents = 'none';
        continue;
      }
      el.style.pointerEvents = '';
    }
    for (const [id, el] of Array.from(codeLangEls.entries())) {
      if (!alive.has(id)) {
        el.remove();
        codeLangEls.delete(id);
      }
    }
  }

  function resize() {
    const r = editor.getBoundingClientRect();
    if (!r.width || !r.height) return;
    W = Math.round(r.width);
    H = Math.round(r.height);
    DPR = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    if (!camReady) {
      camReady = true;
      if (objects.length) fitBounds();
      else {
        cam.zoom = 1;
        cam.x = -W / 2;
        cam.y = -H / 2;
      }
    }
    requestDraw();
  }

  /* --------------------------------------------- state, history, save */

  let dirty = false;
  let saveChain = Promise.resolve(true);
  let saveTimer = null;
  let retryTimer = null;
  let titleTimer = null;
  let editBroadcastAt = 0;
  let dragBroadcastAt = 0;
  let room = null;

  function serialize() {
    return { v: 1, objects, tomb: Array.from(tomb.entries()) };
  }

  function setLocalObject(o) {
    const idx = objects.findIndex((x) => x.id === o.id);
    if (idx >= 0) objects[idx] = o;
    else objects.push(o);
  }

  function broadcastOp(op) {
    if (room) room.send('op', { from: me.id, op });
  }

  function removeIds(ids, m, broadcast = true) {
    if (!ids.length) return;
    const dead = new Set(ids);
    objects = objects.filter((o) => !dead.has(o.id));
    for (const id of ids) tomb.set(id, Math.max(tomb.get(id) || 0, m));
    for (const id of ids) selectedIds.delete(id);
    if (broadcast) broadcastOp({ k: 'del', ids, m });
    requestDraw();
  }

  function updateHistoryButtons() {
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
  }

  function remember(preSnap) {
    if (typeof preSnap !== 'string') return;
    undoStack.push(preSnap);
    if (undoStack.length > HISTORY_MAX) undoStack.shift();
    redoStack.length = 0;
    updateHistoryButtons();
  }

  function pushHistory() {
    remember(JSON.stringify(serialize()));
  }

  function sameObjData(a, b) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }

  function applySnapshot(json) {
    let snap = null;
    try {
      snap = JSON.parse(json);
    } catch {
      return;
    }
    const target = new Map();
    for (const o of Array.isArray(snap.objects) ? snap.objects : []) {
      if (o && typeof o.id === 'string' && OBJECT_TYPES.has(o.t)) target.set(o.id, o);
    }
    const now = Date.now();
    const dels = [];
    for (const o of objects) if (!target.has(o.id)) dels.push(o.id);
    if (dels.length) removeIds(dels, now, true);
    const cur = new Map(objects.map((o) => [o.id, o]));
    for (const [id, o] of target) {
      const prev = cur.get(id);
      if (prev && sameObjData(prev, o)) continue;
      const copy = JSON.parse(JSON.stringify(o));
      copy.m = Math.max(now, Number(o.m) || 0);
      tomb.delete(id);
      setLocalObject(copy);
      broadcastOp({ k: 'put', o: copy });
    }
    const dead = [];
    for (const t of Array.isArray(snap.tomb) ? snap.tomb : []) {
      if (!Array.isArray(t)) continue;
      const id = String(t[0]);
      const m = Number(t[1]) || 0;
      if (target.has(id)) continue;
      if (m > (tomb.get(id) || 0)) {
        tomb.set(id, m);
        if (objects.some((o) => o.id === id)) dead.push(id);
      }
    }
    if (dead.length) removeIds(dead, now, true);
    pruneSelection();
    updateProps();
    scheduleSave();
    requestDraw();
  }

  function undo() {
    if (!undoStack.length) {
      toast('Nothing to undo', { type: 'info', duration: 1200 });
      return;
    }
    redoStack.push(JSON.stringify(serialize()));
    applySnapshot(undoStack.pop());
    updateHistoryButtons();
  }

  function redo() {
    if (!redoStack.length) {
      toast('Nothing to redo', { type: 'info', duration: 1200 });
      return;
    }
    undoStack.push(JSON.stringify(serialize()));
    applySnapshot(redoStack.pop());
    updateHistoryButtons();
  }

  function applyRemoteOp(op) {
    if (!op || typeof op !== 'object') return;
    let changed = false;
    if (op.k === 'put' && op.o && typeof op.o.id === 'string' && OBJECT_TYPES.has(op.o.t)) {
      if (editing && editing.obj && editing.obj.id === op.o.id) return;
      const o = sanitizeObject(op.o, Number(op.o.m) || 0);
      if ((tomb.get(o.id) || 0) > o.m) return;
      const idx = objects.findIndex((x) => x.id === o.id);
      if (idx >= 0) {
        if ((Number(objects[idx].m) || 0) > o.m) return;
        objects[idx] = o;
      } else {
        objects.push(o);
      }
      tomb.delete(o.id);
      liveObjs.delete(o.id);
      if (o.t === 'img') ensureAssets();
      changed = true;
    } else if (op.k === 'del' && Array.isArray(op.ids)) {
      const m = Number(op.m) || 0;
      let editedGone = false;
      for (const rawId of op.ids) {
        const id = String(rawId);
        const idx = objects.findIndex((x) => x.id === id);
        if (idx >= 0 && (Number(objects[idx].m) || 0) <= m) objects.splice(idx, 1);
        tomb.set(id, Math.max(tomb.get(id) || 0, m));
        liveObjs.delete(id);
        selectedIds.delete(id);
        if (editing && editing.obj && editing.obj.id === id) editedGone = true;
      }
      if (editedGone) discardEditor();
      changed = true;
    }
    if (changed) {
      updateProps();
      scheduleSave();
      requestDraw();
    }
  }

  function mergeSnapshot(snap) {
    const parsed = sanitizeData(snap);
    let changed = false;
    const editingId = editing && editing.obj ? editing.obj.id : null;
    for (const [id, m] of parsed.tombMap) {
      if (id === editingId) continue;
      if (m > (tomb.get(id) || 0)) {
        tomb.set(id, m);
        changed = true;
      }
    }
    const index = new Map(objects.map((o, i) => [o.id, i]));
    for (const o of parsed.out) {
      const m = Number(o.m) || 0;
      if (o.id === editingId) continue;
      if ((tomb.get(o.id) || 0) > m) continue;
      const at = index.get(o.id);
      if (at === undefined) {
        index.set(o.id, objects.length);
        objects.push(o);
        changed = true;
      } else if ((Number(objects[at].m) || 0) < m) {
        objects[at] = o;
        changed = true;
      } else if ((Number(objects[at].m) || 0) === m) {
        const a = JSON.stringify(objects[at]);
        const b = JSON.stringify(o);
        if (b > a) {
          objects[at] = o;
          changed = true;
        }
      }
    }
    if (changed) {
      const before = objects.length;
      const editId = editing && editing.obj ? editing.obj.id : null;
      objects = objects.filter((o) => o.id === editId || (tomb.get(o.id) || 0) <= (Number(o.m) || 0));
      if (objects.length !== before) changed = true;
      scheduleSave();
      ensureAssets();
      requestDraw();
    }
    return changed;
  }

  function setSaveUi(state) {
    if (!saveEl) return;
    saveEl.dataset.state = state;
    if (saveTextEl) saveTextEl.textContent = state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : 'Saved';
  }

  function runSave() {
    if (!dirty) return saveChain;
    dirty = false;
    setSaveUi('saving');
    const snap = serialize();
    saveChain = saveChain.then(async () => {
      try {
        await api.savePageData(pageId, snap);
        if (!dirty) setSaveUi('saved');
        return true;
      } catch {
        dirty = true;
        setSaveUi('error');
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!destroyed) runSave();
        }, 4500);
        return false;
      }
    });
    return saveChain;
  }

  function scheduleSave() {
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      runSave();
    }, 900);
  }

  function saveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    return runSave();
  }

  async function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    for (let i = 0; i < 3 && dirty; i += 1) {
      const ok = await runSave();
      if (!ok) break;
    }
    await saveChain.catch(() => false);
    return !dirty;
  }

  function saveTitleNow() {
    if (titleTimer) {
      clearTimeout(titleTimer);
      titleTimer = null;
    }
    const next = cleanTitle(titleInput.value);
    title = next;
    api.renamePage(pageId, next).catch(() => toast('Could not save the board name', { type: 'error' }));
    if (room) room.send('title', { from: me.id, title: next });
  }

  titleInput.addEventListener('input', () => {
    title = cleanTitle(titleInput.value);
    if (titleTimer) clearTimeout(titleTimer);
    titleTimer = setTimeout(saveTitleNow, 650);
  });
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      titleInput.blur();
    }
    e.stopPropagation();
  });
  titleInput.addEventListener('blur', () => {
    const next = cleanTitle(titleInput.value);
    if (next !== titleInput.value) titleInput.value = next;
    if (titleTimer) saveTitleNow();
  });

  /* ---------------------------------------------------- image assets */

  function loadImageAsset(id, dataUrl) {
    if (typeof dataUrl !== 'string' || !/^data:image\//i.test(dataUrl)) {
      assetCache.set(id, { status: 'err' });
      return;
    }
    const img = new Image();
    img.onload = () => {
      assetCache.set(id, { status: 'ok', img });
      requestDraw();
    };
    img.onerror = () => {
      assetCache.set(id, { status: 'err' });
      requestDraw();
    };
    img.src = dataUrl;
    assetCache.set(id, { status: 'loading', img });
  }

  async function ensureAssets() {
    const need = [];
    for (const o of objects) {
      if (o.t === 'img' && o.asset && !assetCache.has(o.asset)) need.push(o.asset);
    }
    if (!need.length) return;
    for (const id of need) assetCache.set(id, { status: 'loading' });
    requestDraw();
    try {
      const rows = await api.loadAssets(need);
      const found = new Set();
      for (const row of rows) {
        if (!row || !row.id) continue;
        found.add(row.id);
        loadImageAsset(row.id, row.data);
      }
      for (const id of need) {
        if (!found.has(id) && assetCache.get(id)?.status === 'loading') assetCache.set(id, { status: 'err' });
      }
    } catch {
      for (const id of need) {
        const cur = assetCache.get(id);
        if (cur && cur.status === 'loading') assetCache.set(id, { status: 'err' });
      }
    }
    requestDraw();
  }

  async function waitAssets() {
    await ensureAssets();
    for (let i = 0; i < 60; i += 1) {
      let pending = false;
      for (const o of objects) {
        if (o.t === 'img' && assetCache.get(o.asset)?.status === 'loading') {
          pending = true;
          break;
        }
      }
      if (!pending) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  function makeImgObject(assetId, dataUrl, pixelW, pixelH, label, x, y) {
    if (dataUrl) loadImageAsset(assetId, dataUrl);
    const aspect = pixelW && pixelH ? pixelW / pixelH : 1.5;
    let w = 520;
    let h = w / aspect;
    if (h > 700) {
      h = 700;
      w = h * aspect;
    }
    const obj = { id: uid('im'), t: 'img', x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), asset: assetId, m: Date.now() };
    if (label) obj.label = label;
    return obj;
  }

  function commitNewObjects(list) {
    const fresh = (list || []).filter(Boolean);
    if (!fresh.length) return;
    pushHistory();
    for (const o of fresh) {
      setLocalObject(o);
      broadcastOp({ k: 'put', o });
    }
    if (fresh.some((o) => o.t === 'img')) ensureAssets();
    scheduleSave();
    requestDraw();
  }

  /* --------------------------------------------- realtime collaboration */

  const cursorSentAtRef = { t: 0 };
  let onlineHtml = '';
  let syncReplyTimer = null;
  let cursorTimer = null;
  let cursorTrailTimer = 0;
  let cursorPending = null;
  const syncSeen = [];

  function editingIdNow() {
    return editing && editing.obj ? editing.obj.id : null;
  }

  function sendEditing(id) {
    if (!room || destroyed) return;
    room.send('editing', {
      from: me.id, name: me.name, id: id || null,
      at: id && editing ? Number(editing.startedAt) || Date.now() : 0,
    });
  }

  function peerEditing(id) {
    if (!id) return null;
    const now = Date.now();
    for (const p of peers.values()) {
      if (p.id === me.id || p.editingId !== id) continue;
      if (now - p.lastSeen > 12000) continue;
      return p;
    }
    return null;
  }

  function checkEditingConflict(p) {
    if (!editing || !p || p.editingId !== editing.obj.id) return;
    const mine = Number(editing.startedAt) || 0;
    const theirs = Number(p.editingAt) || 0;
    const lose = theirs > 0 && (theirs < mine || (theirs === mine && String(p.id) < String(me.id)));
    if (lose) yieldEditor(p);
    else sendEditing(editing.obj.id);
  }

  function sendCursorNow(wx, wy) {
    if (!room || destroyed) return;
    cursorSentAtRef.t = performance.now();
    room.send('cursor', {
      from: me.id, name: me.name, x: round2(wx), y: round2(wy),
      hand: Date.now() < selfHandUntil,
      edit: editingIdNow(), editAt: editing ? Number(editing.startedAt) || 0 : 0,
    });
  }

  function sendCursor(wx, wy) {
    if (!room || destroyed) return;
    noteSelfCursor(wx, wy);
    const now = performance.now();
    const wait = 55 - (now - cursorSentAtRef.t);
    if (wait > 0) {
      cursorPending = { x: wx, y: wy };
      if (!cursorTrailTimer) {
        cursorTrailTimer = setTimeout(() => {
          cursorTrailTimer = 0;
          if (!cursorPending) return;
          const next = cursorPending;
          cursorPending = null;
          sendCursorNow(next.x, next.y);
        }, wait);
      }
      return;
    }
    cursorPending = null;
    sendCursorNow(wx, wy);
  }

  function sendCursorLeave() {
    if (cursorTrailTimer) {
      clearTimeout(cursorTrailTimer);
      cursorTrailTimer = 0;
    }
    cursorPending = null;
    cursorSentAtRef.t = 0;
    clearSelfHand();
    if (!room || destroyed) return;
    room.send('cursor', { from: me.id, name: me.name, gone: true });
  }

  function sendHello(reply = false) {
    if (room && !destroyed) room.send('hello', { from: me.id, name: me.name, reply, edit: editingIdNow(), editAt: editing ? Number(editing.startedAt) || 0 : 0 });
  }

  function ensurePeer(id, name) {
    let p = peers.get(id);
    if (!p) {
      p = { id, name: cleanName(name), color: colorForUser(id), lastSeen: Date.now(), cursor: null, el: null, editingId: null, editingAt: 0, handUntil: 0, samples: [], elHand: false };
      peers.set(id, p);
    } else if (name) {
      const next = cleanName(name);
      if (next !== p.name) {
        p.name = next;
        if (p.el) {
          const label = p.el.querySelector('.wb-cursor-name');
          if (label) label.textContent = next;
        }
      }
    }
    return p;
  }

  function removePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    if (p.el) p.el.remove();
    peers.delete(id);
    hfCooldown.delete(id);
    if (highFive && highFive.peerId === id) {
      if (highFive.burstEl) highFive.burstEl.remove();
      highFive = null;
    }
    updateOnline();
    requestDraw();
  }

  function updateOnline() {
    const now = Date.now();
    const list = [{ id: me.id, name: me.name, color: colorForUser(me.id) }];
    for (const p of peers.values()) {
      if (now - p.lastSeen < 12000) list.push({ id: p.id, name: p.name, color: p.color });
    }
    const html = list.slice(0, 8)
      .map((u) => `<span class="wb-avatar" style="background:${u.color}" title="${esc(u.name)}">${esc(initials(u.name))}</span>`)
      .join('');
    if (html !== onlineHtml) {
      onlineHtml = html;
      if (onlineEl) onlineEl.innerHTML = html;
    }
  }

  function snapshotSig(snap) {
    const objs = (snap.objects || []).map((o) => `${o.id}:${o.m || 0}`).sort().join(',');
    const tombList = (snap.tomb || []).map((t) => `${t[0]}:${t[1]}`).sort().join(',');
    return `${objs}|${tombList}`;
  }

  function seenSync(sig) {
    if (syncSeen.includes(sig)) return true;
    syncSeen.push(sig);
    if (syncSeen.length > 30) syncSeen.shift();
    return false;
  }

  function broadcastSync(to = '*') {
    if (!room) return;
    const snap = serialize();
    if (seenSync(snapshotSig(snap))) return;
    room.send('sync-state', { from: me.id, to, snap });
  }

  function askSync() {
    if (room && !destroyed) room.send('sync-ask', { from: me.id });
  }

  function scheduleSyncReply(toId) {
    if (syncReplyTimer) return;
    syncReplyTimer = setTimeout(() => {
      syncReplyTimer = null;
      if (destroyed || !room) return;
      room.send('sync-state', { from: me.id, to: toId, snap: serialize() });
    }, 80 + Math.floor(Math.random() * 240));
  }

  function handleSyncState(data) {
    if (!data || !data.snap || typeof data.snap !== 'object') return;
    if (data.to && data.to !== '*' && String(data.to) !== me.id) return;
    const snap = data.snap;
    const sig = snapshotSig({
      objects: Array.isArray(snap.objects) ? snap.objects : [],
      tomb: Array.isArray(snap.tomb) ? snap.tomb : [],
    });
    if (seenSync(sig)) return;
    const changed = mergeSnapshot(snap);
    if (changed && data.from !== me.id) {
      // Share the merged board so every open copy ends with the same content.
      setTimeout(() => broadcastSync('*'), 60 + Math.floor(Math.random() * 120));
    }
  }

  function handleLive(data) {
    if (!data || String(data.from) === me.id || !data.o || typeof data.o.id !== 'string') return;
    if (!OBJECT_TYPES.has(data.o.t)) return;
    const o = sanitizeObject(data.o, 0);
    if ((tomb.get(o.id) || 0) > 0) return;
    liveObjs.set(o.id, o);
    clearTimeout(liveTimers.get(o.id));
    liveTimers.set(o.id, setTimeout(() => {
      liveObjs.delete(o.id);
      liveTimers.delete(o.id);
      requestDraw();
    }, 3000));
    requestDraw();
  }

  function handleHello(from, data) {
    if (!from || from === me.id) return;
    const known = peers.has(from);
    const p = ensurePeer(from, data.name);
    p.lastSeen = Date.now();
    p.editingId = typeof data.edit === 'string' && data.edit ? data.edit : null;
    p.editingAt = Number(data.editAt) || 0;
    if (!known && !data.reply) sendHello(true);
    if (!known) updateOnline();
    if (p.editingId) checkEditingConflict(p);
    requestDraw();
  }

  function handleRoomEvent(name, data) {
    if (!data || typeof data !== 'object') return;
    const from = data.from ? String(data.from) : '';
    if (name === 'op') {
      if (from === me.id) return;
      applyRemoteOp(data.op);
    } else if (name === 'live') {
      handleLive(data);
    } else if (name === 'cursor') {
      if (!from || from === me.id) return;
      const p = ensurePeer(from, data.name);
      p.lastSeen = Date.now();
      if (data.edit !== undefined) {
        p.editingId = typeof data.edit === 'string' && data.edit ? data.edit : null;
        p.editingAt = Number(data.editAt) || 0;
        if (p.editingId) checkEditingConflict(p);
      }
      if (data.gone) {
        p.cursor = null;
        p.handUntil = 0;
        if (p.el) {
          p.el.remove();
          p.el = null;
          p.elHand = false;
        }
      } else {
        p.cursor = { x: Number(data.x) || 0, y: Number(data.y) || 0 };
        if (data.hand) p.handUntil = Date.now() + HAND_MS;
        else if (data.hand === false) p.handUntil = 0;
        const nowPerf = performance.now();
        if (!p.samples) p.samples = [];
        p.samples.push({ x: (p.cursor.x - cam.x) * cam.zoom, y: (p.cursor.y - cam.y) * cam.zoom, t: nowPerf });
        if (Date.now() >= (p.handUntil || 0) && shakeDetected(p.samples, nowPerf)) {
          p.samples.length = 0;
          p.handUntil = Date.now() + HAND_MS;
        }
        positionCursor(p);
        if (Date.now() < (p.handUntil || 0)) ensureHandLoop();
      }
    } else if (name === 'highfive') {
      if (!from || from === me.id) return;
      if (data.to && String(data.to) !== me.id) return;
      const p = ensurePeer(from, data.name);
      p.lastSeen = Date.now();
      const now = Date.now();
      if (highFive || now - (hfCooldown.get(p.id) || 0) < 2500) return;
      const wx = Number(data.x) || 0;
      const wy = Number(data.y) || 0;
      const px = (wx - cam.x) * cam.zoom;
      const py = (wy - cam.y) * cam.zoom;
      if (!p.cursor) p.cursor = { x: wx, y: wy };
      if (!selfPos.on) {
        selfPos.x = cam.x + (px - 26) / cam.zoom;
        selfPos.y = cam.y + (py + 14) / cam.zoom;
        selfPos.on = true;
      }
      hfCooldown.set(p.id, now);
      positionCursor(p);
      startHighFive(p, px, py, now);
      sendCursorNow(selfPos.x, selfPos.y);
      ensureHandLoop();
    } else if (name === 'editing') {
      if (!from || from === me.id) return;
      const p = ensurePeer(from, data.name);
      p.lastSeen = Date.now();
      p.editingId = typeof data.id === 'string' && data.id ? data.id : null;
      p.editingAt = Number(data.at) || 0;
      if (p.editingId) checkEditingConflict(p);
      requestDraw();
    } else if (name === 'hello') {
      handleHello(from, data);
    } else if (name === 'bye') {
      if (from && from !== me.id) removePeer(from);
    } else if (name === 'sync-ask') {
      if (from && from !== me.id) scheduleSyncReply(from);
    } else if (name === 'sync-state') {
      handleSyncState(data);
    } else if (name === 'title') {
      if (from !== me.id && typeof data.title === 'string') {
        title = cleanTitle(data.title);
        if (document.activeElement !== titleInput) titleInput.value = title;
      }
    }
  }

  function handleRoomStatus(status) {
    if (destroyed) return;
    if (status === 'online') {
      sendHello();
      setTimeout(() => {
        if (!destroyed) {
          askSync();
          ensureAssets();
        }
      }, 220);
    }
  }

  /* ---------------------------------------------------------- tools */

  function updateToolButtons() {
    toolsEl.querySelectorAll('[data-tool]').forEach((btn) => {
      const id = btn.dataset.tool;
      const on = id === 'shapes' ? SHAPE_KINDS.has(tool)
        : id === 'widgets' ? (tool === 'code' || !!(widgetMenuEl && !widgetMenuEl.hidden))
        : id === tool;
      btn.classList.toggle('is-active', on);
    });
  }

  function closeShapeMenu() {
    if (!shapeMenuEl || shapeMenuEl.hidden) return;
    shapeMenuEl.hidden = true;
    if (shapesBtn) shapesBtn.setAttribute('aria-expanded', 'false');
  }

  function closeWidgetMenu() {
    if (!widgetMenuEl || widgetMenuEl.hidden) return;
    widgetMenuEl.hidden = true;
    if (widgetsBtn) widgetsBtn.setAttribute('aria-expanded', 'false');
    updateToolButtons();
  }

  function openWidgetMenu() {
    if (!widgetMenuEl) return;
    closeShapeMenu();
    closeMenu();
    widgetMenuEl.hidden = false;
    if (widgetsBtn) widgetsBtn.setAttribute('aria-expanded', 'true');
    widgetMenuEl.querySelectorAll('[data-widget]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.widget === 'code' && tool === 'code');
    });
    updateToolButtons();
  }

  function toggleWidgetMenu() {
    if (!widgetMenuEl) return;
    if (widgetMenuEl.hidden) openWidgetMenu();
    else closeWidgetMenu();
  }

  function openShapeMenu() {
    if (!shapeMenuEl) return;
    closeWidgetMenu();
    shapeMenuEl.hidden = false;
    if (shapesBtn) shapesBtn.setAttribute('aria-expanded', 'true');
    const cur = SHAPE_KINDS.has(tool) ? tool : '';
    shapeMenuEl.querySelectorAll('[data-shape]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.shape === cur);
    });
  }

  function setTool(next) {
    canvas.style.cursor = '';
    if (next === 'widgets') return;
    if (next === 'image') {
      imgInput.click();
      return;
    }
    if (next === 'pdf') {
      openPdfModal();
      return;
    }
    if (next === 'shapes') {
      if (SHAPE_KINDS.has(tool)) {
        if (shapeMenuEl && shapeMenuEl.hidden) {
          openShapeMenu();
          return;
        }
        closeShapeMenu();
        tool = 'select';
        if (interaction && interaction.type !== 'pinch') cancelInteraction();
        updateToolButtons();
        updateProps();
        editor.dataset.tool = tool;
        return;
      }
      if (editing) closeEditor();
      tool = lastShape;
      if (interaction && interaction.type !== 'pinch') cancelInteraction();
      updateToolButtons();
      updateProps();
      editor.dataset.tool = tool;
      openShapeMenu();
      return;
    }
    if (!TOOL_IDS.has(next) && !SHAPE_KINDS.has(next)) return;
    if (editing) closeEditor();
    closeShapeMenu();
    closeWidgetMenu();
    if (SHAPE_KINDS.has(next)) lastShape = next;
    tool = next;
    if (tool !== 'eraser') eraserCursor = null;
    if (interaction && interaction.type !== 'pinch') cancelInteraction();
    updateToolButtons();
    updateProps();
    editor.dataset.tool = tool;
  }

  function currentTextTarget() {
    if (editing && editing.obj && editing.obj.t === 'text') return editing.obj;
    if (tool === 'select' && selectedIds.size === 1) {
      const o = objById(Array.from(selectedIds)[0]);
      if (o && o.t === 'text') return o;
    }
    return null;
  }

  function applyTextProps(o, patch, preSnap) {
    if (!o || o.t !== 'text') return;
    if (preSnap) remember(preSnap);
    if (patch.size != null) o.size = clamp(Number(patch.size) || 14, 8, 160);
    if (patch.font !== undefined) {
      const fam = cleanFontFamily(patch.font);
      if (fam) o.font = fam;
      else delete o.font;
    }
    if (editing && editing.obj === o) {
      editing.changed = true;
      if (editing.inputEl) {
        if (patch.size != null) editing.inputEl.style.fontSize = `${o.size}px`;
        if (patch.font !== undefined) editing.inputEl.style.fontFamily = textFontFamily(o.font);
        autoGrow(editing.inputEl);
      }
      if (editing.refreshHandles) editing.refreshHandles();
      afterEdit(o);
    } else {
      o.m = Date.now();
      setLocalObject(o);
      broadcastOp({ k: 'put', o });
      scheduleSave();
      requestDraw();
    }
  }

  function updateProps() {
    const isShape = SHAPE_KINDS.has(tool);
    const showColors = ['pen', 'highlighter', 'text', 'note'].includes(tool) || isShape;
    const showSizes = ['pen', 'highlighter', 'eraser'].includes(tool) || isShape;
    const editText = editing && editing.obj && editing.obj.t === 'text' ? editing.obj : null;
    const selObj = tool === 'select' && selectedIds.size === 1 ? objById(Array.from(selectedIds)[0]) : null;
    const textTarget = editText || (selObj && selObj.t === 'text' ? selObj : null);
    const stickerTarget = selObj && selObj.t === 'sticker' ? selObj : null;
    const showText = tool === 'text' || !!textTarget;
    if (!showColors && !showSizes && !showText && !stickerTarget) {
      propsEl.hidden = true;
      propsEl.innerHTML = '';
      return;
    }
    propsEl.hidden = false;
    let sizes = PEN_SIZES;
    if (tool === 'highlighter') sizes = HL_SIZES;
    else if (tool === 'eraser') sizes = ERASER_SIZES;
    else if (isShape) sizes = SHAPE_SIZES;
    const cols = tool === 'note' ? NOTE_COLORS : COLORS;
    const cur = tool === 'note' ? noteColor : color;
    let html = '';
    if (showColors) {
      html += `<div class="wb-swatches">${cols.map((c) => `<button type="button" class="wb-swatch${c === cur ? ' is-active' : ''}" data-color="${c}" style="background:${c}" title="${c}" aria-label="Colour ${c}"></button>`).join('')}</div>`;
    }
    if (showSizes) {
      html += `<div class="wb-sizes">${sizes.map((s, i) => {
        const dot = `<span class="wb-dot" style="width:${Math.min(16, 5 + i * 3.5)}px;height:${Math.min(16, 5 + i * 3.5)}px"></span>`;
        return `<button type="button" class="wb-size${i === sizeIdx ? ' is-active' : ''}" data-size="${i}" title="${s}px">${dot}</button>`;
      }).join('')}</div>`;
    }
    if (showText) {
      const sizeVal = Math.round(Number(textTarget ? textTarget.size : textSize) || 14);
      const fontVal = textTarget ? (textTarget.font || '') : textFont;
      const fontList = !fontVal || FONT_CHOICES.includes(fontVal) ? FONT_CHOICES : [fontVal, ...FONT_CHOICES];
      const fontOptions = `<option value=""${fontVal ? '' : ' selected'}>Default</option>${fontList.map((f) => `<option value="${esc(f)}" data-no-i18n${f === fontVal ? ' selected' : ''}>${esc(f)}</option>`).join('')}`;
      html += `<div class="wb-text-fields">
        <div class="wb-size-step" role="group" aria-label="Font size">
          <button type="button" class="wb-step" data-text-step="-1" aria-label="Decrease font size" title="Smaller">−</button>
          <input class="wb-input" type="number" data-text-size min="8" max="160" step="1" value="${sizeVal}" aria-label="Font size" title="Font size">
          <button type="button" class="wb-step" data-text-step="1" aria-label="Increase font size" title="Larger">+</button>
        </div>
        <select class="wb-input wb-font-select" data-text-font aria-label="Font family" title="Font">${fontOptions}</select>
      </div>`;
    }
    if (stickerTarget) {
      html += `<div class="wb-sticker-picks" role="group" aria-label="Sticker">${STICKERS.map((em) => `<button type="button" class="wb-sticker-pick${em === stickerTarget.emoji ? ' is-active' : ''}" data-sticker="${em}" title="Use this sticker" aria-label="Use this sticker">${em}</button>`).join('')}</div>`;
    }
    propsEl.innerHTML = html;
  }

  toolsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tool]');
    if (!btn) return;
    const id = btn.dataset.tool;
    if (id === 'widgets') {
      toggleWidgetMenu();
      return;
    }
    // Clicking the active tool again turns it off and returns to Select.
    if (id !== 'select' && id !== 'shapes' && id === tool) {
      setTool('select');
      return;
    }
    if (id === 'select' && tool === 'select') {
      closeMenu();
      closeShapeMenu();
      closeWidgetMenu();
      if (selectedIds.size) {
        selectedIds.clear();
        updateProps();
        requestDraw();
      }
      return;
    }
    setTool(id);
  });

  shapeMenuEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-shape]');
    if (!btn) return;
    const kind = btn.dataset.shape;
    if (!SHAPE_KINDS.has(kind)) return;
    setTool(tool === kind ? 'select' : kind);
  });

  widgetMenuEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-widget]');
    if (!btn) return;
    const id = btn.dataset.widget;
    closeWidgetMenu();
    if (id === 'code') setTool(tool === 'code' ? 'select' : 'code');
    else if (id === 'image') setTool('image');
    else if (id === 'pdf') setTool('pdf');
    else if (id === 'calendar' || id === 'sticker') insertWidget(id);
  });

  propsEl.addEventListener('click', (e) => {
    const stk = e.target.closest('[data-sticker]');
    if (stk) {
      const sel = tool === 'select' && selectedIds.size === 1 ? objById(Array.from(selectedIds)[0]) : null;
      if (sel && sel.t === 'sticker') {
        const pre = JSON.stringify(serialize());
        sel.emoji = STICKERS.includes(stk.dataset.sticker) ? stk.dataset.sticker : STICKERS[0];
        sel.m = Date.now();
        remember(pre);
        setLocalObject(sel);
        broadcastOp({ k: 'put', o: sel });
        scheduleSave();
        updateProps();
        requestDraw();
      }
      return;
    }
    const cb = e.target.closest('[data-color]');
    if (cb) {
      if (tool === 'note') noteColor = cb.dataset.color;
      else color = cb.dataset.color;
      updateProps();
      return;
    }
    const sb = e.target.closest('[data-size]');
    if (sb) {
      sizeIdx = Number(sb.dataset.size) || 0;
      updateProps();
      requestDraw();
      return;
    }
    const stepBtn = e.target.closest('[data-text-step]');
    if (stepBtn) {
      const dir = Number(stepBtn.dataset.textStep) || 0;
      const t = currentTextTarget();
      const curSize = t ? Number(t.size) || textSize : textSize;
      const next = clamp(Math.round(curSize) + dir, 8, 160);
      textSize = next;
      if (t) {
        const pre = editing && editing.obj === t ? null : JSON.stringify(serialize());
        applyTextProps(t, { size: next }, pre);
      }
      const sizeInput = propsEl.querySelector('[data-text-size]');
      if (sizeInput) sizeInput.value = String(next);
      requestDraw();
    }
  });

  let textFieldPre = null;
  propsEl.addEventListener('focusin', (e) => {
    if (e.target.closest('[data-text-size], [data-text-font]')) {
      const t = currentTextTarget();
      textFieldPre = t && !(editing && editing.obj === t) ? JSON.stringify(serialize()) : null;
    }
  });
  propsEl.addEventListener('input', (e) => {
    const fontEl = e.target.closest('[data-text-font]');
    if (fontEl) {
      if (fontEl.tagName === 'SELECT') return;
      textFont = cleanFontFamily(fontEl.value);
      if (editing && editing.obj && editing.obj.t === 'text') applyTextProps(editing.obj, { font: textFont }, null);
      return;
    }
    const sizeEl = e.target.closest('[data-text-size]');
    if (sizeEl) {
      const v = Number(sizeEl.value);
      if (Number.isFinite(v)) {
        textSize = clamp(Math.round(v), 8, 160);
        if (editing && editing.obj && editing.obj.t === 'text') applyTextProps(editing.obj, { size: textSize }, null);
      }
    }
  });
  propsEl.addEventListener('change', (e) => {
    const sizeEl = e.target.closest('[data-text-size]');
    if (sizeEl) {
      const v = clamp(Math.round(Number(sizeEl.value) || textSize), 8, 160);
      sizeEl.value = String(v);
      textSize = v;
      const t = currentTextTarget();
      if (t) applyTextProps(t, { size: v }, textFieldPre);
      textFieldPre = null;
      return;
    }
    const fontEl = e.target.closest('[data-text-font]');
    if (fontEl) {
      textFont = cleanFontFamily(fontEl.value);
      if (fontEl.tagName !== 'SELECT') fontEl.value = textFont;
      const t = currentTextTarget();
      if (t) applyTextProps(t, { font: textFont }, textFieldPre);
      textFieldPre = null;
    }
  });

  /* ---------------------------------------------------- pointer helpers */

  function localPos(e) {
    const r = canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  function pointerWorld(e) {
    const lp = localPos(e);
    return toWorld(lp.sx, lp.sy);
  }

  function cancelInteraction() {
    interaction = null;
    tempShape = null;
    editor.classList.remove('is-panning');
    requestDraw();
  }

  function throttlePut(o) {
    const now = performance.now();
    if (now - dragBroadcastAt < 60) return;
    dragBroadcastAt = now;
    broadcastOp({ k: 'put', o });
  }

  function pressureFor(e, fallback) {
    if (e.pointerType === 'pen' && e.pressure > 0 && e.pressure < 1) return e.pressure;
    return fallback;
  }

  /* ------------------------------------------------------ draw / erase */

  function startDraw(w, e) {
    const isHl = tool === 'highlighter';
    const obj = {
      id: uid('s'), t: 'stroke', tool: isHl ? 'highlighter' : 'pen', color,
      size: isHl ? HL_SIZES[sizeIdx] : PEN_SIZES[sizeIdx], pts: [], m: 0,
    };
    const p = pressureFor(e, 0.55);
    obj.pts.push([round2(w.x), round2(w.y), round2(p)]);
    interaction = { type: 'draw', obj, pointerId: e.pointerId, lastT: e.timeStamp, lastP: p, lastLive: 0 };
    requestDraw();
  }

  function appendDrawPoint(e) {
    const it = interaction;
    if (!it || it.type !== 'draw') return;
    const w = pointerWorld(e);
    const pts = it.obj.pts;
    const last = pts[pts.length - 1];
    const dx = w.x - last[0];
    const dy = w.y - last[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 0.7 / cam.zoom) return;
    const nx = w.x;
    const ny = w.y;
    const dt = Math.max(1, e.timeStamp - it.lastT);
    const speed = dist / dt;
    let p = e.pointerType === 'pen' && e.pressure > 0 && e.pressure < 1
      ? e.pressure
      : clamp(0.74 - speed * 0.22, 0.3, 0.85);
    p = it.lastP + (p - it.lastP) * 0.4;
    it.lastP = p;
    it.lastT = e.timeStamp;
    pts.push([round2(nx), round2(ny), round2(p)]);
    const now = performance.now();
    if (now - it.lastLive > 70 && room) {
      it.lastLive = now;
      room.send('live', { from: me.id, o: { ...it.obj, m: 0, pts: pts.slice() } });
    }
    requestDraw();
  }

  function finishDraw(it) {
    const o = it.obj;
    if (!o.pts.length) return;
    o.m = Date.now();
    pushHistory();
    setLocalObject(o);
    broadcastOp({ k: 'put', o });
    scheduleSave();
    requestDraw();
  }

  function startErase(w, e) {
    interaction = { type: 'erase', erased: [], preSnap: JSON.stringify(serialize()), pointerId: e.pointerId };
    eraseAt(w);
  }

  function eraseAt(w) {
    const it = interaction;
    if (!it || it.type !== 'erase') return;
    const radius = ERASER_SIZES[sizeIdx] / 2 + 2;
    const isPdfPage = (o) => o.t === 'img' && (o.chain || o.frame);
    for (let guard = 0; guard < 30; guard += 1) {
      const hit = hitTest(w.x, w.y, radius, isPdfPage);
      if (!hit) break;
      if (!it.erased.includes(hit.id)) it.erased.push(hit.id);
      removeIds([hit.id], Date.now(), true);
      scheduleSave();
    }
  }

  /* ----------------------------------------------------------- shapes */

  function startShape(w, e) {
    interaction = { type: 'shape', start: w, kind: tool, pointerId: e.pointerId };
    tempShape = { id: uid('sh'), t: tool, x: round2(w.x), y: round2(w.y), w: 0, h: 0, color, size: SHAPE_SIZES[sizeIdx], m: 0 };
    requestDraw();
  }

  function finishShape(it) {
    const s = tempShape;
    tempShape = null;
    if (!s) return;
    let dx = s.w;
    let dy = s.h;
    if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
      if (!CLOSED_SHAPES.has(s.t)) {
        requestDraw();
        return;
      }
      dx = 160;
      dy = 110;
    }
    const obj = { ...s, m: Date.now() };
    if (CLOSED_SHAPES.has(obj.t)) {
      obj.x = Math.round(Math.min(it.start.x, it.start.x + dx));
      obj.y = Math.round(Math.min(it.start.y, it.start.y + dy));
      obj.w = Math.round(Math.abs(dx));
      obj.h = Math.round(Math.abs(dy));
    } else {
      obj.x = round2(it.start.x);
      obj.y = round2(it.start.y);
      obj.w = round2(dx);
      obj.h = round2(dy);
    }
    pushHistory();
    setLocalObject(obj);
    broadcastOp({ k: 'put', o: obj });
    scheduleSave();
    selectOnly(obj.id);
    requestDraw();
  }

  /* ------------------------------------------------- select, drag, resize */

  function startSelect(w, e) {
    const sp = localPos(e);
    if (selectedIds.size === 1) {
      const sel = objById(Array.from(selectedIds)[0]);
      if (sel && nearResizeHandle(sel, sp.sx, sp.sy, 16)) {
        if (peerEditing(sel.id)) {
          toast(`${peerEditing(sel.id).name} is editing this.`, { type: 'info', duration: 2200 });
          return;
        }
        interaction = {
          type: 'resize', obj: sel, start: w, origW: sel.w, origH: objHeight(sel), origX: sel.x, origY: sel.y,
          origScale: Number(sel.sc) || 1, origSize: Number(sel.size) || 14,
          preSnap: JSON.stringify(serialize()), moved: false, pointerId: e.pointerId,
        };
        return;
      }
    }
    const side = sideHit(w);
    if (side) {
      const lock = peerEditing(side.obj.id);
      if (lock) {
        toast(`${lock.name} is editing this.`, { type: 'info', duration: 2200 });
        return;
      }
      selectedIds.clear();
      selectedIds.add(side.obj.id);
      interaction = {
        type: 'resize', obj: side.obj, start: w, origW: side.obj.w, origH: objHeight(side.obj), origX: side.obj.x, origY: side.obj.y,
        origScale: Number(side.obj.sc) || 1, origSize: Number(side.obj.size) || 14, codeSide: side.side,
        preSnap: JSON.stringify(serialize()), moved: false, pointerId: e.pointerId,
      };
      updateProps();
      requestDraw();
      return;
    }
    const hit = hitTest(w.x, w.y);
    if (hit) {
      const lock = peerEditing(hit.id);
      if (lock) {
        selectedIds.clear();
        selectedIds.add(hit.id);
        updateProps();
        requestDraw();
        toast(`${lock.name} is editing this.`, { type: 'info', duration: 2200 });
        return;
      }
    }
    if (!hit) {
      if (!e.shiftKey) selectedIds.clear();
      interaction = {
        type: 'marquee', start: w, cur: w, additive: !!e.shiftKey,
        pointerId: e.pointerId,
      };
      requestDraw();
      return;
    }
    if (e.shiftKey) {
      const group = chainMembers(hit);
      const drop = group.every((g) => selectedIds.has(g.id));
      for (const g of group) {
        if (drop) selectedIds.delete(g.id);
        else selectedIds.add(g.id);
      }
      requestDraw();
      return;
    }
    const group = chainMembers(hit);
    const wholeGroup = group.every((g) => selectedIds.has(g.id));
    if (!wholeGroup) {
      selectedIds.clear();
      for (const g of group) selectedIds.add(g.id);
    }
    const items = selectedObjects().map((o) => ({
      obj: o,
      orig: { x: o.x, y: o.y, pts: o.t === 'stroke' ? o.pts.map((p) => [p[0], p[1], p[2]]) : null },
    }));
    if (!items.length) return;
    interaction = {
      type: 'drag', items, start: w,
      preSnap: JSON.stringify(serialize()), moved: false, pointerId: e.pointerId,
    };
    requestDraw();
  }

  function moveDrag(w) {
    const it = interaction;
    const dx = w.x - it.start.x;
    const dy = w.y - it.start.y;
    if (!it.moved) {
      if (Math.hypot(dx * cam.zoom, dy * cam.zoom) < 2) return;
      it.moved = true;
    }
    const now = Date.now();
    for (const { obj: o, orig } of it.items) {
      o.m = now;
      if (o.t === 'stroke') {
        o.pts = orig.pts.map((p) => [round2(p[0] + dx), round2(p[1] + dy), p[2]]);
      } else {
        o.x = round2(orig.x + dx);
        o.y = round2(orig.y + dy);
      }
      throttlePut(o);
    }
    requestDraw();
  }

  function moveResize(w) {
    const it = interaction;
    const o = it.obj;
    const dx = w.x - it.start.x;
    const dy = w.y - it.start.y;
    if (!it.moved) {
      if (Math.hypot(dx * cam.zoom, dy * cam.zoom) < 2) return;
      it.moved = true;
    }
    o.m = Date.now();
    if (o.t === 'text') {
      if (it.codeSide === 'left') {
        const nw = clamp(Math.round(it.origW - dx), 90, 2400);
        o.w = nw;
        o.x = round2(it.origX + (it.origW - nw));
      } else if (it.codeSide === 'right') {
        o.w = clamp(Math.round(it.origW + dx), 90, 2400);
      } else {
        const rw = (it.origW + dx) / Math.max(1, it.origW);
        const rh = (it.origH + dy) / Math.max(1, it.origH);
        const os = Number(it.origSize) || 14;
        const minF = Math.max(8 / os, 90 / Math.max(1, it.origW));
        const maxF = Math.min(160 / os, 2400 / Math.max(1, it.origW));
        const factor = clamp((rw + rh) / 2, Math.min(minF, maxF), maxF);
        o.size = clamp(Math.round(os * factor * 10) / 10, 8, 160);
        o.w = clamp(Math.round(it.origW * factor), 90, 2400);
      }
    } else if (o.t === 'note') {
      o.w = clamp(Math.round(it.origW + dx), 130, 1400);
      o.h = clamp(Math.round(it.origH + dy), 100, 1400);
    } else if (o.t === 'calendar') {
      o.w = clamp(Math.round(it.origW + dx), 200, 1200);
      o.h = clamp(Math.round(it.origH + dy), 180, 1200);
    } else if (o.t === 'sticker') {
      o.w = clamp(Math.round(it.origW + dx), 40, 800);
      o.h = clamp(Math.max(40, Math.round(o.w * (it.origH / Math.max(1, it.origW)))), 40, 800);
    } else if (o.t === 'img') {
      o.w = clamp(Math.round(it.origW + dx), 60, 3200);
      o.h = Math.max(40, Math.round(o.w * (it.origH / it.origW)));
    } else if (o.t === 'code') {
      if (it.codeSide === 'left') {
        const nw = clamp(Math.round(it.origW - dx), CODE_MIN_W, 2400);
        o.w = nw;
        o.x = round2(it.origX + (it.origW - nw));
      } else if (it.codeSide === 'right') {
        o.w = clamp(Math.round(it.origW + dx), CODE_MIN_W, 2400);
      } else {
        const rw = (it.origW + dx) / Math.max(1, it.origW);
        const rh = (it.origH + dy) / Math.max(1, it.origH);
        const os = Number(it.origScale) || 1;
        const minF = Math.max(0.2 / os, CODE_MIN_W / Math.max(1, it.origW));
        const maxF = Math.min(6 / os, 2400 / Math.max(1, it.origW));
        const factor = clamp((rw + rh) / 2, Math.min(minF, maxF), maxF);
        o.sc = clamp(os * factor, 0.2, 6);
        o.w = clamp(Math.round(it.origW * factor), CODE_MIN_W, 2400);
      }
      o.fx = true;
      o.h = codeRequiredHeight(o);
    }
    requestDraw();
    throttlePut(o);
  }

  function finishMove(it) {
    if (!it.moved) return;
    const now = Date.now();
    const items = it.items || [{ obj: it.obj }];
    for (const { obj: o } of items) {
      o.m = now;
      setLocalObject(o);
      broadcastOp({ k: 'put', o });
    }
    remember(it.preSnap);
    scheduleSave();
  }

  function finishMarquee(it) {
    const x1 = Math.min(it.start.x, it.cur.x);
    const y1 = Math.min(it.start.y, it.cur.y);
    const x2 = Math.max(it.start.x, it.cur.x);
    const y2 = Math.max(it.start.y, it.cur.y);
    const big = (x2 - x1) * cam.zoom >= 3 || (y2 - y1) * cam.zoom >= 3;
    if (!it.additive) selectedIds.clear();
    if (big) {
      for (const o of objects) {
        const b = bboxOf(o);
        if (!b) continue;
        if (b.x + b.w >= x1 && b.x <= x2 && b.y + b.h >= y1 && b.y <= y2) {
          for (const g of chainMembers(o)) selectedIds.add(g.id);
        }
      }
    }
    requestDraw();
  }

  /* -------------------------------------------------- canvas pointer events */

  function startPinch() {
    const arr = Array.from(pointers.values());
    if (arr.length < 2) return;
    const a = arr[0];
    const b = arr[1];
    interaction = {
      type: 'pinch',
      dist: Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1,
      mx: (a.sx + b.sx) / 2,
      my: (a.sy + b.sy) / 2,
      camX: cam.x,
      camY: cam.y,
      zoom: cam.zoom,
    };
  }

  function movePinch() {
    const it = interaction;
    if (!it || it.type !== 'pinch') return;
    const arr = Array.from(pointers.values());
    if (arr.length < 2) return;
    const a = arr[0];
    const b = arr[1];
    const dist = Math.hypot(a.sx - b.sx, a.sy - b.sy) || 1;
    const mx = (a.sx + b.sx) / 2;
    const my = (a.sy + b.sy) / 2;
    const r = canvas.getBoundingClientRect();
    const startW = { x: it.camX + (it.mx - r.left) / it.zoom, y: it.camY + (it.my - r.top) / it.zoom };
    const z = clamp(it.zoom * (dist / it.dist), 0.1, 6);
    cam.zoom = z;
    cam.x = startW.x - (mx - r.left) / z;
    cam.y = startW.y - (my - r.top) / z;
    requestDraw();
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    let keepHandle = false;
    let keepSide = null;
    if (editing) {
      const lp = localPos(e);
      const edObj = editing.obj;
      let onHandle = false;
      if (edObj && tool === 'select' && selectedIds.size === 1) {
        const sel = objById(Array.from(selectedIds)[0]);
        if (sel && sel === edObj && canResize(sel)) onHandle = nearResizeHandle(sel, lp.sx, lp.sy, 16);
      }
      if (!onHandle && edObj && (edObj.t === 'code' || edObj.t === 'text') && tool === 'select') {
        const side = sideHit(pointerWorld(e));
        if (side && side.obj && side.obj.id === edObj.id) keepSide = side.side;
      }
      closeEditor();
      if (!onHandle && !keepSide) return;
      keepHandle = onHandle;
    }
    closeMenu();
    closeShapeMenu();
    closeWidgetMenu();
    pointers.set(e.pointerId, { sx: e.clientX, sy: e.clientY });
    if (e.pointerType === 'touch' && pointers.size === 2) {
      cancelInteraction();
      startPinch();
      return;
    }
    if (pointers.size > 1) return;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture is optional */
    }
    const w = pointerWorld(e);
    if (e.button === 1 || spaceHeld || tool === 'hand') {
      interaction = { type: 'pan', sx: e.clientX, sy: e.clientY, camX: cam.x, camY: cam.y, pointerId: e.pointerId };
      editor.classList.add('is-panning');
      e.preventDefault();
      return;
    }
    if (e.button !== 0 && e.pointerType !== 'pen') return;
    e.preventDefault();
    editor.focus({ preventScroll: true });
    if (keepHandle || keepSide) {
      const sel = selectedObjects()[0];
      if (sel && canResize(sel)) {
        interaction = {
          type: 'resize', obj: sel, start: w, origW: sel.w, origH: objHeight(sel), origX: sel.x, origY: sel.y,
          origScale: Number(sel.sc) || 1, origSize: Number(sel.size) || 14,
          preSnap: JSON.stringify(serialize()), moved: false, pointerId: e.pointerId,
        };
        if (keepSide) interaction.codeSide = keepSide;
        requestDraw();
        return;
      }
    }
    if (tool === 'select') startSelect(w, e);
    else if (tool === 'pen' || tool === 'highlighter') startDraw(w, e);
    else if (tool === 'eraser') startErase(w, e);
    else if (tool === 'text') createTextAt(w);
    else if (tool === 'note') createNoteAt(w);
    else if (tool === 'code') createCodeAt(w);
    else if (SHAPE_KINDS.has(tool)) startShape(w, e);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { sx: e.clientX, sy: e.clientY });
    const lp = localPos(e);
    if (tool === 'eraser' && e.pointerType !== 'touch') {
      eraserCursor = { sx: lp.sx, sy: lp.sy };
      requestDraw();
    }
    const w = toWorld(lp.sx, lp.sy);
    if (!interaction && tool === 'select' && e.pointerType !== 'touch') {
      let want = '';
      if (selectedIds.size === 1) {
        const sel = objById(Array.from(selectedIds)[0]);
        if (sel && nearResizeHandle(sel, lp.sx, lp.sy, 16)) want = 'nwse-resize';
      }
      if (want !== 'nwse-resize') {
        if (sideHit(w)) want = 'ew-resize';
        else {
          const hover = hitTest(w.x, w.y);
          if (hover && hover.t === 'code') want = 'text';
        }
      }
      if (canvas.style.cursor !== want) canvas.style.cursor = want;
    }
    if (e.pointerType !== 'touch' || interaction) sendCursor(w.x, w.y);
    if (interaction && interaction.type === 'pinch') {
      movePinch();
      return;
    }
    if (!interaction || interaction.pointerId !== e.pointerId) return;
    if (interaction.type === 'pan') {
      const dx = e.clientX - interaction.sx;
      const dy = e.clientY - interaction.sy;
      cam.x = interaction.camX - dx / cam.zoom;
      cam.y = interaction.camY - dy / cam.zoom;
      requestDraw();
    } else if (interaction.type === 'draw') {
      const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
      if (evs && evs.length) {
        for (const ce of evs) appendDrawPoint(ce);
      } else {
        appendDrawPoint(e);
      }
    } else if (interaction.type === 'erase') {
      eraseAt(w);
    } else if (interaction.type === 'shape') {
      tempShape.w = round2(w.x - interaction.start.x);
      tempShape.h = round2(w.y - interaction.start.y);
      requestDraw();
    } else if (interaction.type === 'drag') {
      moveDrag(w);
    } else if (interaction.type === 'resize') {
      moveResize(w);
    } else if (interaction.type === 'marquee') {
      interaction.cur = w;
      requestDraw();
    }
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (!interaction) return;
    if (interaction.type === 'pinch') {
      if (pointers.size < 2) interaction = null;
      return;
    }
    if (interaction.pointerId !== e.pointerId) return;
    const it = interaction;
    if (it.type === 'draw' && e.type === 'pointerup') appendDrawPoint(e);
    interaction = null;
    editor.classList.remove('is-panning');
    if (it.type === 'draw') finishDraw(it);
    else if (it.type === 'shape') finishShape(it);
    else if (it.type === 'erase') {
      if (it.erased.length) {
        remember(it.preSnap);
        scheduleSave();
      }
    } else if (it.type === 'marquee') finishMarquee(it);
    else if (it.type === 'drag' || it.type === 'resize') finishMove(it);
    if (it.type === 'drag' && !it.moved && e.type === 'pointerup' && tool === 'select' && it.items && it.items.length === 1) {
      const target = it.items[0].obj;
      if (target && target.t === 'code' && objById(target.id)) {
        selectedIds.clear();
        selectedIds.add(target.id);
        requestDraw();
        openEditor(target, {});
      }
    }
    updateProps();
    requestDraw();
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', (e) => {
    canvas.style.cursor = '';
    if (!interaction && (!e.relatedTarget || !editor.contains(e.relatedTarget))) sendCursorLeave();
    if (eraserCursor) {
      eraserCursor = null;
      requestDraw();
    }
  });
  editor.addEventListener('pointermove', (e) => {
    if (destroyed || e.target === canvas) return;
    if (e.pointerType === 'touch' && !interaction) return;
    const lp = localPos(e);
    const w = toWorld(lp.sx, lp.sy);
    sendCursor(w.x, w.y);
  });
  editor.addEventListener('pointerleave', () => {
    if (!interaction) sendCursorLeave();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (editing) closeEditor();
    const lp = localPos(e);
    if (e.ctrlKey || e.metaKey) {
      zoomAt(lp.sx, lp.sy, Math.exp(-e.deltaY * WHEEL_ZOOM));
    } else {
      const k = (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1) * 1.4;
      cam.x += (e.deltaX * k) / cam.zoom;
      cam.y += (e.deltaY * k) / cam.zoom;
      requestDraw();
    }
  }, { passive: false });

  // Safari trackpad pinch: zoom the board only while the pointer is over the canvas.
  let gestureBase = 0;
  canvas.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    gestureBase = cam.zoom;
  });
  canvas.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    if (!gestureBase || !e.scale) return;
    const lp = localPos(e);
    zoomAt(lp.sx, lp.sy, clamp(gestureBase * e.scale, 0.1, 6) / cam.zoom);
  });

  canvas.addEventListener('dblclick', (e) => {
    if (editing || tool !== 'select') return;
    const w = pointerWorld(e);
    const hit = hitTest(w.x, w.y);
    if (hit && (hit.t === 'text' || hit.t === 'note' || hit.t === 'code')) {
      selectOnly(hit.id);
      openEditor(hit, {});
    } else if (!hit) {
      createTextAt(w);
    }
  });

  /* -------------------------------------------------- text / note / code */

  function afterEdit(obj) {
    obj.m = Date.now();
    const now = performance.now();
    if (now - editBroadcastAt > 110) {
      editBroadcastAt = now;
      broadcastOp({ k: 'put', o: obj });
    }
    scheduleSave();
    requestDraw();
  }

  function autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(30, ta.scrollHeight)}px`;
  }

  function createTextAt(w) {
    const preSnap = JSON.stringify(serialize());
    const obj = {
      id: uid('tx'), t: 'text', x: round2(w.x), y: round2(w.y), w: 340,
      text: '', color, size: clamp(Number(textSize) || 14, 8, 160), m: Date.now(),
    };
    if (textFont) obj.font = textFont;
    setLocalObject(obj);
    selectOnly(obj.id);
    setTool('select');
    requestDraw();
    openEditor(obj, { isNew: true, preSnap });
  }

  function createNoteAt(w) {
    const preSnap = JSON.stringify(serialize());
    const obj = {
      id: uid('nt'), t: 'note', x: round2(w.x - 110), y: round2(w.y - 90), w: 220, h: 180,
      text: '', color: noteColor, m: Date.now(),
    };
    setLocalObject(obj);
    selectOnly(obj.id);
    requestDraw();
    setTool('select');
    openEditor(obj, { isNew: true, preSnap });
  }

  function createCodeAt(w) {
    const preSnap = JSON.stringify(serialize());
    const lang = lastLang;
    const size = measureCode('', lang);
    const obj = {
      id: uid('cd'), t: 'code', x: round2(w.x), y: round2(w.y), w: size.width, h: size.height,
      lang, sc: 1, code: '', m: Date.now(),
    };
    setLocalObject(obj);
    selectOnly(obj.id);
    requestDraw();
    setTool('select');
    openEditor(obj, { isNew: true, preSnap });
  }

  function insertWidget(kind) {
    const vp = viewportCenterWorld();
    const jitter = (objects.length % 5) * 22;
    let obj = null;
    if (kind === 'sticker') {
      obj = {
        id: uid('st'), t: 'sticker', x: Math.round(vp.x - 60 + jitter), y: Math.round(vp.y - 60 + jitter),
        w: 120, h: 120, emoji: STICKERS[0], m: Date.now(),
      };
    } else if (kind === 'calendar') {
      obj = {
        id: uid('ca'), t: 'calendar', x: Math.round(vp.x - 150 + jitter), y: Math.round(vp.y - 150 + jitter),
        w: 300, h: 300, m: Date.now(),
      };
    }
    if (!obj) return;
    commitNewObjects([obj]);
    selectOnly(obj.id);
    setTool('select');
    updateProps();
    requestDraw();
    toast(kind === 'sticker' ? 'Sticker added' : 'Calendar added', { type: 'success', duration: 1500 });
  }

  function openEditor(obj, opts = {}) {
    if (obj && obj.id) {
      const lock = peerEditing(obj.id);
      if (lock) {
        toast(`${lock.name} is editing this.`, { type: 'info', duration: 2200 });
        return;
      }
    }
    if (editing) closeEditor();
    const wrap = document.createElement('div');
    wrap.className = 'wb-edit';
    const isNew = !!opts.isNew;
    const preSnap = opts.preSnap || (isNew ? '' : JSON.stringify(serialize()));
    wrap.style.transform = `scale(${cam.zoom})`;
    wrap.style.transformOrigin = '0 0';
    let inputEl = null;
    let codeRender = null;
    let codeGrow = null;
    let codeHandleEl = null;
    let codeLeftEl = null;
    let codeRightEl = null;
    if (obj.t === 'text') {
      const size = clamp(Number(obj.size) || 14, 8, 160);
      wrap.style.left = `${(obj.x - cam.x) * cam.zoom}px`;
      wrap.style.top = `${(obj.y - cam.y) * cam.zoom}px`;
      wrap.innerHTML = `<textarea class="wb-edit-text" spellcheck="false" aria-label="Edit text"></textarea>`;
      inputEl = wrap.querySelector('textarea');
      inputEl.style.width = `${Math.max(80, obj.w)}px`;
      inputEl.style.fontSize = `${size}px`;
      inputEl.style.lineHeight = '1.35';
      inputEl.style.color = obj.color;
      inputEl.style.fontFamily = textFontFamily(obj.font);
      inputEl.value = obj.text || '';
      autoGrow(inputEl);
    } else if (obj.t === 'note') {
      wrap.style.left = `${(obj.x + 14 - cam.x) * cam.zoom}px`;
      wrap.style.top = `${(obj.y + 14 - cam.y) * cam.zoom}px`;
      wrap.innerHTML = `<textarea class="wb-edit-note" spellcheck="false" style="width:${Math.max(40, obj.w - 28)}px;height:${Math.max(30, obj.h - 24)}px" aria-label="Edit sticky note"></textarea>`;
      inputEl = wrap.querySelector('textarea');
      inputEl.value = obj.text || '';
    } else if (obj.t === 'code') {
      const pal = paletteOf(obj.lang);
      obj.h = Math.max(Number(obj.h) || 120, codeRequiredHeight(obj));
      wrap.style.left = `${(obj.x - cam.x) * cam.zoom}px`;
      wrap.style.top = `${(obj.y - cam.y) * cam.zoom}px`;
      wrap.innerHTML = `<div class="wb-edit-code" style="width:${obj.w}px;height:${obj.h}px">
        <div class="wb-edit-code-head"><select data-code-lang data-no-i18n aria-label="Code language">${LANG_LIST.map((l) => `<option value="${l.id}"${l.id === obj.lang ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}</select><span>Esc or click outside to finish</span></div>
        <div class="wb-edit-code-body" data-code-body style="background:${pal.bg}">
          <div class="wb-edit-code-gutter" aria-hidden="true"><pre class="wb-edit-code-lines" data-code-lines style="color:${pal.com}"></pre></div>
          <pre class="wb-edit-code-hl" data-code-hl aria-hidden="true" style="color:${pal.fg}"></pre>
          <textarea class="wb-edit-code-text" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Code" style="caret-color:${pal.fg}"></textarea>
        </div>
      </div>`;
      inputEl = wrap.querySelector('textarea');
      inputEl.value = obj.code || '';
      const langSel = wrap.querySelector('[data-code-lang]');
      const hlEl = wrap.querySelector('[data-code-hl]');
      const bodyEl = wrap.querySelector('[data-code-body]');
      const linesEl = wrap.querySelector('[data-code-lines]');
      const boxEl = wrap.querySelector('.wb-edit-code');
      const headEl = wrap.querySelector('.wb-edit-code-head');
      const sc = clamp(Number(obj.sc) || 1, 0.2, 6);
      if (headEl) {
        headEl.style.flexBasis = `${CODE_HEAD * sc}px`;
        headEl.style.height = `${CODE_HEAD * sc}px`;
        headEl.style.fontSize = `${10 * sc}px`;
      }
      const syncScroll = () => {
        hlEl.style.transform = `translate(${-inputEl.scrollLeft}px, ${-inputEl.scrollTop}px)`;
        linesEl.style.transform = `translateY(${-inputEl.scrollTop}px)`;
      };
      const updateGutter = () => {
        const logical = highlightLines(inputEl.value, obj.lang);
        const count = Math.max(1, logical.length);
        const gw = (String(count).length * 8 + 14) * sc;
        boxEl.style.setProperty('--code-gutter', `${gw}px`);
        const padTop = (CODE_PAD - 3) * sc;
        const pad = `${padTop}px ${14 * sc}px ${padTop}px ${gw + CODE_PAD * sc}px`;
        linesEl.style.fontSize = `${CODE_SIZE * sc}px`;
        linesEl.style.lineHeight = `${CODE_LINE * sc}px`;
        linesEl.style.padding = `${padTop}px ${6 * sc}px ${padTop}px 0`;
        hlEl.style.fontSize = `${CODE_SIZE * sc}px`;
        hlEl.style.lineHeight = `${CODE_LINE * sc}px`;
        hlEl.style.padding = pad;
        inputEl.style.fontSize = `${CODE_SIZE * sc}px`;
        inputEl.style.lineHeight = `${CODE_LINE * sc}px`;
        inputEl.style.padding = pad;
        const avail = Math.max(0, (Number(obj.w) || 240) - 2 * CODE_PAD * sc - gw);
        mctx.font = `${CODE_SIZE * sc}px ${CODE_FONT}`;
        const cw = Math.max(1, mctx.measureText('0').width);
        const cols = Math.max(8, Math.floor(avail / cw));
        const visual = wrapCodeLines(logical, cols);
        linesEl.textContent = visual.map((line) => (line.num ? String(line.num) : '')).join('\n');
      };
      const renderHl = () => {
        const lines = highlightLines(inputEl.value, obj.lang);
        hlEl.innerHTML = `${lines.map((line) => line.map((tok) => `<span style="color:${tok.c}">${esc(tok.t)}</span>`).join('')).join('\n')}\n`;
        updateGutter();
        syncScroll();
      };
      const growCode = () => {
        const cs = clamp(Number(obj.sc) || 1, 0.2, 6);
        if (!obj.fx) {
          const m = measureCode(obj.code || '', obj.lang);
          obj.w = Math.max(Number(obj.w) || 240, Math.min(2400, Math.round(m.width * cs)));
        }
        obj.h = Math.max(Number(obj.h) || 120, codeRequiredHeight(obj));
        const box = wrap.querySelector('.wb-edit-code');
        if (box) {
          box.style.width = `${obj.w}px`;
          box.style.height = `${obj.h}px`;
        }
        placeEditHandle(codeHandleEl, obj);
        placeEditSideHandles(codeLeftEl, codeRightEl, obj);
      };
      codeRender = renderHl;
      codeGrow = growCode;
      inputEl.addEventListener('scroll', syncScroll);
      renderHl();
      langSel.addEventListener('change', () => {
        obj.lang = langSel.value;
        lastLang = obj.lang;
        try {
          localStorage.setItem('tempo.wb.lang', lastLang);
        } catch {
          /* ignore */
        }
        const np = paletteOf(obj.lang);
        bodyEl.style.background = np.bg;
        hlEl.style.color = np.fg;
        linesEl.style.color = np.com;
        inputEl.style.caretColor = np.fg;
        growCode();
        renderHl();
        afterEdit(obj);
        inputEl.focus();
      });
    }
    if (!inputEl) return;
    overlayEl.appendChild(wrap);
    editing = {
      obj, inputEl, wrap, isNew, preSnap, changed: false,
      startedAt: Date.now(), orig: isNew ? null : JSON.parse(JSON.stringify(obj)),
    };
    sendEditing(obj.id);
    updateProps();
    if (obj.t === 'code' || obj.t === 'text') {
      const startEditResize = (e, side) => {
        if (e.button !== 0 && e.pointerType !== 'pen') return;
        e.preventDefault();
        e.stopPropagation();
        closeEditor();
        const sel = objById(obj.id);
        if (!sel || !canResize(sel)) return;
        selectedIds.clear();
        selectedIds.add(sel.id);
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* pointer capture is optional */
        }
        const w = pointerWorld(e);
        interaction = {
          type: 'resize', obj: sel, start: w, origW: sel.w, origH: objHeight(sel), origX: sel.x, origY: sel.y,
          origScale: Number(sel.sc) || 1, origSize: Number(sel.size) || 14,
          preSnap: JSON.stringify(serialize()), moved: false, pointerId: e.pointerId,
        };
        if (side) interaction.codeSide = side;
        requestDraw();
      };
      const makeHandle = (cls, side) => {
        const el = document.createElement('div');
        el.className = cls;
        el.setAttribute('aria-hidden', 'true');
        wrap.appendChild(el);
        el.addEventListener('pointerdown', (e) => startEditResize(e, side));
        return el;
      };
      codeHandleEl = makeHandle('wb-edit-resize', null);
      codeLeftEl = makeHandle('wb-edit-resize-side', 'left');
      codeRightEl = makeHandle('wb-edit-resize-side', 'right');
      editing.refreshHandles = () => {
        placeEditHandle(codeHandleEl, obj);
        placeEditSideHandles(codeLeftEl, codeRightEl, obj);
      };
      editing.refreshHandles();
    }

    inputEl.addEventListener('input', () => {
      if (!editing || editing.obj !== obj) return;
      editing.changed = true;
      if (obj.t === 'code') {
        obj.code = inputEl.value;
        if (codeGrow) codeGrow();
        if (codeRender) codeRender();
      } else {
        obj.text = inputEl.value;
        if (obj.t === 'text') {
          autoGrow(inputEl);
          if (editing.refreshHandles) editing.refreshHandles();
        }
      }
      afterEdit(obj);
    });
    inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (obj.t === 'code' && e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const start = inputEl.selectionStart;
        const end = inputEl.selectionEnd;
        const val = inputEl.value;
        const insert = '  ';
        inputEl.value = val.slice(0, start) + insert + val.slice(end);
        const pos = start + insert.length;
        inputEl.setSelectionRange(pos, pos);
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        inputEl.blur();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        inputEl.blur();
      }
    });
    inputEl.addEventListener('blur', () => {
      setTimeout(() => {
        if (!editing || editing.obj !== obj) return;
        if (!wrap.contains(document.activeElement) && !propsEl.contains(document.activeElement)) closeEditor();
      }, 130);
    });
    wrap.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      if (e.target === wrap) e.preventDefault();
    });
    wrap.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    if (obj.t === 'text') {
      try {
        inputEl.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
    requestAnimationFrame(() => {
      if (!editing || editing.obj !== obj) return;
      inputEl.focus({ preventScroll: true });
      const end = inputEl.value.length;
      try {
        inputEl.setSelectionRange(end, end);
      } catch {
        /* ignore */
      }
    });
    requestDraw();
  }

  function closeEditor() {
    if (!editing) return;
    const cur = editing;
    editing = null;
    const o = cur.obj;
    try {
      cur.wrap.remove();
    } catch {
      /* ignore */
    }
    sendEditing(null);
    if (o.t === 'code') o.h = codeRequiredHeight(o);
    const emptyText = o.t === 'text' && !String(o.text || '').trim();
    if (emptyText) {
      removeIds([o.id], Date.now(), true);
      scheduleSave();
    } else {
      if (cur.isNew || cur.changed) remember(cur.preSnap);
      o.m = Date.now();
      setLocalObject(o);
      broadcastOp({ k: 'put', o });
      scheduleSave();
    }
    if (objById(o.id)) selectedIds.add(o.id);
    else selectedIds.delete(o.id);
    updateProps();
    requestDraw();
  }

  function yieldEditor(peer) {
    if (!editing) return;
    const cur = editing;
    editing = null;
    try {
      cur.wrap.remove();
    } catch {
      /* ignore */
    }
    const idx = objects.findIndex((o) => o.id === cur.obj.id);
    if (cur.isNew) {
      if (idx >= 0) objects.splice(idx, 1);
      selectedIds.delete(cur.obj.id);
    } else if (cur.orig && idx >= 0) {
      objects[idx] = cur.orig;
    }
    if (!objById(cur.obj.id)) selectedIds.delete(cur.obj.id);
    sendEditing(null);
    updateProps();
    toast(`${peer && peer.name ? peer.name : 'Another user'} is editing this.`, { type: 'info', duration: 2200 });
    requestDraw();
  }

  function discardEditor() {
    if (!editing) return;
    const cur = editing;
    editing = null;
    try {
      cur.wrap.remove();
    } catch {
      /* ignore */
    }
    selectedIds.delete(cur.obj.id);
    sendEditing(null);
    updateProps();
    requestDraw();
  }

  function deleteSelected() {
    if (!selectedIds.size) return;
    const ids = Array.from(selectedIds);
    pushHistory();
    removeIds(ids, Date.now(), true);
    scheduleSave();
    updateProps();
  }

  function duplicateSelected() {
    const list = selectedObjects();
    if (!list.length) return;
    pushHistory();
    const chainMap = new Map();
    const fresh = [];
    for (const sel of list) {
      const copy = JSON.parse(JSON.stringify(sel));
      copy.id = uid('cp');
      copy.m = Date.now();
      if (copy.chain) {
        if (!chainMap.has(sel.chain)) chainMap.set(sel.chain, uid('ch'));
        copy.chain = chainMap.get(sel.chain);
      }
      if (copy.t === 'stroke') {
        copy.pts = copy.pts.map((p) => [round2(p[0] + 24), round2(p[1] + 24), p[2]]);
      } else {
        copy.x = round2(copy.x + 24);
        copy.y = round2(copy.y + 24);
      }
      fresh.push(copy);
    }
    selectedIds.clear();
    for (const copy of fresh) {
      setLocalObject(copy);
      broadcastOp({ k: 'put', o: copy });
      selectedIds.add(copy.id);
    }
    scheduleSave();
    updateProps();
    requestDraw();
  }

  /* ------------------------------------------------------------ images */

  function imageMime(file) {
    if (file && /^image\//i.test(file.type || '')) return file.type.toLowerCase();
    const m = /\.([a-z0-9]+)$/i.exec((file && file.name) || '');
    const ext = m ? m[1].toLowerCase() : '';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'png' || ext === 'gif' || ext === 'webp' || ext === 'bmp' || ext === 'avif') return `image/${ext}`;
    return '';
  }

  async function imageToJpeg(file) {
    const mime = imageMime(file);
    if (!file || !mime) throw new Error('Choose an image file (PNG, JPG, GIF or WebP).');
    if (file.size > 20 * 1024 * 1024) throw new Error('That image is too large. Use an image under 20 MB.');
    const rawUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('Could not read the image.'));
      fr.readAsDataURL(file);
    });
    const url = rawUrl.replace(/^data:[^;,]*/, `data:${mime}`);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('Could not read the image.'));
      im.src = url;
    });
    const maxDim = 1800;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, w, h);
    c.drawImage(img, 0, 0, w, h);
    let q = 0.85;
    let dataUrl = cv.toDataURL('image/jpeg', q);
    while (dataUrl.length > 2200000 && q > 0.45) {
      q -= 0.12;
      dataUrl = cv.toDataURL('image/jpeg', q);
    }
    if (dataUrl.length > 3200000) throw new Error('That image is too large after resizing. Try a smaller image.');
    return { dataUrl, w, h };
  }

  async function importImageFile(file, dropAt = null) {
    toast('Adding image…', { type: 'info', duration: 1400 });
    try {
      const { dataUrl, w, h } = await imageToJpeg(file);
      const assetId = await api.uploadAsset(pageId, 'image/jpeg', dataUrl);
      const vp = viewportCenterWorld();
      const jitter = (objects.length % 5) * 22;
      const obj = makeImgObject(assetId, dataUrl, w, h, '', vp.x - 240 + jitter, vp.y - 160 + jitter);
      if (dropAt) {
        obj.x = Math.round(dropAt.x - obj.w / 2);
        obj.y = Math.round(dropAt.y - obj.h / 2);
      }
      commitNewObjects([obj]);
      selectOnly(obj.id);
      setTool('select');
      toast('Image added', { type: 'success' });
    } catch (err) {
      toast(err && err.message ? err.message : 'Could not add the image.', { type: 'error', duration: 5000 });
    }
  }

  imgInput.addEventListener('change', () => {
    const file = imgInput.files && imgInput.files[0];
    imgInput.value = '';
    if (file) importImageFile(file);
  });

  /* --------------------------------------------------------- PDF import */

  function openPdfModal(file = null) {
    let doc = null;
    let fileName = '';
    let busy = false;
    const modal = openModal({
      title: 'Import PDF',
      subtitle: 'Add PDF pages to this board as images.',
      size: 'sm',
      body: `<div class="wb-pdf-form">
        <div class="field"><span class="field-label">PDF file</span>
          <label class="wb-pdf-pick" data-pdf-pick>
            <input type="file" accept="application/pdf,.pdf" data-pdf-file hidden>
            <span class="wb-pdf-pick-btn">${icon('upload')} Choose PDF file</span>
            <span class="wb-pdf-pick-name" data-pdf-name>or drop a PDF here</span>
          </label>
        </div>
        <div class="wb-pdf-info" data-pdf-info>Choose a PDF file to see how many pages it has.</div>
        <label class="field" data-pdf-range hidden><span class="field-label">Pages</span>
          <input class="input" type="text" data-pdf-pages placeholder="All pages (or type 1-3, 5)" autocomplete="off"></label>
        <p class="form-error" data-pdf-error hidden></p>
      </div>`,
      footer: `<button type="button" class="btn" data-cancel>Cancel</button>
        <button type="button" class="btn btn-primary" data-pdf-go disabled>Import</button>`,
      onClose: () => {
        try {
          if (doc) doc.destroy();
        } catch {
          /* ignore */
        }
      },
    });
    const fileEl = modal.el.querySelector('[data-pdf-file]');
    const pickEl = modal.el.querySelector('[data-pdf-pick]');
    const nameEl = modal.el.querySelector('[data-pdf-name]');
    const infoEl = modal.el.querySelector('[data-pdf-info]');
    const rangeEl = modal.el.querySelector('[data-pdf-range]');
    const pagesEl = modal.el.querySelector('[data-pdf-pages]');
    const errEl = modal.el.querySelector('[data-pdf-error]');
    const goBtn = modal.el.querySelector('[data-pdf-go]');
    const cancelBtn = modal.el.querySelector('[data-cancel]');
    const showError = (msg) => {
      errEl.hidden = !msg;
      errEl.textContent = msg || '';
    };
    cancelBtn.addEventListener('click', () => modal.close());

    async function pick(f) {
      if (!f || busy) return;
      fileName = f.name || 'document.pdf';
      if (nameEl) {
        nameEl.textContent = f.name || 'PDF file';
        nameEl.classList.add('has-file');
      }
      showError('');
      rangeEl.hidden = true;
      goBtn.disabled = true;
      infoEl.textContent = 'Reading PDF…';
      try {
        if (doc) {
          try {
            doc.destroy();
          } catch {
            /* ignore */
          }
        }
        doc = await openPdfDocument(f);
        infoEl.textContent = `${doc.numPages} ${doc.numPages === 1 ? 'page' : 'pages'}. Leave pages empty for all pages, or type pages like 1-3, 5.`;
        rangeEl.hidden = false;
        goBtn.disabled = false;
        pagesEl.focus();
      } catch (err) {
        doc = null;
        infoEl.textContent = '';
        showError(err && err.message ? err.message : 'Could not read this PDF.');
      }
    }

    fileEl.addEventListener('change', () => pick(fileEl.files && fileEl.files[0]));
    pickEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      pickEl.classList.add('is-over');
    });
    pickEl.addEventListener('dragleave', () => pickEl.classList.remove('is-over'));
    pickEl.addEventListener('drop', (e) => {
      e.preventDefault();
      pickEl.classList.remove('is-over');
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) pick(f);
    });
    goBtn.addEventListener('click', async () => {
      if (!doc || busy) return;
      let pages;
      try {
        pages = parsePageRange(pagesEl.value, doc.numPages);
      } catch (err) {
        showError(err.message);
        return;
      }
      busy = true;
      goBtn.disabled = true;
      cancelBtn.disabled = true;
      fileEl.disabled = true;
      pagesEl.disabled = true;
      showError('');
      infoEl.textContent = 'Rendering…';
      const startX = cam.x + 110;
      let y = cam.y + 90;
      const created = [];
      const chainId = uid('ch');
      try {
        for (let i = 0; i < pages.length; i += 1) {
          infoEl.textContent = `Rendering page ${i + 1} of ${pages.length}…`;
          const p = await renderPdfPage(doc, pages[i]);
          const assetId = await api.uploadAsset(pageId, 'image/jpeg', p.dataUrl);
          const obj = makeImgObject(assetId, p.dataUrl, p.pixelWidth, p.pixelHeight, '', startX, y);
          obj.chain = chainId;
          obj.ci = i;
          obj.cn = pages.length;
          obj.frame = true;
          obj.pdfName = fileName || 'document.pdf';
          obj.importer = me.name;
          created.push(obj);
          y += obj.h;
        }
        layoutChain(created);
        commitNewObjects(created);
        selectedIds.clear();
        toast(`Imported ${created.length} ${created.length === 1 ? 'page' : 'pages'}`, { type: 'success' });
        modal.close();
        fitBounds(created);
        setTool('select');
      } catch (err) {
        if (created.length) commitNewObjects(created);
        busy = false;
        goBtn.disabled = false;
        cancelBtn.disabled = false;
        fileEl.disabled = false;
        pagesEl.disabled = false;
        infoEl.textContent = '';
        showError(err && err.message ? err.message : 'Could not import the PDF. Try fewer pages.');
      }
    });
    if (file) pick(file);
  }

  pdfInput.addEventListener('change', () => {
    const file = pdfInput.files && pdfInput.files[0];
    pdfInput.value = '';
    if (file) openPdfModal(file);
  });

  /* ------------------------------------------------------------- share */

  function shareLink() {
    try {
      const u = new URL(window.location.href);
      u.search = '';
      u.hash = '';
      u.searchParams.set('wb', pageId);
      u.searchParams.set('k', shareToken);
      return u.toString();
    } catch {
      return `?wb=${encodeURIComponent(pageId)}&k=${encodeURIComponent(shareToken)}`;
    }
  }

  function openShareModal() {
    const link = shareLink();
    const modal = openModal({
      title: 'Share this board',
      subtitle: 'Anyone with this link can open the board and edit it with you in real time. They need a Tempo account.',
      size: 'sm',
      body: `<div class="wb-share">
        <div class="wb-share-row">
          <input class="input" type="text" readonly value="${esc(link)}" data-share-link aria-label="Share link">
          <button type="button" class="btn btn-primary" data-share-copy>${icon('copy')} Copy</button>
        </div>
        <p class="wb-share-note">${isOwner ? 'Guests who join can draw and edit with you. Make a new link to stop old links from working.' : 'You joined this board through a link. The owner can remove this link at any time.'}</p>
        ${isOwner ? '<button type="button" class="btn btn-ghost" data-share-reset>Make a new link</button>' : ''}
      </div>`,
    });
    modal.el.querySelector('[data-share-copy]').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(link);
        toast('Link copied', { type: 'success' });
      } catch {
        const inp = modal.el.querySelector('[data-share-link]');
        inp.select();
        try {
          document.execCommand('copy');
          toast('Link copied', { type: 'success' });
        } catch {
          toast('Copy the link from the box.', { type: 'info' });
        }
      }
    });
    const resetBtn = modal.el.querySelector('[data-share-reset]');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Make a new link?',
          message: 'The old link stops working. Guests who joined with the old link are removed.',
          confirmText: 'Make new link',
          danger: true,
        });
        if (!ok) return;
        try {
          const next = await api.resetShare(pageId);
          if (!next) throw new Error('Only the owner can change the link.');
          shareToken = next;
          toast('New link made', { type: 'success' });
          modal.close();
          openShareModal();
        } catch (err) {
          toast(err && err.message ? err.message : 'Could not change the link.', { type: 'error' });
        }
      });
    }
    setTimeout(() => {
      const inp = modal.el.querySelector('[data-share-link]');
      if (inp) inp.select();
    }, 50);
  }

  /* ------------------------------------------------ save as and menus */

  function closeMenu() {
    if (menuEl && !menuEl.hidden) menuEl.hidden = true;
  }

  function onDocDown(e) {
    if (!menuEl.hidden && !e.target.closest('.wb-menu-wrap')) closeMenu();
    if (shapeMenuEl && !shapeMenuEl.hidden && !e.target.closest('[data-shape-menu]') && !e.target.closest('[data-tool="shapes"]')) closeShapeMenu();
    if (widgetMenuEl && !widgetMenuEl.hidden && !e.target.closest('[data-widget-menu]') && !e.target.closest('[data-tool="widgets"]')) closeWidgetMenu();
  }
  document.addEventListener('pointerdown', onDocDown, true);

  async function exportPng() {
    try {
      if (!objects.length) {
        toast('The board is empty. Draw something first.', { type: 'info' });
        return;
      }
      await waitAssets();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const o of objects) {
        const b = bboxOf(o);
        if (!b) continue;
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
      if (!Number.isFinite(minX)) return;
      const pad = 70;
      const w = Math.max(1, maxX - minX + pad * 2);
      const h = Math.max(1, maxY - minY + pad * 2);
      const s = Math.min(2, 4000 / Math.max(w, h));
      const cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(w * s));
      cv.height = Math.max(1, Math.round(h * s));
      const c = cv.getContext('2d');
      c.fillStyle = PAPER;
      c.fillRect(0, 0, cv.width, cv.height);
      c.setTransform(s, 0, 0, s, (pad - minX) * s, (pad - minY) * s);
      for (const o of objects) drawObject(c, o);
      const blob = await new Promise((resolve) => cv.toBlob((b) => resolve(b), 'image/png'));
      if (!blob) throw new Error('Could not make the image.');
      downloadBlob(`${safeFileName(title)}.png`, blob);
      toast('Image saved', { type: 'success' });
    } catch (err) {
      toast(err && err.message ? err.message : 'Could not save the image.', { type: 'error', duration: 5000 });
    }
  }

  function buildPdfFromJpeg(jpeg, imgW, imgH) {
    const enc = new TextEncoder();
    const chunks = [];
    let size = 0;
    const push = (data) => {
      const b = typeof data === 'string' ? enc.encode(data) : data;
      chunks.push(b);
      size += b.length;
    };
    const pw = Math.max(1, Math.round(imgW * 0.75 * 100) / 100);
    const ph = Math.max(1, Math.round(imgH * 0.75 * 100) / 100);
    const content = `q\n${pw} 0 0 ${ph} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(content);
    const offsets = [0];
    push('%PDF-1.4\n');
    offsets[1] = size;
    push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
    offsets[2] = size;
    push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
    offsets[3] = size;
    push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);
    offsets[4] = size;
    push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    push(jpeg);
    push('\nendstream\nendobj\n');
    offsets[5] = size;
    push(`5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    push(contentBytes);
    push('\nendstream\nendobj\n');
    const xrefAt = size;
    let xref = 'xref\n0 6\n0000000000 65535 f \n';
    for (let i = 1; i <= 5; i += 1) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
    push(xref);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  async function exportPdf() {
    try {
      if (!objects.length) {
        toast('The board is empty. Draw something first.', { type: 'info' });
        return;
      }
      await waitAssets();
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const o of objects) {
        const b = bboxOf(o);
        if (!b) continue;
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.w);
        maxY = Math.max(maxY, b.y + b.h);
      }
      if (!Number.isFinite(minX)) return;
      const pad = 70;
      const w = Math.max(1, maxX - minX + pad * 2);
      const h = Math.max(1, maxY - minY + pad * 2);
      const s = Math.min(2, 4000 / Math.max(w, h));
      const pxW = Math.max(1, Math.round(w * s));
      const pxH = Math.max(1, Math.round(h * s));
      const cv = document.createElement('canvas');
      cv.width = pxW;
      cv.height = pxH;
      const c = cv.getContext('2d');
      c.fillStyle = PAPER;
      c.fillRect(0, 0, pxW, pxH);
      c.setTransform(s, 0, 0, s, (pad - minX) * s, (pad - minY) * s);
      for (const o of objects) drawObject(c, o);
      const dataUrl = cv.toDataURL('image/jpeg', 0.92);
      const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
      const jpeg = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) jpeg[i] = bin.charCodeAt(i);
      downloadBlob(`${safeFileName(title)}.pdf`, buildPdfFromJpeg(jpeg, pxW, pxH));
      toast('PDF saved', { type: 'success' });
    } catch (err) {
      toast(err && err.message ? err.message : 'Could not save the PDF.', { type: 'error', duration: 5000 });
    }
  }

  function exportJson() {
    const payload = { app: 'Tempo Whiteboard', version: 1, title, exportedAt: new Date().toISOString(), data: serialize() };
    downloadFile(`${safeFileName(title)}.tempo-board.json`, JSON.stringify(payload, null, 2));
    toast('Board file saved', { type: 'success' });
  }

  editor.querySelector('[data-wb-saveas]').addEventListener('click', (e) => {
    e.stopPropagation();
    menuEl.hidden = !menuEl.hidden;
  });
  menuEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-save-png]')) {
      closeMenu();
      exportPng();
      return;
    }
    if (e.target.closest('[data-save-pdf]')) {
      closeMenu();
      exportPdf();
      return;
    }
    if (e.target.closest('[data-save-json]')) {
      closeMenu();
      exportJson();
    }
  });

  editor.querySelector('[data-wb-share]').addEventListener('click', openShareModal);
  undoBtn.addEventListener('click', undo);
  redoBtn.addEventListener('click', redo);
  editor.querySelector('[data-zoom-out]').addEventListener('click', () => zoomStep(1 / ZOOM_STEP));
  editor.querySelector('[data-zoom-in]').addEventListener('click', () => zoomStep(ZOOM_STEP));
  zoomValEl.addEventListener('click', () => fitBounds());

  let backBusy = false;
  backBtn.addEventListener('click', async () => {
    if (backBusy) return;
    backBusy = true;
    if (editing) closeEditor();
    setSaveUi('saving');
    await flushSave();
    cleanup();
    if (typeof onExit === 'function') onExit();
  });

  /* ---------------------------------------------------------- keyboard */

  function onKeyDown(e) {
    if (destroyed || !editor.isConnected) return;
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    const meta = e.metaKey || e.ctrlKey;
    if (e.key === ' ' && !typing) {
      if (!spaceHeld) {
        spaceHeld = true;
        editor.classList.add('is-space');
      }
      e.preventDefault();
      return;
    }
    if (typing) return;
    if (document.querySelector('.modal-backdrop, .palette-backdrop')) return;
    if (meta && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveNow();
      toast('Saved', { type: 'info', duration: 1200 });
      return;
    }
    if (meta && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (meta && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }
    if (meta && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      duplicateSelected();
      return;
    }
    if (meta || e.altKey) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedIds.size) {
        e.preventDefault();
        deleteSelected();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (selectedIds.size) {
        selectedIds.clear();
        requestDraw();
      }
      closeMenu();
      closeShapeMenu();
      closeWidgetMenu();
      return;
    }
    if (e.key === '+' || e.key === '=') {
      zoomStep(ZOOM_STEP);
      return;
    }
    if (e.key === '-') {
      zoomStep(1 / ZOOM_STEP);
      return;
    }
    if (e.key === '!') {
      fitBounds();
      return;
    }
    const map = { v: 'select', h: 'hand', p: 'pen', m: 'highlighter', e: 'eraser', t: 'text', n: 'note', s: 'shapes', r: 'rect', o: 'ellipse', l: 'arrow', c: 'code' };
    const pick = map[e.key.toLowerCase()];
    if (pick) {
      e.preventDefault();
      setTool(pick);
    }
  }

  function onKeyUp(e) {
    if (e.key === ' ' && spaceHeld) {
      spaceHeld = false;
      editor.classList.remove('is-space');
    }
  }
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  /* ------------------------------------------------------ drop & paste */

  function onDragOver(e) {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      editor.classList.add('is-dropping');
    }
  }
  function onDragLeave(e) {
    if (!editor.contains(e.relatedTarget)) editor.classList.remove('is-dropping');
  }
  function onDrop(e) {
    const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    editor.classList.remove('is-dropping');
    if (!files.length) return;
    e.preventDefault();
    const imgs = files.filter((f) => !!imageMime(f));
    const pdf = files.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
    if (imgs.length) {
      const r = canvas.getBoundingClientRect();
      const base = toWorld(e.clientX - r.left, e.clientY - r.top);
      imgs.forEach((file, i) => {
        importImageFile(file, { x: base.x + i * 28, y: base.y + i * 28 });
      });
    }
    if (pdf) openPdfModal(pdf);
    if (!imgs.length && !pdf) toast('Drop an image or a PDF file.', { type: 'info' });
  }
  editor.addEventListener('dragover', onDragOver);
  editor.addEventListener('dragleave', onDragLeave);
  editor.addEventListener('drop', onDrop);

  function onPaste(e) {
    if (destroyed || !editor.isConnected) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (document.querySelector('.modal-backdrop')) return;
    const files = e.clipboardData && e.clipboardData.files ? Array.from(e.clipboardData.files) : [];
    const img = files.find((f) => !!imageMime(f));
    if (img) {
      e.preventDefault();
      importImageFile(img);
    }
  }
  document.addEventListener('paste', onPaste);

  /* ------------------------------------------------------ page life */

  function onPageHide() {
    sendCursorLeave();
    if (dirty) saveNow();
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') {
      sendCursorLeave();
      if (dirty) saveNow();
    }
  }
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);

  const ro = new ResizeObserver(resize);

  function cleanup() {
    if (destroyed) return;
    destroyed = true;
    try {
      if (editing) closeEditor();
    } catch {
      /* ignore */
    }
    try {
      if (typeof onData === 'function') onData(serialize());
    } catch {
      /* ignore */
    }
    clearSelfHand();
    if (highFive && highFive.burstEl) highFive.burstEl.remove();
    highFive = null;
    if (room) {
      try {
        room.send('bye', { from: me.id });
      } catch {
        /* ignore */
      }
      try {
        room.close();
      } catch {
        /* ignore */
      }
    }
    clearInterval(helloTimer);
    clearInterval(pruneTimer);
    clearInterval(handTimer);
    handTimer = 0;
    if (saveTimer) clearTimeout(saveTimer);
    if (retryTimer) clearTimeout(retryTimer);
    if (titleTimer) clearTimeout(titleTimer);
    if (syncReplyTimer) clearTimeout(syncReplyTimer);
    if (cursorTrailTimer) clearTimeout(cursorTrailTimer);
    for (const t of liveTimers.values()) clearTimeout(t);
    ro.disconnect();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('pointerdown', onDocDown, true);
    document.removeEventListener('paste', onPaste);
    if (dirty) runSave();
  }

  /* --------------------------------------------------------------- init */

  const helloTimer = setInterval(() => {
    if (room && !destroyed) sendHello();
  }, 4000);

  const pruneTimer = setInterval(() => {
    if (destroyed) return;
    const now = Date.now();
    let removed = false;
    for (const [id, p] of Array.from(peers.entries())) {
      if (now - p.lastSeen > 12000) {
        if (p.el) p.el.remove();
        peers.delete(id);
        removed = true;
      }
    }
    if (removed) {
      updateOnline();
      requestDraw();
    }
  }, 3000);

  ro.observe(editor);
  resize();
  updateToolButtons();
  updateProps();
  editor.dataset.tool = tool;
  setSaveUi('saved');
  updateHistoryButtons();
  updateOnline();
  ensureAssets();
  if (chainsNeedSave) scheduleSave();
  room = createRoom({ roomKey, userId: me.id, onStatus: handleRoomStatus, onEvent: handleRoomEvent });
  requestDraw();

  return cleanup;
}

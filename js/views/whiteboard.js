/* Whiteboard tab: login gate, board dashboard, share-link join and editor mount. */

import * as store from '../store.js?v=5';
import { getSession } from '../auth.js?v=13';
import { openAuthModal } from '../account.js?v=21';
import { icon, pageHead, toast, confirmDialog, promptDialog } from '../ui.js';
import { esc } from '../util.js';
import * as api from '../whiteboard/api.js?v=2';
import { mountBoard } from '../whiteboard/board.js?v=26';

let userId = '';
let pages = [];
let pagesLoaded = false;
let pagesLoading = false;
let pagesError = '';
let activeBoard = null;
let pendingJoin = null;
let joiningId = '';
let joinError = '';
let loadingFor = '';
let loadErrorFor = '';
let loadError = '';
let loadedRow = null;
const rowCache = new Map();
let creating = false;

function refresh() {
  if (store.get().ui.view === 'whiteboard') store.setUi({});
}

function timeAgo(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

function updateBoardUrl(id, token) {
  try {
    const u = new URL(window.location.href);
    u.search = '';
    u.hash = '';
    if (id) u.searchParams.set('wb', id);
    if (id && token) u.searchParams.set('k', token);
    window.history.replaceState({}, document.title, `${u.pathname}${u.search}${u.hash}`);
  } catch {
    /* ignore URL errors */
  }
}

function toListRow(row) {
  return {
    id: row.id,
    title: row.title,
    owner_id: row.owner_id,
    updated_at: row.updated_at,
    created_at: row.created_at || row.updated_at,
  };
}

function destroyBoard() {
  if (!activeBoard) return;
  const b = activeBoard;
  activeBoard = null;
  try {
    if (b.cleanup) b.cleanup();
  } catch (err) {
    console.error(err);
  }
}

/* ------------------------------------------------------------- join flow */

function runJoin(id) {
  if (!pendingJoin || pendingJoin.pageId !== id || joiningId) return;
  const token = pendingJoin.token;
  joiningId = id;
  joinError = '';
  api.joinPage(id, token).then((row) => {
    joiningId = '';
    if (store.get().ui.wbPage !== id) return;
    if (!row) {
      pendingJoin = null;
      updateBoardUrl('');
      store.setUi({ wbPage: '' });
      toast('This share link is not valid or was changed by the owner.', { type: 'error', duration: 6000 });
      return;
    }
    pendingJoin = null;
    loadedRow = { ...row };
    loadErrorFor = '';
    loadingFor = '';
    pagesLoaded = false;
    updateBoardUrl(id, '');
    refresh();
  }).catch((err) => {
    joiningId = '';
    if (store.get().ui.wbPage !== id) return;
    if (err && err.status === 401) return;
    joinError = err && err.message ? err.message : 'Could not join the board. Check your connection and try again.';
    refresh();
  });
}

/* --------------------------------------------------------------- loading */

function startBoardLoad(id) {
  loadingFor = id;
  loadErrorFor = '';
  loadError = '';
  api.getPage(id).then((row) => {
    if (loadingFor === id) loadingFor = '';
    if (row) {
      loadedRow = row;
      loadErrorFor = '';
    } else {
      loadErrorFor = id;
      loadError = 'This board is not available. Ask the owner for a new link, or go back to your boards.';
    }
    refresh();
  }).catch((err) => {
    if (loadingFor === id) loadingFor = '';
    loadErrorFor = id;
    loadError = err && err.status === 401
      ? 'Log in to open this board.'
      : 'Could not open the board. Check your connection and try again.';
    refresh();
  });
}

function ensurePages(force = false) {
  if (pagesLoading) return;
  if (!force) {
    if (pagesLoaded || pagesError) return;
  }
  pagesLoading = true;
  pagesError = '';
  if (!pagesLoaded) refresh();
  api.listPages().then((rows) => {
    pagesLoading = false;
    pages = rows;
    pagesLoaded = true;
    pagesError = '';
    refresh();
  }).catch((err) => {
    pagesLoading = false;
    pagesError = err && err.status === 401
      ? 'Your session ended. Log in again to see your boards.'
      : 'Could not load your boards. Check your connection and try again.';
    refresh();
  });
}

function mountLoaded(root, row) {
  const id = String(row.id);
  loadedRow = null;
  loadingFor = '';
  loadErrorFor = '';
  root.innerHTML = '<section class="page page-whiteboard"><div class="wb-host" data-wb-host></div></section>';
  const host = root.querySelector('[data-wb-host]');
  let cleanup = null;
  try {
    cleanup = mountBoard(host, {
      page: row,
      onExit: () => exitBoard(),
      onData: (data) => {
        if (data && typeof data === 'object') rowCache.set(id, { ...row, data });
      },
    });
  } catch (err) {
    console.error(err);
    root.innerHTML = boardMessageHtml('Could not open the board. Try again.', true);
    bindBoardMessage(root);
    return;
  }
  activeBoard = { pageId: id, cleanup, el: host };
  updateBoardUrl(id, '');
}

function exitBoard() {
  if (activeBoard) {
    const b = activeBoard;
    activeBoard = null;
    try {
      if (b.cleanup) b.cleanup();
    } catch (err) {
      console.error(err);
    }
    rowCache.delete(String(b.pageId));
  }
  loadingFor = '';
  loadErrorFor = '';
  loadedRow = null;
  pendingJoin = null;
  updateBoardUrl('');
  pagesLoaded = false;
  if (store.get().ui.view === 'whiteboard') store.setUi({ wbPage: '' });
}

/* ------------------------------------------------------------------ views */

function boardMessageHtml(text, isError) {
  return `<section class="page page-whiteboard"><div class="wb-gate card">
    ${isError ? icon('alert') : '<span class="wb-spinner" aria-hidden="true"></span>'}
    <h2>${isError ? 'Could not open the board' : 'Opening board…'}</h2>
    <p>${esc(text)}</p>
    ${isError ? `<div class="wb-gate-actions">
      <button type="button" class="btn btn-primary" data-wb-retry-open>Try again</button>
      <button type="button" class="btn" data-wb-dash>Back to boards</button>
    </div>` : ''}
  </div></section>`;
}

function bindBoardMessage(root) {
  const retry = root.querySelector('[data-wb-retry-open]');
  if (retry) {
    retry.addEventListener('click', () => {
      loadErrorFor = '';
      loadError = '';
      loadingFor = '';
      loadedRow = null;
      refresh();
    });
  }
  const dash = root.querySelector('[data-wb-dash]');
  if (dash) {
    dash.addEventListener('click', () => {
      updateBoardUrl('');
      store.setUi({ wbPage: '' });
    });
  }
}

function paintLogin(root) {
  const notice = pendingJoin ? 'Log in or create an account to join this shared board.' : '';
  root.innerHTML = `<section class="page page-whiteboard"><div class="wb-gate card">
    ${icon('board')}
    <h2>Whiteboard</h2>
    <p>${pendingJoin ? esc(notice) : 'Log in to create boards, share them, and work with other people at the same time.'}</p>
    <button type="button" class="btn btn-primary" data-wb-login>Log in or sign up</button>
  </div></section>`;
  const btn = root.querySelector('[data-wb-login]');
  if (btn) {
    btn.addEventListener('click', () => {
      openAuthModal('login', '', notice || 'Log in or create an account to use Whiteboard.');
    });
  }
}

function paintJoinPending(root, id) {
  if (joinError) {
    root.innerHTML = `<section class="page page-whiteboard"><div class="wb-gate card">
      ${icon('alert')}
      <h2>Could not join the board</h2>
      <p class="wb-gate-error">${esc(joinError)}</p>
      <div class="wb-gate-actions">
        <button type="button" class="btn btn-primary" data-wb-join-retry>Try again</button>
        <button type="button" class="btn" data-wb-dash>Go to my boards</button>
      </div>
    </div></section>`;
  } else {
    root.innerHTML = `<section class="page page-whiteboard"><div class="wb-gate card">
      <span class="wb-spinner" aria-hidden="true"></span>
      <h2>Joining shared board…</h2>
      <p>Connecting to the board and its live session.</p>
    </div></section>`;
  }
  const retry = root.querySelector('[data-wb-join-retry]');
  if (retry) {
    retry.addEventListener('click', () => {
      joinError = '';
      joiningId = '';
      runJoin(id);
      refresh();
    });
  }
  const dash = root.querySelector('[data-wb-dash]');
  if (dash) {
    dash.addEventListener('click', () => {
      pendingJoin = null;
      joinError = '';
      updateBoardUrl('');
      store.setUi({ wbPage: '' });
    });
  }
}

async function createBoard(btn) {
  if (creating) return;
  creating = true;
  if (btn) btn.disabled = true;
  try {
    const row = await api.createPage('Untitled board');
    pages = [toListRow(row), ...pages];
    loadedRow = { ...row };
    updateBoardUrl(String(row.id), '');
    store.setUi({ wbPage: String(row.id) });
  } catch (err) {
    toast(err && err.message ? err.message : 'Could not create the board.', { type: 'error' });
    if (btn) btn.disabled = false;
  } finally {
    creating = false;
  }
}

function openBoard(id) {
  if (!api.isPageId(id)) return;
  loadedRow = null;
  loadErrorFor = '';
  loadingFor = '';
  updateBoardUrl(id, '');
  store.setUi({ wbPage: id });
}

async function renameBoard(id) {
  const row = pages.find((p) => p.id === id);
  if (!row) return;
  const raw = await promptDialog({ title: 'Rename board', label: 'Board name', value: row.title || '', confirmText: 'Save' });
  if (raw == null) return;
  const next = String(raw).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!next || next === row.title) return;
  try {
    await api.renamePage(id, next);
    row.title = next;
    toast('Board renamed', { type: 'success' });
    refresh();
  } catch (err) {
    toast(err && err.message ? err.message : 'Could not rename the board.', { type: 'error' });
  }
}

async function deleteBoard(id) {
  const row = pages.find((p) => p.id === id);
  if (!row) return;
  const ok = await confirmDialog({
    title: 'Delete this board?',
    message: `“${esc(row.title || 'Untitled board')}” and everything on it will be deleted for everyone.`,
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePage(id);
    rowCache.delete(String(id));
    pages = pages.filter((p) => p.id !== id);
    toast('Board deleted', { type: 'success' });
    refresh();
  } catch (err) {
    toast(err && err.message ? err.message : 'Only the owner can delete this board.', { type: 'error' });
  }
}

function paintDashboard(root) {
  const mine = pages.filter((p) => String(p.owner_id) === userId);
  const shared = pages.filter((p) => String(p.owner_id) !== userId);
  const card = (p) => {
    const own = String(p.owner_id) === userId;
    return `<div class="wb-card card" data-wb-open="${esc(p.id)}" role="button" tabindex="0">
      <div class="wb-card-thumb">${icon('board')}</div>
      <div class="wb-card-body">
        <div class="wb-card-title">${esc(p.title || 'Untitled board')}</div>
        <div class="wb-card-meta">${own ? '' : '<span class="wb-badge">Shared with you</span>'} Edited ${esc(timeAgo(p.updated_at))}</div>
      </div>
      <div class="wb-card-actions">
        <button type="button" class="icon-btn icon-btn-sm" data-wb-rename="${esc(p.id)}" title="Rename" aria-label="Rename board">${icon('edit')}</button>
        ${own ? `<button type="button" class="icon-btn icon-btn-sm" data-wb-delete="${esc(p.id)}" title="Delete" aria-label="Delete board">${icon('trash')}</button>` : ''}
      </div>
    </div>`;
  };
  let body = '';
  if (pagesError) {
    body = `<div class="wb-state card">${icon('alert')}<p>${esc(pagesError)}</p><button type="button" class="btn" data-wb-retry-pages>Try again</button></div>`;
  } else if (!pagesLoaded) {
    body = `<div class="wb-state card"><span class="wb-spinner" aria-hidden="true"></span><p>Loading your boards…</p></div>`;
  } else if (!pages.length) {
    body = `<div class="wb-empty card">${icon('board')}<h3>No boards yet</h3>
      <p>Use the New board button to draw, write notes, add code blocks and PDF pages, or work on it together with other people.</p></div>`;
  } else {
    body = `${mine.length ? `<div class="wb-section"><h3 class="wb-section-title">Your boards</h3><div class="wb-grid">${mine.map(card).join('')}</div></div>` : ''}
      ${shared.length ? `<div class="wb-section"><h3 class="wb-section-title">Shared with you</h3><div class="wb-grid">${shared.map(card).join('')}</div></div>` : ''}`;
  }
  root.innerHTML = `<section class="page page-whiteboard page-wb-dash">
    ${pageHead({
      eyebrow: 'Create',
      title: 'Whiteboard',
      subtitle: 'An endless canvas for drawing, notes, code, PDF pages and live teamwork.',
      actions: `<button type="button" class="btn btn-primary" data-wb-new>${icon('plus')} New board</button>`,
    })}
    <div class="wb-dash-body">${body}</div>
  </section>`;

  root.querySelectorAll('[data-wb-new]').forEach((btn) => {
    btn.addEventListener('click', () => createBoard(btn));
  });
  const retry = root.querySelector('[data-wb-retry-pages]');
  if (retry) retry.addEventListener('click', () => ensurePages(true));
  root.querySelectorAll('[data-wb-open]').forEach((cardEl) => {
    const id = cardEl.dataset.wbOpen;
    cardEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-wb-rename]') || e.target.closest('[data-wb-delete]')) return;
      openBoard(id);
    });
    cardEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openBoard(id);
      }
    });
  });
  root.querySelectorAll('[data-wb-rename]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      renameBoard(btn.dataset.wbRename);
    });
  });
  root.querySelectorAll('[data-wb-delete]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteBoard(btn.dataset.wbDelete);
    });
  });
}

/* --------------------------------------------------------------- exports */

export function handleWhiteboardLink(pageId, token) {
  if (!api.isPageId(pageId)) return;
  const id = String(pageId);
  const cleanToken = String(token || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 64);
  pendingJoin = cleanToken ? { pageId: id, token: cleanToken } : null;
  joinError = '';
  joiningId = '';
  loadedRow = null;
  loadErrorFor = '';
  if (store.get().ui.wbPage !== id || store.get().ui.view !== 'whiteboard') {
    store.setUi({ view: 'whiteboard', wbPage: id });
  }
}

export function leaveWhiteboard() {
  destroyBoard();
  pendingJoin = null;
  joinError = '';
  joiningId = '';
  loadingFor = '';
  loadErrorFor = '';
  loadedRow = null;
  updateBoardUrl('');
}

export function renderWhiteboard(root, state) {
  const session = getSession();
  const uid = session && session.user ? String(session.user.id) : '';
  const desired = String(state.ui.wbPage || '');

  if (uid !== userId) {
    destroyBoard();
    userId = uid;
    pages = [];
    pagesLoaded = false;
    pagesLoading = false;
    pagesError = '';
    loadedRow = null;
    loadingFor = '';
    loadErrorFor = '';
    rowCache.clear();
  }

  if (!uid) {
    destroyBoard();
    paintLogin(root);
    return;
  }

  if (!desired) {
    destroyBoard();
    paintDashboard(root);
    ensurePages();
    return;
  }

  if (pendingJoin && pendingJoin.pageId === desired) {
    destroyBoard();
    if (!joiningId && !joinError) runJoin(desired);
    paintJoinPending(root, desired);
    return;
  }

  if (activeBoard && activeBoard.pageId === desired && root.contains(activeBoard.el)) return;

  destroyBoard();
  const cachedRow = rowCache.get(desired);
  if (cachedRow) {
    mountLoaded(root, cachedRow);
    return;
  }
  if (loadedRow && String(loadedRow.id) === desired) {
    mountLoaded(root, loadedRow);
    return;
  }
  if (loadErrorFor === desired) {
    root.innerHTML = boardMessageHtml(loadError, true);
    bindBoardMessage(root);
    return;
  }
  if (loadingFor !== desired) startBoardLoad(desired);
  root.innerHTML = boardMessageHtml('Opening board…', false);
}

/* Whiteboard REST helpers: pages, share links and stored image assets. */

import { authFetch, getSession } from '../auth.js?v=12';

const ID_RE = /^[a-z0-9-]{8,64}$/i;

export function myId() {
  const s = getSession();
  return s && s.user ? String(s.user.id) : '';
}

export function isPageId(id) {
  return ID_RE.test(String(id || ''));
}

function checkId(id) {
  if (!isPageId(id)) throw new Error('Board not found.');
  return encodeURIComponent(String(id));
}

export async function listPages() {
  const rows = await authFetch('/rest/v1/whiteboard_pages?select=id,title,owner_id,updated_at,created_at&order=updated_at.desc');
  return Array.isArray(rows) ? rows : [];
}

export async function createPage(title = 'Untitled board') {
  const rows = await authFetch('/rest/v1/whiteboard_pages', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { owner_id: myId(), title, data: { v: 1, objects: [], tomb: [] } },
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || !row.id) throw new Error('Could not create the board.');
  return row;
}

export async function getPage(id) {
  const rows = await authFetch(`/rest/v1/whiteboard_pages?id=eq.${checkId(id)}&select=*`);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

export async function joinPage(id, token) {
  if (!isPageId(id)) return null;
  const data = await authFetch('/rest/v1/rpc/tempo_whiteboard_join', {
    method: 'POST',
    body: { p_page: String(id), p_token: String(token || '') },
  });
  return data && typeof data === 'object' ? data : null;
}

export async function renamePage(id, title) {
  await authFetch(`/rest/v1/whiteboard_pages?id=eq.${checkId(id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: { title, updated_at: new Date().toISOString() },
  });
}

export async function savePageData(id, data) {
  await authFetch(`/rest/v1/whiteboard_pages?id=eq.${checkId(id)}`, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: { data, updated_by: myId(), updated_at: new Date().toISOString() },
  });
}

export async function deletePage(id) {
  await authFetch(`/rest/v1/whiteboard_pages?id=eq.${checkId(id)}`, { method: 'DELETE' });
}

export async function resetShare(id) {
  const data = await authFetch('/rest/v1/rpc/tempo_whiteboard_reset_share', {
    method: 'POST',
    body: { p_page: String(id) },
  });
  return typeof data === 'string' && data ? data : null;
}

export async function uploadAsset(pageId, mime, data) {
  const rows = await authFetch('/rest/v1/whiteboard_assets', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: { page_id: pageId, owner_id: myId(), mime, data },
  });
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row || !row.id) throw new Error('Could not save the file.');
  return String(row.id);
}

export async function loadAssets(ids) {
  const clean = Array.from(new Set((ids || []).filter((x) => ID_RE.test(String(x || '')))));
  if (!clean.length) return [];
  const rows = await authFetch(`/rest/v1/whiteboard_assets?id=in.(${clean.map(encodeURIComponent).join(',')})&select=id,data,mime`);
  return Array.isArray(rows) ? rows : [];
}

/* THE QUOTE ARCHIVE — accounts that sync saved items across devices.
   Sign-in is by email link (no passwords). Favourites, notes, collections, your own
   quotes, stats and settings are kept on the archive server for the signed-in email.
   Loaded after the main script and v4.js. */
(function(){
'use strict';
const API = 'https://quote-archive-api.onrender.com/api/v1';
// Must match SYNC_KEYS on the server. Device-only things (music position) are not synced.
const SYNC_KEYS = ['dqa_favorites_v1','dqa_favorite_snapshots_v1','dqa_v4_notes','dqa_v4_collections','dqa_v4_myquotes',
  'dqa_stats_v1','dqa_unlocked_v1','dqa_visits_v1','dqa_v4_game','dqa_v4_ui','dqa_theme_v1','dqa_sound_v1',
  'dqa_post_prefs_v1','dqa_art_variants_v1'];
const SYNC_SET = new Set(SYNC_KEYS);
// Bookkeeping keys deliberately do not start with "dqa_" so backups and sync skip them.
const M = {token:'qa_sync_token', email:'qa_sync_email', ver:'qa_sync_version', dirty:'qa_sync_dirty', at:'qa_sync_at'};
const ls = window.localStorage;
const get = k => { try{ return ls.getItem(k); }catch{ return null; } };
const set = (k, v) => { try{ ls.setItem(k, v); }catch{} };
const del = k => { try{ ls.removeItem(k); }catch{} };
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const toast = (i, t, d) => { try{ showToast(i, t, d); }catch{} };

let enabled = false, applying = false, uploadTimer = null, lastPull = 0, reloading = false;
const token = () => get(M.token);
const version = () => Number(get(M.ver) || 0);

/* ---------- data helpers ---------- */
function localData(){
  const out = {};
  SYNC_KEYS.forEach(k => { const v = get(k); if(v != null) out[k] = v; });
  return out;
}
function sameData(a, b){
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}
function applyData(data){
  applying = true;
  try{ SYNC_KEYS.forEach(k => { if(typeof data[k] === 'string') set(k, data[k]); else del(k); }); }
  finally{ applying = false; }
}
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
// Combine two copies of the same item: lists are joined without repeats, named entries are
// kept from both, counters keep the larger number, and this device wins a straight clash.
function mergeJSON(a, b){
  if(Array.isArray(a) && Array.isArray(b)){
    if(a.every(x => !isObj(x)) && b.every(x => !isObj(x))){
      const seen = new Set(a.map(x => JSON.stringify(x)));
      return a.concat(b.filter(x => !seen.has(JSON.stringify(x))));
    }
    const byId = new Map(), out = [];
    const keyOf = x => isObj(x) && x.id != null ? 'id:' + x.id : 'v:' + JSON.stringify(x);
    a.forEach(x => { byId.set(keyOf(x), x); out.push(keyOf(x)); });
    b.forEach(x => { const k = keyOf(x); if(byId.has(k)){ if(isObj(x)) byId.set(k, mergeJSON(byId.get(k), x)); } else { byId.set(k, x); out.push(k); } });
    return out.map(k => byId.get(k));
  }
  if(isObj(a) && isObj(b)){
    const out = Object.assign({}, b);
    Object.keys(a).forEach(k => {
      if(!(k in b)) out[k] = a[k];
      else if(typeof a[k] === 'number' && typeof b[k] === 'number') out[k] = Math.max(a[k], b[k]);
      else out[k] = mergeJSON(a[k], b[k]);
    });
    return out;
  }
  return a === undefined ? b : a;
}
function merge(local, remote){
  const out = Object.assign({}, remote);
  Object.keys(local).forEach(k => {
    if(!(k in remote)){ out[k] = local[k]; return; }
    try{ out[k] = JSON.stringify(mergeJSON(JSON.parse(local[k]), JSON.parse(remote[k]))); }
    catch{ out[k] = local[k]; }
  });
  return out;
}

/* ---------- server ---------- */
async function api(path, opts){
  opts = opts || {};
  const headers = {'Content-Type': 'application/json'};
  if(token()) headers.Authorization = 'Bearer ' + token();
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeout || 60000) : null;
  try{
    const res = await fetch(API + path, {method: opts.method || 'GET', mode: 'cors', headers, signal: ctrl?.signal,
      body: opts.body ? JSON.stringify(opts.body) : undefined});
    const data = await res.json().catch(() => ({}));
    if(res.status === 401 && token()){ signedOutLocally(); }
    return {ok: res.ok, status: res.status, data};
  }finally{ if(timer) clearTimeout(timer); }
}
function signedOutLocally(){ [M.token, M.email, M.ver, M.dirty, M.at].forEach(del); render(); }

// Writes from another device changed what is stored here: reload so the page shows them
// (the page keeps saved items in memory and would otherwise write the old ones back).
function reloadOnce(why){
  try{
    const n = Number(sessionStorage.getItem('qa_sync_reloads') || 0);
    if(n >= 2) return;
    sessionStorage.setItem('qa_sync_reloads', String(n + 1));
  }catch{}
  reloading = true;
  toast('☁', 'Synced', why || 'Loading your saved items…');
  setTimeout(() => location.reload(), 700);
}

async function upload(){
  if(!token()) return;
  clearTimeout(uploadTimer);
  const data = localData();
  let r = await api('/account/data', {method: 'POST', body: {data, base_version: version()}});
  if(r.status === 409){                            // another device saved first: combine, then save
    const merged = merge(data, r.data.data || {});
    r = await api('/account/data', {method: 'POST', body: {data: merged, base_version: r.data.version}});
    if(r.ok){
      set(M.ver, String(r.data.version)); del(M.dirty); set(M.at, new Date().toISOString());
      if(!sameData(merged, data)){ applyData(merged); reloadOnce('Added items from your other device.'); }
      render();
      return;
    }
  }
  if(r.ok){ set(M.ver, String(r.data.version)); del(M.dirty); set(M.at, new Date().toISOString()); render(); }
}
function scheduleUpload(){ clearTimeout(uploadTimer); uploadTimer = setTimeout(() => upload().catch(() => {}), 4000); }

// Pull the server copy (on load, and when the visitor comes back to the tab).
async function pull(force){
  if(!token() || (!force && Date.now() - lastPull < 60000)) return;
  lastPull = Date.now();
  const r = await api('/account/data');
  if(!r.ok) return;
  const remote = r.data.data || {}, rv = Number(r.data.version || 0), local = localData();
  if(rv === 0){ if(Object.keys(local).length) await upload(); return; }   // first device: send what's here
  if(rv === version()){                                                    // nobody else saved since our last sync:
    if(get(M.dirty)) await upload();                                       // this device's copy (incl. deletions) wins
    return;
  }
  if(get(M.dirty) || version() === 0){                                     // changes on both sides: combine
    const merged = merge(local, remote);
    const w = await api('/account/data', {method: 'POST', body: {data: merged, base_version: rv}});
    if(w.ok){ set(M.ver, String(w.data.version)); del(M.dirty); set(M.at, new Date().toISOString()); }
    if(!sameData(merged, local)){ applyData(merged); reloadOnce(); }
  }else if(rv > version()){                                                // only the server changed
    set(M.ver, String(rv)); set(M.at, new Date().toISOString());
    if(!sameData(remote, local)){ applyData(remote); reloadOnce(); }
  }
  render();
}

// Notice when the page saves something, and sync it a few seconds later.
const proto = Storage.prototype, origSet = proto.setItem, origRemove = proto.removeItem;
proto.setItem = function(k, v){
  const before = this === ls && SYNC_SET.has(k) ? this.getItem(k) : null;
  origSet.call(this, k, v);
  if(this === ls && SYNC_SET.has(k) && !applying && token() && before !== String(v)){ origSet.call(this, M.dirty, '1'); scheduleUpload(); }
};
proto.removeItem = function(k){
  origRemove.call(this, k);
  if(this === ls && SYNC_SET.has(k) && !applying && token()){ origSet.call(this, M.dirty, '1'); scheduleUpload(); }
};

/* ---------- sign-in link coming back from the email ---------- */
async function finishSignIn(linkToken){
  try{
    const url = new URL(location.href); url.searchParams.delete('signin'); history.replaceState({}, '', url);
  }catch{}
  const r = await api('/account/verify', {method: 'POST', body: {token: linkToken}});
  if(!r.ok){ toast('⚠️', 'Sign-in link not valid', (r.data.error && r.data.error.message) || 'Please ask for a new link.'); openDialog(); return; }
  set(M.token, r.data.session_token); set(M.email, r.data.email); set(M.ver, '0');
  try{ sessionStorage.removeItem('qa_sync_reloads'); }catch{}
  toast('☁', 'Signed in', 'Syncing your saved items…');
  render();
  await pull(true);
}

/* ---------- interface ---------- */
let btn = null, dlg = null;
function render(){
  if(btn){
    btn.hidden = !enabled && !token();
    btn.textContent = token() ? '☁ Synced' : '☁ Sync';
    btn.title = token() ? 'Signed in as ' + (get(M.email) || '') : 'Sign in to keep your saved quotes on all your devices';
  }
  if(!dlg) return;
  const body = dlg.querySelector('.sync-body');
  if(token()){
    const at = get(M.at) ? new Date(get(M.at)).toLocaleString() : 'not yet';
    body.innerHTML = `<p>Signed in as <b>${esc(get(M.email))}</b>.</p>
      <p class="sync-meta">Your favourites, notes, collections, own quotes, stats and settings are kept in sync on every device where you sign in with this email. Last synced: ${esc(at)}.</p>
      <div class="sync-row"><button class="btn primary" type="button" data-act="now">Sync now</button><button class="btn" type="button" data-act="out">Sign out</button></div>
      <p class="sync-meta"><button class="sync-link" type="button" data-act="delete">Delete my account and synced data</button></p>
      <p class="sync-msg" role="status" aria-live="polite"></p>`;
  }else{
    body.innerHTML = `<p>Keep your saved quotes on all your devices. Enter your email and we’ll send you a sign-in link. No password needed.</p>
      <form class="sync-form"><label class="sr-only" for="syncEmail">Email</label>
      <input id="syncEmail" type="email" autocomplete="email" required placeholder="you@example.com" value="${esc(get(M.email) || '')}">
      <button class="btn primary" type="submit">Email me a link</button></form>
      <p class="sync-meta">We store your email and your saved items only to sync them. You can delete them at any time.</p>
      <p class="sync-msg" role="status" aria-live="polite"></p>`;
  }
}
function say(t, err){ const m = dlg && dlg.querySelector('.sync-msg'); if(m){ m.textContent = t; m.classList.toggle('err', !!err); } }
function openDialog(){ if(!dlg) return; render(); if(typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', ''); }

function buildUI(){
  const css = document.createElement('style');
  css.textContent = `.sync-dialog{border:1px solid rgba(224,168,63,.35);border-radius:16px;background:#141a2c;color:#e8e4d8;max-width:440px;width:calc(100% - 32px);padding:22px}
  .sync-dialog::backdrop{background:rgba(5,7,14,.65)}
  .sync-dialog h2{font-family:'Fraunces',Georgia,serif;font-weight:600;margin:0 0 10px;font-size:1.4rem}
  .sync-close{position:absolute;top:12px;right:14px;background:none;border:0;color:inherit;font-size:1.2rem;cursor:pointer}
  .sync-form{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
  .sync-form input{flex:1 1 200px;background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(224,168,63,.3);border-radius:9px;padding:10px 12px;font:inherit;min-height:42px}
  .sync-row{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}
  .sync-meta{font-size:.85rem;color:#a9a391} .sync-msg{font-size:.92rem;color:#7fd3a8;min-height:1.2em} .sync-msg.err{color:#f0a08a}
  .sync-link{background:none;border:0;color:#f0a08a;text-decoration:underline;cursor:pointer;font:inherit;padding:0}`;
  document.head.appendChild(css);

  dlg = document.createElement('dialog');
  dlg.className = 'sync-dialog'; dlg.setAttribute('aria-labelledby', 'syncTitle');
  dlg.innerHTML = `<button class="sync-close" type="button" aria-label="Close" data-act="close">✕</button><h2 id="syncTitle">☁ Sync your saved quotes</h2><div class="sync-body"></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('click', async (e) => {
    if(e.target === dlg){ dlg.close(); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if(act === 'close') dlg.close();
    if(act === 'now'){ say('Syncing…'); try{ await upload(); await pull(true); say('All synced.'); }catch{ say('Could not reach the archive server. Try again in a minute.', true); } }
    if(act === 'out'){ try{ await upload(); await api('/account/logout', {method: 'POST'}); }catch{} signedOutLocally(); toast('☁', 'Signed out', 'Your saved items stay on this device.'); }
    if(act === 'delete'){
      if(!confirm('Delete your account and the synced copy of your saved items from the archive server?\n\nThe items on this device are kept.')) return;
      const r = await api('/account/delete', {method: 'POST'});
      if(r.ok){ signedOutLocally(); toast('🗑', 'Account deleted', 'The synced copy is gone. Items on this device are kept.'); }
      else say('Could not delete the account just now. Please try again.', true);
    }
  });
  dlg.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = (dlg.querySelector('#syncEmail').value || '').trim();
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ say('Please enter a valid email address.', true); return; }
    const b = dlg.querySelector('.sync-form button'); b.disabled = true; say('Sending…');
    try{
      const r = await api('/account/login', {method: 'POST', body: {email}});
      if(r.ok){ set(M.email, email); say('Check your email for the sign-in link (it can take a minute; look in spam too). Open it on this device.'); }
      else say((r.data.error && r.data.error.message) || 'Could not send the link. Please try again.', true);
    }catch{ say('Could not reach the archive server. Please try again in a minute.', true); }
    finally{ b.disabled = false; }
  });

  btn = document.createElement('button');
  btn.className = 'icon-btn'; btn.type = 'button'; btn.id = 'syncBtn'; btn.hidden = true;
  btn.addEventListener('click', openDialog);
  const anchor = document.getElementById('themeBtn');
  if(anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor); else document.body.appendChild(btn);
  render();
}

/* ---------- start ---------- */
buildUI();
const params = new URLSearchParams(location.search);
const linkToken = params.get('signin');
(async () => {
  try{
    const s = await api('/account/status', {timeout: 75000});      // the free server can take a minute to wake
    enabled = !!(s.ok && s.data.enabled);
  }catch{ enabled = false; }
  render();
  if(linkToken){ await finishSignIn(linkToken); return; }
  if(token()){
    await pull(true).catch(() => {});
    if(!reloading){ try{ sessionStorage.removeItem('qa_sync_reloads'); }catch{} }   // settled: allow future reloads
    if(get(M.dirty)) scheduleUpload();
  }
})();
document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') pull(false).catch(() => {}); });
window.addEventListener('pagehide', () => { if(get(M.dirty) && token()) upload().catch(() => {}); });
window.__qaSync = {merge, mergeJSON, localData, upload, pull};   // used by tests
})();

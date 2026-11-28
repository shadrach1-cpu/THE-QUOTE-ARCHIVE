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

/* ---------- links coming back from the email ---------- */
function dropParam(name){
  try{ const url = new URL(location.href); url.searchParams.delete(name); history.replaceState({}, '', url); }catch{}
}
async function startSession(d, title, why){
  set(M.token, d.session_token); set(M.email, d.email); set(M.ver, '0');
  try{ sessionStorage.removeItem('qa_sync_reloads'); }catch{}
  toast('☁', title, why || 'Syncing your saved items…');
  render();
  await pull(true);
}
async function finishSignIn(linkToken){              // sign-in link, or "confirm your email" link
  dropParam('signin');
  const r = await api('/account/verify', {method: 'POST', body: {token: linkToken}});
  if(!r.ok){ openDialog('login'); say((r.data.error && r.data.error.message) || 'This link has expired. Please log in or ask for a new one.', true); return; }
  await startSession(r.data, 'Signed in');
}

/* ---------- interface ---------- */
let btn = null, dlg = null, mode = 'login', pendingEmail = '', resetToken = null, hasPassword = null;
const field = (id, type, label, auto, extra) => `<label class="sync-label" for="${id}">${label}</label>
  <input id="${id}" type="${type}" autocomplete="${auto}" required ${extra || ''}>`;
const MSG = '<p class="sync-msg" role="status" aria-live="polite"></p>';
const PRIVACY = '<p class="sync-meta">We store your email and your saved items only to sync them. You can delete them at any time.</p>';

function render(){
  if(btn){
    btn.hidden = !enabled && !token();
    btn.textContent = token() ? '☁ Synced' : '☁ Log in';
    btn.title = token() ? 'Signed in as ' + (get(M.email) || '') : 'Log in or create an account to keep your saved quotes on all your devices';
  }
  if(!dlg) return;
  const body = dlg.querySelector('.sync-body'), h = dlg.querySelector('#syncTitle');
  if(token() && mode !== 'reset'){
    if(mode !== 'password') mode = 'account';
  }
  const em = esc(get(M.email) || '');
  if(mode === 'account'){
    h.textContent = '☁ Your account';
    const at = get(M.at) ? new Date(get(M.at)).toLocaleString() : 'not yet';
    body.innerHTML = `<p>Signed in as <b>${em}</b>.</p>
      <p class="sync-meta">Your favourites, notes, collections, own quotes, stats and settings stay in sync on every device where you log in. Last synced: ${esc(at)}.</p>
      <div class="sync-row"><button class="btn primary" type="button" data-act="now">Sync now</button><button class="btn" type="button" data-act="out">Log out</button></div>
      <p class="sync-meta"><button class="sync-link plain" type="button" data-act="to-password">${hasPassword === false ? 'Set a password' : 'Change password'}</button></p>
      <p class="sync-meta"><button class="sync-link" type="button" data-act="delete">Delete my account and synced data</button></p>${MSG}`;
  }else if(mode === 'password'){
    h.textContent = hasPassword === false ? '☁ Set a password' : '☁ Change password';
    body.innerHTML = `<form class="sync-form" data-form="password">
      ${hasPassword === false ? '' : field('syncCur', 'password', 'Current password', 'current-password')}
      ${field('syncNew', 'password', 'New password (at least 8 characters)', 'new-password', 'minlength="8"')}
      <div class="sync-row"><button class="btn primary" type="submit">Save password</button><button class="btn" type="button" data-act="to-account">Back</button></div></form>${MSG}`;
  }else if(mode === 'register'){
    h.textContent = '☁ Create an account';
    body.innerHTML = `<p>Keep your saved quotes on your phone, laptop and every other device.</p>
      <form class="sync-form" data-form="register">
      ${field('syncEmail', 'email', 'Email', 'email', `value="${esc(pendingEmail || get(M.email) || '')}" placeholder="you@example.com"`)}
      ${field('syncPass', 'password', 'Password (at least 8 characters)', 'new-password', 'minlength="8"')}
      <button class="btn primary" type="submit">Create account</button></form>
      <p class="sync-meta">Already have an account? <button class="sync-link plain" type="button" data-act="to-login">Log in</button></p>${PRIVACY}${MSG}`;
  }else if(mode === 'forgot'){
    h.textContent = '☁ Forgot your password?';
    body.innerHTML = `<p>Enter your account's email and we'll send you a link to choose a new password.</p>
      <form class="sync-form" data-form="forgot">
      ${field('syncEmail', 'email', 'Email', 'email', `value="${esc(pendingEmail || get(M.email) || '')}" placeholder="you@example.com"`)}
      <button class="btn primary" type="submit">Email me a reset link</button></form>
      <p class="sync-meta"><button class="sync-link plain" type="button" data-act="to-login">Back to log in</button></p>${MSG}`;
  }else if(mode === 'reset'){
    h.textContent = '☁ Choose a new password';
    body.innerHTML = `<form class="sync-form" data-form="reset">
      ${field('syncNew', 'password', 'New password (at least 8 characters)', 'new-password', 'minlength="8"')}
      <button class="btn primary" type="submit">Save and log in</button></form>
      <p class="sync-meta">This logs out your other devices. Log in on them again with the new password.</p>${MSG}`;
  }else if(mode === 'sent-confirm' || mode === 'sent-reset'){
    const what = mode === 'sent-confirm' ? 'a link to confirm your email' : 'a link to reset your password';
    h.textContent = '☁ Check your email';
    body.innerHTML = `<p>We sent ${what} to <b>${esc(pendingEmail)}</b>.</p>
      <p class="sync-meta">Open it on this device. It can take a minute, so look in Spam and Promotions too.</p>
      <p class="sync-meta">Wrong address? <button class="sync-link plain" type="button" data-act="${mode === 'sent-confirm' ? 'to-register' : 'to-forgot'}">Change it</button>
      ${mode === 'sent-confirm' ? ' · <button class="sync-link plain" type="button" data-act="resend">Resend the email</button>' : ''}</p>${MSG}`;
  }else{
    mode = 'login';
    h.textContent = '☁ Log in';
    body.innerHTML = `<p>Log in to keep your saved quotes on all your devices.</p>
      <form class="sync-form" data-form="login">
      ${field('syncEmail', 'email', 'Email', 'email', `value="${esc(pendingEmail || get(M.email) || '')}" placeholder="you@example.com"`)}
      ${field('syncPass', 'password', 'Password', 'current-password')}
      <button class="btn primary" type="submit">Log in</button></form>
      <p class="sync-meta"><button class="sync-link plain" type="button" data-act="to-forgot">Forgot password?</button></p>
      <p class="sync-meta">New here? <button class="sync-link plain" type="button" data-act="to-register">Create an account</button></p>${MSG}`;
  }
}
function say(t, err){ const m = dlg && dlg.querySelector('.sync-msg'); if(m){ m.textContent = t; m.classList.toggle('err', !!err); } }
function show(m){ mode = m; render(); const f = dlg.querySelector('input:not([value]),input[value=""]') || dlg.querySelector('input'); if(f) try{ f.focus(); }catch{} }
async function loadMe(){
  if(!token()) return;
  const r = await api('/account/me').catch(() => null);
  if(r && r.ok){ hasPassword = !!r.data.has_password; if(mode === 'account') render(); }
}
function openDialog(m){
  if(!dlg) return;
  mode = typeof m === 'string' ? m : (token() ? 'account' : 'login');
  render();
  if(!dlg.open){ if(typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', ''); }
  if(token()) loadMe();
}
const validEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const errText = (r, fallback) => (r && r.data && r.data.error && r.data.error.message) || fallback;
const OFFLINE = 'Could not reach the archive server. Please try again in a minute.';

async function submitForm(kind, form){
  const v = id => ((form.querySelector('#' + id) || {}).value || '');
  const email = v('syncEmail').trim();
  if(form.querySelector('#syncEmail') && !validEmail(email)){ say('Please enter a valid email address.', true); return; }
  const b = form.querySelector('button[type=submit]'); b.disabled = true; say(kind === 'login' ? 'Logging in…' : 'Please wait…');
  try{
    if(kind === 'login'){
      const r = await api('/account/password-login', {method: 'POST', body: {email, password: v('syncPass')}});
      if(r.ok){ dlg.close(); await startSession(r.data, 'Logged in'); return; }
      if(r.status === 403){ pendingEmail = email; mode = 'sent-confirm'; render(); say(errText(r, 'Please confirm your email first.'), true); return; }
      say(errText(r, 'Could not log in. Please try again.'), true);
    }else if(kind === 'register'){
      const r = await api('/account/register', {method: 'POST', body: {email, password: v('syncPass')}});
      if(r.ok){ pendingEmail = email; set(M.email, email); show('sent-confirm'); return; }
      say(errText(r, 'Could not create the account. Please try again.'), true);
    }else if(kind === 'forgot'){
      const r = await api('/account/forgot', {method: 'POST', body: {email}});
      if(r.ok){ pendingEmail = email; set(M.email, email); show('sent-reset'); return; }
      say(errText(r, 'Could not send the email. Please try again.'), true);
    }else if(kind === 'reset'){
      const r = await api('/account/reset', {method: 'POST', body: {token: resetToken, password: v('syncNew')}});
      if(r.ok){ resetToken = null; hasPassword = true; dlg.close(); await startSession(r.data, 'Password saved', 'You are logged in. Syncing your saved items…'); return; }
      say(errText(r, 'Could not save the password. Please try again.'), true);
      if(r.status === 400 && /expired|used/.test(errText(r, ''))){ resetToken = null; setTimeout(() => show('forgot'), 2500); }
    }else if(kind === 'password'){
      const r = await api('/account/password', {method: 'POST', body: {current_password: v('syncCur'), new_password: v('syncNew')}});
      if(r.ok){ hasPassword = true; show('account'); say('Password saved.'); return; }
      say(errText(r, 'Could not save the password. Please try again.'), true);
    }
  }catch{ say(OFFLINE, true); }
  finally{ b.disabled = false; }
}

function buildUI(){
  const css = document.createElement('style');
  css.textContent = `.sync-dialog{border:1px solid rgba(224,168,63,.35);border-radius:16px;background:#141a2c;color:#e8e4d8;max-width:440px;width:calc(100% - 32px);padding:22px}
  .sync-dialog::backdrop{background:rgba(5,7,14,.65)}
  .sync-dialog h2{font-family:'Fraunces',Georgia,serif;font-weight:600;margin:0 0 10px;font-size:1.4rem;padding-right:28px}
  .sync-close{position:absolute;top:12px;right:14px;background:none;border:0;color:inherit;font-size:1.2rem;cursor:pointer}
  .sync-form{display:flex;flex-direction:column;gap:6px;margin:12px 0}
  .sync-label{font-size:.85rem;color:#c9c2ae;margin-top:4px}
  .sync-form input{background:rgba(255,255,255,.06);color:inherit;border:1px solid rgba(224,168,63,.3);border-radius:9px;padding:10px 12px;font:inherit;min-height:42px}
  .sync-form .btn[type=submit]{margin-top:8px;align-self:flex-start}
  .sync-row{display:flex;gap:10px;flex-wrap:wrap;margin:14px 0}
  .sync-meta{font-size:.85rem;color:#a9a391;margin:8px 0} .sync-msg{font-size:.92rem;color:#7fd3a8;min-height:1.2em} .sync-msg.err{color:#f0a08a}
  .sync-link{background:none;border:0;color:#f0a08a;text-decoration:underline;cursor:pointer;font:inherit;padding:0}
  .sync-link.plain{color:#e0a83f}`;
  document.head.appendChild(css);

  dlg = document.createElement('dialog');
  dlg.className = 'sync-dialog'; dlg.setAttribute('aria-labelledby', 'syncTitle');
  dlg.innerHTML = `<button class="sync-close" type="button" aria-label="Close" data-act="close">✕</button><h2 id="syncTitle">☁ Log in</h2><div class="sync-body"></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener('click', async (e) => {
    if(e.target === dlg){ dlg.close(); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if(!act) return;
    const typed = (dlg.querySelector('#syncEmail') || {}).value;
    if(typed) pendingEmail = typed.trim();
    if(act === 'close') dlg.close();
    if(act.startsWith('to-')) show(act.slice(3));
    if(act === 'resend'){
      say('Sending…');
      try{ const r = await api('/account/resend-confirmation', {method: 'POST', body: {email: pendingEmail}});
        say(r.ok ? 'Sent again. Check your inbox and spam folder.' : errText(r, 'Could not send it just now.'), !r.ok); }
      catch{ say(OFFLINE, true); }
    }
    if(act === 'now'){ say('Syncing…'); try{ await upload(); await pull(true); say('All synced.'); }catch{ say(OFFLINE, true); } }
    if(act === 'out'){ try{ await upload(); await api('/account/logout', {method: 'POST'}); }catch{} hasPassword = null; signedOutLocally(); show('login'); toast('☁', 'Logged out', 'Your saved items stay on this device.'); }
    if(act === 'delete'){
      if(!confirm('Delete your account and the synced copy of your saved items from the archive server?\n\nThe items on this device are kept.')) return;
      const r = await api('/account/delete', {method: 'POST'});
      if(r.ok){ hasPassword = null; signedOutLocally(); show('login'); toast('🗑', 'Account deleted', 'The synced copy is gone. Items on this device are kept.'); }
      else say('Could not delete the account just now. Please try again.', true);
    }
  });
  dlg.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.target.closest('form[data-form]');
    if(form) submitForm(form.dataset.form, form);
  });

  btn = document.createElement('button');
  btn.className = 'icon-btn'; btn.type = 'button'; btn.id = 'syncBtn'; btn.hidden = true;
  btn.addEventListener('click', () => openDialog());
  const anchor = document.getElementById('themeBtn');
  if(anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor); else document.body.appendChild(btn);
  render();
}

/* ---------- start ---------- */
buildUI();
const params = new URLSearchParams(location.search);
const linkToken = params.get('signin');
resetToken = params.get('reset');
if(resetToken) dropParam('reset');
(async () => {
  try{
    const s = await api('/account/status', {timeout: 75000});      // the free server can take a minute to wake
    enabled = !!(s.ok && s.data.enabled);
  }catch{ enabled = false; }
  render();
  if(resetToken){ openDialog('reset'); return; }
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

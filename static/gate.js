// Empowerment 決策樹＋《陪跑者／跑者手冊》外殼：登入 → 確認在名單上 → 從 Firebase 讀內容 → 顯示。
// 這個檔案在公開 repo；內容（工具、手冊、PDF）不在這裡，只有登入而且在名單上的同事讀得到（database.rules.json）。
//
// 登入：和感謝牆共用同一個 Firebase 登入（同網站 cholunchang4.github.io、同一個預設 app、同樣存在 IndexedDB），
//       在感謝牆登入過就不用再登入；這裡登出也會登出感謝牆。
// 名單：讀內容 instance 的 /acl/<自己的 Email key>（感謝牆通訊錄 active 同事的鏡像，每小時同步）。
// 內容：/docs/meta（各檔 SHA-256、分塊數）→ /docs/f/<檔> 分塊（gzip＋base64）→ 核對 SHA-256 → 存本機快取（IndexedDB，依 SHA-256）。
//       每次開頁都先問伺服器（名單、meta），確認還在名單上才用快取；被移出名單就清掉快取。
import {
  initializeApp, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged, sendSignInLinkToEmail,
  isSignInWithEmailLink, signInWithEmailLink, signOut, connectAuthEmulator, getIdToken,
} from './vendor/firebase-auth.js';
import { CFG } from './gate-config.js';

const PAGE = document.documentElement.dataset.page;                     // tool | hb | hben | pdf
const Q = new URLSearchParams(location.search);
const PDF = { main: { id: 'pdfmain', name: 'handbook.pdf' }, eco: { id: 'pdfeco', name: 'handbook-自行列印版.pdf' } };
const FILE = PAGE === 'tool' ? 'tool' : PAGE === 'hb' ? 'hb' : PAGE === 'hben' ? 'hben' : (PDF[Q.get('f')] || PDF.main).id;
const EN = PAGE === 'hben' || (PAGE === 'tool' && Q.get('lang') === 'en');
const EMAIL_LS = 'wall_signin_email', SENT_LS = 'wall_signin_sent_at';  // 和感謝牆同一組鍵：兩邊寄的登入信都能接著完成
const RETURN_PARAM = 'empq';                                            // 登入信回來時，原本的 ?lang=en、?from=tool 放在這裡（Firebase 會自己加 lang 參數）
const DB = CFG.emulator ? `http://${CFG.emulator.host}:${CFG.emulator.dbPort}` : CFG.docsDb;
const NS = CFG.emulator ? `&ns=${CFG.instance}` : '';
const T = {
  loading: ['載入中…', 'Loading…'],
  checking: ['確認名單中…', 'Checking access…'],
  dl: ['下載內容中…', 'Downloading…'],
  signin_title: { tool: ['登入 Empowerment 決策樹', 'Sign in to the Empowerment Decision Tree'], hb: ['登入《陪跑者／跑者手冊》', 'Sign in to the Pacer & Runner Handbook'],
    hben: ['登入《陪跑者／跑者手冊》', 'Sign in to the Pacer & Runner Handbook'], pdf: ['登入下載手冊 PDF', 'Sign in to download the handbook PDF'] },
};
const t = (k) => { const v = typeof k === 'string' ? T[k] : k; return EN ? v[1] : v[0]; };

// ---------------------------------------------------------------- 畫面
const $ = (s) => document.querySelector(s);
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'text') e.textContent = v; else if (k === 'class') e.className = v; else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null && c !== false) e.append(c);
  return e;
}
const en = (s) => el('span', { class: 'en', lang: 'en', text: s });
const card = () => $('#gate');
function show({ title, text = [], form = null, alt = [], msg = '', kind = '', busy = false, code = '' }) {
  const c = card();
  const h = el('h1', { id: 'gTitle', tabindex: '-1', text: title });
  const kids = [el('p', { class: 'badge', text: 'RDTW 同事專用・內部網站' }), el('p', { class: 'brand', lang: 'en', text: 'Empowerment Decision Tree' })];
  if (busy) kids.push(el('div', { class: 'spin', 'aria-hidden': 'true' }));
  kids.push(h, el('p', { class: 'text', id: 'gText' }, ...[].concat(text)));
  if (form) kids.push(form);
  kids.push(el('p', { class: 'msg' + (kind ? ' ' + kind : ''), id: 'gMsg', role: 'status', 'aria-live': 'polite', text: msg }));
  if (alt.length) kids.push(el('div', { class: 'alt' }, ...alt));
  if (code) kids.push(el('p', { class: 'code', text: `回報代碼 ${code}` }));
  kids.push(el('p', { class: 'foot', text: '台灣羅氏診斷（RDTW）・Designed by Cholun Chang · 2026' }));
  c.replaceChildren(...kids);
  c.setAttribute('data-state', busy ? 'busy' : form ? 'form' : 'info');
  setTimeout(() => { const i = c.querySelector('input:not([disabled])'); (i || h).focus({ preventScroll: true }); }, 30);
}
const setMsg = (s, kind = '') => { const m = $('#gMsg'); if (m) { m.textContent = s; m.className = 'msg' + (kind ? ' ' + kind : ''); } };
const btn = (text, onClick, cls = 'link') => { const b = el('button', { type: 'button', class: cls, text }); b.addEventListener('click', onClick); return b; };
const mailFrom = () => el('span', {}, CFG.login.mail_from.split('@')[0] + '@', el('wbr'), CFG.login.mail_from.split('@')[1]);

// ---------------------------------------------------------------- Firebase 登入（和感謝牆共用）
let fb = null;
function firebase() {
  if (fb) return fb;
  const app = initializeApp(CFG.web);                                   // 預設 app：和感謝牆同一個登入狀態
  const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  if (CFG.emulator) connectAuthEmulator(auth, `http://${CFG.emulator.host}:${CFG.emulator.authPort}`, { disableWarnings: true });
  fb = { app, auth };
  return fb;
}
export function emailKey(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || /[#$[\]/,]/.test(e)) return null;
  return e.replace(/\./g, ',');
}
export function checkEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!email) return { error: '請輸入你的公司 Email。' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return { error: 'Email 格式好像不太對，請再檢查一次（例如 name@roche.com）。' };
  if (!CFG.login.allowed_domains.includes(email.split('@')[1])) return { error: `請用公司 Email 登入（${CFG.login.allowed_domains.map(d => '@' + d).join('、')}）。` };
  if (!emailKey(email)) return { error: '這個 Email 含有系統不支援的符號，請聯絡 Cholun Chang。' };
  return { email };
}
function friendlyAuthError(e) {
  const c = (e && e.code) || '';
  if (c === 'auth/quota-exceeded') return '今天寄登入信的次數已經到上限，請明天再試。';
  if (c === 'auth/unauthorized-continue-uri' || c === 'auth/unauthorized-domain') return '這個網址還沒加入登入允許清單，請聯絡 Cholun Chang。';
  if (c === 'auth/invalid-email') return 'Email 格式好像不太對，請再檢查一次。';
  if (c === 'auth/too-many-requests') return '嘗試太多次了，請過幾分鐘再試。';
  if (c === 'auth/network-request-failed') return '網路好像斷了，請檢查網路後再試一次。';
  if (c === 'auth/invalid-action-code' || c === 'auth/expired-action-code') return '這個登入連結已經用過或過期了，請重新寄一封登入信。';
  return '登入沒有成功，請重新整理頁面再試一次。';
}
// 登入信的回程網址：原本的查詢字串包進 empq（Firebase 會在後面加 apiKey、oobCode、mode、lang），#錨點照帶
export function continueUrl(loc = location) {
  const u = new URL(loc.origin + loc.pathname);
  const q = new URLSearchParams(loc.search); q.delete(RETURN_PARAM);
  const s = q.toString();
  if (s) u.searchParams.set(RETURN_PARAM, s);
  return u.toString() + loc.hash;
}
// 登入完成後把網址恢復成原本的樣子（拿掉 Firebase 參數，放回 empq 裡的查詢字串）
export function restoredUrl(href) {
  const u = new URL(href);
  const orig = u.searchParams.get(RETURN_PARAM);
  const q = new URLSearchParams(orig || '');
  return u.pathname + (q.toString() ? '?' + q.toString() : '') + u.hash;
}
function cleanUrl() { history.replaceState(null, '', restoredUrl(location.href)); }

function showSendForm(note = '', kind = '') {
  const input = el('input', { id: 'gEmail', type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'off', spellcheck: 'false',
    placeholder: 'name@roche.com', required: true, maxlength: '254', 'aria-describedby': 'gMsg' });
  const submit = el('button', { class: 'btn', type: 'submit', text: '寄登入連結給我' });
  const form = el('form', { novalidate: true }, el('label', { for: 'gEmail', text: '公司 Email' }), input, submit);
  show({ title: t(T.signin_title[PAGE]), form, msg: note, kind,
    text: ['輸入公司 Email，我們會寄一封登入信給你。點信裡的連結就能登入，不用密碼。', EN ? en('Enter your company email. We will send you a sign-in link — no password needed.') : null],
    alt: [el('div', { class: 'trust' },
      el('p', { text: '只開放 RDTW 同事（和感謝牆同一份名單）。在感謝牆登入過的話，這裡會自動登入。' }),
      el('p', {}, '登入信的寄件人是 ', mailFrom(), '。我們不會問你的密碼。'))] });
  try { input.value = localStorage.getItem(EMAIL_LS) || ''; } catch (e) { /* 無痕模式 */ }
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const r = checkEmail(input.value);
    if (r.error) { setMsg(r.error, 'err'); input.focus(); return; }
    let last = 0; try { last = Number(localStorage.getItem(SENT_LS) || 0); } catch (e) { /* 忽略 */ }
    try { if (localStorage.getItem(EMAIL_LS) === r.email && Date.now() - last < CFG.login.resend_cooldown_sec * 1000) { showSent(r.email); return; } } catch (e) { /* 忽略 */ }
    submit.disabled = true; setMsg('寄送中…');
    try {
      await sendSignInLinkToEmail(firebase().auth, r.email, { url: continueUrl(), handleCodeInApp: true });
      try { localStorage.setItem(EMAIL_LS, r.email); localStorage.setItem(SENT_LS, String(Date.now())); } catch (e) { /* 無痕模式 */ }
      showSent(r.email);
    } catch (e) { submit.disabled = false; setMsg(friendlyAuthError(e), 'err'); }
  });
}
let resendTimer = null;
function showSent(email) {
  const resend = btn('', () => { try { localStorage.removeItem(SENT_LS); } catch (e) { /* 忽略 */ } showSendForm(); $('#gEmail').value = email; $('form').requestSubmit(); });
  show({ title: '登入信寄出了', text: ['已寄到 ', el('b', { text: email }), '。打開信、點裡面的連結就能登入。', EN ? en('Check your inbox (and junk folder) and tap the link.') : null],
    alt: [el('div', { class: 'note', role: 'note' },
      el('h2', { text: '收件匣沒看到？請先找「垃圾郵件」匣' }),
      el('dl', {}, el('dt', { text: '寄件人' }), el('dd', {}, mailFrom()), el('dt', { text: '主旨' }), el('dd', { text: '「Sign in to …」，前面可能多了「[Sender Not Verified]」' })),
      el('p', { text: '這是公司信箱對外部寄件服務的自動標示。用手機郵件 App 打開也可以；它要你再輸入一次 Email 時，輸入同一個就好。' })),
    resend, btn('換一個 Email', () => { try { localStorage.removeItem(SENT_LS); } catch (e) { /* 忽略 */ } showSendForm(); })] });
  const tick = () => {
    let last = 0; try { last = Number(localStorage.getItem(SENT_LS) || 0); } catch (e) { /* 忽略 */ }
    const left = Math.ceil((CFG.login.resend_cooldown_sec * 1000 - (Date.now() - last)) / 1000);
    resend.disabled = left > 0; resend.textContent = left > 0 ? `沒收到？${left} 秒後可以重寄` : '沒收到？重寄一封';
    if (left <= 0) clearInterval(resendTimer);
  };
  clearInterval(resendTimer); resendTimer = setInterval(tick, 1000); tick();
}
function askEmailForLink(note = '') {
  return new Promise((resolve) => {
    const input = el('input', { id: 'gEmail', type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'off', spellcheck: 'false', required: true, maxlength: '254' });
    const form = el('form', { novalidate: true }, el('label', { for: 'gEmail', text: '公司 Email' }), input, el('button', { class: 'btn', type: 'submit', text: '完成登入' }));
    show({ title: '再確認一次 Email', form, msg: note, kind: note ? 'err' : '', text: '你是在另一個瀏覽器（或郵件 App）打開登入連結的。請輸入收到這封信的 Email，就能完成登入。',
      alt: [btn('重新寄一封登入信', () => { cleanUrl(); resolve(null); })] });
    form.addEventListener('submit', (ev) => { ev.preventDefault(); const r = checkEmail(input.value); if (r.error) { setMsg(r.error, 'err'); return; } resolve(r.email); });
  });
}
async function completeLinkSignIn(auth) {
  let email = null; try { email = localStorage.getItem(EMAIL_LS); } catch (e) { email = null; }
  let note = '';
  for (let i = 0; i < 5; i++) {
    if (!email) { email = await askEmailForLink(note); if (!email) return ''; }
    show({ title: '登入中…', text: '正在確認登入連結。', busy: true });
    try {
      await signInWithEmailLink(auth, email, location.href);
      try { localStorage.removeItem(SENT_LS); localStorage.setItem(EMAIL_LS, email); } catch (e) { /* 忽略 */ }
      cleanUrl();
      return null;
    } catch (e) {
      const c = (e && e.code) || '';
      if (c === 'auth/invalid-email' || c === 'auth/missing-email') { email = null; note = '這個 Email 和收到登入信的信箱不一樣，請再確認一次。'; continue; }
      cleanUrl();
      return friendlyAuthError(e);
    }
  }
  return '';
}
const firstUser = (auth) => new Promise((res) => { const off = onAuthStateChanged(auth, (u) => { off(); res(u); }); });
const nextUser = (auth) => new Promise((res) => { const off = onAuthStateChanged(auth, (u) => { if (u) { off(); res(u); } }); });

async function switchAccount() { try { await signOut(firebase().auth); } catch (e) { /* 忽略 */ } await cacheClear(); location.reload(); }
function showNotOpen(email) {
  show({ title: '尚未開通', text: [el('b', { text: email }), ' 尚未開通，請聯絡 Cholun Chang。', en('Not activated yet. Please contact Cholun Chang.')],
    alt: [el('p', { class: 'trust', text: '這裡和感謝牆用同一份 RDTW 通訊錄。名單更新後，最慢約 1 小時就能進來。' }),
      btn('換一個 Email 登入', switchAccount, 'btn secondary'), btn('已經開通了？重新整理', () => location.reload())] });
  card().setAttribute('data-state', 'notopen');
}
function showError(title, text, code) {
  show({ title, text, code, alt: [btn('再試一次', () => location.reload(), 'btn'), btn('換一個 Email 登入', switchAccount)] });
  card().setAttribute('data-state', 'error');
}

// ---------------------------------------------------------------- 讀內容（REST）
class HttpErr extends Error { constructor(status, where) { super(`${where}-http-${status}`); this.status = status; this.code = `${where}-http-${status}`; } }
async function rest(path, token, where, { timeout = 30000, onProgress = null, expect = 0 } = {}) {
  const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    let r;
    try { r = await fetch(`${DB}/${path}.json?auth=${encodeURIComponent(token)}${NS}`, { signal: ctl.signal, cache: 'no-store', credentials: 'omit' }); }
    catch (e) { const err = new Error(ctl.signal.aborted ? `${where}-timeout` : `${where}-network`); err.code = err.message; throw err; }
    if (!r.ok) throw new HttpErr(r.status, where);
    if (!onProgress || !r.body) return await r.json();
    const reader = r.body.getReader(); const parts = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onProgress(got, expect); }
    return JSON.parse(new TextDecoder().decode(await new Blob(parts).arrayBuffer()));
  } finally { clearTimeout(timer); }
}
function b64ToBytes(s) { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function gunzip(bytes) {
  if (typeof DecompressionStream !== 'function') { const e = new Error('browser-old'); e.code = 'browser-old'; throw e; }
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
async function sha256hex(bytes) { const d = await crypto.subtle.digest('SHA-256', bytes); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join(''); }

// 本機快取（IndexedDB）：key＝檔名代號，值＝{ sha, bytes }。讀寫失敗或卡住（8 秒）就當沒有快取
const IDB = 'empdocs-cache';
function idb(mode, fn) {
  return new Promise((resolve) => {
    let done = false; const fin = (v) => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => fin(null), 8000);
    try {
      const rq = indexedDB.open(IDB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('f');
      rq.onerror = () => fin(null);
      rq.onsuccess = () => { try { const tx = rq.result.transaction('f', mode); const out = fn(tx.objectStore('f')); tx.oncomplete = () => { rq.result.close(); fin(out && 'result' in out ? out.result : true); }; tx.onerror = () => fin(null); } catch (e) { fin(null); } };
    } catch (e) { fin(null); }
  });
}
const cacheGet = (id) => idb('readonly', (s) => s.get(id));
const cachePut = (id, v) => idb('readwrite', (s) => s.put(v, id));
const cacheClear = () => idb('readwrite', (s) => s.clear());

async function loadFile(id, info, token) {
  const hit = await cacheGet(id);
  if (hit && hit.sha === info.sha256 && hit.bytes) return new Uint8Array(hit.bytes);
  const big = info.gz > 1500000;
  show({ title: t('dl'), busy: !big, text: big ? [`約 ${(info.b64 / 1048576).toFixed(1)} MB，手機網路可能要一點時間。`] : [],
    alt: big ? [el('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': '下載進度' }, el('i'))] : [] });
  const bar = card().querySelector('.bar'), fill = bar && bar.firstChild;
  const obj = await rest(`docs/f/${id}`, token, 'file', { timeout: 180000, expect: info.b64,
    onProgress: fill ? (got, exp) => { const p = Math.min(100, Math.round(got / (exp || 1) * 100)); fill.style.width = p + '%'; bar.setAttribute('aria-valuenow', String(p)); setMsg(`${p}%`); } : null });
  const keys = Object.keys(obj || {}).filter(k => /^c\d{3}$/.test(k)).sort();
  if (keys.length !== info.chunks) { const e = new Error('file-incomplete'); e.code = 'file-incomplete'; throw e; }
  const parts = keys.map(k => b64ToBytes(obj[k]));
  const gz = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let off = 0; for (const p of parts) { gz.set(p, off); off += p.length; }
  const raw = await gunzip(gz);
  if (await sha256hex(raw) !== info.sha256) { const e = new Error('hash-mismatch'); e.code = 'hash-mismatch'; throw e; }
  await cachePut(id, { sha: info.sha256, bytes: raw.buffer, at: Date.now() });
  return raw;
}

function renderHtml(bytes) {
  const html = new TextDecoder().decode(bytes);
  document.open(); document.write(html); document.close();
  // 錨點：document.write 換掉整頁後瀏覽器不會自己捲到 #章節，這裡補上
  const go = () => { if (!location.hash) return; let id = location.hash.slice(1); try { id = decodeURIComponent(id); } catch (e) { /* 原樣 */ } const n = document.getElementById(id); if (n) n.scrollIntoView(); };
  if (document.readyState === 'complete') setTimeout(go, 50); else window.addEventListener('load', () => setTimeout(go, 50), { once: true });
}
function renderPdf(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const dl = el('a', { class: 'btn', href: url, download: name, id: 'pdfDownload', text: '下載 PDF' });
  const open = el('a', { class: 'btn secondary', href: url, id: 'pdfOpen', text: '直接開啟' });
  const back = el('a', { class: 'link', href: 'handbook.html', text: '回到手冊網頁版' });
  show({ title: 'PDF 準備好了', text: [`${name}（${(bytes.length / 1048576).toFixed(1)} MB）`, en('Your PDF is ready.')], alt: [dl, open, back] });
  card().setAttribute('data-state', 'pdf');
}

// ---------------------------------------------------------------- 主流程
async function main() {
  show({ title: t('loading'), busy: true });
  const { auth } = firebase();
  const linkProblem = isSignInWithEmailLink(auth, location.href) ? await completeLinkSignIn(auth) : null;
  let user = await firstUser(auth);
  if (!user) { showSendForm(linkProblem || '', linkProblem ? 'err' : ''); user = await nextUser(auth); }
  const email = String(user.email || '').toLowerCase();
  const ek = emailKey(email);
  if (!ek || !user.emailVerified) { showNotOpen(email || '（沒有 Email 的帳號）'); return; }
  show({ title: t('checking'), busy: true });
  let token = await getIdToken(user);
  let ok;
  try { ok = await rest(`acl/${ek}`, token, 'acl', { timeout: 20000 }); }
  catch (e) {
    if (e.status === 401 || e.status === 403) {            // 權杖過期：換新的再試一次
      try { token = await getIdToken(user, true); ok = await rest(`acl/${ek}`, token, 'acl', { timeout: 20000 }); }
      catch (e2) { showError('登入狀態過期了', '請按「換一個 Email 登入」重新登入。', e2.code || 'acl'); return; }
    } else { showError('暫時連不上', '網路好像不太穩，請稍後再試。', e.code || 'acl'); return; }
  }
  if (ok !== true) { await cacheClear(); showNotOpen(email); return; }
  let meta;
  try { meta = await rest('docs/meta', token, 'meta', { timeout: 30000 }); }
  catch (e) { if (e.status === 401 || e.status === 403) { await cacheClear(); showNotOpen(email); return; } showError('暫時連不上', '網路好像不太穩，請稍後再試。', e.code || 'meta'); return; }
  const info = meta && meta.files && meta.files[FILE];
  if (!info) { showError('內容還沒準備好', '請稍後再試，或聯絡 Cholun Chang。', 'meta-empty'); return; }
  let bytes;
  try { bytes = await loadFile(FILE, info, token); }
  catch (e) {
    if (e.status === 401 || e.status === 403) { await cacheClear(); showNotOpen(email); return; }
    const code = e.code || 'file';
    if (code === 'browser-old') { showError('瀏覽器版本太舊', '請更新瀏覽器（Chrome、Edge、Safari 16.4 以上）後再打開。', code); return; }
    showError('內容沒有下載完整', '請再試一次；手機網路不穩時，可以換到 Wi-Fi。', code); return;
  }
  if (PAGE === 'pdf') renderPdf(bytes, (PDF[Q.get('f')] || PDF.main).name);
  else renderHtml(bytes);
}
main().catch((e) => showError('發生錯誤', '請重新整理頁面再試一次。', (e && e.code) || 'crash'));

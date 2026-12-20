'use strict';
// واجهة LIMS — واجهة واحدة للنسختين (أونلاين عبر Apps Script / محليًا عبر Node)

const CFG = window.LIMS_CONFIG || { backend: 'node', apiUrl: '/api' };
const BASE = location.pathname.replace(/[^/]*$/, '');
const S = {
  token: localStorage.getItem('lims_token') || '',
  adminToken: localStorage.getItem('lims_admin_token') || '',
  lang: localStorage.getItem('lims_lang') || 'ar',
  me: null, settings: {}, meta: null, pub: null, kpi: null,
};
const charts = [];

// ---------------- أدوات ----------------
const t = (k) => { const d = I18N[S.lang] || I18N.ar; return d[k] !== undefined ? d[k] : (I18N.ar[k] !== undefined ? I18N.ar[k] : k); };
const esc = (v) => (v == null ? '' : String(v)).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const en = () => S.lang === 'en';
const nm = (o, base = 'name') => (o ? (en() ? (o[base + '_en'] || o[base + '_ar'] || o[base]) : (o[base + '_ar'] || o[base] || o[base + '_en'])) : '');
const pname = (s) => (en() ? s.product_name_en : s.product_name_ar);
const cname = (s) => (en() ? (s.customer_name_en || s.customer_name) : s.customer_name);
const uname = (u) => (u ? (en() ? (u.full_name_en || u.full_name) : u.full_name) : '');
const p2 = (n) => String(n).padStart(2, '0');
function fmtDate(iso, time = true) {
  if (!iso) return '—';
  const s = String(iso); const d = s.length === 10 ? new Date(s + 'T12:00:00') : new Date(s);
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}` + (time && s.length > 10 ? ` ${p2(d.getHours())}:${p2(d.getMinutes())}` : '');
}
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
function toNum(v) {
  const s = String(v).trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٫,]/g, '.');
  return /^[-+]?\d*\.?\d+$/.test(s) ? Number(s) : null;
}
const STATUS_STYLE = { received: ['bg-blue', 'inbox'], testing: ['bg-teal', 'flask-conical'], submitted: ['bg-amber', 'badge-check'], approved: ['bg-violet', 'shield-check'], closed: ['bg-green', 'circle-check'] };
const ROLE_STYLE = { admin: 'bg-violet', reception: 'bg-blue', chemist: 'bg-teal', lab_head: 'bg-amber', conformity: 'bg-pink' };
const statusBadge = (st) => { const s = STATUS_STYLE[st] || ['bg-blue', 'info']; return `<span class="badge ${s[0]}">${icon(s[1], 13)} ${esc(t('st_' + st))}</span>`; };
const verdictBadge = (v) => (v === 'C' ? `<span class="badge bg-green">${icon('circle-check', 13)} ${t('v_C')}</span>` : v === 'NC' ? `<span class="badge bg-red">${icon('circle-x', 13)} ${t('v_NC')}</span>` : '<span class="muted">—</span>');
const roleBadge = (r) => `<span class="badge ${ROLE_STYLE[r] || 'bg-blue'}">${esc(t('role_' + r))}</span>`;
const has = (...roles) => S.me && roles.includes(S.me.role);
function limitsText(r) {
  if (r.kind === 'pass_fail') return t('pass') + ' / ' + t('fail');
  const u = r.unit ? ' ' + r.unit : '';
  if (r.min_value != null && r.max_value != null) return `${r.min_value} – ${r.max_value}${u}`;
  if (r.min_value != null) return `≥ ${r.min_value}${u}`;
  if (r.max_value != null) return `≤ ${r.max_value}${u}`;
  return '—';
}
function judge(r, val) {
  if (val === '' || val == null) return '';
  if (r.kind === 'pass_fail') return val === 'pass' ? 'C' : 'NC';
  const v = toNum(val); if (v == null) return '?';
  if (r.min_value != null && v < r.min_value) return 'NC';
  if (r.max_value != null && v > r.max_value) return 'NC';
  return 'C';
}
function errMsg(e) {
  const code = String(e && e.message || e);
  const [k, extra] = code.split(':');
  const m = t('err_' + k);
  return m === 'err_' + k ? code : m + (extra || '');
}

// ---------------- الاتصال بالخادم ----------------
let loading = 0;
function setLoading(d) {
  loading += d;
  let el = document.getElementById('loader');
  if (loading > 0 && !el) { el = document.createElement('div'); el.id = 'loader'; el.className = 'loader'; document.body.appendChild(el); }
  if (loading <= 0 && el) { el.remove(); loading = 0; }
}
async function api(action, payload) {
  setLoading(1);
  try {
    let res;
    try {
      res = await fetch(CFG.apiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, token: S.token, payload: payload || {} }), redirect: 'follow' });
    } catch { throw new Error('network'); }
    let data;
    try { data = await res.json(); } catch { throw new Error('network'); }
    if (!data.ok) {
      if (data.status === 401 && action !== 'login') { logoutLocal(); }
      throw new Error(data.error || 'server_error');
    }
    return data.data;
  } finally { setLoading(-1); }
}
function saveTokens() {
  S.token ? localStorage.setItem('lims_token', S.token) : localStorage.removeItem('lims_token');
  S.adminToken ? localStorage.setItem('lims_admin_token', S.adminToken) : localStorage.removeItem('lims_admin_token');
}
function logoutLocal() { S.token = ''; S.adminToken = ''; S.me = null; saveTokens(); if (location.hash !== '#/login') location.hash = '#/login'; }

// ---------------- واجهة عامة ----------------
function toast(msg, err = false) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.className = 'toast' + (err ? ' err' : '');
  el.innerHTML = icon(err ? 'triangle-alert' : 'circle-check', 18) + ' <span></span>';
  el.querySelector('span').textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { el.hidden = true; }, err ? 5000 : 2600);
}
function modal(html) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
  return { el: bg.querySelector('.modal'), close };
}
function formData(form) {
  const o = {};
  for (const el of form.elements) { if (!el.name) continue; if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; } else o[el.name] = el.type === 'checkbox' ? el.checked : el.value; }
  return o;
}
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    try { await fn(formData(form), form); } catch (err) { toast(errMsg(err), true); } finally { if (btn) btn.disabled = false; }
  });
}
async function runBtn(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (err) { toast(errMsg(err), true); } finally { btn.disabled = false; }
}
function applyLang() {
  document.documentElement.lang = S.lang;
  document.documentElement.dir = S.lang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('app_name');
}
function toggleLang() { S.lang = S.lang === 'ar' ? 'en' : 'ar'; localStorage.setItem('lims_lang', S.lang); applyLang(); render(); }
const $c = () => document.getElementById('content');
async function getMeta(force) { if (!S.meta || force) S.meta = await api('meta'); S.settings = S.meta.settings; return S.meta; }

// ---------------- مراحل العينة ----------------
function stages(s, events, showVerdict) {
  const ev = (a) => (events || []).filter((e) => e.action === a);
  const last = (a) => { const l = ev(a); return l[l.length - 1]; };
  const who = (e) => (e ? `${esc(en() ? e.user_en : e.user)}<br><span class="num">${fmtDate(e.at)}</span>` : '');
  const st = s.status;
  const order = ['received', 'testing', 'submitted', 'approved', 'closed'];
  const idx = order.indexOf(st);
  const out = [
    { key: 'received', icon: 'inbox', state: 'done', sub: who(ev('received')[0]) },
    { key: 'testing', icon: 'flask-conical', state: idx >= 2 ? 'done' : (st === 'testing' && s.return_note ? 'returned' : 'current'),
      sub: idx >= 2 ? who(last('submitted')) : (s.return_note ? `${icon('undo-2', 12)} ${esc(t('returned'))}` : esc(t('st_' + st))) },
    { key: 'approval', icon: 'badge-check', state: idx >= 3 ? 'done' : (idx === 2 ? 'current' : ''), sub: idx >= 3 ? who(last('approved')) : '' },
    { key: 'conformity', icon: 'shield-check', state: idx >= 4 ? 'done' : (idx === 3 ? 'current' : ''), sub: idx >= 4 ? who(last('conformity_received')) : '' },
  ];
  if (showVerdict && s.verdict === 'NC') {
    out.push({ key: 'contact', icon: 'phone', state: s.contact_done ? 'done' : 'alert', sub: s.contact_done ? who(last('contacted')) : esc(t('v_NC')) });
  }
  return out;
}
function stepperHtml(list) {
  return `<div class="stepper">${list.map((x) => `<div class="step ${x.state}">
    <div class="dot">${icon(x.state === 'done' ? 'check' : x.icon, 20)}</div>
    <div class="t">${esc(t('stage_' + x.key))}</div><div class="s">${x.sub || '&nbsp;'}</div></div>`).join('')}</div>`;
}
function miniSteps(s) {
  const st = s.status; const idx = ['received', 'testing', 'submitted', 'approved', 'closed'].indexOf(st);
  const dots = [0, 1, 2, 3].map((i) => {
    if (i === 0 || idx > i) return 'd';
    if (i === 1 && idx <= 1) return s.return_note ? 'r' : 'c';
    if (i === idx - 0 && i >= 2) return 'c';
    if (i === 3 && idx === 4) return 'd';
    return '';
  });
  if (idx === 4) dots[3] = 'd';
  let h = '';
  dots.forEach((d, i) => { if (i) h += `<b class="${dots[i - 1] === 'd' && (d === 'd' || d) ? 'd' : ''}"></b>`; h += `<i class="${d}"></i>`; });
  if (s.verdict === 'NC') h += `<b class="${idx >= 3 ? 'd' : ''}"></b><i class="${s.contact_done ? 'd' : 'x'}"></i>`;
  return `<span class="mini-steps" title="${esc(t('st_' + st))}">${h}</span>`;
}

// ---------------- الإطار ----------------
function navItems() {
  const r = S.me.role;
  const k = S.kpi || {};
  const items = [['#/', 'layout-dashboard', 'nav_dashboard']];
  if (['reception', 'admin'].includes(r)) items.push(['#/new', 'plus', 'nav_new']);
  if (['chemist', 'lab_head', 'conformity', 'admin'].includes(r)) {
    const n = r === 'chemist' ? k.inLab : r === 'lab_head' ? k.awaitingApproval : r === 'conformity' ? (k.awaitingConformity || 0) + (k.ncNoContact || 0) : null;
    items.push(['#/queue', 'list-checks', 'nav_queue', n]);
  }
  items.push(['#/samples', 'beaker', 'nav_samples']);
  if (['admin', 'lab_head'].includes(r)) items.push(['#/audit', 'history', 'nav_audit']);
  if (r === 'admin') {
    items.push(['cap', '', 'nav_admin']);
    items.push(['#/admin/users', 'users', 'nav_users'], ['#/admin/companies', 'building-2', 'nav_companies'], ['#/admin/products', 'package', 'nav_products'], ['#/admin/settings', 'settings', 'nav_settings']);
  } else if (r === 'reception') items.push(['#/admin/companies', 'building-2', 'nav_companies']);
  items.push(['cap', '', '']);
  items.push(['#/account', 'user', 'nav_account']);
  return items;
}
function shell(hpath) {
  const app = document.getElementById('app');
  const labName = en() ? S.settings.lab_name_en : S.settings.lab_name_ar;
  const trial = S.settings.trial_mode === '1';
  const imp = S.me.acting_as;
  const canSwitch = S.me.role === 'admin' || imp;
  const active = (h) => (h === '#/' ? hpath === '#/' : hpath.indexOf(h) === 0);
  app.innerHTML = `
  <div class="shell">
    <aside class="side no-print">
      <div class="brand"><div class="logo">${icon('flask-conical', 22)}</div><div><b>${esc(t('app_short'))}</b><small>${esc(labName || t('app_name'))}</small></div></div>
      ${navItems().map(([h, ic, k, n]) => h === 'cap' ? `<div class="cap">${esc(k ? t(k) : '')}</div>`
        : `<a href="${h}" class="${active(h) ? 'active' : ''}">${icon(ic, 18)}<span>${esc(t(k))}</span>${n ? `<span class="count">${n}</span>` : ''}</a>`).join('')}
    </aside>
    <div class="main">
      ${imp ? `<div class="imp-bar no-print">${icon('user-cog', 18)} ${esc(t('impersonating'))}: <b>${esc(uname(S.me))}</b> (${esc(t('role_' + S.me.role))})
        <span class="spacer"></span><button class="btn-sm" id="backAdmin">${icon('undo-2', 15)} ${esc(t('back_to_admin'))}</button></div>` : ''}
      <header class="topbar no-print">
        <span class="title">${esc(labName || '')}</span>
        ${trial ? `<span class="trial-ribbon">${icon('sparkles', 12)} ${esc(t('trial'))}</span>` : ''}
        <span class="spacer"></span>
        ${canSwitch ? `<button class="btn-sm" id="switchUser">${icon('arrow-left-right', 15)} ${esc(t('switch_user'))}</button>` : ''}
        <button class="btn-sm" id="langBtn" title="Language">${icon('languages', 15)} ${esc(t('lang_switch'))}</button>
        <div class="chip-user"><div><div style="font-weight:600;font-size:.86rem">${esc(uname(S.me))}</div><div class="r">${esc(t('role_' + S.me.role))}</div></div>
          <div class="avatar">${esc(uname(S.me).trim().charAt(0))}</div></div>
        <button class="btn-sm" id="logoutBtn" title="${esc(t('logout'))}">${icon('log-out', 15)}</button>
      </header>
      <section class="content" id="content"></section>
    </div>
  </div>`;
  document.getElementById('langBtn').onclick = toggleLang;
  document.getElementById('logoutBtn').onclick = async () => { try { await api('logout'); } catch { /* */ } logoutLocal(); };
  const b = document.getElementById('backAdmin');
  if (b) b.onclick = async () => { S.token = S.adminToken; S.adminToken = ''; saveTokens(); S.me = null; location.hash = '#/'; render(); };
  const sw = document.getElementById('switchUser');
  if (sw) sw.onclick = switchUserModal;
}
async function switchUserModal() {
  const { users } = await api('impersonationTargets');
  const m = modal(`<div class="row" style="margin-bottom:1rem"><h2 style="margin:0">${icon('arrow-left-right')} ${esc(t('switch_user'))}</h2><span class="spacer"></span><button data-close>${icon('x', 16)}</button></div>
    <div class="grid" style="gap:.5rem">${users.map((u) => `<button class="task" data-uid="${u.id}" style="width:100%;border:1px solid var(--line)">
      <div class="avatar">${esc(uname(u).charAt(0))}</div><div style="text-align:start"><div>${esc(uname(u))}</div><div class="small muted num">${esc(u.username)}</div></div>
      <span class="spacer"></span>${roleBadge(u.role)}</button>`).join('')}</div>`);
  m.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-uid]'); if (!b) return;
    await runBtn(b, async () => { await impersonate(Number(b.dataset.uid)); m.close(); });
  });
}
async function impersonate(uid) {
  const r = await api('impersonate', { user_id: uid });
  if (!S.adminToken) S.adminToken = S.token;
  S.token = r.token;
  if (!r.user.acting_as) { S.token = S.adminToken; S.adminToken = ''; }
  saveTokens(); S.me = null; S.kpi = null;
  location.hash = '#/'; render();
}

// ---------------- الموجّه ----------------
const ROUTES = [
  [/^#\/login$/, pageLogin, null],
  [/^#\/?$/, pageDashboard, '*'],
  [/^#\/samples$/, pageSamples, '*'],
  [/^#\/new$/, pageNew, ['reception', 'admin']],
  [/^#\/s\/(\d+)$/, pageSample, '*'],
  [/^#\/queue$/, pageQueue, ['chemist', 'lab_head', 'conformity', 'admin']],
  [/^#\/report\/(\d+)$/, pageReport, ['conformity', 'admin']],
  [/^#\/label\/(\d+)$/, pageLabel, ['reception', 'admin']],
  [/^#\/admin\/users$/, pageUsers, ['admin']],
  [/^#\/admin\/companies$/, pageCompanies, ['admin', 'reception']],
  [/^#\/admin\/products$/, pageProducts, ['admin']],
  [/^#\/admin\/settings$/, pageSettings, ['admin']],
  [/^#\/audit$/, pageAudit, ['admin', 'lab_head']],
  [/^#\/account$/, pageAccount, '*'],
];
async function render() {
  applyLang();
  const [hpath, qs] = (location.hash || '#/').split('?');
  const params = new URLSearchParams(qs || '');
  charts.splice(0).forEach((c) => c.destroy());
  if (hpath === '#/login' || !S.token) {
    if (hpath !== '#/login') { location.hash = '#/login'; return; }
    return pageLogin();
  }
  if (!S.me) {
    try { const r = await api('me'); S.me = r.user; S.settings = r.settings; } catch (e) { if (!S.token) return; document.getElementById('app').innerHTML = `<div class="content"><div class="alert bad">${esc(errMsg(e))}</div></div>`; return; }
  }
  const route = ROUTES.find(([re]) => re.test(hpath));
  if (!route) { location.hash = '#/'; return; }
  shell(hpath);
  if (route[2] !== '*' && route[2] && !route[2].includes(S.me.role)) { $c().innerHTML = `<div class="alert bad">${icon('lock')} ${esc(t('no_permission'))}</div>`; return; }
  $c().innerHTML = `<div class="empty">${esc(t('loading'))}</div>`;
  try { await route[1](hpath.match(route[0]), params); }
  catch (e) { $c().innerHTML = `<div class="alert bad">${icon('triangle-alert')} ${esc(errMsg(e))}</div>`; }
}
window.addEventListener('hashchange', render);
window.addEventListener('DOMContentLoaded', render);

// ======================= الصفحات =======================

async function pageLogin() {
  const app = document.getElementById('app');
  app.innerHTML = `
  <div class="login-page">
    <div class="login-art">
      <div class="orb" style="width:340px;height:340px;background:#34d3c4;top:-120px;inset-inline-end:-80px"></div>
      <div class="orb" style="width:260px;height:260px;background:#7c4dff;bottom:-90px;inset-inline-start:-60px"></div>
      <div class="brand" style="padding:0 0 2rem"><div class="logo">${icon('flask-conical', 24)}</div><div><b style="font-size:1.2rem">LIMS</b><small id="labNm"></small></div></div>
      <h1>${esc(t('app_name'))}</h1>
      <p>${esc(t('login_tag'))}</p>
      <div class="flow">
        <span>${icon('inbox', 16)} ${esc(t('stage_received'))}</span><span>${icon('flask-conical', 16)} ${esc(t('stage_testing'))}</span>
        <span>${icon('badge-check', 16)} ${esc(t('stage_approval'))}</span><span>${icon('shield-check', 16)} ${esc(t('stage_conformity'))}</span>
      </div>
    </div>
    <div class="login-form"><div class="card">
      <div class="row" style="margin-bottom:1.2rem"><div><h1>${esc(t('login'))}</h1><div class="muted small">${esc(t('login_hint'))}</div></div>
        <span class="spacer"></span><button class="btn-sm" id="langBtn">${icon('languages', 15)} ${esc(t('lang_switch'))}</button></div>
      <form id="f">
        <div class="field"><label>${esc(t('username'))}</label><input name="username" autocomplete="username" required dir="ltr"></div>
        <div class="field"><label>${esc(t('password'))}</label><input name="password" type="password" autocomplete="current-password" required dir="ltr"></div>
        <button class="btn-p" type="submit" style="width:100%;justify-content:center;padding:.65rem">${icon('log-out', 17)} ${esc(t('enter'))}</button>
      </form>
      <div id="quick"></div>
    </div></div>
  </div>`;
  document.getElementById('langBtn').onclick = toggleLang;
  const f = document.getElementById('f');
  onSubmit(f, async (d) => {
    const r = await api('login', d);
    S.token = r.token; S.adminToken = ''; S.me = null; saveTokens();
    location.hash = '#/';
  });
  try {
    if (!S.pub) S.pub = await api('publicInfo');
    const ln = document.getElementById('labNm'); if (ln) ln.textContent = en() ? S.pub.lab_name_en : S.pub.lab_name_ar;
    if (S.pub.demo_logins) {
      const roles = [['reception', 'reception', 'inbox'], ['chemist', 'chemist', 'flask-conical'], ['labhead', 'lab_head', 'badge-check'], ['conformity', 'conformity', 'shield-check']];
      document.getElementById('quick').innerHTML = `<div class="muted small" style="margin:1.2rem 0 .5rem">${icon('sparkles', 14)} ${esc(t('quick_login'))}</div>
        <div class="quick">${roles.map(([u, r, ic]) => `<button type="button" data-u="${u}">${icon(ic, 16)} ${esc(t('role_' + r))}</button>`).join('')}</div>`;
      document.getElementById('quick').onclick = (e) => {
        const b = e.target.closest('[data-u]'); if (!b) return;
        f.elements.username.value = b.dataset.u; f.elements.password.value = '1234';
        f.requestSubmit();
      };
    }
  } catch { /* الخادم غير متاح بعد */ }
}

// ---------------- لوحة المعلومات ----------------
const PALETTE = { teal: '#0fa3a3', violet: '#7c4dff', blue: '#2f7cf6', green: '#18a058', amber: '#f59e0b', red: '#e5484d', pink: '#e0468f', gray: '#c9d3e0' };
function mkChart(id, cfg) {
  const el = document.getElementById(id); if (!el || !window.Chart) return;
  Chart.defaults.font.family = "'Plex Arabic', 'Segoe UI', sans-serif";
  Chart.defaults.color = '#6b7a90';
  cfg.options = Object.assign({ responsive: true, maintainAspectRatio: false, locale: en() ? 'en' : 'ar' }, cfg.options || {});
  cfg.options.plugins = Object.assign({ legend: { rtl: !en(), labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { rtl: !en() } }, cfg.options.plugins || {});
  charts.push(new Chart(el, cfg));
}
async function pageDashboard() {
  const d = await api('dashboard');
  S.kpi = d.kpi;
  shell((location.hash || '#/').split('?')[0]);
  const k = d.kpi, r = S.me.role;
  const task = (n, label, href, color, ic) => `<a class="task ${color}" href="${href}"><div class="bubble" style="background:rgba(255,255,255,.6)">${icon(ic, 20)}</div><div>${esc(label)}</div><div class="n">${n == null ? '' : n}</div></a>`;
  const tasks = [];
  if (['reception', 'admin'].includes(r)) tasks.push(task(null, t('q_new'), '#/new', 'bg-blue', 'plus'));
  if (['chemist', 'admin'].includes(r)) { tasks.push(task(k.inLab, t('q_to_test'), '#/queue', 'bg-teal', 'flask-conical')); if (k.returnedOpen) tasks.push(task(k.returnedOpen, t('q_returned'), '#/queue', 'bg-amber', 'undo-2')); }
  if (['lab_head', 'admin'].includes(r)) tasks.push(task(k.awaitingApproval, t('q_to_approve'), '#/queue', 'bg-amber', 'badge-check'));
  if (['conformity', 'admin'].includes(r)) { tasks.push(task(k.awaitingConformity, t('q_to_receive'), '#/queue', 'bg-violet', 'shield-check')); tasks.push(task(k.ncNoContact, t('q_nc_contact'), '#/queue?tab=nc', 'bg-red', 'phone')); }
  const kpi = (v, unit, label, color, ic) => `<div class="card kpi c-${color}"><div class="bubble bg-${color}">${icon(ic, 22)}</div><div><div class="v" style="color:var(--ink)">${v}${unit ? ` <small>${esc(unit)}</small>` : ''}</div><div class="l">${esc(label)}</div></div></div>`;
  const now = new Date();
  $c().innerHTML = `
    <div class="page-h"><div><h1>${esc(t('greet'))}، ${esc(uname(S.me))} 👋</h1><div class="muted small">${now.toLocaleDateString(en() ? 'en-GB' : 'ar-OM-u-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</div></div></div>
    ${tasks.length ? `<div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('list-checks')}</div><h2>${esc(t('your_tasks'))}</h2></div><div class="grid g-kpi">${tasks.join('')}</div></div>` : ''}
    <div class="grid g-kpi">
      ${kpi(k.receivedWeek, '', t('k_received_week'), 'teal', 'inbox')}
      ${kpi(k.inLab, '', t('k_in_lab'), 'blue', 'flask-conical')}
      ${kpi(k.awaitingApproval, '', t('k_awaiting_approval'), 'amber', 'badge-check')}
      ${kpi(k.awaitingConformity, '', t('k_awaiting_conf'), 'violet', 'shield-check')}
      ${kpi(k.conformRate + '%', '', t('k_conform_rate'), 'green', 'percent')}
      ${kpi(k.avgTatDays, t('k_days'), t('k_avg_tat'), 'pink', 'timer')}
    </div>
    <div class="grid g-3">
      <div class="card"><div class="card-h"><div class="bubble bg-blue">${icon('trending-up')}</div><h2>${esc(t('ch_daily'))}</h2></div><div class="chart-box"><canvas id="cDaily"></canvas></div></div>
      <div class="card"><div class="card-h"><div class="bubble bg-violet">${icon('activity')}</div><h2>${esc(t('ch_status'))}</h2></div><div class="chart-box"><canvas id="cStatus"></canvas></div></div>
    </div>
    <div class="grid g-3">
      <div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('package')}</div><h2>${esc(t('ch_products'))}</h2></div><div class="chart-box tall"><canvas id="cProducts"></canvas></div></div>
      <div class="card"><div class="card-h"><div class="bubble bg-green">${icon('scale')}</div><h2>${esc(t('ch_conform'))}</h2></div>
        <div class="gauge-wrap"><canvas id="cGauge"></canvas><div class="gauge-center"><div><b>${k.conformRate}%</b><span class="small muted">${k.decided} ${esc(t('samples'))}</span></div></div></div>
        <div class="row" style="justify-content:center;gap:1.2rem;margin-top:.5rem"><span class="badge bg-green">${t('v_C')}: ${k.decided - k.nonConforming}</span><span class="badge bg-red">${t('v_NC')}: ${k.nonConforming}</span></div></div>
    </div>
    <div class="grid g-2">
      <div class="card"><div class="card-h"><div class="bubble bg-amber">${icon('clock')}</div><h2>${esc(t('ch_stages'))}</h2></div><div class="chart-box"><canvas id="cStages"></canvas></div></div>
      <div class="card"><div class="card-h"><div class="bubble bg-red">${icon('triangle-alert')}</div><h2>${esc(t('ch_fails'))}</h2></div><div class="chart-box"><canvas id="cFails"></canvas></div></div>
    </div>
    <div class="grid g-2">
      <div class="card"><div class="card-h"><div class="bubble bg-pink">${icon('users')}</div><h2>${esc(t('ch_chemists'))}</h2></div><div class="chart-box"><canvas id="cChem"></canvas></div></div>
      <div class="card"><div class="card-h"><div class="bubble bg-red">${icon('timer')}</div><h2>${esc(t('ch_overdue'))}</h2><span class="spacer"></span><span class="badge bg-amber">${esc(t('target'))}: ${k.targetDays} ${esc(t('k_days'))}</span></div>
        ${d.overdue.length ? `<div class="table-wrap"><table><thead><tr><th>${esc(t('sample_no'))}</th><th>${esc(t('product'))}</th><th>${esc(t('status'))}</th><th>${esc(t('days_open'))}</th></tr></thead>
        <tbody>${d.overdue.map((o) => `<tr class="clickable" data-href="#/s/${o.id}"><td class="num">${esc(o.code)}</td><td>${esc(en() ? o.product_name_en : o.product_name_ar)}</td><td>${statusBadge(o.status)}</td><td><b class="c-red">${o.days}</b></td></tr>`).join('')}</tbody></table></div>`
        : `<div class="empty">${esc(t('no_overdue'))}</div>`}</div>
    </div>`;
  $c().onclick = (e) => { const tr = e.target.closest('tr[data-href]'); if (tr) location.hash = tr.dataset.href; };

  const days = d.series.days.map((x) => x.slice(8, 10) + '/' + x.slice(5, 7));
  mkChart('cDaily', { type: 'line', data: { labels: days, datasets: [
    { label: t('ch_received'), data: d.series.received, borderColor: PALETTE.teal, backgroundColor: 'rgba(15,163,163,.15)', fill: true, tension: .35, pointRadius: 2 },
    { label: t('ch_approved'), data: d.series.approved, borderColor: PALETTE.violet, backgroundColor: 'rgba(124,77,255,.10)', fill: true, tension: .35, pointRadius: 2 }] },
    options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } }, x: { reverse: !en(), grid: { display: false } } } } });
  const stKeys = ['received', 'testing', 'submitted', 'approved', 'closed'];
  mkChart('cStatus', { type: 'doughnut', data: { labels: stKeys.map((s) => t('st_' + s)), datasets: [{ data: stKeys.map((s) => d.byStatus[s] || 0),
    backgroundColor: [PALETTE.blue, PALETTE.teal, PALETTE.amber, PALETTE.violet, PALETTE.green], borderWidth: 3, borderColor: '#fff' }] },
    options: { cutout: '62%', plugins: { legend: { position: 'bottom', rtl: !en(), labels: { usePointStyle: true, boxWidth: 8 } } } } });
  const bp = d.byProduct.slice(0, 15);
  mkChart('cProducts', { type: 'bar', data: { labels: bp.map((p) => en() ? p.name_en : p.name_ar), datasets: [
    { label: t('v_C'), data: bp.map((p) => p.C), backgroundColor: PALETTE.green, borderRadius: 6, stack: 's' },
    { label: t('v_NC'), data: bp.map((p) => p.NC), backgroundColor: PALETTE.red, borderRadius: 6, stack: 's' },
    { label: t('st_testing'), data: bp.map((p) => p.total - p.C - p.NC), backgroundColor: PALETTE.gray, borderRadius: 6, stack: 's' }] },
    options: { scales: { x: { stacked: true, reverse: !en(), grid: { display: false }, ticks: { autoSkip: false, maxRotation: 60, minRotation: 35 } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } } } });
  mkChart('cGauge', { type: 'doughnut', data: { labels: [t('v_C'), t('v_NC')], datasets: [{ data: [k.decided - k.nonConforming, k.nonConforming],
    backgroundColor: [PALETTE.green, '#f3d0d1'], borderWidth: 0 }] },
    options: { rotation: -90, circumference: 180, cutout: '74%', plugins: { legend: { display: false } } } });
  mkChart('cStages', { type: 'bar', data: { labels: [t('stage_testing'), t('stage_approval'), t('stage_conformity')], datasets: [{ label: t('k_hours'),
    data: [d.stages.testing, d.stages.approval, d.stages.conformity], backgroundColor: [PALETTE.teal, PALETTE.amber, PALETTE.violet], borderRadius: 10, barThickness: 42 }] },
    options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true }, x: { reverse: !en(), grid: { display: false } } } } });
  mkChart('cFails', { type: 'bar', data: { labels: d.topFails.map((f) => en() ? f.name_en : f.name_ar), datasets: [{ data: d.topFails.map((f) => f.n),
    backgroundColor: ['#e5484d', '#ef6a6e', '#f38b8e', '#f6a8aa', '#f9c4c5', '#fcdcdd'], borderRadius: 8 }] },
    options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 }, reverse: !en() }, y: { position: en() ? 'left' : 'right', grid: { display: false } } } } });
  mkChart('cChem', { type: 'bar', data: { labels: d.chemists.map((c) => en() ? c.name_en : c.name), datasets: [{ data: d.chemists.map((c) => c.n),
    backgroundColor: [PALETTE.pink, PALETTE.violet, PALETTE.blue, PALETTE.teal], borderRadius: 10, barThickness: 34 }] },
    options: { indexAxis: 'y', plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, ticks: { precision: 0 }, reverse: !en() }, y: { position: en() ? 'left' : 'right', grid: { display: false } } } } });
}

// ---------------- قائمة العينات ----------------
function samplesTable(list, opts = {}) {
  const showV = has('chemist', 'lab_head', 'conformity', 'admin');
  if (!list.length) return `<div class="card empty">${icon('inbox', 40)}<div>${esc(t('no_samples'))}</div></div>`;
  return `<div class="table-wrap"><table><thead><tr><th>${esc(t('sample_no'))}</th><th>${esc(t('product'))}</th><th>${esc(t('customer'))}</th>
    <th>${esc(t('received_at'))}</th><th>${esc(t('progress'))}</th><th>${esc(t('status'))}</th>${showV ? `<th>${esc(t('verdict'))}</th>` : ''}<th>${esc(t('report_no'))}</th></tr></thead>
    <tbody>${list.map((s) => `<tr class="clickable" data-href="#/s/${s.id}">
      <td><b class="num c-teal">${esc(s.code)}</b>${s.return_note && s.status === 'testing' ? `<div class="small" style="color:#b26b00">${icon('undo-2', 12)} ${esc(t('returned'))}</div>` : ''}</td>
      <td>${esc(pname(s))}</td><td>${esc(cname(s))}<div class="small muted num">${esc(s.sample_ref || '')}</div></td>
      <td class="small num">${fmtDate(s.received_at)}</td><td>${miniSteps(s)}</td><td>${statusBadge(s.status)}</td>
      ${showV ? `<td>${s.verdict ? verdictBadge(s.verdict) : '<span class="muted">—</span>'}</td>` : ''}<td class="num small">${esc(s.report_no || '—')}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindRows() { $c().onclick = (e) => { const tr = e.target.closest('tr[data-href]'); if (tr && !e.target.closest('a,button,input')) location.hash = tr.dataset.href; }; }

async function pageSamples(_, params) {
  const { samples } = await api('listSamples', {});
  let status = params.get('status') || '';
  let q = '';
  const draw = () => {
    const ql = q.toLowerCase();
    const list = samples.filter((s) => (!status || s.status === status) && (!ql || [s.code, s.report_no, s.customer_name, s.customer_name_en, s.product_name_ar, s.product_name_en, s.sample_ref].join(' ').toLowerCase().includes(ql)));
    const cnt = (st) => samples.filter((s) => s.status === st).length;
    document.getElementById('chips').innerHTML = [['', t('all'), samples.length]].concat(['received', 'testing', 'submitted', 'approved', 'closed'].map((s) => [s, t('st_' + s), cnt(s)]))
      .map(([k, l, n]) => `<span class="chip ${k === status ? 'on' : ''}" data-st="${k}">${esc(l)} <span class="c">${n}</span></span>`).join('');
    document.getElementById('list').innerHTML = samplesTable(list);
  };
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-teal">${icon('beaker', 20)}</div><h1>${esc(t('samples'))}</h1><span class="spacer"></span>
      ${has('reception', 'admin') ? `<a class="btn btn-p" href="#/new">${icon('plus', 17)} ${esc(t('nav_new'))}</a>` : ''}</div>
    <div class="card"><div class="row"><div class="chips" id="chips"></div><span class="spacer"></span>
      <div style="position:relative;min-width:280px;flex:1;max-width:420px"><input id="q" placeholder="${esc(t('search_ph'))}"></div></div></div>
    <div id="list"></div>`;
  document.getElementById('chips').onclick = (e) => { const c = e.target.closest('[data-st]'); if (c) { status = c.dataset.st; draw(); } };
  document.getElementById('q').oninput = (e) => { q = e.target.value.trim(); draw(); };
  bindRows();
  draw();
}

async function pageQueue(_, params) {
  const { samples } = await api('listSamples', {});
  const r = S.me.role;
  const sections = [];
  if (['chemist', 'admin'].includes(r)) {
    const l = samples.filter((s) => ['received', 'testing'].includes(s.status)).sort((a, b) => (b.return_note ? 1 : 0) - (a.return_note ? 1 : 0) || a.id - b.id);
    sections.push(['queue_chemist', 'flask-conical', 'bg-teal', l]);
  }
  if (['lab_head', 'admin'].includes(r)) sections.push(['queue_head', 'badge-check', 'bg-amber', samples.filter((s) => s.status === 'submitted').sort((a, b) => a.id - b.id)]);
  if (['conformity', 'admin'].includes(r)) {
    const tab = params.get('tab') || 'receive';
    const lists = { receive: samples.filter((s) => s.status === 'approved'), nc: samples.filter((s) => s.verdict === 'NC' && !s.contact_done), done: samples.filter((s) => ['approved', 'closed'].includes(s.status)) };
    sections.push(['queue_conf', 'shield-check', 'bg-violet', lists[tab], `<div class="chips" style="margin-bottom:.8rem">
      ${[['receive', 'tab_to_receive'], ['nc', 'tab_nc'], ['done', 'tab_all_done']].map(([k, l]) => `<a class="chip ${k === tab ? 'on' : ''}" href="#/queue?tab=${k}">${esc(t(l))} <span class="c">${lists[k].length}</span></a>`).join('')}</div>`]);
  }
  $c().innerHTML = sections.map(([title, ic, bg, list, extra]) => `
    <div class="page-h"><div class="bubble ${bg}">${icon(ic, 20)}</div><h1>${esc(t(title))}</h1><span class="badge ${bg}">${list.length}</span></div>
    ${extra || ''}${samplesTable(list)}<div style="height:1.4rem"></div>`).join('');
  bindRows();
}

// ---------------- استلام عينة ----------------
async function pageNew() {
  const meta = await getMeta(true);
  const products = meta.products.filter((p) => p.active && p.tests.some((x) => x.active));
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-blue">${icon('inbox', 20)}</div><h1>${esc(t('new_sample'))}</h1></div>
    <form id="f">
    <div class="grid g-2">
      <div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('package')}</div><h2>${esc(t('product'))}</h2></div>
        <div class="field"><label>${esc(t('choose_product'))} *</label><select name="product_id" required><option value="">—</option>
          ${products.map((p) => `<option value="${p.id}">${esc(nm(p))}</option>`).join('')}</select></div>
        <div class="fg">
          <div class="field"><label>${esc(t('description'))}</label><input name="description"></div>
          <div class="field"><label>${esc(t('sample_ref'))}</label><input name="sample_ref" dir="ltr"></div>
          <div class="field"><label>${esc(t('quantity'))}</label><input name="quantity"></div>
        </div>
        <div class="field"><label>${esc(t('sampling'))}</label>
          <label class="radio-pill"><input type="radio" name="sampling" value="customer" checked> ${esc(t('sampling_customer'))}</label>
          <label class="radio-pill"><input type="radio" name="sampling" value="lab"> ${esc(t('sampling_lab'))}</label></div>
        <div class="field"><label>${esc(t('notes'))}</label><textarea name="notes" rows="2"></textarea></div>
        <div id="preview"></div>
      </div>
      <div class="card"><div class="card-h"><div class="bubble bg-violet">${icon('building-2')}</div><h2>${esc(t('company'))}</h2></div>
        <div class="field"><label>${esc(t('choose_company'))} *</label><select name="company_id" id="companySel">
          <option value="">—</option><option value="new">${esc(t('new_company'))}</option>
          ${meta.companies.map((c) => `<option value="${c.id}">${esc(en() ? (c.name_en || c.name) : c.name)}</option>`).join('')}</select></div>
        <div id="newCo" class="hidden fg">
          <div class="field"><label>${esc(t('company_name'))} *</label><input name="customer_name"></div>
          <div class="field"><label>${esc(t('company_name_en'))}</label><input name="customer_name_en" dir="ltr"></div>
        </div>
        <div class="fg">
          <div class="field"><label>${esc(t('contact_person'))}</label><input name="contact_person"></div>
          <div class="field"><label>${icon('phone', 13)} ${esc(t('phone'))}</label><input name="phone" dir="ltr" inputmode="tel"></div>
          <div class="field"><label>${icon('mail', 13)} ${esc(t('email'))}</label><input name="email" dir="ltr" type="email"></div>
        </div>
        <div class="field"><label>${esc(t('address'))}</label><input name="address"></div>
        <div class="alert info small">${icon('info', 16)} ${esc(t('phone_or_email'))}</div>
      </div>
    </div>
    <div class="row"><button class="btn-p" type="submit" style="padding:.65rem 1.4rem">${icon('save', 18)} ${esc(t('register'))}</button></div>
    </form>`;
  const f = document.getElementById('f');
  const sel = f.elements.product_id;
  sel.onchange = () => {
    const p = products.find((x) => String(x.id) === sel.value);
    document.getElementById('preview').innerHTML = p ? `<div class="alert info small">${icon('list-checks', 16)} <div><b>${esc(t('tests_to_run'))}:</b> ${p.tests.filter((x) => x.active).map((x) => esc(nm(x))).join(' • ')}</div></div>` : '';
  };
  const cs = document.getElementById('companySel');
  cs.onchange = () => {
    document.getElementById('newCo').classList.toggle('hidden', cs.value !== 'new');
    const c = meta.companies.find((x) => String(x.id) === cs.value);
    for (const k of ['contact_person', 'phone', 'email', 'address']) f.elements[k].value = c ? (c[k] || '') : '';
  };
  onSubmit(f, async (d) => {
    if (!d.company_id) throw new Error('customer_required');
    if (d.company_id === 'new') d.company_id = '';
    if (!d.phone && !d.email) throw new Error('phone_or_email_required');
    const r = await api('createSample', d);
    S.meta = null;
    toast(t('sample_registered') + ' — ' + r.code);
    location.hash = '#/s/' + r.id;
  });
}

// ---------------- صفحة العينة ----------------
async function pageSample(m) {
  const id = Number(m[1]);
  const load = async () => {
    const d = await api('getSample', { id });
    const s = d.sample, st = S.settings;
    const canEdit = has('chemist', 'admin') && ['received', 'testing'].includes(s.status);
    const canApprove = has('lab_head', 'admin') && s.status === 'submitted';
    const canConf = has('conformity', 'admin') && ['approved', 'closed'].includes(s.status);
    const showV = d.can_see_results;
    const tmin = Number(st.temp_min), tmax = Number(st.temp_max), hmin = Number(st.hum_min), hmax = Number(st.hum_max);
    const evIcon = { received: ['inbox', 'bg-blue'], submitted: ['send', 'bg-teal'], returned: ['undo-2', 'bg-amber'], approved: ['badge-check', 'bg-violet'], conformity_received: ['shield-check', 'bg-green'], contacted: ['phone', 'bg-pink'] };

    let resultsHtml = '';
    if (canEdit) {
      resultsHtml = `<div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('flask-conical')}</div><h2>${esc(t('results'))}</h2></div>
        <div class="fg" style="max-width:640px">
          <div class="field"><label>${icon('thermometer', 14)} ${esc(t('temp'))} <span class="muted num">(${tmin}–${tmax})</span></label><input id="temp" inputmode="decimal" dir="ltr" value="${s.temp ?? ''}"></div>
          <div class="field"><label>${icon('droplets', 14)} ${esc(t('humidity'))} <span class="muted num">(${hmin}–${hmax})</span></label><input id="hum" inputmode="decimal" dir="ltr" value="${s.humidity ?? ''}"></div>
        </div><div id="condWarn"></div>
        <div class="table-wrap"><table class="entry-table"><thead><tr><th>${esc(t('test'))}</th><th>${esc(t('limits'))}</th><th>${esc(t('result'))}</th><th>${esc(t('c_nc'))}</th>
          <th>${esc(t('uncertainty'))}</th><th>${esc(t('perf_date'))}</th><th>${esc(t('note'))}</th></tr></thead>
        <tbody>${d.results.map((r) => `<tr data-id="${r.id}">
          <td><b>${esc(nm(r))}</b><div class="small muted">${esc(r.method || '')}</div></td>
          <td class="num small">${esc(limitsText(r))}</td>
          <td class="v">${r.kind === 'pass_fail'
            ? `<select data-k="value"><option value="">—</option><option value="pass" ${r.value === 'pass' ? 'selected' : ''}>${esc(t('pass'))}</option><option value="fail" ${r.value === 'fail' ? 'selected' : ''}>${esc(t('fail'))}</option></select>`
            : `<input data-k="value" inputmode="decimal" dir="ltr" value="${esc(r.value)}" data-min="${r.min_value ?? ''}" data-max="${r.max_value ?? ''}">`}</td>
          <td class="cnc">${r.verdict ? verdictBadge(r.verdict) : ''}</td>
          <td><input data-k="uncertainty" dir="ltr" value="${esc(r.uncertainty)}" style="width:100px"></td>
          <td><input data-k="performed_at" type="date" value="${esc(r.performed_at)}" style="width:150px"></td>
          <td><input data-k="note" value="${esc(r.note)}"></td></tr>`).join('')}</tbody></table></div>
        <div class="row" style="margin-top:1rem"><button class="btn" id="saveBtn">${icon('save', 17)} ${esc(t('save_draft'))}</button>
          <button class="btn-p" id="submitBtn">${icon('send', 17)} ${esc(t('submit_all'))}</button></div></div>`;
    } else if (showV && d.results.length) {
      resultsHtml = `<div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('flask-conical')}</div><h2>${esc(t('results'))}</h2><span class="spacer"></span>
          ${s.temp != null ? `<span class="badge bg-blue">${icon('thermometer', 13)} <span class="num">${s.temp} °C</span></span><span class="badge bg-blue">${icon('droplets', 13)} <span class="num">${s.humidity} %</span></span>` : ''}</div>
        ${s.verdict ? `<div class="verdict-banner ${s.verdict === 'C' ? 'bg-green' : 'bg-red'}" style="margin-bottom:1rem">${icon(s.verdict === 'C' ? 'circle-check' : 'circle-x', 26)} ${esc(t('final_verdict'))}: ${esc(t('verdict_' + s.verdict))}</div>` : ''}
        <div class="table-wrap"><table><thead><tr><th>${esc(t('test'))}</th><th>${esc(t('method'))}</th><th>${esc(t('result'))}</th><th>${esc(t('unit'))}</th><th>${esc(t('uncertainty'))}</th>
          <th>${esc(t('limits'))}</th><th>${esc(t('c_nc'))}</th><th>${esc(t('perf_date'))}</th></tr></thead>
        <tbody>${d.results.map((r) => `<tr><td><b>${esc(nm(r))}</b>${r.note ? `<div class="small muted">${esc(r.note)}</div>` : ''}</td><td class="small">${esc(r.method)}</td>
          <td class="num"><b>${esc(r.kind === 'pass_fail' ? (r.value ? t(r.value) : '') : r.value)}</b></td><td class="num small">${esc(r.unit || '—')}</td><td class="num small">${esc(r.uncertainty || '—')}</td>
          <td class="num small">${esc(limitsText(r))}</td><td>${r.verdict ? verdictBadge(r.verdict) : '—'}</td><td class="num small">${fmtDate(r.performed_at, false)}</td></tr>`).join('')}</tbody></table></div></div>`;
    } else if (!showV) {
      resultsHtml = `<div class="alert info">${icon('lock', 18)} ${esc(t('hidden_results'))}</div>`;
    }

    const headBox = canApprove ? `<div class="card" style="border:2px solid var(--amber-l)"><div class="card-h"><div class="bubble bg-amber">${icon('badge-check')}</div><h2>${esc(t('approve'))}</h2></div>
      <div class="row"><button class="btn-g" id="approveBtn">${icon('badge-check', 17)} ${esc(t('approve'))}</button><span class="spacer"></span>
        <input id="retNote" placeholder="${esc(t('return_reason_ph'))}" style="max-width:340px"><button class="btn-d" id="returnBtn">${icon('undo-2', 17)} ${esc(t('return_btn'))}</button></div></div>` : '';
    const confBox = canConf ? `<div class="card" style="border:2px solid var(--violet-l)"><div class="card-h"><div class="bubble bg-violet">${icon('shield-check')}</div><h2>${esc(t('stage_conformity'))}</h2></div>
      <div class="row">
        <a class="btn btn-v" href="#/report/${s.id}">${icon('file-text', 17)} ${esc(t('report_pdf'))}</a>
        <button class="btn" id="wordBtn">${icon('file-down', 17)} ${esc(t('report_word'))}</button>
        <span class="spacer"></span>
        ${s.status === 'approved' ? `<button class="btn-g" id="recvBtn">${icon('circle-check', 17)} ${esc(t('receive'))}</button>` : `<span class="badge bg-green">${icon('circle-check', 13)} ${esc(t('st_closed'))} — ${esc(en() ? s.conf_by_name_en : s.conf_by_name)}</span>`}
      </div>
      ${s.verdict === 'NC' ? `<div style="margin-top:1rem;padding-top:1rem;border-top:1px dashed var(--line)"><h3>${icon('phone', 16)} ${esc(t('contact_title'))}
        <span class="small muted num" style="font-weight:400">${esc(s.contact_person || '')} ${esc(s.phone || '')} ${esc(s.email || '')}</span></h3>
        ${s.contact_done ? `<div class="alert ok">${icon('circle-check', 16)} <div><b>${esc(t('contact_done'))}</b> — ${esc(en() ? s.contact_by_name_en : s.contact_by_name)} <span class="num small">${fmtDate(s.contact_at)}</span><br>${esc(s.contact_note)}</div></div>`
          : `<div class="row"><input id="contactNote" placeholder="${esc(t('contact_ph'))}" style="flex:1"><button class="btn-p" id="contactBtn">${icon('message-square', 17)} ${esc(t('contact_save'))}</button></div>`}</div>` : ''}
    </div>` : '';

    $c().innerHTML = `
      <div class="page-h">
        <a class="btn btn-sm" href="javascript:history.back()">${icon(en() ? 'chevron-left' : 'chevron-right', 16)}</a>
        <h1 class="num">${esc(s.code)}</h1>${statusBadge(s.status)}${showV && s.verdict ? verdictBadge(s.verdict) : ''}
        ${s.report_no ? `<span class="badge bg-violet">${icon('file-text', 13)} <span class="num">${esc(s.report_no)}</span></span>` : ''}
        <span class="spacer"></span>
        ${has('reception', 'admin') ? `<a class="btn" href="#/label/${s.id}">${icon('barcode', 17)} ${esc(t('print_label'))}</a>` : ''}
      </div>
      <div class="card">${stepperHtml(stages(s, d.events, showV))}</div>
      ${s.status === 'testing' && s.return_note ? `<div class="alert warn">${icon('undo-2', 18)} <div><b>${esc(t('returned_reason'))}:</b> ${esc(s.return_note)}</div></div>` : ''}
      ${headBox}${confBox}
      <div class="grid g-2">
        <div class="card"><div class="card-h"><div class="bubble bg-blue">${icon('info')}</div><h2>${esc(t('sample_info'))}</h2></div><dl class="info">
          <dt>${esc(t('product'))}</dt><dd>${esc(pname(s))}</dd>
          <dt>${esc(t('description'))}</dt><dd dir="auto" style="text-align:start">${esc(s.description || '—')}</dd>
          <dt>${esc(t('sample_ref'))}</dt><dd class="num">${esc(s.sample_ref || '—')}</dd>
          <dt>${esc(t('quantity'))}</dt><dd dir="auto" style="text-align:start">${esc(s.quantity || '—')}</dd>
          <dt>${esc(t('sampling'))}</dt><dd>${esc(t(s.sampling === 'lab' ? 'sampling_lab' : 'sampling_customer'))}</dd>
          ${s.notes ? `<dt>${esc(t('notes'))}</dt><dd>${esc(s.notes)}</dd>` : ''}
        </dl></div>
        <div class="card"><div class="card-h"><div class="bubble bg-violet">${icon('building-2')}</div><h2>${esc(t('company'))}</h2></div><dl class="info">
          <dt>${esc(t('customer'))}</dt><dd>${esc(cname(s))}</dd>
          <dt>${esc(t('contact_person'))}</dt><dd>${esc(s.contact_person || '—')}</dd>
          <dt>${esc(t('phone'))}</dt><dd class="num">${esc(s.phone || '—')}</dd>
          <dt>${esc(t('email'))}</dt><dd class="num">${esc(s.email || '—')}</dd>
          <dt>${esc(t('address'))}</dt><dd>${esc(s.address || '—')}</dd>
        </dl></div>
      </div>
      ${resultsHtml}
      <div class="card"><div class="card-h"><div class="bubble bg-pink">${icon('history')}</div><h2>${esc(t('timeline'))}</h2></div>
        <ul class="timeline">${d.events.slice().reverse().map((e) => { const x = evIcon[e.action] || ['info', 'bg-blue']; return `<li><div class="bubble ${x[1]}">${icon(x[0], 15)}</div>
          <div><b>${esc(t('ev_' + e.action))}</b> — ${esc(en() ? e.user_en : e.user)}${e.actor ? ` <span class="small muted">(${esc(t('on_behalf'))} ${esc(e.actor)})</span>` : ''}
          <div class="small muted num">${fmtDate(e.at)}</div>${e.note && e.action !== 'approved' ? `<div class="small">${esc(e.note)}</div>` : ''}</div></li>`; }).join('')}</ul></div>`;

    // ----- ربط الأحداث -----
    if (canEdit) {
      const condCheck = () => {
        const tv = toNum(document.getElementById('temp').value), hv = toNum(document.getElementById('hum').value);
        const tw = tv != null && (tv < tmin || tv > tmax), hw = hv != null && (hv < hmin || hv > hmax);
        document.getElementById('temp').classList.toggle('warn', tw); document.getElementById('hum').classList.toggle('warn', hw);
        document.getElementById('condWarn').innerHTML = tw || hw ? `<div class="alert warn small">${icon('triangle-alert', 16)} ${esc(t('out_of_range'))}</div>` : '';
      };
      document.getElementById('temp').oninput = condCheck; document.getElementById('hum').oninput = condCheck; condCheck();
      $c().oninput = $c().onchange = (e) => {
        const el = e.target; if (el.dataset.k !== 'value') return;
        const tr = el.closest('tr'); const r = d.results.find((x) => x.id === Number(tr.dataset.id));
        const v = judge(r, el.value);
        tr.querySelector('.cnc').innerHTML = v === 'C' || v === 'NC' ? verdictBadge(v) : '';
        const pd = tr.querySelector('[data-k=performed_at]');
        if (el.value && !pd.value) pd.value = todayISO();
      };
      const collect = () => ({
        id: s.id, temp: document.getElementById('temp').value, humidity: document.getElementById('hum').value,
        results: [...document.querySelectorAll('tr[data-id]')].map((tr) => {
          const o = { id: Number(tr.dataset.id) };
          tr.querySelectorAll('[data-k]').forEach((el) => { o[el.dataset.k] = el.value; });
          return o;
        }),
      });
      document.getElementById('saveBtn').onclick = (e) => runBtn(e.currentTarget, async () => { await api('saveResults', collect()); toast(t('saved')); await load(); });
      document.getElementById('submitBtn').onclick = (e) => {
        if (!confirm(t('confirm_submit'))) return;
        runBtn(e.currentTarget, async () => { await api('saveResults', Object.assign(collect(), { submit: true })); toast(t('submitted_ok')); await load(); });
      };
    }
    if (canApprove) {
      document.getElementById('approveBtn').onclick = (e) => {
        const nc = d.results.filter((r) => r.verdict === 'NC').length;
        if (!confirm(t('confirm_approve') + (nc ? `${t('v_NC')} (${nc})` : t('v_C')))) return;
        runBtn(e.currentTarget, async () => { const r = await api('approveSample', { id: s.id }); toast(t('approved_ok') + r.report_no); await load(); });
      };
      document.getElementById('returnBtn').onclick = (e) => {
        const note = document.getElementById('retNote').value.trim();
        if (!note) { document.getElementById('retNote').focus(); return toast(t('err_reason_required'), true); }
        runBtn(e.currentTarget, async () => { await api('returnSample', { id: s.id, note }); toast(t('returned_ok')); await load(); });
      };
    }
    if (canConf) {
      document.getElementById('wordBtn').onclick = (e) => runBtn(e.currentTarget, async () => {
        const rd = await api('reportData', { id: s.id }); await Report.word(rd, BASE); api('logPrint', { id: s.id, kind: 'word' }).catch(() => {});
      });
      const rb = document.getElementById('recvBtn');
      if (rb) rb.onclick = (e) => runBtn(e.currentTarget, async () => { await api('conformityReceive', { id: s.id }); toast(t('received_ok')); await load(); });
      const cb = document.getElementById('contactBtn');
      if (cb) cb.onclick = (e) => {
        const note = document.getElementById('contactNote').value.trim();
        if (!note) return toast(t('err_note_required'), true);
        runBtn(e.currentTarget, async () => { await api('contactLog', { id: s.id, note }); toast(t('saved')); await load(); });
      };
    }
  };
  await load();
}

// ---------------- التقرير والملصق ----------------
async function pageReport(m) {
  const d = await api('reportData', { id: Number(m[1]) });
  $c().innerHTML = `
    <div class="page-h no-print"><a class="btn btn-sm" href="#/s/${d.sample.id}">${icon(en() ? 'chevron-left' : 'chevron-right', 16)} ${esc(t('back'))}</a>
      <h1>${esc(t('report'))} <span class="num">${esc(d.sample.report_no)}</span></h1><span class="spacer"></span>
      <button class="btn" id="wordBtn">${icon('file-down', 17)} ${esc(t('export_word'))}</button>
      <button class="btn-p" id="printBtn">${icon('printer', 17)} ${esc(t('print_pdf'))}</button></div>
    ${Report.html(d, BASE)}`;
  document.getElementById('printBtn').onclick = () => { api('logPrint', { id: d.sample.id, kind: 'pdf' }).catch(() => {}); window.print(); };
  document.getElementById('wordBtn').onclick = (e) => runBtn(e.currentTarget, async () => { await Report.word(d, BASE); api('logPrint', { id: d.sample.id, kind: 'word' }).catch(() => {}); });
}

async function pageLabel(m) {
  const { sample: s } = await api('getSample', { id: Number(m[1]) });
  $c().innerHTML = `
    <div class="page-h no-print"><a class="btn btn-sm" href="#/s/${s.id}">${icon(en() ? 'chevron-left' : 'chevron-right', 16)} ${esc(t('back'))}</a>
      <h1>${esc(t('label'))}</h1><span class="spacer"></span><button class="btn-p" onclick="window.print()">${icon('printer', 17)} ${esc(t('print'))}</button></div>
    <div style="width:90mm;margin:0 auto;background:#fff;border:1.5px dashed #555;padding:4mm;text-align:center;direction:ltr">
      ${Report.barcode(s.code)}
      <div style="font-size:1.4rem;font-weight:700;letter-spacing:1px">${esc(s.code)}</div>
      <div style="font-size:.85rem;text-align:left;margin-top:2mm">
        <div><b>Product:</b> ${esc(s.product_name_en)} — ${esc(s.product_name_ar)}</div>
        <div><b>Customer:</b> ${esc(s.customer_name_en || s.customer_name)}</div>
        <div><b>Ref:</b> ${esc(s.sample_ref || '—')} &nbsp; <b>Received:</b> ${fmtDate(s.received_at, false)}</div>
      </div>
    </div>`;
}

// ---------------- الإدارة ----------------
async function pageUsers() {
  const { users } = await api('listUsers');
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-violet">${icon('users', 20)}</div><h1>${esc(t('users'))}</h1><span class="spacer"></span>
      <button class="btn-p" id="addBtn">${icon('plus', 17)} ${esc(t('add_user'))}</button></div>
    <div class="table-wrap"><table><thead><tr><th>${esc(t('username'))}</th><th>${esc(t('full_name'))}</th><th>${esc(t('full_name_en'))}</th><th>${esc(t('role'))}</th><th>${esc(t('status'))}</th><th></th></tr></thead>
    <tbody>${users.map((u) => `<tr><td class="num"><b>${esc(u.username)}</b></td><td>${esc(u.full_name)}</td><td>${esc(u.full_name_en || '')}</td><td>${roleBadge(u.role)}</td>
      <td>${u.active ? `<span class="badge bg-green">${esc(t('active'))}</span>` : `<span class="badge" style="background:#eef1f5">${esc(t('inactive'))}</span>`}</td>
      <td class="row" style="justify-content:flex-end"><button class="btn-sm" data-edit="${u.id}">${icon('pencil', 14)} ${esc(t('edit'))}</button>
        ${u.active && u.id !== (S.me.acting_as ? S.me.acting_as.id : S.me.id) ? `<button class="btn-sm btn-v" data-as="${u.id}">${icon('user-cog', 14)} ${esc(t('login_as'))}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  const openForm = (u) => {
    const md = modal(`<h2>${esc(t(u ? 'edit_user' : 'add_user'))}</h2><form id="uf">
      <div class="fg">
        <div class="field"><label>${esc(t('username'))}</label><input name="username" dir="ltr" value="${esc(u ? u.username : '')}" ${u ? 'disabled' : 'required'}></div>
        <div class="field"><label>${esc(t('role'))}</label><select name="role">${['reception', 'chemist', 'lab_head', 'conformity', 'admin'].map((r) => `<option value="${r}" ${u && u.role === r ? 'selected' : ''}>${esc(t('role_' + r))}</option>`).join('')}</select></div>
        <div class="field"><label>${esc(t('full_name'))}</label><input name="full_name" value="${esc(u ? u.full_name : '')}" required></div>
        <div class="field"><label>${esc(t('full_name_en'))}</label><input name="full_name_en" dir="ltr" value="${esc(u ? u.full_name_en : '')}"></div>
        <div class="field"><label>${esc(u ? t('new_password') : t('password'))}</label><input name="password" type="password" dir="ltr" autocomplete="new-password" ${u ? '' : 'required minlength="6"'}></div>
        <div class="field"><label>&nbsp;</label><label style="color:var(--ink)"><input type="checkbox" name="active" ${!u || u.active ? 'checked' : ''}> ${esc(t('active'))}</label></div>
      </div><div class="row"><button class="btn-p" type="submit">${icon('save', 16)} ${esc(t('save'))}</button><button type="button" data-close>${esc(t('cancel'))}</button></div></form>`);
    onSubmit(md.el.querySelector('form'), async (d) => { if (u) d.id = u.id; await api('saveUser', d); md.close(); toast(t('saved')); await pageUsers(); });
  };
  document.getElementById('addBtn').onclick = () => openForm(null);
  $c().onclick = (e) => {
    const b = e.target.closest('[data-edit]'); if (b) return openForm(users.find((u) => u.id === Number(b.dataset.edit)));
    const a = e.target.closest('[data-as]'); if (a) runBtn(a, () => impersonate(Number(a.dataset.as)));
  };
}

async function pageCompanies() {
  const meta = await getMeta(true);
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-violet">${icon('building-2', 20)}</div><h1>${esc(t('companies'))}</h1><span class="spacer"></span>
      <button class="btn-p" id="addBtn">${icon('plus', 17)} ${esc(t('add_company'))}</button></div>
    <div class="table-wrap"><table><thead><tr><th>${esc(t('company_name'))}</th><th>${esc(t('company_name_en'))}</th><th>${esc(t('contact_person'))}</th><th>${esc(t('phone'))}</th><th>${esc(t('email'))}</th><th></th></tr></thead>
    <tbody>${meta.companies.map((c) => `<tr><td><b>${esc(c.name)}</b><div class="small muted">${esc(c.address || '')}</div></td><td>${esc(c.name_en || '')}</td><td>${esc(c.contact_person || '')}</td>
      <td class="num">${esc(c.phone || '')}</td><td class="num small">${esc(c.email || '')}</td><td><button class="btn-sm" data-edit="${c.id}">${icon('pencil', 14)} ${esc(t('edit'))}</button></td></tr>`).join('')}</tbody></table></div>`;
  const openForm = (c) => {
    const md = modal(`<h2>${esc(t('company'))}</h2><form><div class="fg">
      <div class="field"><label>${esc(t('company_name'))}</label><input name="name" value="${esc(c ? c.name : '')}" required></div>
      <div class="field"><label>${esc(t('company_name_en'))}</label><input name="name_en" dir="ltr" value="${esc(c ? c.name_en : '')}"></div>
      <div class="field"><label>${esc(t('contact_person'))}</label><input name="contact_person" value="${esc(c ? c.contact_person : '')}"></div>
      <div class="field"><label>${esc(t('phone'))}</label><input name="phone" dir="ltr" value="${esc(c ? c.phone : '')}"></div>
      <div class="field"><label>${esc(t('email'))}</label><input name="email" dir="ltr" value="${esc(c ? c.email : '')}"></div>
      <div class="field"><label>${esc(t('address'))}</label><input name="address" value="${esc(c ? c.address : '')}"></div>
      </div><div class="row"><button class="btn-p" type="submit">${icon('save', 16)} ${esc(t('save'))}</button><button type="button" data-close>${esc(t('cancel'))}</button></div></form>`);
    onSubmit(md.el.querySelector('form'), async (d) => { if (c) d.id = c.id; await api('saveCompany', d); md.close(); S.meta = null; toast(t('saved')); await pageCompanies(); });
  };
  document.getElementById('addBtn').onclick = () => openForm(null);
  $c().onclick = (e) => { const b = e.target.closest('[data-edit]'); if (b) openForm(meta.companies.find((c) => c.id === Number(b.dataset.edit))); };
}

async function pageProducts() {
  const meta = await getMeta(true);
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-teal">${icon('package', 20)}</div><h1>${esc(t('nav_products'))}</h1><span class="spacer"></span>
      <button class="btn-p" id="addP">${icon('plus', 17)} ${esc(t('add_product'))}</button></div>
    <div class="alert warn">${icon('triangle-alert', 18)} ${esc(t('default_limits_warn'))}</div>
    ${meta.products.map((p) => `<div class="card" ${p.active ? '' : 'style="opacity:.6"'}>
      <div class="card-h"><div class="bubble bg-teal">${icon('beaker')}</div><div><h2>${esc(p.name_ar)} — <span dir="ltr">${esc(p.name_en)}</span></h2><div class="small muted">${/^Default limits/.test(p.standard_ref || '') ? `<span class="badge bg-amber">${icon('triangle-alert', 12)} ${esc(t('default_limits'))}</span>` : `<span class="num">${esc(p.standard_ref || '')}</span>`}</div></div>
        <span class="spacer"></span><button class="btn-sm" data-ep="${p.id}">${icon('pencil', 14)} ${esc(t('edit'))}</button><button class="btn-sm" data-at="${p.id}">${icon('plus', 14)} ${esc(t('add_test'))}</button></div>
      <div class="table-wrap"><table><thead><tr><th>#</th><th>${esc(t('name_ar'))}</th><th>${esc(t('name_en'))}</th><th>${esc(t('method'))}</th><th>${esc(t('limits'))}</th><th>${esc(t('uncertainty'))}</th><th></th></tr></thead>
      <tbody>${p.tests.map((x) => `<tr style="${x.active ? '' : 'opacity:.5'}"><td class="num">${x.sort}</td><td>${esc(x.name_ar)}</td><td dir="ltr" style="text-align:start">${esc(x.name_en)}</td><td class="small">${esc(x.method)}</td>
        <td class="num">${esc(limitsText(x))}</td><td class="num small">${esc(x.uncertainty || '—')}</td><td><button class="btn-sm" data-et="${x.id}" data-p="${p.id}">${icon('pencil', 14)}</button></td></tr>`).join('')}</tbody></table></div>
    </div>`).join('')}`;
  const prodForm = (p) => {
    const md = modal(`<h2>${esc(t('product'))}</h2><form><div class="fg">
      <div class="field"><label>${esc(t('name_ar'))}</label><input name="name_ar" value="${esc(p ? p.name_ar : '')}" required></div>
      <div class="field"><label>${esc(t('name_en'))}</label><input name="name_en" dir="ltr" value="${esc(p ? p.name_en : '')}" required></div>
      <div class="field"><label>${esc(t('sort'))}</label><input name="sort" type="number" value="${p ? p.sort : meta.products.length + 1}"></div>
      <div class="field"><label>&nbsp;</label><label style="color:var(--ink)"><input type="checkbox" name="active" ${!p || p.active ? 'checked' : ''}> ${esc(t('active'))}</label></div></div>
      <div class="field"><label>${esc(t('standard_ref'))}</label><input name="standard_ref" dir="ltr" value="${esc(p ? p.standard_ref : '')}"></div>
      <div class="row"><button class="btn-p" type="submit">${icon('save', 16)} ${esc(t('save'))}</button><button type="button" data-close>${esc(t('cancel'))}</button></div></form>`);
    onSubmit(md.el.querySelector('form'), async (d) => { if (p) d.id = p.id; await api('saveProduct', d); md.close(); toast(t('saved')); await pageProducts(); });
  };
  const testForm = (pid, x) => {
    const md = modal(`<h2>${esc(t('test'))}</h2><form><div class="fg">
      <div class="field"><label>${esc(t('name_ar'))}</label><input name="name_ar" value="${esc(x ? x.name_ar : '')}" required></div>
      <div class="field"><label>${esc(t('name_en'))}</label><input name="name_en" dir="ltr" value="${esc(x ? x.name_en : '')}" required></div>
      <div class="field"><label>${esc(t('method'))}</label><input name="method" dir="ltr" value="${esc(x ? x.method : '')}"></div>
      <div class="field"><label>${esc(t('kind'))}</label><select name="kind"><option value="numeric">${esc(t('kind_numeric'))}</option><option value="pass_fail" ${x && x.kind === 'pass_fail' ? 'selected' : ''}>${esc(t('kind_pf'))}</option></select></div>
      <div class="field"><label>${esc(t('unit'))}</label><input name="unit" dir="ltr" value="${esc(x ? x.unit : '')}"></div>
      <div class="field"><label>${esc(t('uncertainty'))}</label><input name="uncertainty" dir="ltr" value="${esc(x ? x.uncertainty : '')}"></div>
      <div class="field"><label>${esc(t('min'))}</label><input name="min_value" dir="ltr" inputmode="decimal" value="${x && x.min_value != null ? x.min_value : ''}"></div>
      <div class="field"><label>${esc(t('max'))}</label><input name="max_value" dir="ltr" inputmode="decimal" value="${x && x.max_value != null ? x.max_value : ''}"></div>
      <div class="field"><label>${esc(t('sort'))}</label><input name="sort" type="number" value="${x ? x.sort : 99}"></div>
      <div class="field"><label>&nbsp;</label><label style="color:var(--ink)"><input type="checkbox" name="active" ${!x || x.active ? 'checked' : ''}> ${esc(t('active'))}</label></div></div>
      <div class="row"><button class="btn-p" type="submit">${icon('save', 16)} ${esc(t('save'))}</button><button type="button" data-close>${esc(t('cancel'))}</button></div></form>`);
    onSubmit(md.el.querySelector('form'), async (d) => { if (x) d.id = x.id; d.product_id = pid; await api('saveTest', d); md.close(); toast(t('saved')); await pageProducts(); });
  };
  document.getElementById('addP').onclick = () => prodForm(null);
  $c().onclick = (e) => {
    const ep = e.target.closest('[data-ep]'); if (ep) return prodForm(meta.products.find((p) => p.id === Number(ep.dataset.ep)));
    const at = e.target.closest('[data-at]'); if (at) return testForm(Number(at.dataset.at), null);
    const et = e.target.closest('[data-et]');
    if (et) { const p = meta.products.find((pp) => pp.id === Number(et.dataset.p)); testForm(p.id, p.tests.find((x) => x.id === Number(et.dataset.et))); }
  };
}

async function pageSettings() {
  const meta = await getMeta(true);
  const st = meta.settings;
  const inp = (k, ltr) => `<div class="field"><label>${esc(t(k))}</label><input name="${k}" value="${esc(st[k])}" ${ltr ? 'dir="ltr"' : ''}></div>`;
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-blue">${icon('settings', 20)}</div><h1>${esc(t('settings'))}</h1></div>
    <form id="sf">
      <div class="card"><div class="fg">${inp('lab_name_ar')}${inp('lab_name_en', 1)}</div>
        <div class="field"><label style="color:var(--ink)"><input type="checkbox" name="trial_mode" ${st.trial_mode === '1' ? 'checked' : ''}> ${esc(t('trial_mode'))}</label></div>
        <div class="field"><label style="color:var(--ink)"><input type="checkbox" name="demo_logins" ${st.demo_logins === '1' ? 'checked' : ''}> ${esc(t('demo_logins'))}</label></div>
        ${inp('approved_by_name', 1)}</div>
      <div class="card"><div class="card-h"><div class="bubble bg-violet">${icon('file-text')}</div><h2>${esc(t('report'))}</h2></div><div class="fg">
        ${inp('form_ref', 1)}${inp('issue_date', 1)}${inp('footer_issue_date', 1)}${inp('target_days', 1)}</div></div>
      <div class="card"><div class="card-h"><div class="bubble bg-teal">${icon('thermometer')}</div><h2>${esc(t('cond_limits'))}</h2></div><div class="fg">
        <div class="field"><label>${esc(t('temp'))} — ${esc(t('min'))}</label><input name="temp_min" dir="ltr" value="${esc(st.temp_min)}"></div>
        <div class="field"><label>${esc(t('temp'))} — ${esc(t('max'))}</label><input name="temp_max" dir="ltr" value="${esc(st.temp_max)}"></div>
        <div class="field"><label>${esc(t('humidity'))} — ${esc(t('min'))}</label><input name="hum_min" dir="ltr" value="${esc(st.hum_min)}"></div>
        <div class="field"><label>${esc(t('humidity'))} — ${esc(t('max'))}</label><input name="hum_max" dir="ltr" value="${esc(st.hum_max)}"></div></div></div>
      <button class="btn-p" type="submit">${icon('save', 17)} ${esc(t('save'))}</button>
    </form>
    <div class="card" style="margin-top:1rem"><div class="card-h"><div class="bubble bg-red">${icon('trash-2')}</div><h2>${esc(t('demo_data'))}</h2></div>
      <button class="btn-d" id="clearDemo">${icon('trash-2', 16)} ${esc(t('clear_demo'))}</button></div>`;
  onSubmit(document.getElementById('sf'), async (d) => {
    d.trial_mode = d.trial_mode ? '1' : '0'; d.demo_logins = d.demo_logins ? '1' : '0';
    const r = await api('saveSettings', d); S.settings = r.settings; S.meta = null; S.pub = null; toast(t('saved')); render();
  });
  document.getElementById('clearDemo').onclick = (e) => { if (confirm(t('confirm_clear_demo'))) runBtn(e.currentTarget, async () => { await api('clearDemo'); toast(t('cleared')); }); };
}

async function pageAudit(_, params) {
  const q = params.get('q') || '';
  const { log } = await api('audit', { q });
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-pink">${icon('history', 20)}</div><h1>${esc(t('audit'))}</h1></div>
    <form id="af" class="card row"><input name="q" value="${esc(q)}" placeholder="${esc(t('search'))}" style="flex:1"><button type="submit">${icon('search', 16)} ${esc(t('search'))}</button></form>
    <div class="table-wrap"><table><thead><tr><th>${esc(t('at'))}</th><th>${esc(t('user'))}</th><th>${esc(t('action'))}</th><th>${esc(t('details'))}</th></tr></thead>
    <tbody>${log.map((a) => `<tr><td class="num small">${fmtDate(a.at)}</td><td>${esc(a.user || '—')}${a.actor ? `<div class="small muted">${esc(t('on_behalf'))}: ${esc(a.actor)}</div>` : ''}</td>
      <td><span class="badge bg-blue num">${esc(a.action)}</span></td><td class="small">${esc(a.details)}</td></tr>`).join('')}</tbody></table></div>`;
  document.getElementById('af').onsubmit = (e) => { e.preventDefault(); const v = e.target.elements.q.value.trim(); location.hash = '#/audit' + (v ? '?q=' + encodeURIComponent(v) : ''); };
}

function pageAccount() {
  $c().innerHTML = `
    <div class="page-h"><div class="bubble bg-teal">${icon('user', 20)}</div><h1>${esc(t('account'))}</h1></div>
    <div class="card" style="max-width:520px">
      <dl class="info" style="margin-bottom:1.2rem"><dt>${esc(t('full_name'))}</dt><dd>${esc(S.me.full_name)}</dd><dt>${esc(t('username'))}</dt><dd class="num">${esc(S.me.username)}</dd>
        <dt>${esc(t('role'))}</dt><dd>${roleBadge(S.me.role)}</dd></dl>
      <h2>${icon('key-round', 17)} ${esc(t('change_password'))}</h2>
      <form id="pf"><div class="field"><label>${esc(t('current_password'))}</label><input name="current" type="password" dir="ltr" required></div>
        <div class="field"><label>${esc(t('next_password'))}</label><input name="next" type="password" dir="ltr" required minlength="6"></div>
        <button class="btn-p" type="submit">${icon('save', 16)} ${esc(t('save'))}</button></form></div>`;
  onSubmit(document.getElementById('pf'), async (d, f) => { await api('changePassword', d); f.reset(); toast(t('password_changed')); });
}

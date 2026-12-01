/* Eventos con amigos — cliente PWA */
(() => {
'use strict';

// ---------- Utilidades ----------
const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const qs = (sel, root = document) => root.querySelector(sel);
const qsa = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(path, opts = {}) {
  const o = { credentials: 'same-origin', ...opts, headers: { ...(opts.headers || {}) } };
  if (o.body && !(o.body instanceof FormData)) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  const res = await fetch(path, o);
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 401 && state.me) { state.me = null; go('#/login'); }
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg) {
  qs('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), 3200);
}

function fmtDate(d) {
  if (!d) return 'Sin fecha';
  const dt = new Date(d.length <= 10 ? d + 'T12:00' : d);
  if (isNaN(dt)) return d;
  const opts = { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' };
  if (d.length > 10) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
  return dt.toLocaleDateString('es-ES', opts);
}

const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const state = { me: null, pendingCount: 0, vapidKey: null, installPrompt: null };
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const webauthnOK = () => !!(window.PublicKeyCredential && window.SimpleWebAuthnBrowser);

// ---------- Service worker / instalación ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installPrompt = e; });

async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast(/iPhone|iPad/.test(navigator.userAgent) && !isStandalone()
      ? 'En iPhone primero instala la app: Compartir → «Añadir a pantalla de inicio».'
      : 'Este navegador no admite notificaciones.');
    return false;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Has bloqueado las notificaciones. Actívalas en los ajustes del navegador.'); return false; }
  const reg = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(state.vapidKey.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - state.vapidKey.length % 4) % 4)), c => c.charCodeAt(0));
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
  localStorage.setItem('pushOn', '1');
  toast('Notificaciones activadas ✔');
  return true;
}
const pushEnabled = () => 'Notification' in window && Notification.permission === 'granted' && localStorage.getItem('pushOn') === '1';

async function enableFingerprint() {
  try {
    const opts = await api('/api/webauthn/register-options', { method: 'POST' });
    const att = await SimpleWebAuthnBrowser.startRegistration({ optionsJSON: opts });
    await api('/api/webauthn/register-verify', { method: 'POST', body: att });
    state.me.hasPasskey = true;
    toast('Huella activada ✔ La próxima vez podrás entrar con ella.');
    return true;
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Cancelado' : (e.message || 'No se pudo activar la huella'));
    return false;
  }
}

// ---------- Estructura ----------
function shell(content) {
  const me = state.me;
  $app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#/"><img src="/icons/icon-192.png" alt="" width="28" height="28" style="border-radius:7px">Eventos</a>
      ${me.isAdmin ? `<button data-nav="#/admin/users" title="Usuarios">👥${state.pendingCount ? `<span class="badge">${state.pendingCount}</span>` : ''}</button>` : ''}
      <button data-nav="#/profile" title="Mi perfil">${esc(me.name)}</button>
    </header>
    <main id="main">${content}</main>`;
  qsa('[data-nav]').forEach(b => b.onclick = () => go(b.dataset.nav));
  return qs('#main');
}

async function loadMe() {
  try {
    const r = await api('/api/me');
    state.me = r.user; state.pendingCount = r.pendingCount; state.vapidKey = r.vapidPublicKey;
    return true;
  } catch { state.me = null; return false; }
}

// ---------- Router ----------
async function route() {
  const hash = location.hash || '#/';
  if (!state.me && !(await loadMe())) return viewLogin();
  if (hash === '#/login') return go('#/');
  const parts = hash.slice(2).split('/');
  try {
    if (parts[0] === '' ) return viewHome();
    if (parts[0] === 'profile') return viewProfile();
    if (parts[0] === 'admin' && parts[1] === 'users' && state.me.isAdmin) return viewAdminUsers();
    if (parts[0] === 'event' && parts[1] === 'new' && state.me.isAdmin) return viewEventForm();
    if (parts[0] === 'event' && parts[1]) return viewEvent(Number(parts[1]), parts[2] || 'info');
    go('#/');
  } catch (e) { toast(e.message); }
}
window.addEventListener('hashchange', route);

// ---------- Login / registro ----------
async function viewLogin() {
  if (location.hash && location.hash !== '#/login') state.after = location.hash;
  if (location.hash !== '#/login') history.replaceState(null, '', '#/login');
  $app.innerHTML = `
    <div class="login-wrap"><div class="login-card">
      <img class="login-logo" src="/icons/icon-192.png" alt="">
      <h1>Eventos</h1>
      <p class="sub">Elige tu nombre para entrar</p>
      <select id="who"><option value="">— Selecciona tu nombre —</option></select>
      <div id="step"></div>
    </div></div>`;
  let users = [];
  try { users = await api('/api/login-users'); } catch (e) { qs('#step').innerHTML = `<div class="notice err">${esc(e.message)}</div>`; }
  const sel = qs('#who');
  sel.innerHTML += users.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
  const last = localStorage.getItem('lastUser');
  if (last && users.some(u => String(u.id) === last)) sel.value = last;
  sel.onchange = () => renderStep();
  renderStep(true);

  function renderStep(initial) {
    const u = users.find(x => String(x.id) === sel.value);
    const step = qs('#step');
    if (!u) { step.innerHTML = ''; return; }
    localStorage.setItem('lastUser', u.id);
    if (u.status === 'new') {
      step.innerHTML = `
        <div class="notice info">Es tu primera vez: crea una contraseña. El administrador tendrá que validar tu registro.</div>
        <form id="f">
          <label>Nueva contraseña</label><input type="password" id="p1" autocomplete="new-password" minlength="4" required>
          <label>Repite la contraseña</label><input type="password" id="p2" autocomplete="new-password" minlength="4" required>
          <div id="msg"></div>
          <button class="btn block" style="margin-top:1rem">Registrarme</button>
        </form>`;
      qs('#f').onsubmit = async (e) => {
        e.preventDefault();
        const p1 = qs('#p1').value, p2 = qs('#p2').value;
        if (p1 !== p2) return qs('#msg').innerHTML = `<div class="notice err">Las contraseñas no coinciden</div>`;
        try {
          await api('/api/register', { method: 'POST', body: { userId: u.id, password: p1 } });
          u.status = 'pending'; renderStep();
        } catch (err) { qs('#msg').innerHTML = `<div class="notice err">${esc(err.message)}</div>`; }
      };
      return;
    }
    if (u.status === 'pending') {
      step.innerHTML = `<div class="notice info">⏳ Tu registro está pendiente de validación por el administrador. Vuelve a intentarlo en un rato.</div>`;
      return;
    }
    step.innerHTML = `
      ${u.hasPasskey && webauthnOK() ? `<button class="btn gold block" id="fp" style="margin-top:1rem">☝️ Entrar con huella</button><div class="or">o con contraseña</div>` : ''}
      <form id="f">
        <label>Contraseña</label><input type="password" id="pw" autocomplete="current-password" required>
        <div id="msg"></div>
        <button class="btn block" style="margin-top:1rem">Entrar</button>
      </form>`;
    const done = async () => { await loadMe(); const to = state.after || '#/'; state.after = null; go(to); };
    qs('#f').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/login', { method: 'POST', body: { userId: u.id, password: qs('#pw').value } });
        if (r.needsPassword) { u.status = 'new'; return renderStep(); }
        await done();
      } catch (err) { qs('#msg').innerHTML = `<div class="notice err">${esc(err.message)}</div>`; }
    };
    const fp = qs('#fp');
    if (fp) {
      fp.onclick = async () => {
        try {
          const opts = await api('/api/webauthn/login-options', { method: 'POST', body: { userId: u.id } });
          const resp = await SimpleWebAuthnBrowser.startAuthentication({ optionsJSON: opts });
          await api('/api/webauthn/login-verify', { method: 'POST', body: { userId: u.id, response: resp } });
          await done();
        } catch (err) {
          if (err.name !== 'NotAllowedError') qs('#msg').innerHTML = `<div class="notice err">${esc(err.message)}</div>`;
        }
      };
      if (initial && isStandalone()) fp.click(); // en la app instalada, lanza la huella directamente
    } else qs('#pw').focus();
  }
}

// ---------- Inicio: lista de eventos ----------
async function viewHome() {
  const main = shell('<div class="spinner"></div>');
  const events = await api('/api/events');
  const me = state.me;
  const tips = [];
  if (me.isAdmin && state.pendingCount) tips.push(`<div class="card notice info" style="cursor:pointer" onclick="location.hash='#/admin/users'">🔔 Tienes <b>${state.pendingCount}</b> registro(s) pendientes de validar.</div>`);
  if (!isStandalone() && (state.installPrompt || /iPhone|iPad/.test(navigator.userAgent)) && !localStorage.getItem('hideInstall'))
    tips.push(`<div class="card install-banner"><div class="grow"><b>Instala la app</b><div class="small muted">${state.installPrompt ? 'Acceso directo, huella y notificaciones.' : 'Pulsa Compartir ⬆️ y «Añadir a pantalla de inicio».'}</div></div>${state.installPrompt ? '<button class="btn small" id="install">Instalar</button>' : ''}<button class="btn ghost small" id="hideInstall">✕</button></div>`);
  if (me.isAdmin && !pushEnabled()) tips.push(`<div class="card install-banner"><div class="grow"><b>Avisos de nuevos registros</b><div class="small muted">Activa las notificaciones en este móvil.</div></div><button class="btn small" id="push">Activar</button></div>`);
  else if (!me.hasPasskey && webauthnOK() && !localStorage.getItem('hideFp')) tips.push(`<div class="card install-banner"><div class="grow"><b>Entra con tu huella</b><div class="small muted">Sin escribir la contraseña.</div></div><button class="btn small" id="fp">Activar</button><button class="btn ghost small" id="hideFp">✕</button></div>`);

  main.innerHTML = `
    ${tips.join('')}
    <div class="section-title"><h1>${me.isAdmin ? 'Eventos' : 'Mis eventos'}</h1>
      ${me.isAdmin ? '<a class="btn" href="#/event/new">+ Nuevo evento</a>' : ''}</div>
    ${events.length ? `<div class="grid">${events.map(e => `
      <a class="card event-card" href="#/event/${e.id}">
        <div class="cover" ${e.coverPhoto ? `style="background-image:url('/media/${e.coverPhoto}')"` : ''}></div>
        <div class="body">
          <div class="date">${esc(fmtDate(e.date))}</div>
          <h2 style="margin:.2rem 0">${esc(e.name)}</h2>
          <div class="small muted">${e.place ? '📍 ' + esc(e.place) + ' · ' : ''}👥 ${e.attendeeCount} · 📷 ${e.photoCount}</div>
        </div>
      </a>`).join('')}</div>`
    : `<div class="empty-state"><div class="big">🎉</div><p>${me.isAdmin ? 'Aún no hay eventos. ¡Crea el primero!' : 'Todavía no te han añadido a ningún evento.'}</p></div>`}`;

  qs('#install')?.addEventListener('click', async () => { state.installPrompt.prompt(); await state.installPrompt.userChoice; state.installPrompt = null; viewHome(); });
  qs('#hideInstall')?.addEventListener('click', () => { localStorage.setItem('hideInstall', '1'); viewHome(); });
  qs('#push')?.addEventListener('click', async () => { if (await enablePush()) viewHome(); });
  qs('#fp')?.addEventListener('click', async () => { if (await enableFingerprint()) viewHome(); });
  qs('#hideFp')?.addEventListener('click', () => { localStorage.setItem('hideFp', '1'); viewHome(); });
}

// ---------- Perfil ----------
function viewProfile() {
  const me = state.me;
  const main = shell(`
    <h1>${esc(me.name)}</h1>
    <div class="card">
      <h3>☝️ Acceso con huella</h3>
      ${!webauthnOK() ? '<p class="muted">Este dispositivo o navegador no admite huella / Face ID.</p>' :
        me.hasPasskey ? `<p class="muted">Activado. Puedes añadirlo también en otro dispositivo.</p>
          <div class="row"><button class="btn secondary shrink" id="fp">Añadir este dispositivo</button><button class="btn ghost shrink" id="fpoff">Desactivar</button></div>`
        : `<p class="muted">Entra con tu huella o Face ID sin escribir la contraseña.</p><button class="btn" id="fp">Activar huella</button>`}
    </div>
    <div class="card">
      <h3>🔔 Notificaciones</h3>
      <p class="muted">${me.isAdmin ? 'Recibe avisos cuando alguien se registre.' : 'Te avisaremos cuando te añadan a un evento o se sorteen los sitios.'}</p>
      <div class="row"><button class="btn shrink" id="push">${pushEnabled() ? 'Reactivar en este dispositivo' : 'Activar notificaciones'}</button>
      ${pushEnabled() ? '<button class="btn ghost shrink" id="pushtest">Enviar prueba</button>' : ''}</div>
    </div>
    ${me.isAdmin ? '' : `<div class="card"><h3>🔑 Cambiar contraseña</h3>
      <form id="pwf"><label>Actual</label><input type="password" id="cur" required autocomplete="current-password">
      <label>Nueva</label><input type="password" id="nw" required minlength="4" autocomplete="new-password">
      <button class="btn" style="margin-top:1rem">Guardar</button></form></div>`}
    <button class="btn ghost block" id="logout">Cerrar sesión</button>`);
  qs('#fp', main)?.addEventListener('click', async () => { if (await enableFingerprint()) viewProfile(); });
  qs('#fpoff', main)?.addEventListener('click', async () => { if (!confirm('¿Desactivar la huella en todos tus dispositivos?')) return; await api('/api/webauthn', { method: 'DELETE' }); state.me.hasPasskey = false; viewProfile(); });
  qs('#push', main).onclick = async () => { if (await enablePush()) viewProfile(); };
  qs('#pushtest', main)?.addEventListener('click', () => api('/api/push/test', { method: 'POST' }).then(() => toast('Enviada')));
  qs('#pwf', main)?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('/api/me/password', { method: 'POST', body: { current: qs('#cur').value, next: qs('#nw').value } }); toast('Contraseña cambiada'); e.target.reset(); }
    catch (err) { toast(err.message); }
  });
  qs('#logout', main).onclick = async () => { await api('/api/logout', { method: 'POST' }); state.me = null; go('#/login'); };
}

// ---------- Admin: usuarios ----------
async function viewAdminUsers() {
  const main = shell('<div class="spinner"></div>');
  const users = await api('/api/admin/users');
  const others = users.filter(u => !u.isAdmin);
  const pending = others.filter(u => u.status === 'pending');
  state.pendingCount = pending.length;
  const statusLabel = { new: 'sin registrar', pending: 'pendiente', approved: 'activo' };
  const partnerOpts = (u) => `<option value="">— sin pareja —</option>` + others.filter(o => o.id !== u.id).map(o => `<option value="${o.id}" ${o.id === u.partnerId ? 'selected' : ''}>${esc(o.name)}</option>`).join('');

  main.innerHTML = `
    <h1>Usuarios</h1>
    ${pending.length ? `<div class="card" style="border-color:var(--gold)"><h3>🔔 Pendientes de validar</h3><ul class="list">
      ${pending.map(u => `<li><span class="grow"><b>${esc(u.name)}</b></span>
        <button class="btn small" data-approve="${u.id}">Aprobar</button>
        <button class="btn ghost small" data-reset="${u.id}">Rechazar</button></li>`).join('')}</ul></div>` : ''}
    <div class="card">
      <div class="section-title"><h3>Todos (${others.length})</h3>
        <label class="btn secondary small shrink" style="margin:0">📥 Importar Excel<input type="file" id="xl" accept=".xlsx" hidden></label></div>
      <p class="small muted" style="margin-top:0">Excel: columna A chicos, columna B chicas; en la misma fila van las parejas. Los nombres existentes no se duplican.</p>
      <ul class="list">${others.map(u => `
        <li data-id="${u.id}">
          <span class="grow"><b>${esc(u.name)}</b> <span class="status ${u.status}">${statusLabel[u.status]}</span></span>
          <select class="shrink" data-gender style="width:auto"><option value="">?</option><option value="M" ${u.gender === 'M' ? 'selected' : ''}>Chico</option><option value="F" ${u.gender === 'F' ? 'selected' : ''}>Chica</option></select>
          <select class="shrink" data-partner style="width:auto;max-width:160px">${partnerOpts(u)}</select>
          <button class="btn ghost small" data-menu="${u.id}">⋯</button>
        </li>`).join('')}</ul>
    </div>
    <div class="card"><h3>Añadir usuario</h3>
      <form id="add" class="row">
        <input id="nname" placeholder="Nombre" required>
        <select id="ngender" class="shrink" style="width:auto"><option value="M">Chico</option><option value="F">Chica</option></select>
        <button class="btn shrink">Añadir</button>
      </form></div>`;

  qsa('[data-approve]', main).forEach(b => b.onclick = async () => { await api(`/api/admin/users/${b.dataset.approve}/approve`, { method: 'POST' }); toast('Aprobado'); viewAdminUsers(); });
  qsa('[data-reset]', main).forEach(b => b.onclick = async () => { await api(`/api/admin/users/${b.dataset.reset}/reset`, { method: 'POST' }); toast('Registro rechazado'); viewAdminUsers(); });
  qsa('li[data-id]', main).forEach(li => {
    const id = li.dataset.id;
    const save = async (body) => { try { await api(`/api/admin/users/${id}`, { method: 'PUT', body }); toast('Guardado'); viewAdminUsers(); } catch (e) { toast(e.message); } };
    qs('[data-gender]', li).onchange = (e) => save({ gender: e.target.value, partnerId: undefined });
    qs('[data-partner]', li).onchange = (e) => save({ gender: qs('[data-gender]', li).value, partnerId: e.target.value ? Number(e.target.value) : null });
    qs('[data-menu]', li).onclick = () => userMenu(users.find(u => String(u.id) === id));
  });
  qs('#add', main).onsubmit = async (e) => {
    e.preventDefault();
    try { await api('/api/admin/users', { method: 'POST', body: { name: qs('#nname').value, gender: qs('#ngender').value } }); viewAdminUsers(); }
    catch (err) { toast(err.message); }
  };
  qs('#xl', main).onchange = async (e) => {
    const fd = new FormData(); fd.append('file', e.target.files[0]);
    try { const r = await api('/api/admin/import', { method: 'POST', body: fd }); toast(`Importado: ${r.created} nuevos, ${r.couples} parejas`); viewAdminUsers(); }
    catch (err) { toast(err.message); }
  };
}

function userMenu(u) {
  const d = document.createElement('dialog');
  d.innerHTML = `<h3>${esc(u.name)}</h3>
    <label>Nombre</label><input id="rn" value="${esc(u.name)}">
    <div class="row" style="margin-top:1rem"><button class="btn" id="ren">Renombrar</button></div>
    <hr style="border:0;border-top:1px solid var(--line);margin:1rem 0">
    <div style="display:grid;gap:.5rem">
      ${u.status !== 'new' ? '<button class="btn secondary" id="rst">Resetear contraseña y huella</button>' : ''}
      <button class="btn danger" id="del">Eliminar usuario</button>
      <button class="btn ghost" id="cls">Cerrar</button>
    </div>`;
  document.body.appendChild(d); d.showModal();
  const close = () => { d.close(); d.remove(); };
  qs('#cls', d).onclick = close;
  qs('#ren', d).onclick = async () => { try { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { name: qs('#rn', d).value, gender: u.gender } }); close(); viewAdminUsers(); } catch (e) { toast(e.message); } };
  qs('#rst', d)?.addEventListener('click', async () => { if (!confirm('El usuario tendrá que crear una contraseña nueva y ser validado de nuevo. ¿Continuar?')) return; await api(`/api/admin/users/${u.id}/reset`, { method: 'POST' }); close(); viewAdminUsers(); });
  qs('#del', d).onclick = async () => { if (!confirm(`¿Eliminar a ${u.name}?`)) return; await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); close(); viewAdminUsers(); };
}

// ---------- Crear / editar evento ----------
function viewEventForm(ev) {
  const main = shell(`
    <h1>${ev ? 'Editar evento' : 'Nuevo evento'}</h1>
    <form class="card" id="ef">
      <label>Nombre</label><input id="en" required value="${esc(ev?.name)}" placeholder="Cena de Navidad">
      <label>Fecha y hora</label><input id="ed" type="datetime-local" value="${esc(ev?.date)}">
      <label>Lugar</label><input id="ep" value="${esc(ev?.place)}" placeholder="Restaurante…">
      <label>Descripción</label><textarea id="ex">${esc(ev?.description)}</textarea>
      <div class="row" style="margin-top:1rem">
        <button class="btn">${ev ? 'Guardar' : 'Crear evento'}</button>
        <a class="btn ghost shrink" href="${ev ? `#/event/${ev.id}` : '#/'}">Cancelar</a>
      </div>
      ${ev ? '<button type="button" class="btn danger block" id="edel" style="margin-top:1.5rem">Eliminar evento</button>' : ''}
    </form>`);
  qs('#ef', main).onsubmit = async (e) => {
    e.preventDefault();
    const body = { name: qs('#en').value, date: qs('#ed').value, place: qs('#ep').value, description: qs('#ex').value };
    try {
      if (ev) { await api(`/api/events/${ev.id}`, { method: 'PUT', body }); go(`#/event/${ev.id}`); }
      else { const r = await api('/api/events', { method: 'POST', body }); go(`#/event/${r.id}/config`); }
    } catch (err) { toast(err.message); }
  };
  qs('#edel', main)?.addEventListener('click', async () => {
    if (!confirm('¿Eliminar el evento con todas sus fotos? No se puede deshacer.')) return;
    await api(`/api/events/${ev.id}`, { method: 'DELETE' }); go('#/');
  });
}

// ---------- Vista de evento ----------
async function viewEvent(id, tab) {
  const main = shell('<div class="spinner"></div>');
  let data;
  try { data = await api(`/api/events/${id}`); } catch (e) { main.innerHTML = `<div class="notice err">${esc(e.message)}</div>`; return; }
  if (tab === 'edit' && state.me.isAdmin) return viewEventForm(data.event);
  const ev = data.event;
  const tabs = [['info', 'Info'], ['photos', '📷 Fotos'], ['seats', '🍽️ Mesas']];
  if (state.me.isAdmin) tabs.push(['config', '⚙️ Configurar']);
  main.innerHTML = `
    <div class="small muted" style="margin-bottom:.2rem"><a href="#/">← Eventos</a></div>
    <h1>${esc(ev.name)}</h1>
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/event/${id}/${k}" class="${k === tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    <section id="tab"></section>`;
  const sec = qs('#tab', main);
  if (tab === 'photos') return tabPhotos(sec, id);
  if (tab === 'seats') return tabSeats(sec, data);
  if (tab === 'config' && state.me.isAdmin) return tabConfig(sec, data);
  tabInfo(sec, data);
}

function personChip(a, extra = '') {
  return `<span class="chip ${a.gender || ''} ${a.isGuest ? 'guest' : ''}">${esc(a.name)}${extra}</span>`;
}

function tabInfo(sec, { event: ev, attendees }) {
  sec.innerHTML = `
    <div class="card">
      <p><b>📅</b> ${esc(fmtDate(ev.date))}</p>
      ${ev.place ? `<p><b>📍</b> <a href="https://maps.google.com/?q=${encodeURIComponent(ev.place)}" target="_blank" rel="noopener">${esc(ev.place)}</a></p>` : ''}
      ${ev.description ? `<p style="white-space:pre-wrap">${esc(ev.description)}</p>` : ''}
      ${state.me.isAdmin ? `<a class="btn ghost small" href="#/event/${ev.id}/edit">✏️ Editar</a>` : ''}
    </div>
    <div class="card">
      <h3>Asistentes (${attendees.length})</h3>
      ${attendees.length ? `<div class="chips">${attendees.map(a => personChip(a)).join('')}</div>` : '<p class="muted">Aún no hay asistentes.</p>'}
    </div>`;
}

// ---------- Fotos ----------
async function resizeImage(file, max = 2400, quality = 0.86) {
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(file.type) || file.type === 'image/gif') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 2.5e6) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

async function tabPhotos(sec, id) {
  sec.innerHTML = `
    <div class="section-title"><h2>Fotos</h2>
      <label class="btn shrink" style="margin:0">⬆️ Subir fotos<input type="file" id="up" accept="image/*" multiple hidden></label></div>
    <div id="upmsg"></div>
    <div id="pg"><div class="spinner"></div></div>`;
  const photos = await api(`/api/events/${id}/photos`);
  const pg = qs('#pg', sec);
  pg.innerHTML = photos.length
    ? `<div class="photo-grid">${photos.map((p, i) => `<img loading="lazy" src="/media/${p.id}" data-i="${i}" alt="">`).join('')}</div>`
    : `<div class="empty-state"><div class="big">📷</div><p>Sé el primero en subir fotos.</p></div>`;
  qsa('img[data-i]', pg).forEach(img => img.onclick = () => lightbox(photos, Number(img.dataset.i), () => tabPhotos(sec, id)));
  qs('#up', sec).onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const msg = qs('#upmsg', sec);
    const BATCH = 5;
    try {
      for (let i = 0; i < files.length; i += BATCH) {
        msg.innerHTML = `<div class="notice info">Subiendo ${Math.min(i + BATCH, files.length)} de ${files.length}…</div>`;
        const fd = new FormData();
        for (const f of files.slice(i, i + BATCH)) fd.append('photos', await resizeImage(f));
        await api(`/api/events/${id}/photos`, { method: 'POST', body: fd });
      }
      msg.innerHTML = ''; toast(`${files.length} foto(s) subidas ✔`);
    } catch (err) { msg.innerHTML = `<div class="notice err">${esc(err.message)}</div>`; }
    tabPhotos(sec, id);
  };
}

function lightbox(photos, idx, onChange) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  document.body.appendChild(lb);
  document.body.style.overflow = 'hidden';
  const close = () => { lb.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowLeft') show(idx - 1); if (e.key === 'ArrowRight') show(idx + 1); };
  document.addEventListener('keydown', key);
  function show(i) {
    idx = (i + photos.length) % photos.length;
    const p = photos[idx];
    const canDel = state.me.isAdmin || p.userId === state.me.id;
    lb.innerHTML = `
      <div class="lb-img"><img src="/media/${p.id}" alt=""></div>
      ${photos.length > 1 ? '<button class="lb-nav lb-prev">‹</button><button class="lb-nav lb-next">›</button>' : ''}
      <button class="lb-nav lb-close">✕</button>
      <div class="lb-bar"><span class="grow">${esc(p.author)} · ${idx + 1}/${photos.length}</span>
        <a class="btn small" href="/media/${p.id}?download=1" download>⬇️</a>
        ${canDel ? '<button class="btn small" id="lbdel">🗑️</button>' : ''}</div>`;
    qs('.lb-close', lb).onclick = close;
    qs('.lb-prev', lb)?.addEventListener('click', () => show(idx - 1));
    qs('.lb-next', lb)?.addEventListener('click', () => show(idx + 1));
    qs('#lbdel', lb)?.addEventListener('click', async () => {
      if (!confirm('¿Borrar esta foto?')) return;
      await api(`/api/photos/${p.id}`, { method: 'DELETE' }); close(); onChange();
    });
    let x0 = null;
    const area = qs('.lb-img', lb);
    area.ontouchstart = (e) => { x0 = e.touches[0].clientX; };
    area.ontouchend = (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) show(idx + (dx < 0 ? 1 : -1)); x0 = null; };
  }
  show(idx);
}

// ---------- Mesas (vista) ----------
function renderTable(t, byId, myAid, partnerAids) {
  const seat = (aid) => {
    if (aid == null) return `<div class="seat empty">libre</div>`;
    const a = byId.get(aid) || { name: '?' };
    return `<div class="seat ${a.gender || ''} ${aid === myAid ? 'me' : ''} ${partnerAids.has(aid) ? 'partner' : ''}">${esc(a.name)}</div>`;
  };
  if (t.shape === 'round') {
    const n = t.seats;
    const seats = t.seating.map((aid, i) => {
      const ang = (i / n) * 2 * Math.PI - Math.PI / 2;
      const x = 50 + 41 * Math.cos(ang), y = 50 + 41 * Math.sin(ang);
      return seat(aid).replace('class="seat', `style="left:${x}%;top:${y}%" class="seat`);
    }).join('');
    return `<div class="round-table"><div class="board">${esc(t.name)}</div>${seats}</div>`;
  }
  const a = Math.ceil(t.seats / 2);
  const left = t.seating.slice(0, a), right = t.seating.slice(a);
  const rows = left.map((aid, i) => `<div style="grid-column:1;grid-row:${i + 1}">${seat(aid)}</div>` +
    (i < right.length ? `<div style="grid-column:3;grid-row:${i + 1}">${seat(right[i])}</div>` : '')).join('');
  return `<div class="rect-v" style="grid-template-rows:repeat(${a}, auto)">
    <div class="rect-board-v" style="grid-row:1 / span ${a}"></div>${rows}</div>`;
}

function tabSeats(sec, data) {
  const { event: ev, attendees, tables } = data;
  const byId = new Map(attendees.map(a => [a.id, a]));
  const mine = attendees.find(a => a.userId === state.me.id);
  const myAid = mine?.id;
  const partnerAids = new Set();
  const drawn = tables.some(t => t.seating);
  if (!drawn) {
    sec.innerHTML = `<div class="empty-state"><div class="big">🍽️</div><p>${state.me.isAdmin ? 'Aún no has sorteado los sitios. Ve a «Configurar».' : 'Los sitios todavía no se han sorteado.'}</p></div>`;
    return;
  }
  const list = tables.filter(t => t.seating);
  let idx = Math.max(0, myAid ? list.findIndex(t => t.seating.includes(myAid)) : 0);
  const myTable = myAid ? list.find(t => t.seating.includes(myAid)) : null;
  const many = list.length > 1;
  sec.innerHTML = `
    ${state.me.isAdmin && !ev.seating_published ? '<div class="notice info">Solo tú ves este sorteo. Publícalo desde «Configurar» para que lo vean los demás.</div>' : ''}
    ${myTable ? `<div class="notice ok">Te sientas en <b>${esc(myTable.name)}</b> ✨</div>` : ''}
    ${many ? `<div class="table-nav">
      <button class="btn ghost small shrink" id="prev" aria-label="Mesa anterior">‹</button>
      <div class="table-dots">${list.map((t, i) => `<button data-i="${i}" class="${t === myTable ? 'mine' : ''}" aria-label="${esc(t.name)}"></button>`).join('')}</div>
      <button class="btn ghost small shrink" id="next" aria-label="Mesa siguiente">›</button>
    </div>` : ''}
    <div id="tview"></div>`;
  const view = qs('#tview', sec);
  function show(i, dir = 0) {
    idx = (i + list.length) % list.length;
    const t = list[idx];
    view.innerHTML = `<div class="card table-block ${dir ? (dir > 0 ? 'slide-l' : 'slide-r') : ''}">
        <h3 style="margin-bottom:.1rem">${esc(t.name)}</h3>
        <p class="small muted" style="margin:0 0 .6rem">${many ? `Mesa ${idx + 1} de ${list.length} · ` : ''}${t.seating.filter(x => x != null).length}/${t.seats} sitios${t === myTable ? ' · <b style="color:var(--ok)">tu mesa</b>' : ''}</p>
        ${renderTable(t, byId, myAid, partnerAids)}
      </div>`;
    qsa('.table-dots button', sec).forEach((b, k) => b.classList.toggle('active', k === idx));
    if (t === myTable) setTimeout(() => qs('.seat.me', view)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' }), 100);
  }
  if (many) {
    qs('#prev', sec).onclick = () => show(idx - 1, -1);
    qs('#next', sec).onclick = () => show(idx + 1, 1);
    qsa('.table-dots button', sec).forEach(b => b.onclick = () => { const i = Number(b.dataset.i); show(i, i > idx ? 1 : -1); });
    // Deslizar con el dedo para cambiar de mesa
    let x0 = null, y0 = null;
    view.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    view.addEventListener('touchend', e => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) show(idx + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
    }, { passive: true });
  }
  show(idx);
}

// ---------- Configuración (admin) ----------
async function tabConfig(sec, data) {
  const id = data.event.id;
  const users = await api('/api/admin/users');
  const others = users.filter(u => !u.isAdmin);
  const att = data.attendees;
  const inEvent = new Set(att.filter(a => a.userId).map(a => a.userId));
  const guests = att.filter(a => a.isGuest);
  const reload = () => viewEvent(id, 'config');
  const drawn = data.tables.some(t => t.seating);
  const cfg = { count: data.tables.length || 1, seats: data.tables[0]?.seats || 8, shape: data.tables[0]?.shape || 'rect' };

  // Parejas según el listado de usuarios: chico a la izquierda, chica a la derecha
  const byUid = new Map(others.map(u => [u.id, u]));
  const byName = (x, y) => x.name.localeCompare(y.name, 'es');
  const used = new Set(), couples = [];
  for (const u of [...others].sort(byName)) {
    const p = u.partnerId && byUid.get(u.partnerId);
    if (!p || used.has(u.id) || used.has(p.id)) continue;
    const [left, right] = (u.gender === 'F' && p.gender !== 'F') ? [p, u] : [u, p];
    couples.push([left, right]); used.add(u.id); used.add(p.id);
  }
  const singles = others.filter(u => !used.has(u.id)).sort(byName);
  const menS = singles.filter(u => u.gender !== 'F'), womenS = singles.filter(u => u.gender === 'F');
  const box = (u) => `<label class="${u.gender || ''}"><input type="checkbox" value="${u.id}" ${inEvent.has(u.id) ? 'checked' : ''}>${esc(u.name)}</label>`;
  const guestBox = (a) => `<div class="guest-row ${a.gender || ''}"><span>${esc(a.name)} <span class="small muted">(invitado)</span></span><button data-delg="${a.id}" title="Quitar">×</button></div>`;
  const col = (list, g) => list.map(box).join('') + guests.filter(a => (g === 'F') === (a.gender === 'F')).map(guestBox).join('');

  sec.innerHTML = `
    <div class="card">
      <div class="section-title"><h3><span class="step">1</span>Asistentes</h3>
        <span class="row shrink"><button class="btn ghost small" id="all">Todos</button><button class="btn ghost small" id="none">Ninguno</button></span></div>
      <p class="small muted" style="margin-top:0">Las parejas (según el listado de usuarios) van en la misma fila. Nunca se sentarán juntas, enfrente ni en diagonal.</p>
      <div class="att-grid" id="cl">
        <div class="att-head M">Chicos</div><div></div><div class="att-head F">Chicas</div>
        ${couples.map(([m, f]) => `${box(m)}<div class="heart">💑</div>${box(f)}`).join('')}
        ${singles.length || guests.length ? `<div class="att-sep">Sin pareja</div>
          <div class="att-col">${col(menS, 'M')}</div><div></div><div class="att-col">${col(womenS, 'F')}</div>` : ''}
      </div>
      <button class="btn" id="saveAtt" style="margin-top:.8rem">Guardar asistentes</button>
      <h3 style="margin-top:1.2rem">Añadir invitado</h3>
      <p class="small muted" style="margin-top:0">Personas que no usan la app pero participan en el sorteo.</p>
      <form id="gf" class="row">
        <input id="gn" placeholder="Nombre del invitado" required>
        <select id="gg" class="shrink" style="width:auto"><option value="M">Chico</option><option value="F">Chica</option></select>
        <button class="btn secondary shrink">Añadir</button>
      </form>
    </div>

    <div class="card">
      <div class="section-title"><h3><span class="step">2</span>Mesas</h3></div>
      <div class="row" style="align-items:flex-end">
        <div><label>Tipo de mesa</label><select id="nsh"><option value="rect">Rectangular</option><option value="round" ${cfg.shape === 'round' ? 'selected' : ''}>Redonda</option></select></div>
        <div><label>Nº de mesas</label><input type="number" id="nt" min="1" max="30" value="${cfg.count}"></div>
        <div><label>Asistentes por mesa</label><input type="number" id="ns" min="2" max="100" value="${cfg.seats}"></div>
      </div>
      <p class="small" id="cap" style="margin:.7rem 0 0"></p>
    </div>

    <div class="card">
      <div class="section-title"><h3><span class="step">3</span>Sorteo</h3></div>
      <p class="small muted" style="margin-top:0">Reparte a todos los asistentes entre las mesas al azar.</p>
      <div class="row">
        <button class="btn gold" id="draw">🎲 ${drawn ? 'Volver a sortear' : 'Sortear sitios'}</button>
        ${drawn ? `<button class="btn ${data.event.seating_published ? 'ghost' : ''}" id="pub">${data.event.seating_published ? 'Ocultar a los asistentes' : '📣 Publicar a los asistentes'}</button>` : ''}
      </div>
      ${drawn ? `<p class="small muted">${data.event.seating_published ? '✅ Publicado: los asistentes ya lo ven.' : 'Sin publicar: solo tú lo ves.'} <a href="#/event/${id}/seats">Ver mesas →</a></p>` : ''}
    </div>`;

  const checkedIds = () => qsa('#cl input:checked', sec).map(i => Number(i.value));
  const readCfg = () => ({ count: Number(qs('#nt', sec).value) || 0, seats: Number(qs('#ns', sec).value) || 0, shape: qs('#nsh', sec).value });
  function updateCap() {
    const n = checkedIds().length + guests.length, c = readCfg(), plazas = c.count * c.seats;
    const el = qs('#cap', sec);
    el.textContent = `${n} asistentes · ${plazas} plazas` + (n > plazas ? ' — faltan plazas' : '');
    el.style.color = n > plazas ? 'var(--danger)' : 'var(--muted)';
  }
  qsa('#cl input, #nt, #ns', sec).forEach(i => i.addEventListener('input', updateCap));
  updateCap();

  // 1. Asistentes
  qs('#all', sec).onclick = () => { qsa('#cl input', sec).forEach(i => i.checked = true); updateCap(); };
  qs('#none', sec).onclick = () => { qsa('#cl input', sec).forEach(i => i.checked = false); updateCap(); };
  const saveAttendees = () => api(`/api/events/${id}/attendees`, { method: 'PUT', body: { userIds: checkedIds() } });
  qs('#saveAtt', sec).onclick = async () => { await saveAttendees(); toast('Asistentes guardados'); reload(); };
  qs('#gf', sec).onsubmit = async (e) => {
    e.preventDefault();
    await saveAttendees();
    await api(`/api/events/${id}/guests`, { method: 'POST', body: { name: qs('#gn', sec).value, gender: qs('#gg', sec).value } });
    reload();
  };
  qsa('[data-delg]', sec).forEach(b => b.onclick = async () => { await api(`/api/events/${id}/attendees/${b.dataset.delg}`, { method: 'DELETE' }); reload(); });

  // 3. Sorteo: guarda asistentes y mesas, y sortea
  qs('#draw', sec).onclick = async () => {
    const c = readCfg();
    if (c.count < 1 || c.seats < 2) return toast('Indica el número de mesas y los asistentes por mesa');
    try {
      await saveAttendees();
      await api(`/api/events/${id}/draw`, { method: 'POST', body: c });
      toast('¡Sorteo hecho!'); go(`#/event/${id}/seats`);
    } catch (e) { toast(e.message); }
  };
  qs('#pub', sec)?.addEventListener('click', async () => {
    await api(`/api/events/${id}/publish`, { method: 'POST', body: { published: !data.event.seating_published } });
    toast(data.event.seating_published ? 'Ocultado' : 'Publicado y notificado ✔'); reload();
  });
}

route();
})();

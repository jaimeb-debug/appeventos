const express = require('express');
const cookieParser = require('cookie-parser');
const multer = require('multer');
const webpush = require('web-push');
const ExcelJS = require('exceljs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const { seatTable, shuffle } = require('./seating');
const cfg = require('./config');

// ---------- Rutas de datos ----------
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------- Base de datos ----------
const db = new DatabaseSync(path.join(DATA_DIR, 'eventos.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  gender TEXT,                       -- 'M' chico, 'F' chica
  partner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'new', -- new | pending | approved
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT
);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  date TEXT,
  place TEXT,
  description TEXT,
  seating_published INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS attendees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  guest_name TEXT,
  gender TEXT,
  UNIQUE(event_id, user_id)
);
CREATE TABLE IF NOT EXISTS couples (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  a_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
  b_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, a_id, b_id)
);
CREATE TABLE IF NOT EXISTS event_tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  seats INTEGER NOT NULL,
  shape TEXT NOT NULL DEFAULT 'rect'
);
CREATE TABLE IF NOT EXISTS table_pool (
  table_id INTEGER NOT NULL REFERENCES event_tables(id) ON DELETE CASCADE,
  attendee_id INTEGER NOT NULL REFERENCES attendees(id) ON DELETE CASCADE,
  PRIMARY KEY (table_id, attendee_id)
);
CREATE TABLE IF NOT EXISTS seating (
  table_id INTEGER NOT NULL REFERENCES event_tables(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  attendee_id INTEGER REFERENCES attendees(id) ON DELETE CASCADE,
  PRIMARY KEY (table_id, seat)
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

const q = (sql) => db.prepare(sql);
const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

// ---------- Contraseñas ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${h}`;
}
function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(h, 'hex'));
}

// Admin siempre presente, contraseña sincronizada con config.js
(function ensureAdmin() {
  const u = q('SELECT * FROM users WHERE name = ?').get(cfg.ADMIN_USER);
  if (!u) {
    q("INSERT INTO users (name, password_hash, status, is_admin) VALUES (?, ?, 'approved', 1)")
      .run(cfg.ADMIN_USER, hashPassword(cfg.ADMIN_PASSWORD));
  } else if (!checkPassword(cfg.ADMIN_PASSWORD, u.password_hash) || !u.is_admin) {
    q("UPDATE users SET password_hash = ?, is_admin = 1, status = 'approved' WHERE id = ?")
      .run(hashPassword(cfg.ADMIN_PASSWORD), u.id);
  }
  if (cfg.ADMIN_PASSWORD === 'CAMBIAME') console.warn('⚠️  Cambia ADMIN_PASSWORD en config.js');
})();

// ---------- Push (VAPID) ----------
const vapidFile = path.join(DATA_DIR, 'vapid.json');
let vapid;
if (fs.existsSync(vapidFile)) vapid = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
else { vapid = webpush.generateVAPIDKeys(); fs.writeFileSync(vapidFile, JSON.stringify(vapid)); }
webpush.setVapidDetails(cfg.VAPID_CONTACT, vapid.publicKey, vapid.privateKey);

async function pushTo(userIds, payload) {
  if (!userIds.length) return;
  const subs = q(`SELECT * FROM push_subs WHERE user_id IN (${userIds.map(() => '?').join(',')})`).all(...userIds);
  await Promise.all(subs.map(async (s) => {
    try { await webpush.sendNotification(JSON.parse(s.data), JSON.stringify(payload)); }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) q('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint); }
  }));
}
const adminIds = () => q('SELECT id FROM users WHERE is_admin = 1').all().map(r => r.id);

// ---------- App ----------
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

const SESSION_DAYS = 90;
function createSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_DAYS * 864e5);
  res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: SESSION_DAYS * 864e5 });
}
function auth(req, res, next) {
  const t = req.cookies.sid;
  if (t) {
    const row = q(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?`).get(t, Date.now());
    if (row && row.status === 'approved') { req.user = row; return next(); }
  }
  res.status(401).json({ error: 'No autenticado' });
}
function admin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Solo administrador' });
  next();
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const publicUser = (u) => ({ id: u.id, name: u.name, gender: u.gender, isAdmin: !!u.is_admin });

// ---------- Acceso ----------
app.get('/api/login-users', (req, res) => {
  const users = q(`SELECT u.id, u.name, u.status, u.is_admin,
      (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkeys
    FROM users u ORDER BY u.is_admin DESC, u.name COLLATE NOCASE`).all();
  res.json(users.map(u => ({ id: u.id, name: u.name, status: u.status, hasPasskey: u.passkeys > 0 })));
});

app.post('/api/login', (req, res) => {
  const { userId, password } = req.body || {};
  const u = q('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  if (u.status === 'new') return res.json({ needsPassword: true });
  if (u.status === 'pending') return res.status(403).json({ error: 'Tu registro está pendiente de validación por el administrador.' });
  if (!checkPassword(String(password || ''), u.password_hash)) return res.status(401).json({ error: 'Contraseña incorrecta' });
  createSession(req, res, u.id);
  res.json({ user: publicUser(u) });
});

app.post('/api/register', wrap(async (req, res) => {
  const { userId, password } = req.body || {};
  const u = q('SELECT * FROM users WHERE id = ?').get(userId);
  if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
  if (u.status !== 'new') return res.status(400).json({ error: 'Este usuario ya tiene contraseña.' });
  if (!password || String(password).length < 4) return res.status(400).json({ error: 'La contraseña debe tener al menos 4 caracteres.' });
  q("UPDATE users SET password_hash = ?, status = 'pending' WHERE id = ?").run(hashPassword(String(password)), u.id);
  pushTo(adminIds(), { title: 'Nuevo registro', body: `${u.name} se ha registrado y espera validación.`, url: '/#/admin/users', tag: 'registro' });
  res.json({ pending: true });
}));

app.post('/api/logout', (req, res) => {
  if (req.cookies.sid) q('DELETE FROM sessions WHERE token = ?').run(req.cookies.sid);
  res.clearCookie('sid');
  res.json({ ok: true });
});

app.get('/api/me', auth, (req, res) => {
  const pk = q('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(req.user.id).n;
  const pending = req.user.is_admin ? q("SELECT COUNT(*) AS n FROM users WHERE status = 'pending'").get().n : 0;
  res.json({ user: { ...publicUser(req.user), hasPasskey: pk > 0 }, pendingCount: pending, vapidPublicKey: vapid.publicKey });
});

app.post('/api/me/password', auth, (req, res) => {
  const { current, next: nw } = req.body || {};
  if (req.user.is_admin) return res.status(400).json({ error: 'La contraseña del admin se cambia en config.js' });
  if (!checkPassword(String(current || ''), req.user.password_hash)) return res.status(401).json({ error: 'Contraseña actual incorrecta' });
  if (!nw || String(nw).length < 4) return res.status(400).json({ error: 'Mínimo 4 caracteres' });
  q('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(nw)), req.user.id);
  res.json({ ok: true });
});

// ---------- Huella (WebAuthn / passkeys) ----------
const challenges = new Map(); // key -> { challenge, exp }
const setChallenge = (k, c) => challenges.set(k, { challenge: c, exp: Date.now() + 5 * 60e3 });
const takeChallenge = (k) => { const c = challenges.get(k); challenges.delete(k); return c && c.exp > Date.now() ? c.challenge : null; };
const rpInfo = (req) => {
  const origin = process.env.ORIGIN || `${req.protocol}://${req.get('host')}`;
  return { origin, rpID: new URL(origin).hostname };
};

app.post('/api/webauthn/register-options', auth, wrap(async (req, res) => {
  const { rpID } = rpInfo(req);
  const existing = q('SELECT id, transports FROM passkeys WHERE user_id = ?').all(req.user.id);
  const options = await generateRegistrationOptions({
    rpName: cfg.APP_NAME, rpID,
    userName: req.user.name,
    userID: new TextEncoder().encode(String(req.user.id)),
    attestationType: 'none',
    excludeCredentials: existing.map(c => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
  });
  setChallenge('reg:' + req.user.id, options.challenge);
  res.json(options);
}));

app.post('/api/webauthn/register-verify', auth, wrap(async (req, res) => {
  const { origin, rpID } = rpInfo(req);
  const expectedChallenge = takeChallenge('reg:' + req.user.id);
  if (!expectedChallenge) return res.status(400).json({ error: 'Desafío caducado, inténtalo de nuevo.' });
  const v = await verifyRegistrationResponse({ response: req.body, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
  if (!v.verified) return res.status(400).json({ error: 'No se pudo verificar la huella.' });
  const c = v.registrationInfo.credential;
  q('INSERT OR REPLACE INTO passkeys (id, user_id, public_key, counter, transports) VALUES (?, ?, ?, ?, ?)')
    .run(c.id, req.user.id, Buffer.from(c.publicKey).toString('base64url'), c.counter, JSON.stringify(c.transports || []));
  res.json({ ok: true });
}));

app.delete('/api/webauthn', auth, (req, res) => {
  q('DELETE FROM passkeys WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

app.post('/api/webauthn/login-options', wrap(async (req, res) => {
  const { rpID } = rpInfo(req);
  const u = q("SELECT * FROM users WHERE id = ? AND status = 'approved'").get(req.body?.userId);
  if (!u) return res.status(404).json({ error: 'Usuario no válido' });
  const creds = q('SELECT id, transports FROM passkeys WHERE user_id = ?').all(u.id);
  if (!creds.length) return res.status(400).json({ error: 'Este usuario no tiene huella configurada.' });
  const options = await generateAuthenticationOptions({
    rpID, userVerification: 'required',
    allowCredentials: creds.map(c => ({ id: c.id, transports: c.transports ? JSON.parse(c.transports) : undefined })),
  });
  setChallenge('auth:' + u.id, options.challenge);
  res.json(options);
}));

app.post('/api/webauthn/login-verify', wrap(async (req, res) => {
  const { origin, rpID } = rpInfo(req);
  const { userId, response } = req.body || {};
  const expectedChallenge = takeChallenge('auth:' + userId);
  if (!expectedChallenge) return res.status(400).json({ error: 'Desafío caducado, inténtalo de nuevo.' });
  const cred = q('SELECT * FROM passkeys WHERE id = ? AND user_id = ?').get(response?.id, userId);
  if (!cred) return res.status(400).json({ error: 'Huella no reconocida para este usuario.' });
  const v = await verifyAuthenticationResponse({
    response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    credential: { id: cred.id, publicKey: Buffer.from(cred.public_key, 'base64url'), counter: cred.counter, transports: JSON.parse(cred.transports || '[]') },
  });
  if (!v.verified) return res.status(401).json({ error: 'Huella no válida' });
  q('UPDATE passkeys SET counter = ? WHERE id = ?').run(v.authenticationInfo.newCounter, cred.id);
  const u = q('SELECT * FROM users WHERE id = ?').get(userId);
  createSession(req, res, u.id);
  res.json({ user: publicUser(u) });
}));

// ---------- Notificaciones ----------
app.post('/api/push/subscribe', auth, (req, res) => {
  const sub = req.body;
  if (!sub?.endpoint) return res.status(400).json({ error: 'Suscripción inválida' });
  q('INSERT OR REPLACE INTO push_subs (endpoint, user_id, data) VALUES (?, ?, ?)').run(sub.endpoint, req.user.id, JSON.stringify(sub));
  res.json({ ok: true });
});
app.post('/api/push/test', auth, wrap(async (req, res) => {
  await pushTo([req.user.id], { title: 'Prueba', body: 'Las notificaciones funcionan 🎉', url: '/' });
  res.json({ ok: true });
}));

// ---------- Administración de usuarios ----------
app.get('/api/admin/users', auth, admin, (req, res) => {
  res.json(q(`SELECT u.id, u.name, u.gender, u.partner_id AS partnerId, u.status, u.is_admin AS isAdmin,
      p.name AS partnerName FROM users u LEFT JOIN users p ON p.id = u.partner_id
      ORDER BY CASE u.status WHEN 'pending' THEN 0 ELSE 1 END, u.name COLLATE NOCASE`).all());
});

function setPartner(id, partnerId) {
  const old = q('SELECT partner_id FROM users WHERE id = ?').get(id)?.partner_id;
  if (old) q('UPDATE users SET partner_id = NULL WHERE id = ? AND partner_id = ?').run(old, id);
  if (partnerId) {
    const pOld = q('SELECT partner_id FROM users WHERE id = ?').get(partnerId)?.partner_id;
    if (pOld) q('UPDATE users SET partner_id = NULL WHERE id = ?').run(pOld);
    q('UPDATE users SET partner_id = ? WHERE id = ?').run(id, partnerId);
  }
  q('UPDATE users SET partner_id = ? WHERE id = ?').run(partnerId || null, id);
}

app.post('/api/admin/users', auth, admin, (req, res) => {
  const { name, gender, partnerId } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Nombre obligatorio' });
  try {
    tx(() => {
      const r = q('INSERT INTO users (name, gender) VALUES (?, ?)').run(name.trim(), gender || null);
      setPartner(Number(r.lastInsertRowid), partnerId || null);
    });
    res.json({ ok: true });
  } catch { res.status(400).json({ error: 'Ya existe un usuario con ese nombre' }); }
});

app.put('/api/admin/users/:id', auth, admin, (req, res) => {
  const { name, gender, partnerId } = req.body || {};
  const id = Number(req.params.id);
  try {
    tx(() => {
      if (name?.trim()) q('UPDATE users SET name = ? WHERE id = ?').run(name.trim(), id);
      q('UPDATE users SET gender = ? WHERE id = ?').run(gender || null, id);
      if (partnerId !== undefined) setPartner(id, partnerId && Number(partnerId) !== id ? Number(partnerId) : null);
    });
    res.json({ ok: true });
  } catch { res.status(400).json({ error: 'Nombre duplicado' }); }
});

app.post('/api/admin/users/:id/approve', auth, admin, (req, res) => {
  q("UPDATE users SET status = 'approved' WHERE id = ? AND status = 'pending'").run(req.params.id);
  pushTo([Number(req.params.id)], { title: '¡Acceso aprobado!', body: 'Ya puedes entrar en la app.', url: '/' });
  res.json({ ok: true });
});
// Rechazar o resetear: borra contraseña, huellas y sesiones -> vuelve a "sin registrar"
app.post('/api/admin/users/:id/reset', auth, admin, (req, res) => {
  const id = Number(req.params.id);
  const u = q('SELECT * FROM users WHERE id = ?').get(id);
  if (!u || u.is_admin) return res.status(400).json({ error: 'No permitido' });
  tx(() => {
    q("UPDATE users SET status = 'new', password_hash = NULL WHERE id = ?").run(id);
    q('DELETE FROM passkeys WHERE user_id = ?').run(id);
    q('DELETE FROM sessions WHERE user_id = ?').run(id);
  });
  res.json({ ok: true });
});
app.delete('/api/admin/users/:id', auth, admin, (req, res) => {
  const u = q('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u || u.is_admin) return res.status(400).json({ error: 'No permitido' });
  q('DELETE FROM users WHERE id = ?').run(u.id);
  res.json({ ok: true });
});

// Importar Excel: columna A chicos, columna B chicas, misma fila = pareja
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
async function importExcel(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const cellText = (c) => {
    const v = c.value;
    if (v == null) return '';
    if (typeof v === 'object') return String(v.text ?? v.result ?? (v.richText ? v.richText.map(t => t.text).join('') : '')).trim();
    return String(v).trim();
  };
  const findOrCreate = (name, gender) => {
    const u = q('SELECT * FROM users WHERE name = ?').get(name);
    if (u) { if (!u.gender && !u.is_admin) q('UPDATE users SET gender = ? WHERE id = ?').run(gender, u.id); return { id: u.id, created: false }; }
    const r = q('INSERT INTO users (name, gender) VALUES (?, ?)').run(name, gender);
    return { id: Number(r.lastInsertRowid), created: true };
  };
  let created = 0, couples = 0;
  tx(() => {
    ws.eachRow((row, rowNum) => {
      const a = cellText(row.getCell(1)), b = cellText(row.getCell(2));
      if (rowNum === 1 && /^(chic|hombre|mujer|nombre|ellos|ellas)/i.test(a + b)) return; // cabecera
      const A = a ? findOrCreate(a, 'M') : null;
      const B = b ? findOrCreate(b, 'F') : null;
      created += (A?.created ? 1 : 0) + (B?.created ? 1 : 0);
      if (A && B) { setPartner(A.id, B.id); couples++; }
    });
  });
  return { created, couples };
}
app.post('/api/admin/import', auth, admin, memUpload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Falta el archivo' });
  res.json(await importExcel(req.file.buffer));
}));

// ---------- Eventos ----------
function canAccessEvent(user, eventId) {
  if (user.is_admin) return true;
  return !!q('SELECT 1 FROM attendees WHERE event_id = ? AND user_id = ?').get(eventId, user.id);
}
function eventGuard(req, res, next) {
  const id = Number(req.params.id);
  if (!q('SELECT 1 FROM events WHERE id = ?').get(id)) return res.status(404).json({ error: 'Evento no encontrado' });
  if (!canAccessEvent(req.user, id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
  req.eventId = id; next();
}

app.get('/api/events', auth, (req, res) => {
  const sql = `SELECT e.*, (SELECT COUNT(*) FROM attendees a WHERE a.event_id = e.id) AS attendeeCount,
      (SELECT COUNT(*) FROM photos p WHERE p.event_id = e.id) AS photoCount,
      (SELECT id FROM photos p WHERE p.event_id = e.id ORDER BY id DESC LIMIT 1) AS coverPhoto
    FROM events e`;
  const rows = req.user.is_admin
    ? q(sql + ' ORDER BY e.date DESC').all()
    : q(sql + ' WHERE e.id IN (SELECT event_id FROM attendees WHERE user_id = ?) ORDER BY e.date DESC').all(req.user.id);
  res.json(rows);
});

app.post('/api/events', auth, admin, (req, res) => {
  const { name, date, place, description } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Nombre obligatorio' });
  const r = q('INSERT INTO events (name, date, place, description) VALUES (?, ?, ?, ?)').run(name.trim(), date || null, place || null, description || null);
  res.json({ id: Number(r.lastInsertRowid) });
});

app.put('/api/events/:id', auth, admin, eventGuard, (req, res) => {
  const { name, date, place, description } = req.body || {};
  q('UPDATE events SET name = ?, date = ?, place = ?, description = ? WHERE id = ?').run(name, date || null, place || null, description || null, req.eventId);
  res.json({ ok: true });
});

app.delete('/api/events/:id', auth, admin, eventGuard, (req, res) => {
  const files = q('SELECT filename FROM photos WHERE event_id = ?').all(req.eventId);
  q('DELETE FROM events WHERE id = ?').run(req.eventId);
  files.forEach(f => fs.rm(path.join(UPLOAD_DIR, f.filename), () => {}));
  res.json({ ok: true });
});

function loadEvent(id, user) {
  const event = q('SELECT * FROM events WHERE id = ?').get(id);
  const attendees = q(`SELECT a.id, a.user_id AS userId, COALESCE(u.name, a.guest_name) AS name,
      COALESCE(u.gender, a.gender) AS gender, a.user_id IS NULL AS isGuest
    FROM attendees a LEFT JOIN users u ON u.id = a.user_id WHERE a.event_id = ?
    ORDER BY name COLLATE NOCASE`).all(id).map(a => ({ ...a, isGuest: !!a.isGuest }));
  const couples = q('SELECT a_id AS a, b_id AS b FROM couples WHERE event_id = ?').all(id);
  const tables = q('SELECT * FROM event_tables WHERE event_id = ? ORDER BY position').all(id).map(t => ({
    id: t.id, name: t.name, seats: t.seats, shape: t.shape,
    pool: q('SELECT attendee_id FROM table_pool WHERE table_id = ?').all(t.id).map(r => r.attendee_id),
    seating: q('SELECT seat, attendee_id FROM seating WHERE table_id = ? ORDER BY seat').all(t.id),
  }));
  const showSeating = user.is_admin || event.seating_published;
  return {
    event: { ...event, seating_published: !!event.seating_published },
    attendees,
    couples: user.is_admin ? couples : [],
    tables: tables.map(t => ({
      ...t,
      pool: user.is_admin ? t.pool : [],
      seating: showSeating && t.seating.length ? Array.from({ length: t.seats }, (_, i) => t.seating.find(s => s.seat === i)?.attendee_id ?? null) : null,
    })),
  };
}
app.get('/api/events/:id', auth, eventGuard, (req, res) => res.json(loadEvent(req.eventId, req.user)));

// Asistentes registrados (reemplaza el conjunto; los invitados ad hoc se mantienen)
app.put('/api/events/:id/attendees', auth, admin, eventGuard, wrap(async (req, res) => {
  const ids = (req.body?.userIds || []).map(Number);
  const before = new Set(q('SELECT user_id FROM attendees WHERE event_id = ? AND user_id IS NOT NULL').all(req.eventId).map(r => r.user_id));
  tx(() => {
    for (const uid of before) if (!ids.includes(uid)) q('DELETE FROM attendees WHERE event_id = ? AND user_id = ?').run(req.eventId, uid);
    for (const uid of ids) if (!before.has(uid)) q('INSERT OR IGNORE INTO attendees (event_id, user_id) VALUES (?, ?)').run(req.eventId, uid);
  });
  const ev = q('SELECT name FROM events WHERE id = ?').get(req.eventId);
  const added = ids.filter(i => !before.has(i));
  pushTo(added, { title: 'Nuevo evento', body: `Te han añadido a «${ev.name}»`, url: `/#/event/${req.eventId}` });
  res.json({ ok: true });
}));

app.post('/api/events/:id/guests', auth, admin, eventGuard, (req, res) => {
  const { name, gender } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ error: 'Nombre obligatorio' });
  const r = q('INSERT INTO attendees (event_id, guest_name, gender) VALUES (?, ?, ?)').run(req.eventId, name.trim(), gender || null);
  res.json({ id: Number(r.lastInsertRowid) });
});

app.delete('/api/events/:id/attendees/:aid', auth, admin, eventGuard, (req, res) => {
  q('DELETE FROM attendees WHERE id = ? AND event_id = ?').run(req.params.aid, req.eventId);
  res.json({ ok: true });
});

app.put('/api/events/:id/couples', auth, admin, eventGuard, (req, res) => {
  const pairs = req.body?.pairs || [];
  const valid = new Set(q('SELECT id FROM attendees WHERE event_id = ?').all(req.eventId).map(r => r.id));
  tx(() => {
    q('DELETE FROM couples WHERE event_id = ?').run(req.eventId);
    for (const [a, b] of pairs) {
      if (a !== b && valid.has(a) && valid.has(b)) q('INSERT OR IGNORE INTO couples (event_id, a_id, b_id) VALUES (?, ?, ?)').run(req.eventId, Math.min(a, b), Math.max(a, b));
    }
  });
  res.json({ ok: true });
});

// Parejas sugeridas a partir de las parejas registradas en usuarios
app.get('/api/events/:id/suggested-couples', auth, admin, eventGuard, (req, res) => {
  const rows = q(`SELECT a1.id AS a, a2.id AS b FROM attendees a1
      JOIN users u ON u.id = a1.user_id
      JOIN attendees a2 ON a2.event_id = a1.event_id AND a2.user_id = u.partner_id
      WHERE a1.event_id = ? AND a1.id < a2.id`).all(req.eventId);
  res.json(rows);
});

// Parejas del evento: se toman del listado de usuarios (Excel), solo si ambos asisten
function eventPartners(eventId) {
  const partnerOf = new Map();
  const rows = q(`SELECT a1.id AS a, a2.id AS b FROM attendees a1
      JOIN users u ON u.id = a1.user_id
      JOIN attendees a2 ON a2.event_id = a1.event_id AND a2.user_id = u.partner_id
      WHERE a1.event_id = ? AND a1.id < a2.id`).all(eventId);
  for (const { a, b } of rows) {
    if (!partnerOf.has(a)) partnerOf.set(a, new Set());
    if (!partnerOf.has(b)) partnerOf.set(b, new Set());
    partnerOf.get(a).add(b); partnerOf.get(b).add(a);
  }
  return partnerOf;
}

// Guarda la configuración de mesas: tipo, nº de mesas y asistentes por mesa
function saveTableConfig(eventId, cfg) {
  const count = Number(cfg.count), seats = Number(cfg.seats);
  if (!(count >= 1 && count <= 30)) throw new Error('Número de mesas no válido (1-30).');
  if (!(seats >= 2 && seats <= 100)) throw new Error('Asistentes por mesa no válido (2-100).');
  const shape = cfg.shape === 'round' ? 'round' : 'rect';
  tx(() => {
    q('DELETE FROM event_tables WHERE event_id = ?').run(eventId);
    q('UPDATE events SET seating_published = 0 WHERE id = ?').run(eventId);
    for (let i = 0; i < count; i++) {
      q('INSERT INTO event_tables (event_id, position, name, seats, shape) VALUES (?, ?, ?, ?, ?)')
        .run(eventId, i, count === 1 ? 'Mesa' : `Mesa ${i + 1}`, seats, shape);
    }
  });
}

app.put('/api/events/:id/tables', auth, admin, eventGuard, (req, res) => {
  try { saveTableConfig(req.eventId, req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  res.json({ ok: true });
});

app.post('/api/events/:id/draw', auth, admin, eventGuard, (req, res) => {
  // Si llega la configuración, se guarda antes de sortear
  if (req.body && req.body.count) {
    try { saveTableConfig(req.eventId, req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
  }
  const tables = q('SELECT * FROM event_tables WHERE event_id = ? ORDER BY position').all(req.eventId);
  if (!tables.length) return res.status(400).json({ error: 'Indica el número de mesas y los asistentes por mesa.' });
  const people = q('SELECT id FROM attendees WHERE event_id = ?').all(req.eventId).map(r => r.id);
  if (!people.length) return res.status(400).json({ error: 'No hay asistentes en el evento.' });
  const capacity = tables.reduce((s, t) => s + t.seats, 0);
  if (people.length > capacity) return res.status(400).json({ error: `Hay ${people.length} asistentes y solo ${capacity} plazas. Añade mesas o plazas por mesa.` });
  const partnerOf = eventPartners(req.eventId);

  // Reparto equilibrado: cuántas personas van a cada mesa
  const sizes = tables.map(() => 0);
  for (let k = 0; k < people.length; k++) {
    let best = -1;
    sizes.forEach((n, i) => { if (n < tables[i].seats && (best < 0 || n < sizes[best])) best = i; });
    sizes[best]++;
  }

  let results = null;
  for (let attempt = 0; attempt < 60 && !results; attempt++) {
    const order = shuffle(people);
    const out = [];
    let pos = 0, ok = true;
    for (let i = 0; i < tables.length; i++) {
      const group = order.slice(pos, pos + sizes[i]); pos += sizes[i];
      const r = seatTable(group, tables[i].seats, tables[i].shape, partnerOf, 40);
      if (!r) { ok = false; break; }
      out.push([tables[i], r]);
    }
    if (ok) results = out;
  }
  if (!results) return res.status(400).json({ error: 'No es posible sentar a todos sin que alguna pareja quede junta o enfrente. Prueba con más mesas, más plazas u otro tipo de mesa.' });
  tx(() => {
    for (const [t, r] of results) {
      q('DELETE FROM seating WHERE table_id = ?').run(t.id);
      r.forEach((a, seat) => q('INSERT INTO seating (table_id, seat, attendee_id) VALUES (?, ?, ?)').run(t.id, seat, a));
    }
  });
  res.json(loadEvent(req.eventId, req.user));
});

app.post('/api/events/:id/publish', auth, admin, eventGuard, wrap(async (req, res) => {
  const pub = !!req.body?.published;
  q('UPDATE events SET seating_published = ? WHERE id = ?').run(pub ? 1 : 0, req.eventId);
  if (pub) {
    const ev = q('SELECT name FROM events WHERE id = ?').get(req.eventId);
    const ids = q('SELECT user_id FROM attendees WHERE event_id = ? AND user_id IS NOT NULL').all(req.eventId).map(r => r.user_id);
    pushTo(ids, { title: '¡Sitios sorteados!', body: `Ya puedes ver dónde te sientas en «${ev.name}»`, url: `/#/event/${req.eventId}/seats` });
  }
  res.json({ ok: true });
}));

// ---------- Fotos ----------
const photoUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + (path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg')),
  }),
  limits: { fileSize: cfg.MAX_PHOTO_MB * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

app.get('/api/events/:id/photos', auth, eventGuard, (req, res) => {
  res.json(q(`SELECT p.id, p.user_id AS userId, COALESCE(u.name, '—') AS author, p.created_at AS createdAt
    FROM photos p LEFT JOIN users u ON u.id = p.user_id WHERE p.event_id = ? ORDER BY p.id DESC`).all(req.eventId));
});

app.post('/api/events/:id/photos', auth, eventGuard, photoUpload.array('photos', 30), (req, res) => {
  for (const f of req.files || []) q('INSERT INTO photos (event_id, user_id, filename, mime) VALUES (?, ?, ?, ?)').run(req.eventId, req.user.id, f.filename, f.mimetype);
  res.json({ uploaded: (req.files || []).length });
});

app.get('/media/:pid', auth, (req, res) => {
  const p = q('SELECT * FROM photos WHERE id = ?').get(req.params.pid);
  if (!p || !canAccessEvent(req.user, p.event_id)) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=31536000, immutable');
  if (req.query.download) res.attachment(`foto-${p.id}${path.extname(p.filename)}`);
  res.type(p.mime || 'image/jpeg').sendFile(path.join(UPLOAD_DIR, p.filename));
});

app.delete('/api/photos/:pid', auth, (req, res) => {
  const p = q('SELECT * FROM photos WHERE id = ?').get(req.params.pid);
  if (!p) return res.status(404).json({ error: 'No existe' });
  if (!req.user.is_admin && p.user_id !== req.user.id) return res.status(403).json({ error: 'Solo puedes borrar tus fotos' });
  q('DELETE FROM photos WHERE id = ?').run(p.id);
  fs.rm(path.join(UPLOAD_DIR, p.filename), () => {});
  res.json({ ok: true });
});

// ---------- Estáticos ----------
app.get(['/instala', '/instalar'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'instala.html')));
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res, p) => { if (p.endsWith('sw.js')) res.set('Cache-Control', 'no-cache'); } }));

app.use((err, req, res, next) => {
  console.error(err);
  if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? `Foto demasiado grande (máx ${cfg.MAX_PHOTO_MB} MB)` : err.message });
  res.status(500).json({ error: err.message || 'Error interno' });
});

const isCliImport = process.argv[2] === '--import' && process.argv[3];

if (isCliImport) {
  // Importación por línea de comandos: npm run import -- usuarios.xlsx
  importExcel(fs.readFileSync(process.argv[3])).then(r => { console.log(`Importado: ${r.created} usuarios nuevos, ${r.couples} parejas.`); process.exit(0); });
} else {
  // Arranca el servidor inmediatamente (Hostinger exige listen() al inicio)
  app.listen(cfg.PORT, () => console.log(`Eventos en http://localhost:${cfg.PORT}`));
  // Primera ejecución: cargar usuarios desde seed/amigos.xlsx
  const seedFile = path.join(__dirname, 'seed', 'amigos.xlsx');
  const onlyAdmin = q('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0').get().n === 0;
  if (onlyAdmin && fs.existsSync(seedFile)) {
    importExcel(fs.readFileSync(seedFile))
      .then(r => console.log(`Carga inicial: ${r.created} usuarios, ${r.couples} parejas`))
      .catch(e => console.error('Error en carga inicial', e));
  }
}

module.exports = { app, importExcel };

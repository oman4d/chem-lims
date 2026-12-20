'use strict';
// النسخة المحلية: خادم Node.js + SQLite — بدون أي مكتبات خارجية
// تستخدم نفس الواجهة (docs/) ونفس منطق النظام (docs/core/lims-core.js) المستخدمين في النسخة الأونلاين.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const LimsCore = require('../docs/core/lims-core.js');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.join(__dirname, '..', 'docs');
const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'lims.db'));
db.exec('PRAGMA journal_mode = WAL;');

// ---------- إنشاء الجداول من المخطط المشترك ----------
for (const [table, cols] of Object.entries(LimsCore.SCHEMA)) {
  const defs = cols.map((c) => c === 'id' ? 'id INTEGER PRIMARY KEY' : `"${c}" ${LimsCore.colType(c) === 's' ? 'TEXT' : 'REAL'}`);
  db.exec(`CREATE TABLE IF NOT EXISTS "${table}" (${defs.join(', ')})`);
  // إضافة أعمدة جديدة إن أُضيفت للمخطط لاحقًا
  const have = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name));
  for (const c of cols) if (!have.has(c)) db.exec(`ALTER TABLE "${table}" ADD COLUMN "${c}" ${LimsCore.colType(c) === 's' ? 'TEXT' : 'REAL'}`);
}

function fromRow(table, row) {
  const o = {};
  for (const c of LimsCore.SCHEMA[table]) {
    const v = row[c];
    const t = LimsCore.colType(c);
    if (t === 'n') o[c] = v === null || v === undefined || v === '' ? null : Number(v);
    else if (t === 'b') o[c] = v === 1 || v === true || v === '1';
    else o[c] = v === null || v === undefined ? '' : String(v);
  }
  return o;
}
function toVal(c, v) {
  const t = LimsCore.colType(c);
  if (t === 'b') return v ? 1 : 0;
  if (t === 'n') return v === null || v === undefined || v === '' ? null : Number(v);
  return v === null || v === undefined ? '' : String(v);
}

const store = {
  all(table) { return db.prepare(`SELECT * FROM "${table}" ORDER BY id`).all().map((r) => fromRow(table, r)); },
  get(table, id) { const r = db.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(Number(id)); return r ? fromRow(table, r) : null; },
  insert(table, obj) {
    const cols = LimsCore.SCHEMA[table].filter((c) => c !== 'id' || obj.id);
    const info = db.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
      .run(...cols.map((c) => toVal(c, obj[c])));
    return this.get(table, obj.id || Number(info.lastInsertRowid));
  },
  insertMany(table, rows) { for (const r of rows) this.insert(table, r); },
  update(table, id, patch) {
    const cols = Object.keys(patch).filter((c) => c !== 'id' && LimsCore.SCHEMA[table].includes(c));
    if (!cols.length) return;
    db.prepare(`UPDATE "${table}" SET ${cols.map((c) => `"${c}" = ?`).join(', ')} WHERE id = ?`).run(...cols.map((c) => toVal(c, patch[c])), Number(id));
  },
  removeWhere(table, pred) {
    const del = db.prepare(`DELETE FROM "${table}" WHERE id = ?`);
    for (const r of this.all(table)) if (pred(r)) del.run(r.id);
  },
  begin() { db.exec('BEGIN'); },
  commit() { db.exec('COMMIT'); },
  rollback() { db.exec('ROLLBACK'); },
};

const sessions = new Map();
const SESSION_MS = 10 * 3600 * 1000;
const env = {
  now: () => new Date().toISOString(),
  sha256: (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex'),
  uuid: () => crypto.randomUUID(),
  session: {
    get(t) { const s = sessions.get(t); if (!s || s.exp < Date.now()) { sessions.delete(t); return null; } return s.data; },
    set(t, data) { sessions.set(t, { data, exp: Date.now() + SESSION_MS }); },
    del(t) { sessions.delete(t); },
  },
  log: (m) => console.error(m),
};
const core = LimsCore.create(store, env);

// ---------- الخادم ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.json': 'application/json', '.ico': 'image/x-icon' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api' && req.method === 'POST') {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 2e6) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      let out;
      try { out = core.handle(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { out = { ok: false, status: 400, error: 'bad_request' }; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  // إعداد الواجهة للنسخة المحلية
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end("window.LIMS_CONFIG = { backend: 'node', apiUrl: '/api' };\n");
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log('\n  LIMS — النسخة المحلية تعمل الآن');
  console.log(`  على هذا الجهاز:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || [])
    if (a.family === 'IPv4' && !a.internal) console.log(`  من أجهزة الشبكة: http://${a.address}:${PORT}`);
  console.log('');
});

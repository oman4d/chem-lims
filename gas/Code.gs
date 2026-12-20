/**
 * LIMS — خادم النسخة الأونلاين على Google Apps Script
 * يحمّل منطق النظام المشترك (lims-core.js) من مستودع GitHub، ويحفظ البيانات في Google Sheets.
 * عند أول طلب يُنشئ ملف Sheets تلقائيًا باسم "LIMS Data" في Google Drive الخاص بالحساب.
 */
var CORE_URL = 'https://raw.githubusercontent.com/oman4d/chem-lims/main/docs/core/lims-core.js';

function doGet() {
  return json_({ ok: true, service: 'LIMS API', time: new Date().toISOString() });
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, status: 400, error: 'bad_request' }); }
  var core = loadCore_().create(sheetStore_(), env_());
  return json_(core.handle(req));
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- تحميل منطق النظام ----------
function loadCore_() {
  var cache = CacheService.getScriptCache();
  var code = cache.get('lims_core');
  if (!code) {
    var res = UrlFetchApp.fetch(CORE_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('Cannot load core: ' + res.getResponseCode());
    code = res.getContentText();
    try { cache.put('lims_core', code, 300); } catch (e) { /* أكبر من حد التخزين المؤقت */ }
  }
  return new Function(code + '\nreturn LimsCore;')();
}

// لتحديث منطق النظام فورًا بعد رفع تعديل على GitHub (شغّلها من المحرر)
function clearCoreCache() { CacheService.getScriptCache().remove('lims_core'); }

// ---------- البيئة ----------
function env_() {
  var cache = CacheService.getScriptCache();
  return {
    now: function () { return new Date().toISOString(); },
    uuid: function () { return Utilities.getUuid(); },
    sha256: function (s) {
      var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
      var h = '';
      for (var i = 0; i < b.length; i++) { var v = (b[i] + 256) % 256; h += (v < 16 ? '0' : '') + v.toString(16); }
      return h;
    },
    session: {
      get: function (t) { var v = cache.get('s_' + t); return v ? JSON.parse(v) : null; },
      set: function (t, d) { cache.put('s_' + t, JSON.stringify(d), 21600); },
      del: function (t) { cache.remove('s_' + t); },
    },
    withLock: function (fn) {
      var lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try { return fn(); } finally { lock.releaseLock(); }
    },
    log: function (m) { console.error(m); },
  };
}

// ---------- مخزن البيانات: Google Sheets ----------
function spreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) { /* حُذف الملف */ } }
  var ss = SpreadsheetApp.create('LIMS Data');
  props.setProperty('SHEET_ID', ss.getId());
  return ss;
}

function sheetStore_() {
  var ss = null;
  var tables = {};
  var Core = null;
  function core() { return Core || (Core = loadCore_()); }
  function sh() { return ss || (ss = spreadsheet_()); }

  function parse(col, v) {
    var t = core().colType(col);
    if (v instanceof Date) v = v.toISOString();
    if (t === 'n') return v === '' || v === null ? null : Number(v);
    if (t === 'b') return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1';
    return v === null || v === undefined ? '' : String(v);
  }
  function out(col, v) {
    var t = core().colType(col);
    if (t === 'b') return v ? 'TRUE' : 'FALSE';
    if (v === null || v === undefined) return '';
    return t === 'n' ? Number(v) : String(v);
  }
  function load(name) {
    if (tables[name]) return tables[name];
    var cols = core().SCHEMA[name];
    var s = sh().getSheetByName(name);
    if (!s) {
      s = sh().insertSheet(name);
      s.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      s.getRange(1, 1, s.getMaxRows(), cols.length).setNumberFormat('@');
      s.setFrozenRows(1);
      var def = sh().getSheetByName('Sheet1') || sh().getSheetByName('ورقة1');
      if (def && sh().getSheets().length > 1) sh().deleteSheet(def);
    }
    var rows = [];
    var last = s.getLastRow();
    if (last > 1) {
      var vals = s.getRange(2, 1, last - 1, cols.length).getValues();
      for (var i = 0; i < vals.length; i++) {
        var o = {};
        for (var j = 0; j < cols.length; j++) o[cols[j]] = parse(cols[j], vals[i][j]);
        rows.push(o);
      }
    }
    var maxId = 0;
    rows.forEach(function (r) { if (r.id > maxId) maxId = r.id; });
    tables[name] = { sheet: s, cols: cols, rows: rows, maxId: maxId };
    return tables[name];
  }
  function rowValues(t, o) { return t.cols.map(function (c) { return out(c, o[c]); }); }
  function writeRows(t, startIndex, objs) {
    if (!objs.length) return;
    var row = startIndex + 2;
    var need = row + objs.length - 1;
    if (need > t.sheet.getMaxRows()) t.sheet.insertRowsAfter(t.sheet.getMaxRows(), need - t.sheet.getMaxRows() + 50);
    var range = t.sheet.getRange(row, 1, objs.length, t.cols.length);
    range.setNumberFormat('@');
    range.setValues(objs.map(function (o) { return rowValues(t, o); }));
  }
  function normalize(t, obj) {
    var o = {};
    t.cols.forEach(function (c) { o[c] = parse(c, out(c, obj[c])); });
    return o;
  }

  return {
    all: function (name) { return load(name).rows.slice(); },
    get: function (name, id) {
      var rows = load(name).rows;
      for (var i = 0; i < rows.length; i++) if (rows[i].id === Number(id)) return rows[i];
      return null;
    },
    insert: function (name, obj) {
      var t = load(name);
      var o = normalize(t, obj);
      o.id = obj.id ? Number(obj.id) : t.maxId + 1;
      if (o.id > t.maxId) t.maxId = o.id;
      writeRows(t, t.rows.length, [o]);
      t.rows.push(o);
      return o;
    },
    insertMany: function (name, list) {
      var t = load(name);
      var objs = list.map(function (obj) {
        var o = normalize(t, obj);
        o.id = obj.id ? Number(obj.id) : ++t.maxId;
        if (o.id > t.maxId) t.maxId = o.id;
        return o;
      });
      writeRows(t, t.rows.length, objs);
      t.rows = t.rows.concat(objs);
    },
    update: function (name, id, patch) {
      var t = load(name);
      for (var i = 0; i < t.rows.length; i++) {
        if (t.rows[i].id === Number(id)) {
          for (var k in patch) if (k !== 'id' && t.cols.indexOf(k) >= 0) t.rows[i][k] = parse(k, out(k, patch[k]));
          writeRows(t, i, [t.rows[i]]);
          return;
        }
      }
    },
    removeWhere: function (name, pred) {
      var t = load(name);
      var keep = t.rows.filter(function (r) { return !pred(r); });
      if (keep.length === t.rows.length) return;
      var last = t.sheet.getLastRow();
      if (last > 1) t.sheet.getRange(2, 1, last - 1, t.cols.length).clearContent();
      t.rows = keep;
      writeRows(t, 0, keep);
    },
  };
}

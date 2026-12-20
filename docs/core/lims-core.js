/*
 * LIMS Core — منطق النظام المشترك
 * ملف واحد يعمل في النسختين:
 *   - أونلاين: داخل Google Apps Script (البيانات في Google Sheets)
 *   - محليًا: داخل خادم Node.js (البيانات في SQLite)
 * لا يستخدم أي ميزة خاصة بإحداهما؛ كل ما يخص البيئة يأتي عبر الكائنين store و env.
 * ملاحظة: لا تستخدم ?. أو ?? هنا للتوافق مع Apps Script.
 */
var LimsCore = (function () {
  'use strict';

  // ---------------- مخطط الجداول ----------------
  var SCHEMA = {
    settings: ['id', 'key', 'value'],
    users: ['id', 'username', 'full_name', 'full_name_en', 'role', 'active', 'salt', 'pass_hash', 'created_at'],
    companies: ['id', 'name', 'name_en', 'contact_person', 'phone', 'email', 'address', 'created_at', 'demo'],
    products: ['id', 'name_ar', 'name_en', 'standard_ref', 'active', 'sort'],
    tests: ['id', 'product_id', 'name_ar', 'name_en', 'method', 'unit', 'kind', 'min_value', 'max_value', 'uncertainty', 'sort', 'active'],
    samples: ['id', 'code', 'product_id', 'product_name_ar', 'product_name_en', 'standard_ref',
      'company_id', 'customer_name', 'customer_name_en', 'contact_person', 'phone', 'email', 'address',
      'description', 'sample_ref', 'quantity', 'notes', 'sampling', 'status',
      'received_by', 'received_at', 'temp', 'humidity', 'analyzed_by', 'submitted_at',
      'approved_by', 'approved_at', 'report_no', 'verdict', 'conf_by', 'conf_at',
      'return_note', 'contact_done', 'contact_note', 'contact_by', 'contact_at', 'demo'],
    results: ['id', 'sample_id', 'test_id', 'sort', 'name_ar', 'name_en', 'method', 'unit', 'kind',
      'min_value', 'max_value', 'uncertainty', 'value', 'verdict', 'performed_at', 'note', 'entered_by', 'entered_at'],
    events: ['id', 'sample_id', 'at', 'action', 'user_id', 'actor_id', 'note'],
    audit: ['id', 'at', 'user_id', 'actor_id', 'action', 'entity', 'entity_id', 'details'],
  };
  var NUM_COLS = { id: 1, product_id: 1, company_id: 1, sample_id: 1, test_id: 1, sort: 1, min_value: 1, max_value: 1,
    temp: 1, humidity: 1, received_by: 1, analyzed_by: 1, approved_by: 1, conf_by: 1, contact_by: 1, user_id: 1,
    actor_id: 1, entity_id: 1, entered_by: 1 };
  var BOOL_COLS = { active: 1, contact_done: 1, demo: 1 };
  function colType(col) { return NUM_COLS[col] ? 'n' : (BOOL_COLS[col] ? 'b' : 's'); }

  var ROLES = ['admin', 'reception', 'chemist', 'lab_head', 'conformity'];
  var STATUSES = ['received', 'testing', 'submitted', 'approved', 'closed'];

  var DEFAULT_SETTINGS = {
    lab_name_ar: 'مختبر الكيمياء — نظام إدارة العينات',
    lab_name_en: 'Chemistry Laboratory — Sample Management',
    trial_mode: '1',
    demo_logins: '1',
    approved_by_name: '',
    form_ref: 'MOCIIP-DGSM-03-01-SP(9)-F01',
    form_ref_footer: 'MOCIIP-DGSM-03-01 SP(09 )-F01',
    issue_date: '01- 15/Feb/2026',
    footer_issue_date: '01- 25/02/2026',
    office: 'Oman',
    target_days: '5',
    temp_min: '18', temp_max: '25', hum_min: '20', hum_max: '70',
  };

  // ---------------- أدوات ----------------
  function HttpError(status, msg) { this.status = status; this.message = msg; }
  function bad(m) { return new HttpError(400, m); }
  function forbid(m) { return new HttpError(403, m || 'forbidden'); }
  function nf(m) { return new HttpError(404, m || 'not_found'); }
  function conflict(m) { return new HttpError(409, m); }

  function str(v, max) {
    if (v === null || v === undefined) return '';
    return String(v).trim().slice(0, max || 500);
  }
  function parseNum(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).trim().replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); }).replace(/[٫,]/g, '.');
    if (s === '' || !/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  function optNum(v) {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    var n = parseNum(v);
    if (n === null) throw bad('invalid_number');
    return n;
  }
  function judge(r, value) {
    if (r.kind === 'pass_fail') return value === 'pass' ? 'C' : 'NC';
    var v = parseNum(value);
    if (v === null) return '';
    if (r.min_value !== null && r.min_value !== undefined && v < r.min_value) return 'NC';
    if (r.max_value !== null && r.max_value !== undefined && v > r.max_value) return 'NC';
    return 'C';
  }
  function dayKey(iso) { return String(iso || '').slice(0, 10); }
  function hoursBetween(a, b) { return (new Date(b).getTime() - new Date(a).getTime()) / 3600000; }
  function round1(n) { return Math.round(n * 10) / 10; }

  // مولّد أرقام عشوائية ثابت (للبيانات التجريبية)
  function rng(seed) {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ---------------- المواد الافتراضية ----------------
  // تنبيه: كل الحدود التالية قيم افتراضية للعرض فقط، وتُستبدل بحدود المواصفات المعتمدة.
  var DEF_STD = 'Default limits — to be replaced by the approved standard';
  var CATALOG_VERSION = '3';
  function T(ar, en, method, unit, min, max, unc, kind) {
    return { name_ar: ar, name_en: en, method: method, unit: unit, min_value: min, max_value: max, uncertainty: unc || '', kind: kind || 'numeric' };
  }
  var PH = 'pH meter';
  var TAM = function (min) { return T('المادة الفعالة الكلية', 'Total active matter', '', '%', min, null); };
  // كتالوج المواد — المنظفات من ملف «جدول مواصفات المنظفات» (المواصفات الخليجية GSO)
  // [الاسم العربي، الاسم الإنجليزي، المواصفة، أسماء سابقة، بنود الفحص]
  var PRODUCTS = [
    ['غسيل الأواني', 'Dishwashing liquid (manual)', 'GSO 2238/2021', [], [
      T('الرقم الهيدروجيني (تركيز 1% عند 27 ± 2 °س)', 'pH (1% solution, at 27 ± 2 °C)', PH, '', 3.5, 11.5),
      TAM(9)]],
    ['غسيل الأيدي', 'Liquid hand wash', 'GSO 2640/2021', ['سائل غسيل الأيدي'], [
      T('الرقم الهيدروجيني (تركيز 10% عند 25 °س)', 'pH (10% solution, at 25 °C)', PH, '', 4, 11)]],
    ['جل الملابس', 'Laundry gel (grease stain remover)', 'GSO 2234/2012', [], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 3, 8.5),
      TAM(1)]],
    ['شامبو العباية', 'Abaya shampoo', 'GSO 2757/2024', [], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 2.5, 9),
      TAM(6)]],
    ['المعقم', 'Multi-purpose sanitizer', 'GSO 874/1997', ['معقم'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 6, 11)]],
    ['مطهر الأسطح', 'Surface disinfectant', 'GSO 1948/2023', ['مطهر الأرضيات'], [
      T('الرقم الهيدروجيني (تخفيف 1:80)', 'pH (1:80 dilution)', PH, '', 4, 10.5),
      T('الاستقرار في درجة حرارة منخفضة (عدم وجود تعكر أو ضبابية أو انفصال أو طبقات)', 'Low-temperature stability (no turbidity, haziness, separation or layering)', '', '', null, null, '', 'pass_fail')]],
    ['منظف متعدد الاستعمالات (سائل)', 'Multi-purpose cleaner (liquid)', 'GSO 2161/2024', ['منظف الأغراض العامة'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 5, 11.5),
      TAM(3)]],
    ['منظف متعدد الاستعمالات (هلامي)', 'Multi-purpose cleaner (gel)', 'GSO 2161/2024', [], [
      T('الرقم الهيدروجيني (تركيز 10%)', 'pH (10% solution)', PH, '', 7, 9),
      TAM(15)]],
    ['منعم الملابس', 'Fabric softener', 'GSO 1897/2024', ['منعم الأقمشة'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 2, 7),
      T('المادة الفعالة الكاتيونية', 'Cationic active matter', '', '%', 2, null)]],
    ['شامبو الشعر', 'Hair shampoo', 'GSO 396/2022', [], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 4, 8),
      TAM(8),
      T('المواد المتطايرة (عند 105 °س)', 'Volatile matter (at 105 °C)', '', '%', null, 95),
      T('المواد غير المتطايرة الذائبة في الكحول', 'Alcohol-soluble non-volatile matter', '', '%', null, 7)]],
    ['صابون غسيل الملابس (البودر)', 'Laundry detergent powder', 'GSO 151/2022', ['مسحوق غسيل الملابس'], [
      TAM(5),
      T('السيليكات', 'Silicates', '', '%', null, 12),
      T('الرقم الهيدروجيني (تركيز 1% عند 25 °س)', 'pH (1% solution, at 25 °C)', PH, '', 6, 11.5),
      T('الرطوبة', 'Moisture', '', '%', null, 15)]],
    ['مبيض الملابس', 'Laundry bleach (sodium hypochlorite)', 'GSO 802/2023', ['مبيض ملابس'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 11.5, 12.5),
      T('الوزن النوعي (عند 25 °س)', 'Specific gravity (at 25 °C)', '', '', 1.07, 1.11),
      T('القلوية الطليقة', 'Free alkalinity', '', '%', null, 0.2),
      T('الكلور المتاح', 'Available chlorine', '', 'g/L', 35, 80)]],
    ['منظف الزجاج', 'Glass cleaner', 'GSO 884/2021', ['منظف زجاج'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 6, 11),
      T('محتوى المواد غير المتطايرة', 'Non-volatile matter content', '', '%', null, 1)]],
    ['منظف السجاد', 'Carpet cleaner (liquid shampoo)', 'GSO 461/2021', [], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 5, 8),
      T('المادة الفعالة', 'Active matter', '', '%', 5, null)]],
    ['المنظفات السائلة للأقمشة', 'Liquid fabric detergent', 'GSO 2059/2022', ['منظف سائل للأقمشة'], [
      T('الرقم الهيدروجيني', 'pH', PH, '', 6, 11),
      T('المادة الفعالة', 'Active matter', '', '%', 6, null),
      T('السيليكات', 'Silicates', '', '%', null, 6)]],
    // ---- مواد بدون مواصفات معتمدة بعد: حدود افتراضية للعرض فقط ----
    ['أسمنت', 'Cement', DEF_STD, [], [
      T('ثالث أكسيد الكبريت SO₃', 'Sulphur trioxide (SO₃)', 'Gravimetric', '%', null, 3.5),
      T('الفاقد بالحرق', 'Loss on ignition', 'Gravimetric', '%', null, 5.0),
      T('المواد غير الذائبة', 'Insoluble residue', 'Gravimetric', '%', null, 5.0),
      T('أكسيد المغنيسيوم MgO', 'Magnesium oxide (MgO)', 'Titration', '%', null, 5.0),
      T('الكلوريد', 'Chloride (Cl⁻)', 'Titration', '%', null, 0.10)]],
    ['مواد كاشطة', 'Abrasive materials', DEF_STD, [], [
      T('الرطوبة', 'Moisture content', 'Gravimetric', '%', null, 0.5),
      T('السيليكا الحرة', 'Free silica', 'XRD', '%', null, 1.0),
      T('الكلوريدات الذائبة في الماء', 'Water-soluble chlorides', 'Titration', 'mg/kg', null, 25),
      T('الأس الهيدروجيني', 'pH', PH, '', 6.0, 8.0)]],
    ['محارم ورقية', 'Tissue paper', DEF_STD, [], [
      T('الرطوبة', 'Moisture content', 'Gravimetric', '%', null, 10),
      T('الرماد', 'Ash content', 'Gravimetric', '%', null, 1.0),
      T('الأس الهيدروجيني للمستخلص المائي', 'pH of aqueous extract', PH, '', 6.0, 8.0)]],
  ];

  var DEMO_COMPANIES = [
    ['شركة الواحة للمنظفات', 'Al Waha Detergents LLC', 'خالد', '+968 9000 0101', 'info@alwaha.example.com', 'صحار — المنطقة الصناعية'],
    ['مصنع الساحل للكيماويات', 'Al Sahil Chemicals Factory', 'سعيد', '+968 9000 0202', 'qa@alsahil.example.com', 'صحار'],
    ['شركة الريف لمواد البناء', 'Al Reef Building Materials Co.', 'محمد', '+968 9000 0303', 'lab@alreef.example.com', 'صحم'],
    ['مؤسسة النقاء التجارية', 'Al Naqaa Trading Est.', 'أحمد', '+968 9000 0404', 'sales@alnaqaa.example.com', 'شناص'],
    ['شركة اللؤلؤة للصناعات الورقية', 'Al Lulua Paper Industries', 'يوسف', '+968 9000 0505', 'qc@allulua.example.com', 'السويق'],
    ['شركة الطرق الحديثة', 'Modern Roads Co.', 'علي', '+968 9000 0606', 'projects@modernroads.example.com', 'الخابورة'],
  ];

  // =====================================================================
  function create(store, env) {
    var settingsCache = null;

    function now() { return env.now ? env.now() : new Date().toISOString(); }

    function hashPassword(pw, salt) {
      var h = salt + '|' + pw;
      for (var i = 0; i < 300; i++) h = env.sha256(salt + h);
      return h;
    }

    function getSettings() {
      if (settingsCache) return settingsCache;
      var out = {};
      for (var k in DEFAULT_SETTINGS) out[k] = DEFAULT_SETTINGS[k];
      store.all('settings').forEach(function (r) { out[r.key] = r.value === null ? '' : String(r.value); });
      settingsCache = out;
      return out;
    }
    function setSetting(key, value) {
      var row = store.all('settings').filter(function (r) { return r.key === key; })[0];
      if (row) store.update('settings', row.id, { value: String(value) });
      else store.insert('settings', { key: key, value: String(value) });
      settingsCache = null;
    }

    function userName(id, en) {
      if (!id) return '';
      var u = store.get('users', id);
      if (!u) return '';
      return en ? (u.full_name_en || u.full_name) : u.full_name;
    }

    function audit(ctx, action, entity, entityId, details) {
      store.insert('audit', {
        at: now(), user_id: ctx && ctx.user ? ctx.user.id : null, actor_id: ctx && ctx.actor ? ctx.actor.id : null,
        action: action, entity: entity || '', entity_id: entityId || null,
        details: details === undefined || details === null ? '' : (typeof details === 'string' ? details : JSON.stringify(details)),
      });
    }
    function event(ctx, sampleId, action, note) {
      store.insert('events', {
        sample_id: sampleId, at: now(), action: action, user_id: ctx.user.id,
        actor_id: ctx.actor ? ctx.actor.id : null, note: note || '',
      });
    }

    function publicUser(u, actor) {
      return {
        id: u.id, username: u.username, full_name: u.full_name, full_name_en: u.full_name_en, role: u.role,
        acting_as: actor ? { id: actor.id, full_name: actor.full_name, full_name_en: actor.full_name_en } : null,
      };
    }

    function nextCode(prefix, col) {
      var year = new Date().getFullYear();
      var pre = prefix + '-' + year + '-';
      var max = 0;
      store.all('samples').forEach(function (s) {
        var c = String(s[col] || '');
        if (c.indexOf(pre) === 0) { var n = Number(c.slice(pre.length)); if (n > max) max = n; }
      });
      return pre + ('000' + (max + 1)).slice(-4);
    }

    function isRole(ctx, roles) { return roles.indexOf(ctx.user.role) >= 0; }
    function need(ctx, roles) { if (!isRole(ctx, roles)) throw forbid(); }
    var SEE_RESULTS = ['admin', 'chemist', 'lab_head', 'conformity'];

    function getSampleOr404(id) {
      var s = store.get('samples', Number(id));
      if (!s) throw nf('sample_not_found');
      return s;
    }
    function resultsOf(sampleId) {
      return store.all('results').filter(function (r) { return r.sample_id === sampleId; })
        .sort(function (a, b) { return (a.sort - b.sort) || (a.id - b.id); });
    }

    // ---------------- التهيئة والبيانات التجريبية ----------------
    // يطبّق كتالوج المواد: يحدّث المواد الموجودة (أو بأسمائها السابقة) ويستبدل بنودها، ويضيف الجديد
    function applyCatalog() {
      var existing = store.all('products');
      PRODUCTS.forEach(function (p, i) {
        var names = [p[0]].concat(p[3]);
        var found = existing.filter(function (x) { return names.indexOf(x.name_ar) >= 0; })[0];
        var fields = { name_ar: p[0], name_en: p[1], standard_ref: p[2], active: true, sort: i + 1 };
        var pid;
        if (found) { store.update('products', found.id, fields); pid = found.id; }
        else pid = store.insert('products', fields).id;
        store.all('tests').forEach(function (t) { if (t.product_id === pid && t.active) store.update('tests', t.id, { active: false }); });
        store.insertMany('tests', p[4].map(function (tt, j) {
          return { product_id: pid, name_ar: tt.name_ar, name_en: tt.name_en, method: tt.method, unit: tt.unit, kind: tt.kind,
            min_value: tt.min_value, max_value: tt.max_value, uncertainty: tt.uncertainty, sort: j + 1, active: true };
        }));
      });
    }
    function removeDemo() {
      var ids = {};
      store.all('samples').forEach(function (s) { if (s.demo) ids[s.id] = 1; });
      store.removeWhere('results', function (r) { return ids[r.sample_id]; });
      store.removeWhere('events', function (e) { return ids[e.sample_id]; });
      store.removeWhere('samples', function (s) { return s.demo; });
      var used = {}; store.all('samples').forEach(function (s) { used[s.company_id] = 1; });
      store.removeWhere('companies', function (c) { return c.demo && !used[c.id]; });
      return Object.keys(ids).length;
    }
    function needsInit() {
      if (!store.all('users').length) return true;
      return getSettings().catalog_version !== CATALOG_VERSION;
    }
    function ensureSetup() {
      if (store.all('users').length) {
        if (getSettings().catalog_version === CATALOG_VERSION) return;
        // ترقية الكتالوج لمرة واحدة، وإعادة توليد البيانات التجريبية على المواد الجديدة
        applyCatalog();
        var hadDemo = store.all('samples').some(function (x) { return x.demo; });
        if (hadDemo) { removeDemo(); seedDemo(); }
        setSetting('catalog_version', CATALOG_VERSION);
        store.insert('audit', { at: now(), user_id: null, actor_id: null, action: 'catalog_updated', entity: 'system', entity_id: null, details: 'catalog v' + CATALOG_VERSION });
        return;
      }
      var t = now();
      var rows = [];
      for (var k in DEFAULT_SETTINGS) rows.push({ key: k, value: DEFAULT_SETTINGS[k] });
      store.insertMany('settings', rows);
      var users = [
        ['admin', 'مدير النظام', 'System Administrator', 'admin'],
        ['reception', 'موظف الاستقبال', 'Reception Officer', 'reception'],
        ['chemist', 'الكيميائي 1', 'Chemist 1', 'chemist'],
        ['chemist2', 'الكيميائي 2', 'Chemist 2', 'chemist'],
        ['labhead', 'رئيس قسم المختبرات', 'Head of Laboratories', 'lab_head'],
        ['conformity', 'موظف المطابقة', 'Conformity Officer', 'conformity'],
      ];
      store.insertMany('users', users.map(function (u) {
        var salt = env.uuid().slice(0, 16);
        return { username: u[0], full_name: u[1], full_name_en: u[2], role: u[3], active: true, salt: salt,
          pass_hash: hashPassword('1234', salt), created_at: t };
      }));
      applyCatalog();
      setSetting('catalog_version', CATALOG_VERSION);
      seedDemo();
      store.insert('audit', { at: t, user_id: null, actor_id: null, action: 'setup', entity: 'system', entity_id: null, details: 'initial data' });
    }

    function seedDemo() {
      var R = rng(20261220);
      var pick = function (arr) { return arr[Math.floor(R() * arr.length)]; };
      var t0 = now();
      if (!store.all('companies').some(function (c) { return c.demo; })) {
        store.insertMany('companies', DEMO_COMPANIES.map(function (c) {
          return { name: c[0], name_en: c[1], contact_person: c[2], phone: c[3], email: c[4], address: c[5], created_at: t0, demo: true };
        }));
      }
      var companies = store.all('companies').filter(function (c) { return c.demo; });
      var users = store.all('users');
      var uid = function (role) { return users.filter(function (u) { return u.role === role; }).map(function (u) { return u.id; }); };
      var rec = uid('reception')[0], chems = uid('chemist'), head = uid('lab_head')[0], conf = uid('conformity')[0];
      var products = store.all('products').filter(function (x) { return x.active; });
      var tests = store.all('tests');
      var samples = [], results = [], events = [];
      var maxOf = function (tb) { var m = 0; store.all(tb).forEach(function (x) { if (x.id > m) m = x.id; }); return m; };
      var year = new Date().getFullYear();
      var seqOf = function (col, pre) { var m = 0; store.all('samples').forEach(function (x) { var c = String(x[col] || ''); if (c.indexOf(pre) === 0) m = Math.max(m, Number(c.slice(pre.length)) || 0); }); return m; };
      var sid = maxOf('samples'), rid = maxOf('results'), eid = maxOf('events');
      var sseq = seqOf('code', 'S-' + year + '-'), rn = seqOf('report_no', 'R-' + year + '-');
      var nowMs = new Date(t0).getTime();
      var N = 48;
      for (var i = 0; i < N; i++) {
        var ageDays = Math.round((N - i) * 40 / N + R() * 1.5);
        var recMs = nowMs - ageDays * 86400000 - Math.floor(R() * 6) * 3600000;
        var p = pick(products);
        var c = pick(companies);
        sid++;
        var s = {
          id: sid, code: 'S-' + year + '-' + ('000' + (++sseq)).slice(-4), product_id: p.id, product_name_ar: p.name_ar, product_name_en: p.name_en,
          standard_ref: p.standard_ref, company_id: c.id, customer_name: c.name, customer_name_en: c.name_en,
          contact_person: c.contact_person, phone: c.phone, email: c.email, address: c.address,
          description: p.name_en + ' — ' + pick(['1 L bottle', '5 L container', '50 kg bag', '500 mL bottle', '25 kg bag', 'pack of 10']),
          sample_ref: 'LOT-' + (1000 + Math.floor(R() * 9000)), quantity: pick(['2', '3', '4', '5']) + ' عبوات', notes: '',
          sampling: R() < 0.85 ? 'customer' : 'lab', status: 'received', received_by: rec, received_at: new Date(recMs).toISOString(),
          temp: null, humidity: null, analyzed_by: null, submitted_at: '', approved_by: null, approved_at: '', report_no: '', verdict: '',
          conf_by: null, conf_at: '', return_note: '', contact_done: false, contact_note: '', contact_by: null, contact_at: '', demo: true,
        };
        events.push({ id: ++eid, sample_id: sid, at: s.received_at, action: 'received', user_id: rec, actor_id: null, note: '' });
        // تحديد المرحلة حسب عمر العينة
        var stage;
        if (ageDays > 7) stage = R() < 0.9 ? 4 : 3;
        else if (ageDays > 4) stage = pick([2, 3, 3, 4]);
        else if (ageDays > 2) stage = pick([1, 2, 2, 3]);
        else stage = pick([0, 0, 1, 2]);
        var chem = pick(chems);
        var pt = tests.filter(function (t) { return t.product_id === p.id && t.active; });
        var failIdx = R() < 0.18 ? Math.floor(R() * pt.length) : -1;
        var testMs = recMs + (1 + R() * 2.5) * 86400000;
        pt.forEach(function (t, j) {
          var r = { id: ++rid, sample_id: sid, test_id: t.id, sort: t.sort, name_ar: t.name_ar, name_en: t.name_en, method: t.method,
            unit: t.unit, kind: t.kind, min_value: t.min_value, max_value: t.max_value, uncertainty: t.uncertainty,
            value: '', verdict: '', performed_at: '', note: '', entered_by: null, entered_at: '' };
          if (stage >= 1 && (stage >= 2 || R() < 0.6)) {
            var fail = j === failIdx;
            var v;
            if (t.kind === 'pass_fail') v = fail ? 'fail' : 'pass';
            else {
              var lo = t.min_value, hi = t.max_value;
              if (lo !== null && hi !== null) v = fail ? (R() < 0.5 ? lo - (hi - lo) * 0.15 : hi + (hi - lo) * 0.15) : lo + (hi - lo) * (0.2 + R() * 0.6);
              else if (hi !== null) v = fail ? hi * (1.1 + R() * 0.3) : hi * (0.2 + R() * 0.65);
              else if (lo !== null) v = fail ? lo * (0.7 + R() * 0.2) : lo * (1.1 + R() * 0.6);
              else v = R() * 10;
              v = Math.round(v * 100) / 100;
            }
            r.value = String(v);
            r.verdict = judge(r, r.value);
            r.entered_by = chem;
            r.entered_at = new Date(Math.min(testMs, nowMs - 3600000)).toISOString();
            r.performed_at = dayKey(r.entered_at);
          }
          results.push(r);
        });
        if (stage >= 1) { s.status = 'testing'; }
        if (stage >= 2) {
          s.temp = Math.round((20 + R() * 4) * 10) / 10; s.humidity = Math.round(35 + R() * 25);
          s.analyzed_by = chem; s.status = 'submitted';
          s.submitted_at = new Date(Math.min(testMs + 2 * 3600000, nowMs - 1800000)).toISOString();
          events.push({ id: ++eid, sample_id: sid, at: s.submitted_at, action: 'submitted', user_id: chem, actor_id: null, note: '' });
        }
        var returned = stage >= 3 && R() < 0.12;
        var apprMs = new Date(s.submitted_at || 0).getTime() + (0.3 + R() * 1.7) * 86400000;
        if (returned) {
          var retMs = new Date(s.submitted_at).getTime() + 0.2 * 86400000;
          events.push({ id: ++eid, sample_id: sid, at: new Date(retMs).toISOString(), action: 'returned', user_id: head, actor_id: null, note: 'إعادة قياس للتأكد' });
          events.push({ id: ++eid, sample_id: sid, at: new Date(retMs + 0.3 * 86400000).toISOString(), action: 'submitted', user_id: chem, actor_id: null, note: '' });
          apprMs += 0.6 * 86400000;
        }
        if (stage >= 3) {
          s.status = 'approved'; s.approved_by = head; s.approved_at = new Date(Math.min(apprMs, nowMs - 900000)).toISOString();
          s.report_no = 'R-' + year + '-' + ('000' + (++rn)).slice(-4);
          var nc = results.filter(function (r) { return r.sample_id === sid && r.verdict === 'NC'; }).length;
          s.verdict = nc ? 'NC' : 'C';
          events.push({ id: ++eid, sample_id: sid, at: s.approved_at, action: 'approved', user_id: head, actor_id: null, note: '' });
        }
        if (stage >= 4) {
          s.status = 'closed'; s.conf_by = conf;
          s.conf_at = new Date(Math.min(new Date(s.approved_at).getTime() + R() * 0.8 * 86400000, nowMs - 600000)).toISOString();
          events.push({ id: ++eid, sample_id: sid, at: s.conf_at, action: 'conformity_received', user_id: conf, actor_id: null, note: '' });
          if (s.verdict === 'NC' && R() < 0.7) {
            s.contact_done = true; s.contact_by = conf; s.contact_at = s.conf_at;
            s.contact_note = 'تم إبلاغ الشركة هاتفيًا بنتيجة عدم المطابقة';
            events.push({ id: ++eid, sample_id: sid, at: s.contact_at, action: 'contacted', user_id: conf, actor_id: null, note: s.contact_note });
          }
        }
        samples.push(s);
      }
      store.insertMany('samples', samples);
      store.insertMany('results', results);
      store.insertMany('events', events);
    }

    // ---------------- الجلسات ----------------
    function auth(token) {
      if (!token) throw new HttpError(401, 'login_required');
      var s = env.session.get(token);
      if (!s) throw new HttpError(401, 'session_expired');
      var u = store.get('users', s.uid);
      if (!u || !u.active) { env.session.del(token); throw new HttpError(401, 'session_expired'); }
      var actor = s.actor ? store.get('users', s.actor) : null;
      return { user: u, actor: actor, token: token };
    }
    function newSession(uid, actorId) {
      var token = env.uuid().replace(/-/g, '') + env.uuid().replace(/-/g, '');
      env.session.set(token, { uid: uid, actor: actorId || null });
      return token;
    }

    // ---------------- لوحة المعلومات ----------------
    function dashboard(ctx) {
      var st = getSettings();
      var samples = store.all('samples');
      var results = store.all('results');
      var events = store.all('events');
      var users = store.all('users');
      var nowD = new Date(now());
      var today = dayKey(now());
      var byStatus = {}; STATUSES.forEach(function (s) { byStatus[s] = 0; });
      samples.forEach(function (s) { byStatus[s.status] = (byStatus[s.status] || 0) + 1; });
      var decided = samples.filter(function (s) { return s.verdict === 'C' || s.verdict === 'NC'; });
      var conformCount = decided.filter(function (s) { return s.verdict === 'C'; }).length;
      var tatList = decided.filter(function (s) { return s.approved_at; }).map(function (s) { return hoursBetween(s.received_at, s.approved_at) / 24; });
      var avgTat = tatList.length ? round1(tatList.reduce(function (a, b) { return a + b; }, 0) / tatList.length) : 0;
      var weekAgo = new Date(nowD.getTime() - 7 * 86400000).toISOString();

      // سلسلة آخر 30 يومًا
      var days = [];
      for (var i = 29; i >= 0; i--) days.push(dayKey(new Date(nowD.getTime() - i * 86400000).toISOString()));
      var recSeries = days.map(function () { return 0; }), apprSeries = days.map(function () { return 0; });
      samples.forEach(function (s) {
        var a = days.indexOf(dayKey(s.received_at)); if (a >= 0) recSeries[a]++;
        var b = days.indexOf(dayKey(s.approved_at)); if (b >= 0) apprSeries[b]++;
      });

      // حسب المادة
      var prodMap = {};
      samples.forEach(function (s) {
        var k = s.product_id;
        if (!prodMap[k]) prodMap[k] = { name_ar: s.product_name_ar, name_en: s.product_name_en, total: 0, C: 0, NC: 0 };
        prodMap[k].total++;
        if (s.verdict === 'C') prodMap[k].C++;
        if (s.verdict === 'NC') prodMap[k].NC++;
      });
      var byProduct = Object.keys(prodMap).map(function (k) { return prodMap[k]; }).sort(function (a, b) { return b.total - a.total; });

      // متوسط زمن كل مرحلة (ساعات) من سجل الأحداث
      var evBy = {};
      events.forEach(function (e) { (evBy[e.sample_id] = evBy[e.sample_id] || []).push(e); });
      var stTest = [], stAppr = [], stConf = [];
      samples.forEach(function (s) {
        var ev = (evBy[s.id] || []).sort(function (a, b) { return a.at < b.at ? -1 : 1; });
        var lastSub = null;
        ev.forEach(function (e) { if (e.action === 'submitted') lastSub = e.at; });
        var firstSub = null;
        for (var j = 0; j < ev.length; j++) if (ev[j].action === 'submitted') { firstSub = ev[j].at; break; }
        if (firstSub) stTest.push(hoursBetween(s.received_at, firstSub));
        if (s.approved_at && firstSub) stAppr.push(hoursBetween(firstSub, s.approved_at));
        if (s.conf_at && s.approved_at) stConf.push(hoursBetween(s.approved_at, s.conf_at));
      });
      var avg = function (a) { return a.length ? round1(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : 0; };

      // أكثر البنود رسوبًا
      var decidedIds = {}; decided.forEach(function (s) { decidedIds[s.id] = 1; });
      var failMap = {};
      results.forEach(function (r) {
        if (r.verdict === 'NC' && decidedIds[r.sample_id]) {
          var k = r.name_en;
          if (!failMap[k]) failMap[k] = { name_ar: r.name_ar, name_en: r.name_en, n: 0 };
          failMap[k].n++;
        }
      });
      var topFails = Object.keys(failMap).map(function (k) { return failMap[k]; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 6);

      // إنتاجية الكيميائيين (بنود أُدخلت خلال 30 يومًا)
      var since30 = new Date(nowD.getTime() - 30 * 86400000).toISOString();
      var prod = {};
      results.forEach(function (r) {
        if (r.entered_by && r.entered_at >= since30) prod[r.entered_by] = (prod[r.entered_by] || 0) + 1;
      });
      var chemists = users.filter(function (u) { return u.role === 'chemist' || prod[u.id]; }).map(function (u) {
        return { name: u.full_name, name_en: u.full_name_en, n: prod[u.id] || 0 };
      }).filter(function (x) { return x.n > 0 || true; });

      // المتأخرات
      var target = Number(st.target_days) || 5;
      var overdue = samples.filter(function (s) {
        return ['received', 'testing', 'submitted'].indexOf(s.status) >= 0 && hoursBetween(s.received_at, nowD.toISOString()) / 24 > target;
      }).map(function (s) {
        return { id: s.id, code: s.code, product_name_ar: s.product_name_ar, product_name_en: s.product_name_en, status: s.status,
          days: round1(hoursBetween(s.received_at, nowD.toISOString()) / 24) };
      }).sort(function (a, b) { return b.days - a.days; }).slice(0, 8);

      var returnedOpen = samples.filter(function (s) { return s.status === 'testing' && s.return_note; }).length;
      var ncNoContact = samples.filter(function (s) { return s.verdict === 'NC' && !s.contact_done; }).length;

      return {
        byStatus: byStatus,
        kpi: {
          receivedToday: samples.filter(function (s) { return dayKey(s.received_at) === today; }).length,
          receivedWeek: samples.filter(function (s) { return s.received_at >= weekAgo; }).length,
          inLab: byStatus.received + byStatus.testing,
          awaitingApproval: byStatus.submitted,
          awaitingConformity: byStatus.approved,
          decided: decided.length,
          conformRate: decided.length ? Math.round(conformCount * 1000 / decided.length) / 10 : 0,
          nonConforming: decided.length - conformCount,
          avgTatDays: avgTat,
          returnedOpen: returnedOpen,
          ncNoContact: ncNoContact,
          total: samples.length,
          targetDays: target,
        },
        series: { days: days, received: recSeries, approved: apprSeries },
        byProduct: byProduct,
        stages: { testing: avg(stTest), approval: avg(stAppr), conformity: avg(stConf) },
        topFails: topFails,
        chemists: chemists,
        overdue: overdue,
      };
    }

    // ---------------- الإجراءات ----------------
    var A = {};

    A.publicInfo = function () {
      var s = getSettings();
      return { lab_name_ar: s.lab_name_ar, lab_name_en: s.lab_name_en, demo_logins: s.demo_logins === '1', trial_mode: s.trial_mode === '1' };
    };

    A.login = function (p) {
      var username = str(p.username, 60).toLowerCase();
      var u = store.all('users').filter(function (x) { return String(x.username).toLowerCase() === username; })[0];
      if (!u || !u.active || hashPassword(String(p.password || ''), u.salt) !== u.pass_hash) {
        audit(null, 'login_failed', 'user', u ? u.id : null, username);
        throw new HttpError(401, 'bad_credentials');
      }
      var token = newSession(u.id, null);
      audit({ user: u }, 'login', 'user', u.id, '');
      return { token: token, user: publicUser(u, null) };
    };

    A.me = function (p, ctx) { return { user: publicUser(ctx.user, ctx.actor), settings: getSettings() }; };

    A.logout = function (p, ctx) { env.session.del(ctx.token); return { ok: true }; };

    A.changePassword = function (p, ctx) {
      if (ctx.actor) throw forbid('not_while_impersonating');
      if (hashPassword(String(p.current || ''), ctx.user.salt) !== ctx.user.pass_hash) throw bad('wrong_current_password');
      if (String(p.next || '').length < 6) throw bad('password_too_short');
      var salt = env.uuid().slice(0, 16);
      store.update('users', ctx.user.id, { salt: salt, pass_hash: hashPassword(String(p.next), salt) });
      audit(ctx, 'change_password', 'user', ctx.user.id, '');
      return { ok: true };
    };

    A.meta = function (p, ctx) {
      var tests = store.all('tests').sort(function (a, b) { return (a.product_id - b.product_id) || (a.sort - b.sort) || (a.id - b.id); });
      var products = store.all('products').sort(function (a, b) { return (a.sort - b.sort) || (a.id - b.id); }).map(function (pr) {
        var o = {}; for (var k in pr) o[k] = pr[k];
        o.tests = tests.filter(function (t) { return t.product_id === pr.id; });
        return o;
      });
      var companies = store.all('companies').sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      return { products: products, companies: companies, settings: getSettings() };
    };

    A.dashboard = function (p, ctx) { return dashboard(ctx); };

    A.listSamples = function (p, ctx) {
      var q = str(p.q, 100).toLowerCase();
      var list = store.all('samples').filter(function (s) {
        if (p.status && s.status !== p.status) return false;
        if (p.verdict && s.verdict !== p.verdict) return false;
        if (p.ncOpen && !(s.verdict === 'NC' && !s.contact_done)) return false;
        if (p.returned && !(s.status === 'testing' && s.return_note)) return false;
        if (q) {
          var hay = [s.code, s.report_no, s.customer_name, s.customer_name_en, s.product_name_ar, s.product_name_en, s.sample_ref].join(' ').toLowerCase();
          if (hay.indexOf(q) < 0) return false;
        }
        return true;
      }).sort(function (a, b) { return b.id - a.id; }).slice(0, 400);
      var counts = {};
      store.all('results').forEach(function (r) {
        var c = counts[r.sample_id] || (counts[r.sample_id] = { total: 0, done: 0 });
        c.total++; if (r.value !== '' && r.value !== null) c.done++;
      });
      var hideVerdict = !isRole(ctx, SEE_RESULTS);
      return {
        samples: list.map(function (s) {
          return { id: s.id, code: s.code, product_name_ar: s.product_name_ar, product_name_en: s.product_name_en,
            customer_name: s.customer_name, customer_name_en: s.customer_name_en, sample_ref: s.sample_ref, status: s.status,
            received_at: s.received_at, approved_at: s.approved_at, report_no: s.report_no, verdict: hideVerdict ? '' : s.verdict,
            return_note: s.return_note, contact_done: s.contact_done, progress: counts[s.id] || { total: 0, done: 0 } };
        }),
      };
    };

    A.getSample = function (p, ctx) {
      var s = getSampleOr404(p.id);
      var en = false;
      var out = {};
      for (var k in s) out[k] = s[k];
      out.received_by_name = userName(s.received_by); out.received_by_name_en = userName(s.received_by, true);
      out.analyzed_by_name = userName(s.analyzed_by); out.approved_by_name = userName(s.approved_by);
      out.conf_by_name = userName(s.conf_by); out.contact_by_name = userName(s.contact_by);
      out.conf_by_name_en = userName(s.conf_by, true); out.contact_by_name_en = userName(s.contact_by, true);
      var canSee = isRole(ctx, SEE_RESULTS);
      if (!canSee) out.verdict = '';
      var results = canSee ? resultsOf(s.id).map(function (r) {
        var o = {}; for (var k2 in r) o[k2] = r[k2]; o.entered_by_name = userName(r.entered_by); return o;
      }) : [];
      var events = store.all('events').filter(function (e) { return e.sample_id === s.id; })
        .sort(function (a, b) { return a.at < b.at ? -1 : (a.at > b.at ? 1 : a.id - b.id); })
        .map(function (e) {
          return { at: e.at, action: e.action, note: e.note, user: userName(e.user_id), user_en: userName(e.user_id, true),
            actor: e.actor_id ? userName(e.actor_id) : '' };
        });
      return { sample: out, results: results, events: events, can_see_results: canSee };
    };

    A.createSample = function (p, ctx) {
      need(ctx, ['reception', 'admin']);
      var prod = store.get('products', Number(p.product_id));
      if (!prod || !prod.active) throw bad('choose_product');
      var tests = store.all('tests').filter(function (t) { return t.product_id === prod.id && t.active; })
        .sort(function (a, b) { return a.sort - b.sort; });
      if (!tests.length) throw bad('product_has_no_tests');
      var company = null;
      if (p.company_id) {
        company = store.get('companies', Number(p.company_id));
        if (!company) throw bad('company_not_found');
      } else {
        var name = str(p.customer_name, 200);
        if (!name) throw bad('customer_required');
        company = store.insert('companies', { name: name, name_en: str(p.customer_name_en, 200), contact_person: str(p.contact_person, 100),
          phone: str(p.phone, 50), email: str(p.email, 100), address: str(p.address, 300), created_at: now(), demo: false });
        audit(ctx, 'company_created', 'company', company.id, name);
      }
      var phone = str(p.phone, 50) || company.phone, email = str(p.email, 100) || company.email;
      if (!phone && !email) throw bad('phone_or_email_required');
      var s = store.insert('samples', {
        code: nextCode('S', 'code'), product_id: prod.id, product_name_ar: prod.name_ar, product_name_en: prod.name_en,
        standard_ref: prod.standard_ref, company_id: company.id, customer_name: company.name, customer_name_en: company.name_en || '',
        contact_person: str(p.contact_person, 100) || company.contact_person, phone: phone, email: email,
        address: str(p.address, 300) || company.address, description: str(p.description, 300), sample_ref: str(p.sample_ref, 100),
        quantity: str(p.quantity, 100), notes: str(p.notes, 1000), sampling: p.sampling === 'lab' ? 'lab' : 'customer',
        status: 'received', received_by: ctx.user.id, received_at: now(), temp: null, humidity: null, analyzed_by: null,
        submitted_at: '', approved_by: null, approved_at: '', report_no: '', verdict: '', conf_by: null, conf_at: '',
        return_note: '', contact_done: false, contact_note: '', contact_by: null, contact_at: '', demo: false,
      });
      store.insertMany('results', tests.map(function (t) {
        return { sample_id: s.id, test_id: t.id, sort: t.sort, name_ar: t.name_ar, name_en: t.name_en, method: t.method, unit: t.unit,
          kind: t.kind, min_value: t.min_value, max_value: t.max_value, uncertainty: t.uncertainty, value: '', verdict: '',
          performed_at: '', note: '', entered_by: null, entered_at: '' };
      }));
      event(ctx, s.id, 'received', '');
      audit(ctx, 'sample_received', 'sample', s.id, s.code + ' — ' + prod.name_ar + ' — ' + company.name);
      return { id: s.id, code: s.code };
    };

    // حفظ النتائج (مسودة) أو إرسال العينة كاملة للاعتماد
    A.saveResults = function (p, ctx) {
      need(ctx, ['chemist', 'admin']);
      var s = getSampleOr404(p.id);
      if (['received', 'testing'].indexOf(s.status) < 0) throw conflict('sample_not_editable');
      var patch = {};
      if (p.temp !== undefined) patch.temp = optNum(p.temp);
      if (p.humidity !== undefined) patch.humidity = optNum(p.humidity);
      var rs = resultsOf(s.id);
      var byId = {}; rs.forEach(function (r) { byId[r.id] = r; });
      var t = now();
      (p.results || []).forEach(function (inp) {
        var r = byId[Number(inp.id)];
        if (!r) return;
        var up = {};
        var raw = inp.value === undefined || inp.value === null ? '' : String(inp.value).trim();
        if (raw === '') { up.value = ''; up.verdict = ''; }
        else if (r.kind === 'pass_fail') {
          if (raw !== 'pass' && raw !== 'fail') throw bad('invalid_value');
          up.value = raw; up.verdict = judge(r, raw);
        } else {
          var n = parseNum(raw);
          if (n === null) throw bad('invalid_number_for:' + r.name_en);
          up.value = String(n); up.verdict = judge(r, n);
        }
        if (inp.uncertainty !== undefined) up.uncertainty = str(inp.uncertainty, 50);
        if (inp.note !== undefined) up.note = str(inp.note, 300);
        if (up.value !== '' && up.value !== r.value) { up.entered_by = ctx.user.id; up.entered_at = t; }
        var perf = str(inp.performed_at, 10);
        if (perf && !/^\d{4}-\d{2}-\d{2}$/.test(perf)) throw bad('invalid_date');
        if (perf) up.performed_at = perf;
        else if (up.value !== '' && !r.performed_at) up.performed_at = dayKey(t);
        if (up.value === '') up.performed_at = perf || '';
        store.update('results', r.id, up);
      });
      if (s.status === 'received') patch.status = 'testing';
      store.update('samples', s.id, patch);
      audit(ctx, 'results_saved', 'sample', s.id, s.code);

      if (p.submit) {
        var s2 = store.get('samples', s.id);
        var rs2 = resultsOf(s.id);
        var missing = rs2.filter(function (r) { return r.value === '' || r.value === null; });
        if (missing.length) throw bad('missing_results:' + missing.length);
        if (s2.temp === null || s2.humidity === null) throw bad('conditions_required');
        store.update('samples', s.id, { status: 'submitted', analyzed_by: ctx.user.id, submitted_at: now(), return_note: s2.return_note });
        event(ctx, s.id, 'submitted', '');
        audit(ctx, 'sample_submitted', 'sample', s.id, s.code);
      }
      return { ok: true };
    };

    A.approveSample = function (p, ctx) {
      need(ctx, ['lab_head', 'admin']);
      var s = getSampleOr404(p.id);
      if (s.status !== 'submitted') throw conflict('not_awaiting_approval');
      var rs = resultsOf(s.id);
      var nc = rs.filter(function (r) { return r.verdict === 'NC'; }).length;
      var no = nextCode('R', 'report_no');
      store.update('samples', s.id, { status: 'approved', approved_by: ctx.user.id, approved_at: now(), report_no: no, verdict: nc ? 'NC' : 'C', return_note: '' });
      event(ctx, s.id, 'approved', no);
      audit(ctx, 'sample_approved', 'sample', s.id, s.code + ' — ' + no + ' — ' + (nc ? 'NC' : 'C'));
      return { ok: true, report_no: no };
    };

    A.returnSample = function (p, ctx) {
      need(ctx, ['lab_head', 'admin']);
      var s = getSampleOr404(p.id);
      if (s.status !== 'submitted') throw conflict('not_awaiting_approval');
      var note = str(p.note, 500);
      if (!note) throw bad('reason_required');
      store.update('samples', s.id, { status: 'testing', return_note: note });
      event(ctx, s.id, 'returned', note);
      audit(ctx, 'sample_returned', 'sample', s.id, s.code + ' — ' + note);
      return { ok: true };
    };

    A.conformityReceive = function (p, ctx) {
      need(ctx, ['conformity', 'admin']);
      var s = getSampleOr404(p.id);
      if (s.status !== 'approved') throw conflict('not_awaiting_conformity');
      store.update('samples', s.id, { status: 'closed', conf_by: ctx.user.id, conf_at: now() });
      event(ctx, s.id, 'conformity_received', '');
      audit(ctx, 'conformity_received', 'sample', s.id, s.code);
      return { ok: true };
    };

    A.contactLog = function (p, ctx) {
      need(ctx, ['conformity', 'admin']);
      var s = getSampleOr404(p.id);
      if (s.verdict !== 'NC') throw conflict('only_non_conforming');
      var note = str(p.note, 500);
      if (!note) throw bad('note_required');
      store.update('samples', s.id, { contact_done: true, contact_note: note, contact_by: ctx.user.id, contact_at: now() });
      event(ctx, s.id, 'contacted', note);
      audit(ctx, 'company_contacted', 'sample', s.id, s.code + ' — ' + note);
      return { ok: true };
    };

    A.reportData = function (p, ctx) {
      need(ctx, ['conformity', 'admin']);
      var s = getSampleOr404(p.id);
      if (['approved', 'closed'].indexOf(s.status) < 0) throw conflict('not_approved_yet');
      var st = getSettings();
      return {
        sample: s, results: resultsOf(s.id), settings: st,
        names: { analyzed: userName(s.analyzed_by, true), reviewed: userName(s.approved_by, true), approved: st.approved_by_name || '' },
      };
    };

    A.logPrint = function (p, ctx) {
      need(ctx, ['conformity', 'admin']);
      var s = getSampleOr404(p.id);
      audit(ctx, p.kind === 'word' ? 'report_word' : 'report_pdf', 'sample', s.id, s.code + ' — ' + s.report_no);
      return { ok: true };
    };

    // ----- الإدارة -----
    A.listUsers = function (p, ctx) {
      need(ctx, ['admin']);
      return { users: store.all('users').map(function (u) {
        return { id: u.id, username: u.username, full_name: u.full_name, full_name_en: u.full_name_en, role: u.role, active: u.active, created_at: u.created_at };
      }) };
    };

    A.saveUser = function (p, ctx) {
      need(ctx, ['admin']);
      var role = str(p.role, 20);
      if (ROLES.indexOf(role) < 0) throw bad('invalid_role');
      var full = str(p.full_name, 100);
      if (!full) throw bad('name_required');
      var fields = { full_name: full, full_name_en: str(p.full_name_en, 100), role: role, active: !!p.active };
      if (p.id) {
        var u = store.get('users', Number(p.id));
        if (!u) throw nf();
        var self = ctx.actor ? ctx.actor.id : ctx.user.id;
        if (u.id === self && (!fields.active || role !== 'admin')) throw bad('cannot_demote_self');
        if (p.password) {
          if (String(p.password).length < 6) throw bad('password_too_short');
          fields.salt = env.uuid().slice(0, 16); fields.pass_hash = hashPassword(String(p.password), fields.salt);
        }
        store.update('users', u.id, fields);
        audit(ctx, 'user_updated', 'user', u.id, u.username + ' — ' + role + (fields.active ? '' : ' — disabled'));
        return { id: u.id };
      }
      var username = str(p.username, 50).toLowerCase();
      if (!/^[a-z0-9_.-]{3,50}$/.test(username)) throw bad('invalid_username');
      if (store.all('users').some(function (x) { return String(x.username).toLowerCase() === username; })) throw conflict('username_taken');
      if (String(p.password || '').length < 6) throw bad('password_too_short');
      fields.username = username; fields.salt = env.uuid().slice(0, 16);
      fields.pass_hash = hashPassword(String(p.password), fields.salt); fields.created_at = now();
      var nu = store.insert('users', fields);
      audit(ctx, 'user_created', 'user', nu.id, username + ' — ' + role);
      return { id: nu.id };
    };

    A.impersonate = function (p, ctx) {
      var admin = ctx.actor || ctx.user;
      if (admin.role !== 'admin') throw forbid();
      var target = store.get('users', Number(p.user_id));
      if (!target || !target.active) throw nf('user_not_found');
      var token = newSession(target.id, target.id === admin.id ? null : admin.id);
      audit({ user: admin }, 'impersonate', 'user', target.id, admin.username + ' → ' + target.username);
      return { token: token, user: publicUser(target, target.id === admin.id ? null : admin) };
    };

    A.impersonationTargets = function (p, ctx) {
      var admin = ctx.actor || ctx.user;
      if (admin.role !== 'admin') throw forbid();
      return { users: store.all('users').filter(function (u) { return u.active; }).map(function (u) {
        return { id: u.id, username: u.username, full_name: u.full_name, full_name_en: u.full_name_en, role: u.role };
      }) };
    };

    A.saveCompany = function (p, ctx) {
      need(ctx, ['admin', 'reception']);
      var name = str(p.name, 200);
      if (!name) throw bad('name_required');
      var f = { name: name, name_en: str(p.name_en, 200), contact_person: str(p.contact_person, 100), phone: str(p.phone, 50),
        email: str(p.email, 100), address: str(p.address, 300) };
      if (p.id) { store.update('companies', Number(p.id), f); audit(ctx, 'company_updated', 'company', Number(p.id), name); return { id: Number(p.id) }; }
      f.created_at = now(); f.demo = false;
      var c = store.insert('companies', f);
      audit(ctx, 'company_created', 'company', c.id, name);
      return { id: c.id };
    };

    A.saveProduct = function (p, ctx) {
      need(ctx, ['admin']);
      var f = { name_ar: str(p.name_ar, 200), name_en: str(p.name_en, 200), standard_ref: str(p.standard_ref, 300), active: !!p.active, sort: Number(p.sort) || 0 };
      if (!f.name_ar || !f.name_en) throw bad('both_names_required');
      if (p.id) { store.update('products', Number(p.id), f); audit(ctx, 'product_updated', 'product', Number(p.id), f.name_ar); return { id: Number(p.id) }; }
      var pr = store.insert('products', f);
      audit(ctx, 'product_created', 'product', pr.id, f.name_ar);
      return { id: pr.id };
    };

    A.saveTest = function (p, ctx) {
      need(ctx, ['admin']);
      var kind = p.kind === 'pass_fail' ? 'pass_fail' : 'numeric';
      var f = { name_ar: str(p.name_ar, 200), name_en: str(p.name_en, 200), method: str(p.method, 200), unit: str(p.unit, 50), kind: kind,
        min_value: kind === 'numeric' ? optNum(p.min_value) : null, max_value: kind === 'numeric' ? optNum(p.max_value) : null,
        uncertainty: str(p.uncertainty, 50), sort: Number(p.sort) || 0, active: !!p.active };
      if (!f.name_ar || !f.name_en) throw bad('both_names_required');
      if (f.min_value !== null && f.max_value !== null && f.min_value > f.max_value) throw bad('min_greater_than_max');
      if (p.id) {
        var old = store.get('tests', Number(p.id));
        if (!old) throw nf();
        store.update('tests', old.id, f);
        audit(ctx, 'test_updated', 'test', old.id, f.name_en + ': [' + old.min_value + ' .. ' + old.max_value + '] → [' + f.min_value + ' .. ' + f.max_value + ']');
        return { id: old.id };
      }
      if (!store.get('products', Number(p.product_id))) throw nf('product_not_found');
      f.product_id = Number(p.product_id);
      var t = store.insert('tests', f);
      audit(ctx, 'test_created', 'test', t.id, f.name_en);
      return { id: t.id };
    };

    A.saveSettings = function (p, ctx) {
      need(ctx, ['admin']);
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) {
        if (p[k] !== undefined) setSetting(k, str(p[k], 500));
      });
      audit(ctx, 'settings_updated', 'settings', null, '');
      return { settings: getSettings() };
    };

    A.audit = function (p, ctx) {
      need(ctx, ['admin', 'lab_head']);
      var q = str(p.q, 100).toLowerCase();
      var users = {}; store.all('users').forEach(function (u) { users[u.id] = u; });
      var rows = store.all('audit').sort(function (a, b) { return b.id - a.id; }).map(function (a) {
        return { at: a.at, action: a.action, details: a.details, user: a.user_id && users[a.user_id] ? users[a.user_id].full_name : '',
          actor: a.actor_id && users[a.actor_id] ? users[a.actor_id].full_name : '' };
      }).filter(function (a) { return !q || (a.action + ' ' + a.details + ' ' + a.user + ' ' + a.actor).toLowerCase().indexOf(q) >= 0; });
      return { log: rows.slice(0, 500) };
    };

    A.clearDemo = function (p, ctx) {
      need(ctx, ['admin']);
      var n = removeDemo();
      audit(ctx, 'demo_cleared', 'system', null, n + ' samples');
      return { ok: true, removed: n };
    };

    var PUBLIC = { publicInfo: 1, login: 1 };
    var READ_ONLY = { publicInfo: 1, me: 1, meta: 1, dashboard: 1, listSamples: 1, getSample: 1, reportData: 1, listUsers: 1, audit: 1, impersonationTargets: 1 };

    // نقطة الدخول الوحيدة: { action, token, payload } ← { ok, data } أو { ok:false, status, error }
    function handle(req) {
      req = req || {};
      var action = String(req.action || '');
      var fn = A[action];
      if (!fn) return { ok: false, status: 404, error: 'unknown_action' };
      var run = function () {
        settingsCache = null;
        if (store.begin) store.begin();
        ensureSetup();
        var ctx = PUBLIC[action] ? null : auth(req.token);
        var data = fn(req.payload || {}, ctx);
        if (store.commit) store.commit();
        return { ok: true, data: data };
      };
      try {
        var init = false;
        try { init = needsInit(); } catch (e0) { init = true; }
        if ((init || !READ_ONLY[action]) && env.withLock) return env.withLock(run);
        return run();
      } catch (e) {
        if (store.rollback) try { store.rollback(); } catch (e2) { /* ignore */ }
        if (e instanceof HttpError) return { ok: false, status: e.status, error: e.message };
        if (env.log) env.log(e && e.stack ? e.stack : String(e));
        return { ok: false, status: 500, error: 'server_error' };
      }
    }

    return { handle: handle };
  }

  return { create: create, SCHEMA: SCHEMA, colType: colType, ROLES: ROLES, STATUSES: STATUSES };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LimsCore;

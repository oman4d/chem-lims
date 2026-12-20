// التقرير (بالإنجليزية دائمًا) — نسخة HTML مطابقة للنموذج للطباعة/PDF، وتصدير Word من النموذج الأصلي
const Report = (() => {
  const escX = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const escH = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = (n) => String(n).padStart(2, '0');
  const dmy = (iso) => { if (!iso) return ''; const s = String(iso); const d = s.length === 10 ? new Date(s + 'T12:00:00') : new Date(s); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; };

  function limits(r) {
    if (r.kind === 'pass_fail') return 'Shall comply';
    const a = r.min_value, b = r.max_value;
    if (a != null && b != null) return `${a} – ${b}`;
    if (a != null) return `≥ ${a}`;
    if (b != null) return `≤ ${b}`;
    return '—';
  }
  function resultText(r) {
    if (r.kind === 'pass_fail') return r.value === 'pass' ? 'Complies' : (r.value === 'fail' ? 'Does not comply' : '');
    return r.value;
  }
  function samplingNote(s) {
    return s.sampling === 'lab' ? 'Sample drawn by DGSM’s Laboratories.' : 'Sample not drawn by DGSM’s Laboratories & submitted by customer.';
  }
  function fields(d) {
    const s = d.sample, st = d.settings;
    return {
      report_no: s.report_no,
      customer_name: s.customer_name_en || s.customer_name,
      contact_person: [s.contact_person, s.phone, s.email].filter(Boolean).map((v) => '\u200E' + v + '\u200E').join(' — '),
      address: s.address || '',
      sample_no: s.code,
      sample_description: s.description || s.product_name_en,
      sample_reference: s.sample_ref || '',
      received_date: dmy(s.received_at),
      reported_date: dmy(s.approved_at),
      actual_temp: s.temp != null ? `${s.temp} °C` : '',
      actual_humidity: s.humidity != null ? `${s.humidity} %` : '',
      standard: s.standard_ref || '',
      sampling_note: samplingNote(s),
      analyzed_by: d.names.analyzed || '',
      reviewed_by: d.names.reviewed || '',
      approved_by: d.names.approved || '',
      cond_limits: `(Humidity: ${st.hum_min} -${st.hum_max}%, Temp: ${st.temp_min}-${st.temp_max}C°)`,
    };
  }

  // ---------------- HTML ----------------
  const CSS = `
  .rpt-wrap{background:#e9eef5;padding:1.2rem;border-radius:16px}
  .rpt{direction:ltr;text-align:left;font-family:Calibri,'Segoe UI',Arial,sans-serif;color:#000;background:#fff;width:210mm;min-height:297mm;margin:0 auto;padding:12mm 14mm;position:relative;box-shadow:0 10px 30px rgba(0,0,0,.12);font-size:10.5pt;line-height:1.3}
  .rpt table{border-collapse:collapse;width:100%}
  .rpt td,.rpt th{border:1px solid #000;padding:2px 5px;vertical-align:middle;text-align:left;background:none}
  .rpt tbody tr:hover td{background:none}
  .rpt .hdr td{font-size:10pt;text-align:center}
  .rpt .hdr .logo{width:46%;text-align:center}
  .rpt .hdr .logo img{max-width:95%;max-height:62px}
  .rpt .hdr .big{font-weight:700;font-size:12.5pt}
  .rpt .rule{border-top:1.5px solid #000;margin:6px -6mm 10px}
  .rpt .sec td.h{background:#e7e6e6;text-align:center}
  .rpt .sec td{height:18px}
  .rpt .sec td.k{width:44%}
  .rpt .res{margin-top:12px}
  .rpt .res th{background:#e7e6e6;font-weight:700;text-align:center;font-size:10pt;color:#000;padding:4px 3px}
  .rpt .res td{text-align:center;font-size:9.5pt;height:26px}
  .rpt .res td.p{text-align:left}
  .rpt .nc{font-weight:700}
  .rpt .comments{font-family:Arial,sans-serif;font-size:9pt;margin:10px 0 0 8mm}
  .rpt .comments u{display:block;margin-bottom:3px}
  .rpt .comments ol{margin:0;padding-left:16px}
  .rpt .end{text-align:center;margin:16px 0 18px}
  .rpt .sig{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;padding:0 6mm;font-size:11pt}
  .rpt .sig div:nth-child(2){text-align:center}.rpt .sig div:nth-child(3){text-align:right}
  .rpt .sig b{display:block;font-weight:600;margin-top:4px;min-height:1.2em}
  .rpt .foot{position:absolute;left:14mm;right:14mm;bottom:10mm;font-size:7.5pt}
  .rpt .foot .pg{text-align:right;font-size:8pt;margin-bottom:10px}
  .rpt .foot p{margin:0 0 6px}
  .rpt .foot table{width:auto;margin-top:8px}
  .rpt .foot table td{font-size:7.5pt;padding:2px 8px}
  .rpt .wm{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;overflow:hidden}
  .rpt .wm span{transform:rotate(-35deg);font-size:72pt;font-weight:800;color:rgba(220,38,38,.10);letter-spacing:6px;white-space:nowrap}
  .rpt .trial{color:#c00;font-weight:700;text-align:center;font-size:10pt;margin-bottom:4px;letter-spacing:1px}
  @media print{
    @page{size:A4;margin:0}
    .rpt-wrap{background:none;padding:0}
    .rpt{box-shadow:none;margin:0;width:210mm;min-height:296mm}
    .rpt .wm span{color:rgba(220,38,38,.12)}
  }`;

  function html(d, base) {
    const f = fields(d), s = d.sample, st = d.settings;
    const trial = st.trial_mode === '1';
    const rows = d.results.map((r) => `<tr>
      <td class="p">${escH(r.name_en)}</td><td>${escH(r.method)}</td><td>${escH(resultText(r))}</td><td>${escH(r.unit || '—')}</td>
      <td>${escH(r.uncertainty || '—')}</td><td>${escH(limits(r))}</td><td class="${r.verdict === 'NC' ? 'nc' : ''}">${escH(r.verdict)}</td>
      <td>${escH(dmy(r.performed_at))}</td></tr>`).join('');
    return `<style>${CSS}</style>
    <div class="rpt-wrap"><div class="rpt" id="rpt">
      ${trial ? '<div class="wm"><span>TRIAL VERSION</span></div>' : ''}
      <table class="hdr">
        <tr><td class="logo" rowspan="2"><img src="${base}assets/logo.png" alt=""></td><td style="width:22%">Reference</td><td>${escH(st.form_ref)}</td></tr>
        <tr><td>Office</td><td>${escH(st.office)}</td></tr>
        <tr><td class="big">ISO/IEC 17025 System Procedure</td><td>Issue n° / Date</td><td>${escH(st.issue_date)}</td></tr>
        <tr><td class="big">Clause 7.8</td><td>Author / Approver</td><td></td></tr>
        <tr><td style="font-size:12pt">Reporting of Results</td><td>Page n°</td><td>Page 1 of 1</td></tr>
      </table>
      <div class="rule"></div>
      ${trial ? '<div class="trial">TRIAL VERSION — NOT AN OFFICIAL REPORT</div>' : ''}
      <p style="margin:0 0 8px">Report No.: <b>${escH(f.report_no)}</b></p>
      <table class="sec">
        <tr><td class="h" colspan="2">Applicant Details</td></tr>
        <tr><td class="k">Customer Name</td><td>${escH(f.customer_name)}</td></tr>
        <tr><td class="k">Contact person</td><td>${escH(f.contact_person)}</td></tr>
        <tr><td class="k">Address</td><td>${escH(f.address)}</td></tr>
        <tr><td class="h" colspan="2">Sample Details as provided by customer</td></tr>
        <tr><td class="k">Sample No.</td><td>${escH(f.sample_no)}</td></tr>
        <tr><td class="k">Sample Description</td><td>${escH(f.sample_description)}</td></tr>
        <tr><td class="k">Sample Reference</td><td>${escH(f.sample_reference)}</td></tr>
        <tr><td class="k">Received Date</td><td>${escH(f.received_date)}</td></tr>
        <tr><td class="k">Reported Date</td><td>${escH(f.reported_date)}</td></tr>
        <tr><td class="h" colspan="2">Atmospheric conditions Limits<br>${escH(f.cond_limits)}</td></tr>
        <tr><td class="k">Actual Temp.</td><td>${escH(f.actual_temp)}</td></tr>
        <tr><td class="k">Actual Humidity</td><td>${escH(f.actual_humidity)}</td></tr>
      </table>
      <table class="res">
        <thead><tr><th style="width:21%">Test parameter</th><th style="width:15%">Method</th><th style="width:10%">Result</th><th style="width:8%">Unit</th>
          <th style="width:10%">Uncertainty</th><th style="width:13%">Permissible Limits</th><th style="width:7%">C/NC <sup>(1)</sup></th><th style="width:12%">Performance Date</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="comments"><u>Comments:</u><ol>
        <li>The conformity assessment of the product analysis result is attributed to the requirements of (${escH(f.standard)})</li>
        <li>${escH(f.sampling_note)}</li></ol></div>
      <div class="end">** <u>End of Report</u> **</div>
      <div class="sig"><div>Analyzed By:<b>${escH(f.analyzed_by)}</b></div><div>Reviewed By<b>${escH(f.reviewed_by)}</b></div><div>Approved By<b>${escH(f.approved_by)}</b></div></div>
      <div class="foot">
        <div class="pg">Page <b>1</b> of <b>1</b></div>
        <p>1- The abbreviation of C/NC is referring to compliance or non-compliance of analysis result with the dedicated law or standard permissible limits.</p>
        <p>**This document is advised that this report is for the exclusive use of laboratory's Customer. This document cannot be reproduced except in full, without prior written approval of the DGSM. Laboratory's responsibility and liability are limited to the terms and conditions of the agreement. The results are submitted to customer with no prejudice regarding their commercial, legal or contractual obligations with buyers or end-users.</p>
        <table><tr><td>${escH(st.form_ref_footer)}</td><td>Issue n◦ / Date</td><td>${escH(st.footer_issue_date)}</td></tr></table>
      </div>
    </div></div>`;
  }

  // ---------------- Word ----------------
  async function word(d, base) {
    const f = fields(d);
    const buf = await (await fetch(base + 'assets/report-template.docx')).arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    let xml = await zip.file('word/document.xml').async('string');
    // صفوف النتائج
    const a = xml.indexOf('<!--ROW_START-->'), b = xml.indexOf('<!--ROW_END-->');
    const rowTpl = xml.slice(a + '<!--ROW_START-->'.length, b);
    const rows = d.results.map((r) => rowTpl
      .replace('{{r_param}}', escX(r.name_en)).replace('{{r_method}}', escX(r.method)).replace('{{r_result}}', escX(resultText(r)))
      .replace('{{r_unit}}', escX(r.unit || '—')).replace('{{r_uncertainty}}', escX(r.uncertainty || '—'))
      .replace('{{r_limits}}', escX(limits(r))).replace('{{r_cnc}}', escX(r.verdict)).replace('{{r_date}}', escX(dmy(r.performed_at)))).join('');
    xml = xml.slice(0, a) + rows + xml.slice(b + '<!--ROW_END-->'.length);
    // عبارة النسخة التجريبية
    const trial = d.settings.trial_mode === '1'
      ? '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:color w:val="C00000"/><w:sz w:val="22"/></w:rPr><w:t>TRIAL VERSION — NOT AN OFFICIAL REPORT</w:t></w:r></w:p>' : '';
    xml = xml.replace('<!--TRIAL-->', trial);
    xml = xml.replace(/\{\{(\w+)\}\}/g, (m, k) => escX(f[k] !== undefined ? f[k] : ''));
    zip.file('word/document.xml', xml);
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `${d.sample.report_no || d.sample.code}.docx`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ---------------- باركود Code 39 ----------------
  const C39 = { '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn', '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn',
    '7': 'nnnwnnwnw', '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', 'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw', 'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn',
    'F': 'nnwnwwnnn', 'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn', 'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn',
    'N': 'nnnnwnnww', 'O': 'wnnnwnnwn', 'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn', 'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn', 'U': 'wwnnnnnnw',
    'V': 'nwwnnnnnw', 'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn', 'Z': 'nwwnwnnnn', '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn' };
  function barcode(text) {
    const N = 2, W = 5, H = 60, Q = 20; let x = Q; const bars = [];
    for (const ch of '*' + String(text).toUpperCase() + '*') {
      const p = C39[ch]; if (!p) continue;
      for (let i = 0; i < 9; i++) { const w = p[i] === 'w' ? W : N; if (i % 2 === 0) bars.push(`<rect x="${x}" y="0" width="${w}" height="${H}"/>`); x += w; }
      x += N;
    }
    x += Q - N;
    return `<svg viewBox="0 0 ${x} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:22mm"><rect width="${x}" height="${H}" fill="#fff"/><g fill="#000">${bars.join('')}</g></svg>`;
  }

  return { html, word, barcode, limits, dmy };
})();

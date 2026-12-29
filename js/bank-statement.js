/* Eden staff site: read a bank statement for Financials → Invoices → Reconcile bank account.
 * PDF statements (KeyBank's business statement, and others laid out the same way: a date, a description, an amount on
 * each line, and a table of paper checks) are read right here with pdf.js: no AI, nothing leaves the browser.
 * A CSV download from the bank works too (Date, Description, Amount, or Debit and Credit columns).
 * The lines are checked against the statement's own totals, so a line read wrong shows up straight away.
 */
(function (root) {
  'use strict';
  var PDFJS = 'js/vendor/pdfjs/pdf.min.mjs', WORKER = 'js/vendor/pdfjs/pdf.worker.min.mjs';
  function r2(n) { return Math.round((+n || 0) * 100) / 100; }
  function amt(s) { var n = parseFloat(String(s).replace(/[$,\s+]/g, '')); return isFinite(n) ? n : null; }
  var MON = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

  // a PDF → its text, one line per row on the page (pieces put in order across)
  function pdfLines(buf) {
    var base = new URL(PDFJS, location.href).href;
    return import(base).then(function (pdfjs) {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(WORKER, location.href).href;
      return pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    }).then(function (doc) {
      var out = [], p = 0;
      function next() {
        if (++p > doc.numPages) return out;
        return doc.getPage(p).then(function (pg) { return pg.getTextContent(); }).then(function (tc) { out = out.concat(rowsOf(tc.items)); return next(); });
      }
      return next();
    });
  }
  function rowsOf(items) {
    var rows = {};
    items.forEach(function (it) { if (!String(it.str).trim()) return; var y = Math.round(it.transform[5] / 2) * 2; (rows[y] = rows[y] || []).push({ x: it.transform[4], s: it.str }); });
    return Object.keys(rows).map(Number).sort(function (a, b) { return b - a; }).map(function (y) { return rows[y].sort(function (a, b) { return a.x - b.x; }).map(function (r) { return r.s; }).join(' ').replace(/\s+/g, ' ').trim(); });
  }

  /* the lines of a statement → { account, begin, end, start, stop, lines: [{key, date, desc, amount (+ in, − out), kind: 'dep'|'chk'|'wd', check}], totals, ok, problems } */
  function parse(lines) {
    var st = { bank: '', account: '', begin: null, end: null, start: '', stop: '', lines: [], totals: {}, problems: [] };
    var yr = null, endM = 12, sec = '', done = false;
    var txt = lines.join('\n');
    if (/keybank/i.test(txt)) st.bank = 'KeyBank';
    var m = txt.match(/Beginning balance (\d{1,2})-(\d{1,2})-(\d{2,4}) \$?([\d,]+\.\d\d)/i);
    var n = txt.match(/Ending balance (\d{1,2})-(\d{1,2})-(\d{2,4}) \$?([\d,]+\.\d\d)/i);
    if (n) { yr = +n[3] < 100 ? 2000 + +n[3] : +n[3]; endM = +n[1]; st.end = amt(n[4]); st.stop = yr + '-' + String(n[1]).padStart(2, '0') + '-' + String(n[2]).padStart(2, '0'); }
    if (m) { var y0 = +m[3] < 100 ? 2000 + +m[3] : +m[3]; st.begin = amt(m[4]); st.start = addDay(y0 + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0')); }
    if (!yr) { var d = txt.match(/(January|February|March|April|May|June|July|August|September|October|November|December) (\d{1,2}), (\d{4})/i); if (d) { yr = +d[3]; endM = MON[d[1].toLowerCase()]; } }
    var acct = txt.match(/Checking (\d{4})\b/i) || txt.match(/Account (?:number|#)?:? ?[x*\d -]*(\d{4})\b/i); if (acct) st.account = acct[1];
    var ad = txt.match(/Total additions \$?([\d,]+\.\d\d)/i), sb = txt.match(/Total subtractions \$?([\d,]+\.\d\d)/i), pc = txt.match(/Paper Checks Paid \$?([\d,]+\.\d\d)/i);
    st.totals = { additions: ad ? amt(ad[1]) : null, subtractions: sb ? amt(sb[1]) : null, checks: pc ? amt(pc[1]) : null };
    var dt = function (md) { var p = md.split('-'), mo = +p[0]; return (mo > endM ? yr - 1 : yr) + '-' + String(mo).padStart(2, '0') + '-' + String(+p[1]).padStart(2, '0'); };
    lines.forEach(function (L) {
      if (done) return;
      if (/^Total subtractions/i.test(L)) { done = true; return; }
      if (/^(Additions|Deposits\b)/i.test(L) && !/^Deposits Date/i.test(L)) { sec = 'dep'; return; }
      if (/^Deposits Date/i.test(L)) { sec = 'dep'; return; }
      if (/^Total additions/i.test(L)) { sec = ''; return; }
      if (/^Paper Checks(?! Paid)/i.test(L) || /^Check Date Amount/i.test(L)) { sec = 'chk'; return; }
      if (/^Paper Checks Paid/i.test(L)) { sec = ''; return; }
      if (/^(Withdrawals|Electronic|Other subtractions|Debits)\b/i.test(L)) { sec = 'wd'; return; }
      if (/^Subtractions/i.test(L)) { if (sec !== 'wd') sec = sec === 'chk' ? 'chk' : ''; return; }
      if (!yr) return;
      if (sec === 'chk') {
        var re = /(\*?)(\d{3,6}) (\d{1,2}-\d{1,2}) \$?([\d,]+\.\d\d)/g, x;
        while ((x = re.exec(L))) st.lines.push({ kind: 'chk', date: dt(x[3]), desc: 'Check ' + x[2], check: x[2], gap: !!x[1], amount: -amt(x[4]) });
        return;
      }
      if (sec === 'dep' || sec === 'wd') {
        var y = L.match(/^(\d{1,2}-\d{1,2}) (.+?) \$?(-?[\d,]+\.\d\d)$/);
        if (y) st.lines.push({ kind: sec, date: dt(y[1]), desc: y[2].trim(), amount: sec === 'dep' ? amt(y[3]) : -Math.abs(amt(y[3])) });
      }
    });
    keys(st); check(st);
    return st;
  }
  function addDay(s) { var d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function keys(st) {   // a key for each line that stays the same if the statement is read again
    var seen = {};
    st.lines.forEach(function (l) { var k = l.date + '|' + r2(l.amount).toFixed(2) + '|' + l.desc.toLowerCase().replace(/[^a-z0-9]+/g, ''); seen[k] = (seen[k] || 0) + 1; l.key = k + '|' + seen[k]; });
  }
  function check(st) {
    var dep = r2(st.lines.filter(function (l) { return l.amount > 0; }).reduce(function (a, l) { return a + l.amount; }, 0));
    var out = r2(-st.lines.filter(function (l) { return l.amount < 0; }).reduce(function (a, l) { return a + l.amount; }, 0));
    var chk = r2(-st.lines.filter(function (l) { return l.kind === 'chk'; }).reduce(function (a, l) { return a + l.amount; }, 0));
    st.read = { additions: dep, subtractions: out, checks: chk };
    var T = st.totals, P = st.problems;
    if (T.additions != null && Math.abs(T.additions - dep) > 0.005) P.push('Deposits read add up to ' + dep.toFixed(2) + ', the statement says ' + T.additions.toFixed(2) + '.');
    if (T.checks != null && Math.abs(T.checks - chk) > 0.005) P.push('Checks read add up to ' + chk.toFixed(2) + ', the statement says ' + T.checks.toFixed(2) + '.');
    if (T.subtractions != null && Math.abs(T.subtractions - out) > 0.005) P.push('Withdrawals and checks read add up to ' + out.toFixed(2) + ', the statement says ' + T.subtractions.toFixed(2) + '.');
    if (st.begin != null && st.end != null && Math.abs(r2(st.begin + dep - out) - st.end) > 0.005) P.push('Beginning balance + deposits − withdrawals doesn’t come to the ending balance (' + r2(st.begin + dep - out).toFixed(2) + ' vs ' + st.end.toFixed(2) + ').');
    if (!st.lines.length) P.push('No transactions were found in this file.');
    st.ok = !P.length;
  }

  /* a CSV from the bank */
  function parseCSV(text) {
    var rows = [], row = [], f = '', q = false;
    for (var i = 0; i < text.length; i++) { var c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += c; }
    if (f || row.length) { row.push(f); rows.push(row); }
    var hi = rows.findIndex(function (r) { return r.some(function (x) { return /date/i.test(x); }) && r.some(function (x) { return /amount|debit|credit|withdraw|deposit/i.test(x); }); });
    if (hi < 0) throw new Error('Couldn’t find the Date and Amount columns in that CSV.');
    var H = rows[hi].map(function (x) { return x.trim().toLowerCase(); }), col = function (re) { return H.findIndex(function (x) { return re.test(x); }); };
    var di = col(/date/), de = col(/desc|memo|payee|name|detail/), ai = col(/^amount$|amount/), dbi = col(/debit|withdraw/), cri = col(/credit|deposit/), ci = col(/check|serial/);
    var st = { bank: '', account: '', begin: null, end: null, start: '', stop: '', lines: [], totals: {}, problems: [] };
    rows.slice(hi + 1).forEach(function (r) {
      if (!r[di]) return; var d = String(r[di]).trim(), m = d.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/) || d.match(/^(\d{4})-(\d\d)-(\d\d)/); if (!m) return;
      var date = m[0].indexOf('-') > 0 ? m[0] : (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
      var a = ai >= 0 && dbi < 0 ? amt(r[ai]) : (amt(r[cri]) || 0) - Math.abs(amt(r[dbi]) || 0); if (!a) return;
      var desc = String(de >= 0 ? r[de] : '').trim(), chk = ci >= 0 && String(r[ci] || '').trim() || ((desc.match(/^check\s*#?\s*(\d{3,6})/i) || [])[1] || '');
      st.lines.push({ kind: chk ? 'chk' : a > 0 ? 'dep' : 'wd', date: date, desc: chk ? 'Check ' + chk : desc, check: chk || undefined, amount: r2(a) });
    });
    st.lines.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    if (st.lines.length) { st.start = st.lines[0].date; st.stop = st.lines[st.lines.length - 1].date; }
    keys(st); check(st); st.csv = true;
    return st;
  }
  function read(file) {
    if (/\.csv$/i.test(file.name) || /csv/.test(file.type)) return file.text().then(parseCSV);
    return file.arrayBuffer().then(pdfLines).then(parse);
  }
  // "POS Mac Amazon.Com*283 Seattle WA" → "Amazon": the vendor, and (lower case) what a description is remembered by
  var NOISE = /^(pos|mac|help|help\.uber\.c|uber\.c|trip|seattle|san|francisco|jose|diego|syracuse|portland|east|saint|louis|new|york|rochester|dallas|santa|barbara|ca|ny|wa|tx|mo|me|inc|com|sale|pmt|monthly|online|shoppin)$/i;
  function vendorOf(desc) {
    var w = String(desc || '').replace(/\*/g, ' ').replace(/\.com\b/gi, '').split(/\s+/).filter(function (t) { return t && !/\d/.test(t) && !NOISE.test(t.replace(/[^a-z.]/gi, '')); });
    if (/^internet trf|transfer/i.test(desc)) return 'Transfer';
    var s = w.slice(0, 3).join(' ').replace(/[^a-z0-9&' -]/gi, '').trim();
    return s ? s.replace(/\b(\w)(\w*)/g, function (_, a, b) { return a.toUpperCase() + b.toLowerCase(); }) : String(desc || '').trim();
  }
  function pattern(desc) { return vendorOf(desc).toLowerCase(); }
  var api = { read: read, parse: parse, parseCSV: parseCSV, rowsOf: rowsOf, pattern: pattern, vendorOf: vendorOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.EdenBank = api;
})(this);

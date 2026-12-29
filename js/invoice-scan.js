/* Eden staff site: Inventory → Scan invoice.
 *
 * Take a photo of a vendor invoice (or drop a PDF, or a CSV/Excel invoice download), and each line comes back
 * next to the inventory item it belongs to, with the old cost, the new cost per counting unit and the change.
 * Nothing changes until you tick the lines that are right and press Update prices.
 *
 * Photos and PDFs are read by Claude on the staff site's worker (invoice-worker.js, about 1–3¢ an invoice);
 * CSV and Excel files are read right here, no AI. Every line you confirm is remembered (vendor + item code, or
 * the description), with how many counting units are in one invoice unit, so the next invoice from that vendor
 * matches by itself. Each price that goes in is kept as price history.
 *
 * Data: inventory_invoices, inventory_item_links, inventory_prices (supabase/invoices.sql).
 */
(function () {
  'use strict';
  var SHEETJS = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var CAT_LABEL = { food: 'Food', paper: 'Dry goods', bev: 'Beverages' };
  var A = null;   // what the inventory page hands over: { items, saveItems, sb, status, done, modal, h, cat, uid }

  function h() { return A.h.apply(null, arguments); }
  function r2(n) { return Math.round((+n || 0) * 100) / 100; }
  function r4(n) { return Math.round((+n || 0) * 10000) / 10000; }
  function money(n) { return n == null || !isFinite(n) ? '—' : (n < 0 ? '−$' : '$') + Math.abs(r2(n)).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function cost(n) { if (n == null || !isFinite(n)) return '—'; var d = Math.abs(n) < 1 ? 3 : 2; return '$' + (+n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: d }); }
  function num(v) { if (v === '' || v == null) return null; var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; }
  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function isMissing(e) { return e && (e.code === 'PGRST205' || e.code === '42P01' || /schema cache|does not exist/i.test(e.message || '')); }
  function loadScript(src) { return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }

  /* ---------- units ---------- */
  var UNIT = { cs: 'case', case: 'case', cases: 'case', ea: 'each', each: 'each', pc: 'each', pcs: 'each', piece: 'each', ct: 'each', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
    oz: 'oz', btl: 'bottle', bottle: 'bottle', bottles: 'bottle', bt: 'bottle', bu: 'bunch', bunch: 'bunch', bn: 'bunch', dz: 'dozen', doz: 'dozen', dozen: 'dozen',
    gal: 'gal', gallon: 'gal', qt: 'qt', quart: 'qt', keg: 'keg', bx: 'box', box: 'box', bag: 'bag', bg: 'bag', pk: 'pack', pack: 'pack', can: 'can', roll: 'roll', rl: 'roll', sleeve: 'sleeve', slv: 'sleeve' };
  // "KG" on a beer invoice means a keg, not kilograms
  var BEERY = /\b(beer|ipa|lager|pils(ner)?|ale|stout|porter|sour|cider|seltzer|draught|draft|keg|sixtel|1\/6|1\/2\s*bbl)\b/i;
  function kegKg(u, text) { return /^kgs?$/i.test(String(u || '').trim()) && BEERY.test(String(text || '')); }
  function canon(u) { var k = norm(u).replace(/\s/g, ''); return UNIT[k] || UNIT[k.replace(/s$/, '')] || k; }
  // a measurement as typed: lower case, singular, the usual spellings
  function normU(u) { u = String(u || '').toLowerCase().trim().replace(/\s+/g, ' '); u = /(ch|sh|x)es$/.test(u) ? u.slice(0, -2) : /[^s]s$/.test(u) && u.length > 2 ? u.slice(0, -1) : u; return u.replace('#', 'lb').replace(/^(ea|ct|count|pc|piece)$/, 'each').replace(/^(dz|doz)$/, 'dozen').replace(/^(gram|gr)$/, 'g').replace(/^pound$/, 'lb').replace(/^(kilo|kilogram)$/, 'kg').replace(/^ounce$/, 'oz'); }
  var KNOWN_U = /^(each|lb|oz|kg|g|gal|qt|pt|dozen|bunch|ml|l|cup|tsp|tbsp|fl oz|can|bottle|case|box|bag|pack|keg)$/;
  // measurements typed in for case sizes before (flat, tray, sleeve…), from the inventory's items
  function learnedUnits() {
    var seen = {};
    (A.items || []).forEach(function (it) { var m = String(it.pack || '').toLowerCase().match(/^\s*\d+(?:\.\d+)?\s*(?:\/|x|×)?\s*([a-z][a-z ]*)$/); if (m) { var u = normU(m[1]); if (u && !KNOWN_U.test(u) && u.length <= 20) seen[u] = 1; } });
    return Object.keys(seen).sort();
  }
  function packN(p) { var m = String(p || '').toLowerCase().match(/^\s*(\d+(?:\.\d+)?)\s*(?:\/|x|×)?\s*[a-z#]/); return m ? +m[1] : null; }   // "5 lb" → 5, "12 flats" → 12
  function packCount(p) { var m = String(p || '').match(/^\s*(\d+(?:\.\d+)?)\s*(?:\/|x\b|×|-?ct\b|count\b|pk\b|pack\b|dz\b|doz|lbs?\b|#|ea\b|each\b)/i); return m ? +m[1] : null; }
  // counting units in one invoice unit: a case of 6/#10 cans counted by the can is 6; counted by the case, 1
  var BIG = /^(case|box|keg|bag|sleeve|pack)$/;
  var FEE = /deliver|fuel|freight|surcharge|deposit|shipping|service charge|handling|small order/i;
  function feesOf(inv) { return (inv.fees || []).filter(function (f) { return f && +f.amount; }); }
  function perCase(line) { return line.bottles_per_case || packCount(line.pack) || (/(\d+)\s*b\b/i.exec(line.description + ' ' + line.pack) || [])[1] * 1 || null; }
  // an item counted in cases but priced per bottle: the Units box shows bottles per case, and the cost is price × that
  function flipped(line, it) { return !!it && BIG.test(canon(it.unit)) && !BIG.test(canon(line.unit)) && !!canon(line.unit); }
  var WEIGHT = { lb: 453.592, oz: 28.3495, kg: 1000, g: 1 };
  function wu(u) { var q = wq(u); if (q) { var m = String(u).toLowerCase().match(/(lb|oz|kg|g)\b/); return m ? m[1] : null; } u = normU(canon(u) || u); return WEIGHT[u] ? u : null; }
  // grams in one of a weight unit, fractions too: "lb" 453.6, "1/4 lb" 113.4, "0.5 kg" 500
  function wq(u) {
    var t = String(u || '').toLowerCase().trim(), m = t.match(/^(?:(\d+)\s*\/\s*(\d+)|(\d*\.?\d+))?\s*(lbs?|pounds?|#|oz|ounces?|kg|kilos?|g|grams?)$/);
    if (!m) return null;
    var k = m[1] ? +m[1] / +m[2] : m[3] ? +m[3] : 1, w = normU(m[4] === '#' ? 'lb' : m[4]);
    w = /^pound/.test(w) ? 'lb' : /^ounce/.test(w) ? 'oz' : /^kilo/.test(w) ? 'kg' : /^gram/.test(w) ? 'g' : w;
    return WEIGHT[w] ? k * WEIGHT[w] : null;
  }
  function guessPer(line, it) {
    var iu = canon(it.unit), lu = canon(line.unit);
    if (line.setUnit) return BIG.test(canon(line.unit)) ? (packN(line.pack) || 1) : 1;   // food counted in its own unit now: by the case, the case holds so many of them
    if (!iu || iu === lu) return 1;
    if (wq(it.unit) && wq(line.unit)) return wq(line.unit) / wq(it.unit);   // received in oz, counted by the lb: 1/16; by the lb, counted by the 1/4 lb: 4
    if (flipped(line, it)) return 1 / (packN(line.pack) || perCase(line) || packCount(it.pack) || 12);   // the case size on this invoice first
    if (BIG.test(iu)) return 1;
    if (lu === 'case' || lu === 'box' || lu === 'pack' || !lu) {
      // a case size in the item's own counting unit ("12 flats", "5 kg" for an item counted by the kg)
      var pm = String(line.pack || '').toLowerCase().match(/^\s*(\d+(?:\.\d+)?)\s*(?:\/|x|×)?\s*([a-z#][a-z ]*)$/);
      if (pm && (normU(pm[2]) === normU(it.unit) || canon(pm[2]) === iu)) return +pm[1];
      if (pm && wq(pm[2]) && wq(it.unit)) return +pm[1] * wq(pm[2]) / wq(it.unit);   // a case of 80 oz, counted by the lb: 5
      if (lu) return perCase(line) || packCount(it.pack) || 1;
    }
    return 1;
  }
  // how the item is ordered, from the confirmed line: by the bottle or by the case (and how many in a case)
  function orderInfo(L, it) {
    if (!A.orderCols) return {};
    var u = canon(L.unit), o = {};
    if (L.cases && !L.bottles) o.order_unit = 'case'; else if (L.bottles && !L.cases) o.order_unit = 'bottle';
    else if (u) o.order_unit = u;   // how it came in on the invoice: case, bottle, lb, keg…
    var pc = L.bottles_per_case || packCount(L.pack) || (it && (it.per_case || packCount(it.pack)));
    if (pc && pc > 1) o.per_case = pc;
    return o;
  }
  function qtyText(L) {   // "2 cs + 4 btl" when the invoice has Cases and Bottles columns
    var p = [];
    if (L.cases) p.push(L.cases + ' cs'); if (L.bottles) p.push(L.bottles + ' btl');
    var same = L.qty != null && ((canon(L.unit) === 'bottle' && !L.cases && L.qty === L.bottles) || (canon(L.unit) === 'case' && !L.bottles && L.qty === L.cases));
    return p.length ? p.join(' + ') + (L.qty != null && L.unit && !same ? ' (' + L.qty + ' ' + L.unit + ')' : '') : L.qty != null ? L.qty + (L.unit ? ' ' + L.unit : '') : '';
  }

  /* ---------- matching ---------- */
  var STOP = { the: 1, and: 1, of: 1, with: 1, case: 1, cs: 1, ea: 1, each: 1, lb: 1, lbs: 1, oz: 1, ct: 1, fresh: 1, pk: 1, pack: 1, ml: 1, gal: 1, qt: 1, bu: 1, dz: 1, btl: 1, bottle: 1, organic: 1, local: 1, nys: 1, ny: 1 };
  function toks(s) { return norm(s).split(' ').map(function (t) { return t.length > 3 ? t.replace(/(es|s)$/, '') : t; }).filter(function (t) { return t.length > 1 && !STOP[t] && !/^\d+[a-z]*$/.test(t); }); }
  function score(line, it, vendor) {
    var a = toks(line.description + ' ' + (line.pack || '')), b = toks(it.name);
    if (!a.length || !b.length) return 0;
    var hit = 0;
    b.forEach(function (t) { if (a.some(function (x) { return x === t || (Math.min(x.length, t.length) >= 4 && (x.indexOf(t) === 0 || t.indexOf(x) === 0)); })) hit++; });
    var s = (hit / b.length) * 0.75 + (hit / a.length) * 0.25;
    if (vendor && it.vendor && norm(it.vendor) && norm(vendor).indexOf(norm(it.vendor).split(' ')[0]) !== -1) s += 0.1;
    return s;
  }
  function lineKey(line) { return line.code ? 'code:' + norm(line.code) : 'desc:' + norm(line.description); }
  function vendorKey(v) { return norm(v); }
  // how a line was received, kept with its link so the next invoice from that vendor starts out the same way
  function recvOf(L) {
    var o = { unit: L.unit || '', pack: L.pack || '', bpc: L.bottles_per_case || null, ml: L.bottle_ml || null, set_unit: L.setUnit || null, keg: L.keg || null, rcv_unit: L.rcv ? L.rcv.unit : null, at: new Date().toISOString() };
    return o;
  }
  function saveLinks(rows) {
    return A.sb.from('inventory_item_links').upsert(rows, { onConflict: 'vendor_key,line_key' }).then(function (r) {
      if (r.error && /recv/.test(r.error.message || '')) return A.sb.from('inventory_item_links').upsert(rows.map(function (x) { var y = Object.assign({}, x); delete y.recv; return y; }), { onConflict: 'vendor_key,line_key' });   // invoice-receiving.sql not run yet
      return r;
    });
  }
  // a line the vendor has sent before: fill in what was set last time where this invoice doesn't say (or the reader had to guess)
  function restore(L, rv) {
    if (!rv) return;
    var guessed = !L.unit || /not printed|assumed/i.test(L.note || '');
    if (rv.unit && guessed) L.unit = rv.unit;
    if (!L.pack && rv.pack) L.pack = rv.pack;
    if (!L.bottles_per_case && rv.bpc) L.bottles_per_case = rv.bpc;
    if (!L.bottle_ml && rv.ml) L.bottle_ml = rv.ml;
    if (rv.keg && !L.keg) L.keg = rv.keg;
    if (rv.set_unit && (guessed || normU(canon(L.unit)) === normU(rv.unit))) L.unit = rv.unit;
    L.remembered = true;
  }
  function match(inv, links) {
    var vk = vendorKey(inv.vendor), byKey = {};
    links.forEach(function (l) { byKey[l.vendor_key + '|' + l.line_key] = l; });
    var items = A.items.filter(function (it) { return it.active !== false; });
    inv.lines.forEach(function (L) {
      var link = byKey[vk + '|' + lineKey(L)] || (L.code ? byKey[vk + '|desc:' + norm(L.description)] : null);
      var it = link && items.filter(function (x) { return x.id === link.item_id; })[0];
      if (it) { restore(L, link.recv); L.item = it.id; L.per = +link.per_unit || 1; L.how = 'remembered'; L.use = true; return; }
      var best = null, bs = 0;
      items.forEach(function (x) { var s = score(L, x, inv.vendor); if (s > bs) { bs = s; best = x; } });
      if (best && bs >= 0.5) { L.item = best.id; L.per = guessPer(L, best); L.how = 'suggested'; L.use = false; }
      else { L.item = ''; L.per = 1; L.how = ''; L.use = false; }
    });
  }

  /* ---------- reading the file ---------- */
  function b64(file) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result).split(',')[1]); }; r.onerror = rej; r.readAsDataURL(file); }); }
  var HEIC = 'js/vendor/heic2any-0.0.4.min.js';
  var PDFLIB = 'js/vendor/pdf-lib-1.17.1.min.js';   // MIT, github.com/Hopding/pdf-lib: splits a big scan into a few pages at a time
  function pdfLib() { return window.PDFLib ? Promise.resolve(window.PDFLib) : loadScript(PDFLIB).then(function () { return window.PDFLib; }); }
  function bufB64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
  // a PDF of any size, read a few pages at a time (each group goes to the reader on its own, two at once), then put back together:
  // page numbers are for the whole file, and an invoice cut in two at a split is joined back up
  var GROUP_BYTES = 3 * 1024 * 1024, GROUP_PAGES = 8;
  function readPdfBuf(buf, name, prog) {
    return pdfLib().then(function (L) {
      return L.PDFDocument.load(buf, { ignoreEncryption: true }).then(function (src) {
        var total = src.getPageCount(), per = buf.byteLength / Math.max(1, total);
        var step = Math.max(1, Math.min(GROUP_PAGES, Math.floor(GROUP_BYTES / per)));
        if (per > 15 * 1024 * 1024) throw new Error('A single page of this scan is over 15 MB. Scan at 200–300 dpi in grayscale (not 600 dpi color) and try again.');
        var starts = []; for (var st = 0; st < total; st += step) starts.push(st);
        var results = new Array(starts.length), next = 0, done = 0;
        function one() {
          if (next >= starts.length) return Promise.resolve();
          var gi = next++, start = starts[gi], idx = [];
          for (var i = start; i < Math.min(total, start + step); i++) idx.push(i);
          return L.PDFDocument.create().then(function (doc) {
            return doc.copyPages(src, idx).then(function (pg) { pg.forEach(function (p) { doc.addPage(p); }); return doc.save(); });
          }).then(function (bytes) {
            return readAI([{ name: name, type: 'application/pdf' }], [{ type: 'application/pdf', data: bufB64(bytes) }]).then(function (list) { results[gi] = { start: start, idx: idx, list: list }; },
              function (e) { if (/couldn.t read any/i.test(e.message || '')) results[gi] = { start: start, idx: idx, list: [] }; else throw e; });   // blank pages are fine
          }).then(function () { done++; if (prog) prog(done, starts.length); return one(); });
        }
        if (prog) prog(0, starts.length);
        return Promise.all([one(), one()]).then(function () {
          var all = [];
          results.forEach(function (r) { r.list.forEach(function (inv, k) { inv.pages = (inv.pages || []).map(function (p) { return p + r.start; }); if (!inv.pages.length) inv.pages = r.idx.map(function (i) { return i + 1; }); inv._first = k === 0 && r.start > 0 && inv.pages[0] === r.start + 1; all.push(inv); }); });
          var joined = [];
          all.forEach(function (inv) {
            var prev = joined[joined.length - 1], sameV = prev && String(prev.vendor || '').toLowerCase() === String(inv.vendor || '').toLowerCase();
            var same = prev && sameV && ((inv.invoice_no && prev.invoice_no === inv.invoice_no) || (inv._first && !inv.invoice_no && prev.pages[prev.pages.length - 1] === inv.pages[0] - 1));
            delete inv._first;
            if (!same) { joined.push(inv); return; }
            prev.lines = (prev.lines || []).concat(inv.lines || []); prev.fees = (prev.fees || []).concat(inv.fees || []); prev.pages = prev.pages.concat(inv.pages);
            if (inv.total != null) prev.total = inv.total; if (!prev.date && inv.date) prev.date = inv.date;
          });
          if (!joined.length) throw new Error('Couldn’t read any invoices in that scan.');
          joined.forEach(function (inv, i) { inv.source = 'pdf: ' + name + (joined.length > 1 ? ' (invoice ' + (i + 1) + ' of ' + joined.length + ')' : ''); });
          return { invoices: joined, src: src, L: L, total: total };
        });
      });
    });
  }   // MIT, github.com/alexcorvi/heic2any: only loaded for an iPhone HEIC photo the browser can't open itself
  function isHeic(f) { return /hei[cf]/i.test(f.type || '') || /\.hei[cf]$/i.test(f.name || ''); }
  function toJpeg(blob) {   // HEIC → JPEG for browsers without HEIC support (Chrome, Firefox, Windows)
    return (window.heic2any ? Promise.resolve() : loadScript(HEIC)).then(function () {
      return window.heic2any({ blob: blob, toType: 'image/jpeg', quality: 0.9 });
    }).then(function (out) { return Array.isArray(out) ? out[0] : out; });
  }
  function shrink(file, converted) {   // photos: at most 2000 px on the long side, as JPEG (Safari opens iPhone HEIC itself; other browsers convert it first)
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var M = 2000, w = img.naturalWidth, hh = img.naturalHeight, k = Math.min(1, M / Math.max(w, hh));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(hh * k);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); res({ type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        if (!converted && isHeic(file)) toJpeg(file).then(function (j) { return shrink(j, true); }).then(res, function () { rej(new Error('That HEIC photo couldn’t be converted. On the iPhone, take the photo from Scan invoice instead, or export it as JPG.')); });
        else rej(new Error('That photo couldn’t be opened. Try a JPG, PNG, HEIC or PDF.'));
      };
      img.src = url;
    });
  }
  function readAI(files, partsIn) {
    if (!partsIn && files.length === 1 && (/pdf$/i.test(files[0].type) || /\.pdf$/i.test(files[0].name))) {
      if (files[0].size > 45 * 1024 * 1024) return Promise.reject(new Error('That PDF is over 45 MB. Scan at 200–300 dpi in grayscale, or send fewer pages.'));
      return files[0].arrayBuffer().then(function (buf) { return readPdfBuf(buf, files[0].name, function (d, n) { if (n > 1) A.status('Reading the PDF… ' + d + ' of ' + n + ' parts.', 'dirty'); }); }).then(function (r) { return r.invoices; });
    }
    var parts = partsIn ? partsIn.map(function (p) { return Promise.resolve(p); }) : files.map(function (f) {
      if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) {
        if (f.size > 45 * 1024 * 1024) return Promise.reject(new Error('That PDF is over 45 MB. Scan at 200–300 dpi in grayscale, or send fewer pages.'));
        return b64(f).then(function (d) { return { type: 'application/pdf', data: d }; });
      }
      return shrink(f);
    });
    return Promise.all(parts).then(function (list) {
      return A.sb.auth.getSession().then(function (x) {
        var jwt = x && x.data && x.data.session && x.data.session.access_token || '';
        return fetch('inventory/read', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + jwt }, body: JSON.stringify({ files: list }) });
      });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || !j.ok) throw new Error(j.message || 'The invoice couldn’t be read. Try again.');
        var list = j.invoices && j.invoices.length ? j.invoices : [j.invoice];   // a stack of several invoices comes back as several
        var src = (files.some(function (f) { return /pdf/i.test(f.type); }) ? 'pdf: ' : 'photo: ') + files.map(function (f) { return f.name; }).join(', ');
        list.forEach(function (inv, i) { inv.source = src + (list.length > 1 ? ' (invoice ' + (i + 1) + ' of ' + list.length + ')' : ''); });
        return list;
      });
    }, function (e) { throw e instanceof TypeError ? new Error('Couldn’t reach the staff site. Check your connection.') : e; });
  }
  function parseCsv(text) {
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function readSheet(file) {   // a vendor's CSV/Excel invoice download: find the header row, then read the lines (no AI)
    var csv = /\.csv$/i.test(file.name) || /csv/.test(file.type);
    var rowsP = csv ? file.text().then(parseCsv) : (window.XLSX ? Promise.resolve() : loadScript(SHEETJS)).then(function () {
      return file.arrayBuffer().then(function (buf) { var wb = window.XLSX.read(buf, { type: 'array' }); return window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' }); });
    });
    return rowsP.then(function (rows) {
      var hi = -1, col = {};
      var find = function (r, re, not) { return r.findIndex(function (c, i) { return re.test(c) && !(not && not.test(c)) && Object.keys(col).every(function (k) { return col[k] !== i; }); }); };
      for (var i = 0; i < Math.min(rows.length, 25) && hi < 0; i++) {
        var r = rows[i].map(function (c) { return String(c).toLowerCase().trim(); });
        col = {};
        col.code = find(r, /(item|product|vendor|mfr|supc)\s*(#|no\.?|num|number|code)|^sku$|^code$|^item #$|^upc$/);
        col.desc = find(r, /desc/); if (col.desc < 0) col.desc = find(r, /product name|item name|^product$|^item$|^name$|^wine$|^brand$/);
        if (col.code < 0) col.code = find(r, /^(item|product|sku|code)$/);
        col.ext = find(r, /ext|amount|line total|^total$|extension/);
        col.price = find(r, /net bottle|bottle price|net price|unit price|case price|^price|^each$|unit cost|^cost$|^rate$|price/, /ext|total/);
        col.qty = find(r, /qty|quantity|shipped|^ship|^cases$|^count$/, /order/);
        if (col.qty < 0) col.qty = find(r, /qty|quantity/);
        col.cases = find(r, /^(cases?|cs|case qty|qty cs)$/);
        col.btls = find(r, /^(btls?|bottles?|bottle qty|qty btl|loose)$/);
        if (col.qty < 0 && col.cases >= 0) { col.qty = col.cases; col.cases = -1; }
        col.pack = find(r, /pack|size|^uom desc/);
        col.unit = find(r, /^(uom|unit|u\/m|um|unit of measure)$/);
        col.vendor = find(r, /vendor|supplier|distributor/);
        if (col.desc >= 0 && (col.price >= 0 || col.ext >= 0)) hi = i;
      }
      var hdr = hi >= 0 ? rows[hi].map(function (c) { return String(c).toLowerCase().trim(); }) : [];
      if (hi < 0) throw new Error('Couldn’t find the item and price columns in ' + file.name + '. Take a photo or use the PDF instead.');
      var g = function (r, k) { return col[k] >= 0 ? String(r[col[k]] == null ? '' : r[col[k]]).trim() : ''; };
      var lines = [], fees = [], vendor = '';
      rows.slice(hi + 1).forEach(function (r) {
        var d = g(r, 'desc'); if (!d || /^(sub)?total|^tax/i.test(d)) return;
        if (FEE.test(d)) { var fa = num(g(r, 'ext')) != null ? num(g(r, 'ext')) : num(g(r, 'price')); if (fa) fees.push({ description: d, amount: fa }); return; }
        var qty = num(g(r, 'qty')), price = num(g(r, 'price')), ext = num(g(r, 'ext'));
        var cs = col.cases >= 0 ? num(g(r, 'cases')) : (col.btls >= 0 ? qty : null), bt = col.btls >= 0 ? num(g(r, 'btls')) : null, perB = /bottle|btl|each|unit/.test(hdr[col.price] || '');
        var bpc = packCount(g(r, 'pack'));
        if (bt != null) { qty = perB ? (cs || 0) * (bpc || 12) + (bt || 0) : (cs || 0) + (bt || 0) / (bpc || 12); }
        if (!qty && !ext) return;
        if (price == null && ext != null && qty) price = r4(ext / qty);
        if (price == null) return;
        if (!vendor) vendor = g(r, 'vendor');
        lines.push({ cases: bt != null ? cs : null, bottles: bt, bottles_per_case: bpc, code: g(r, 'code'), description: d, pack: g(r, 'pack'), qty: qty, unit: g(r, 'unit') || (bt != null && perB ? 'bottle' : 'case'), unit_price: price, extended: ext != null ? ext : qty != null ? r2(qty * price) : null, note: '' });
      });
      if (!lines.length) throw new Error('No item lines found in ' + file.name + '.');
      return { vendor: vendor, invoice_no: '', date: '', total: null, lines: lines, fees: fees, source: 'csv: ' + file.name };
    });
  }

  /* ---------- 1. pick the invoice ---------- */
  function open(api) {
    A = api;
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var input = h('input', { type: 'file', accept: 'image/*,.heic,.heif,.pdf,application/pdf,.csv,.xlsx,.xls', multiple: true });
    var m = A.modal('Scan an invoice', [
      h('p', { cls: 'sc-sub', text: 'Take a photo of the invoice (several photos for a long one, in page order), or choose a PDF, or a CSV/Excel invoice from the vendor’s website. You’ll check every line before any price changes.' }),
      h('label', { cls: 'ed-btn sc-file is-scan-pick' }, ['Take a photo or choose a file', input]),
      msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } })]);
    input.addEventListener('change', function () {
      var files = [].slice.call(input.files || []); input.value = ''; if (!files.length) return;
      var sheet = files.filter(function (f) { return /\.(csv|xlsx|xls)$/i.test(f.name); })[0];
      msg.className = 'sc-msg is-info'; msg.textContent = sheet ? 'Reading ' + sheet.name + '…' : 'Reading the invoice… this takes about 20–40 seconds.';
      m.el.querySelector('.is-scan-pick').classList.add('is-busy');
      Promise.all([sheet ? readSheet(sheet).then(function (x) { return [x]; }) : readAI(files), loadLinks()]).then(function (res) {
        m.close(); reviewAll(res[0], res[1]);
      }, function (e) {
        m.el.querySelector('.is-scan-pick').classList.remove('is-busy');
        msg.className = 'sc-msg err'; msg.textContent = e.message || 'Something went wrong. Try again.';
      });
    });
  }
  function loadLinks() {
    return A.sb.from('inventory_item_links').select('*').then(function (r) {
      if (r.error) throw new Error(isMissing(r.error) ? 'One-time setup: in Supabase, open SQL Editor → New query, paste supabase/invoices.sql from the eden-admin repository and click Run. Then try again.' : 'Couldn’t load the inventory. Check your connection.');
      return r.data || [];
    });
  }

  /* ---------- 2. check each line ---------- */
  var NEW_KINDS = [['food', 'food item'], ['paper', 'paper good'], ['spirits', 'spirit'], ['wine', 'wine'], ['beer', 'beer'], ['na', 'non-alcoholic drink']];
  // where a new item of each kind goes: its inventory tab and section, and how the line is received
  var NEW_AS = { food: { cat: 'food', section: '', recv: 'food' }, paper: { cat: 'paper', section: '', recv: 'food' }, spirits: { cat: 'bev', section: '', recv: 'wine' }, wine: { cat: 'bev', section: 'Wine', recv: 'wine' }, beer: { cat: 'bev', section: 'Canned beer', recv: 'other' }, na: { cat: 'bev', section: 'Soft drinks & juice', recv: 'other' } };
  var KEG_RE = /\b(keg|kegs|bbl|sixtel|1\/6|1\/4|1\/2|half barrel|quarter barrel|pony keg|\d+(\.\d+)?\s*-?\s*gal(lon)?s?\s*keg|50\s*l|20\s*l)\b/i;
  // keg sizes: [key, label, US fl oz]
  var KEGS = [['sixtel', '1/6 barrel · 5.16 gal', 660.5], ['quarter', '1/4 barrel · 7.75 gal', 992], ['half', '1/2 barrel · 15.5 gal', 1984], ['50l', '50 L · 13.2 gal', 1690.7], ['20l', '20 L · 5.3 gal', 676.3], ['custom', 'Other size…', null]];
  var COFFEE_RE = /\b(coffee|espresso|decaf|tea|chai|matcha|oolong|rooibos|beans?)\b/i;
  // the inventory item for a line: type to search what's already in the inventory; the "+ New …" choices are always in the list
  // wines on the wine list (from the menu), each with the inventory item it's linked to, if any
  function wineList(kind) { return A.wines ? A.wines(kind || 'wine') : []; }
  function itemSelect(L, onChange, opt) {
    opt = opt || {};
    var cur = L.item === '__new' ? null : L.item ? A.items.filter(function (x) { return x.id === L.item; })[0] : null;
    var label = function () {
      if (L.item === '__new' && L.wine) return '+ New ' + (L.newKind === 'spirits' ? 'spirit' : 'wine') + ': ' + L.wine.name;
      if (L.item === '__new') { var k = NEW_KINDS.filter(function (x) { return x[0] === (L.newKind || 'food'); })[0]; return '+ New ' + (k ? k[1] : 'item'); }
      return cur ? cur.name + (cur.unit ? ' (' + cur.unit + ')' : '') : '';
    };
    var wrap = h('div', { cls: 'is-combo' });
    var inp = h('input', { type: 'text', cls: 'is-item', value: label(), placeholder: 'Search the inventory, or add new', autocomplete: 'off', 'aria-label': 'Inventory item for ' + L.description, role: 'combobox', 'aria-expanded': 'false' });
    var list = h('div', { cls: 'is-clist', role: 'listbox', hidden: true });
    wrap.appendChild(inp); wrap.appendChild(list);
    var opts = [], at = -1;
    function words(t) { return norm(t).split(' ').filter(Boolean); }
    function build() {
      var q = inp.value === label() ? '' : inp.value, w = words(q);
      opts = [];
      list.innerHTML = '';
      var add = function (o) { opts.push(o); var b = h('button', { type: 'button', role: 'option', cls: 'is-copt' + (o.cls ? ' ' + o.cls : ''), tabindex: '-1' }, [h('span', { text: o.text }), o.sub ? h('small', { text: o.sub }) : null]); b.addEventListener('mousedown', function (e) { e.preventDefault(); pick(o); }); list.appendChild(b); o.el = b; };
      var head = function (t) { list.appendChild(h('p', { cls: 'is-chead', text: t })); };
      // what's already in the inventory, best matches first
      var hits = A.items.filter(function (it) { return it.active !== false; }).map(function (it) {
        var hay = norm(it.name + ' ' + (it.vendor || '') + ' ' + (it.section || '') + ' ' + (it.pack || ''));
        var ok = w.every(function (t) { return hay.indexOf(t) >= 0; });
        return ok ? { it: it, sc: w.length ? (norm(it.name).indexOf(w[0]) === 0 ? 2 : 1) : 0 } : null;
      }).filter(Boolean).sort(function (a, b) { return b.sc - a.sc || String(a.it.name).localeCompare(String(b.it.name)); });
      // before you type (or once the box is cleared), adding a new item comes first; while you search, it moves to the bottom
      var addNew = function () {
        head('Add as a new item');
        NEW_KINDS.forEach(function (k) { add({ v: '__new:' + k[0], text: '+ New ' + k[1], cls: 'is-cnew' }); });
        add({ v: '', text: '— Not in inventory (skip) —', cls: 'is-cskip' });
      };
      if (!w.length) { addNew(); list.appendChild(h('p', { cls: 'is-chead is-chint', text: 'Type to search the inventory' + (opt.wine || opt.spirit ? ' and the list' : '') })); }
      if (!w.length) { /* nothing from the inventory until you type */ }
      else if (hits.length) {
        head('In the inventory · ' + hits.length);
        hits.slice(0, w.length ? 40 : 25).forEach(function (x) { var it = x.it; add({ v: it.id, text: it.name + (it.unit ? ' (' + it.unit + ')' : ''), sub: [CAT_LABEL[it.category], it.section, it.vendor].filter(Boolean).join(' · ') }); });
        if (hits.length > (w.length ? 40 : 25)) list.appendChild(h('p', { cls: 'is-chead', text: '…type more to narrow it down' }));
      } else if (w.length) list.appendChild(h('p', { cls: 'is-chead', text: 'Nothing in the inventory matches “' + q + '”' }));
      // the wine list and the spirits list: a wine (spirit) line opens on its list, best matches to the invoice line first; any search looks in both
      [['wine', '__wine:', 'On the wine list', opt.wine], ['spirits', '__spirit:', 'On the spirits list', opt.spirit]].forEach(function (K) {
        var W = wineList(K[0]), seen = {};
        if (!W.length || !(w.length || K[3])) return;
        var dw = words(L.description), wh = W.map(function (x, i) {
          var nm = norm(x.m.name + ' ' + (x.m.group || '')), key = norm(x.m.name);
          if (seen[key]) return null; seen[key] = 1;
          if (w.length && !w.every(function (t) { return nm.indexOf(t) >= 0; })) return null;
          var sc = dw.filter(function (t) { return t.length > 2 && nm.indexOf(t) >= 0; }).length;
          return { x: x, i: i, sc: sc };
        }).filter(Boolean).sort(function (a, b) { return b.sc - a.sc || String(a.x.m.name).localeCompare(String(b.x.m.name)); });
        if (!wh.length) return;
        head(K[2] + ' · ' + wh.length);
        wh.slice(0, 60).forEach(function (y) {
          var m = y.x.m, pr = K[0] === 'wine' ? [m.glass ? '$' + m.glass + ' gl' : '', m.bottle || m.price ? '$' + (m.bottle || m.price) + ' btl' : ''].filter(Boolean).join(' · ') : (m.price ? '$' + m.price : '');
          add({ v: y.x.item ? y.x.item.id : K[1] + y.i, text: m.name, sub: [m.group, pr, y.x.item ? 'in the inventory' : 'not in the inventory yet: adds it'].filter(Boolean).join(' · '), cls: y.sc && !w.length ? 'is-cbest' : '' });
        });
        if (wh.length > 60) list.appendChild(h('p', { cls: 'is-chead', text: '…type to narrow the list' }));
      });
      if (w.length) addNew();
      at = -1;
    }
    function open() { build(); list.hidden = false; inp.setAttribute('aria-expanded', 'true'); }   // the list opens right under the box, inside the line
    function close() { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); inp.value = label(); }
    function pick(o) { close(); inp.blur(); onChange(o.v); }
    function hi(n) { if (!opts.length) return; at = (n + opts.length) % opts.length; opts.forEach(function (o, k) { o.el.classList.toggle('on', k === at); }); opts[at].el.scrollIntoView({ block: 'nearest' }); }
    inp.addEventListener('focus', function () { inp.select(); open(); });
    inp.addEventListener('input', function () { list.hidden = false; build(); if (opts.length && words(inp.value).length) hi(0); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) open(); hi(at + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); hi(at - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); if (at >= 0 && opts[at]) pick(opts[at]); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); inp.blur(); }
    });
    inp.addEventListener('blur', function () { setTimeout(close, 120); });
    return wrap;
  }
  // several invoices from one upload: check them one after another
  function reviewAll(list, links) {
    var i = 0;
    (function next() {
      if (i >= list.length) return;
      var inv = list[i++];
      review(inv, links, { step: list.length > 1 ? i + ' of ' + list.length : '', after: function () { setTimeout(next, 300); }, onCancel: list.length > 1 && i < list.length ? function () { setTimeout(next, 300); } : null });
    })();
  }
  function review(inv, links, opts) {
    opts = opts || {}; var savedId = null;
    inv.fees = feesOf(inv);
    inv.lines = (inv.lines || []).filter(function (l) {
      if (FEE.test(l.description) && !l.code) { var a = l.extended != null ? l.extended : l.unit_price; if (+a) inv.fees.push({ description: l.description, amount: +a }); return false; }
      return l.unit_price != null && !(!+l.unit_price && !+l.extended);   // no price, or nothing shipped
    });
    match(inv, links);
    var f = {
      vendor: (function (el) { return window.EdenVendSuggest ? window.EdenVendSuggest(el) : el; })(h('input', { type: 'text', value: inv.vendor || '', placeholder: 'Who is this invoice from?' })),
      no: h('input', { type: 'text', value: inv.invoice_no || '', placeholder: 'Optional' }),
      date: h('input', { type: 'date', value: /^\d{4}-\d\d-\d\d$/.test(inv.date || '') ? inv.date : (function (d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })(new Date()) })
    };
    var tbody = h('tbody'), msg = h('p', { cls: 'sc-msg', role: 'status' }), sumNote = h('p', { cls: 'sc-small is-sum' });
    var applyBtn = h('button', { type: 'button', cls: 'ed-btn', text: 'Update prices', on: { click: applyNow } });
    // one click saves: keep the box you were typing in from losing focus on mousedown (its change redraws the row and
    // moves the button out from under the click), then commit that box and save
    applyBtn.addEventListener('mousedown', function (e) { e.preventDefault(); });
    function applyNow() {
      var ae = document.activeElement;
      if (ae && ae !== applyBtn && ae !== document.body && ae.blur) { ae.blur(); setTimeout(function () { if (!applyBtn.disabled) apply(); }, 0); return; }
      apply();
    }
    var item = function (id) { return A.items.filter(function (x) { return x.id === id; })[0]; };

    // what kind of item a line is, for its size boxes: food, wine & liquor, coffee & tea, or other drinks
    function kindOf(L, it) {
      if (!it && L.item === '__new' && L.newKind === 'na') return COFFEE_RE.test(L.description) ? 'coffee' : 'other';   // coffee and tea by weight; soda, juice, water by the case
      if (!it && L.item === '__new' && L.newKind === 'beer' && (KEG_RE.test(L.description + ' ' + (L.pack || '')) || /keg/i.test(L.unit || '') || kegKg(L.unit, L.description + ' ' + (L.pack || '')))) return 'keg';
      if (!it && L.item === '__new' && L.newKind && NEW_AS[L.newKind]) return NEW_AS[L.newKind].recv;
      var x = it || { category: catGuess(L) }, cat = x.category, sec = String((x && x.section) || '') + ' ' + L.description;
      if (cat === 'paper') return 'food';   // paper goods: a case of so many
      if (cat !== 'bev') return 'food';
      if (/coffee|tea\b|espresso|matcha/i.test(sec)) return 'coffee';
      if (/keg/i.test((it && it.unit) || L.unit || '') || kegKg((it && it.unit) || L.unit, L.description + ' ' + sec + ' ' + ((it && it.section) || '')) || (/draught|draft|keg/i.test(sec) && !/\bcans?\b/i.test(sec)) || KEG_RE.test(L.description)) return 'keg';   // draught beer: by the keg, priced down to the pint
      if (/beer|draught|draft|ipa|lager|pils|stout|cider|seltzer|soda|soft|juice|water|tonic|ginger|cola|can\b|keg/i.test(sec)) return 'other';
      return 'wine';
    }
    // a line not matched to an item yet: what it is, from its words and the vendor (a distillery, a winery, a farm…)
    var SPIRIT = /\b(brandy|cognac|armagnac|calvados|whiske?y|bourbon|rye|scotch|gin|vodka|rum|tequila|mezcal|agave|liqueur|amaro|aperitif|aperitivo|vermouth|bitters|absinthe|grappa|eau de vie|schnapps|pflaume|kirsch|spirit|proof|wine|cabernet|merlot|pinot|riesling|chardonnay|sauvignon|syrah|zinfandel|malbec|rosé|rose|sparkling|champagne|prosecco|cava|cr[eé]mant|ros[ée]|blanc|rouge|red blend|white blend|750\s*ml|375\s*ml|1\.75|magnum)\b/i;
    var DRINKV = /distill|winery|vineyard|wine|cellars|spirits|liquor|merchants|beverage|brewing|brewery|cider/i;
    function catGuess(L) {
      var v = (f && f.vendor && f.vendor.value) || inv.vendor || '', t = L.description + ' ' + (L.pack || '');
      if (SPIRIT.test(t) || (/distill|winery|vineyard|cellars|spirits|liquor/i.test(v) && !/(bag|box|lb|kg)\b/i.test(t))) return 'bev';
      if (/\b(beer|ipa|lager|ale|stout|pils|cider|seltzer|soda|juice|coffee|tea|kombucha|tonic)\b/i.test(t) || /brewing|brewery|roast/i.test(v)) return 'bev';
      return DRINKV.test(v) ? 'bev' : newCatGuess();
    }
    function guessKind(L) {   // the kind a new item most likely is
      if (catGuess(L) !== 'bev') return /\b(napkin|towel|glove|foil|film|wrap|container|lid|cup|straw|bag|liner|bleach|sanitizer|soap|detergent|chemical|paper|plate|fork|knife|spoon|to.?go)\b/i.test(L.description) ? 'paper' : 'food';
      var t = L.description + ' ' + (L.pack || '');
      if (/\b(coffee|espresso|decaf|tea|chai|matcha|soda|cola|juice|lemonade|kombucha|tonic|ginger beer|ginger ale|sparkling water|mineral water|water|syrup|non.?alcoholic|alcohol.?free|zero proof)\b/i.test(t) && !/\b(liqueur|vodka|rum|whiske?y|gin)\b/i.test(t)) return 'na';
      if (/\b(beer|ipa|lager|ale|stout|pils|porter|cider|seltzer|keg|sixtel)\b/i.test(t) || /brewing|brewery/i.test((f && f.vendor && f.vendor.value) || '')) return 'beer';
      if (/\b(wine|cabernet|merlot|pinot|riesling|chardonnay|sauvignon|syrah|zinfandel|malbec|ros[ée]|sparkling|champagne|prosecco|cava|cr[eé]mant|blanc|rouge|red blend|white blend)\b/i.test(t) || /winery|vineyard|cellars/i.test((f && f.vendor && f.vendor.value) || '')) return 'wine';
      return 'spirits';
    }
    function newCatGuess() { var c = {}; inv.lines.forEach(function (L) { var x = L.item && L.item !== '__new' ? item(L.item) : null; if (x) c[x.category] = (c[x.category] || 0) + 1; }); return Object.keys(c).sort(function (a, b) { return c[b] - c[a]; })[0] || A.cat || 'food'; }
    function sel(opts, val, label) { var e = h('select', { 'aria-label': label }, opts.map(function (o) { return h('option', { value: o[0], text: o[1] }); })); e.value = val; return e; }
    function sizeFields(L, it, changed) {
      var k = kindOf(L, it), p = String(L.pack || '').toLowerCase().trim(), m;
      var n = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-n' });
      if (k === 'keg') {   // draught beer: number of kegs · keg size · price per keg = price per pint
        var t0 = (L.description + ' ' + (L.pack || '')).toLowerCase(), gm = t0.match(/(\d+(?:\.\d+)?)\s*-?\s*gal/), ks;
        if (L.keg == null) {
          ks = /1\/6|sixtel/.test(t0) ? 'sixtel' : /1\/4|quarter|pony/.test(t0) ? 'quarter' : /1\/2|half/.test(t0) ? 'half' : /50\s*l\b/.test(t0) ? '50l' : /20\s*l\b/.test(t0) ? '20l' : null;
          var g = gm ? +gm[1] : null;
          if (!ks && g) ks = Math.abs(g - 5.16) < 0.3 ? 'sixtel' : Math.abs(g - 7.75) < 0.3 ? 'quarter' : Math.abs(g - 15.5) < 0.5 ? 'half' : 'custom';
          L.keg = { size: ks || 'sixtel', gal: ks === 'custom' ? g : null };
          L.unit = 'keg'; if (L.qty == null) L.qty = 1;
        }
        var K = L.keg, kOz = function () { var x = KEGS.filter(function (y) { return y[0] === K.size; })[0]; return K.size === 'custom' ? (K.gal ? K.gal * 128 : null) : x[2]; };
        var pint = (window.EdenCosting && window.EdenCosting.settings.draught_oz) || 16;
        var kq = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-n', value: L.qty == null ? '' : String(L.qty), 'aria-label': 'Kegs received' });
        var ksel = sel(KEGS.map(function (y) { return [y[0], y[1]]; }), K.size, 'Keg size');
        var kg = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-n', value: K.gal || '', placeholder: 'gal', 'aria-label': 'Keg size in gallons', hidden: K.size !== 'custom' });
        var kp = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', value: L.unit_price == null ? '' : String(r2(L.unit_price)), 'aria-label': 'Price per keg' });
        var ppt = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', 'aria-label': 'Price per pint' });
        var oz0 = kOz(); ppt.value = L.unit_price != null && oz0 ? String(Math.round(L.unit_price / (oz0 / pint) * 100) / 100) : '';
        var kc = function () {
          var x = KEGS.filter(function (y) { return y[0] === K.size; })[0];
          L.unit = 'keg'; L.pack = K.size === 'custom' ? (K.gal ? K.gal + ' gal' : '') : x[1].replace(' · ', ' ');
          if (L.qty != null && L.unit_price != null) L.extended = r2(L.qty * L.unit_price);
          if (!it && L.item === '__new') L.per = 1;
          changed();
        };
        kq.addEventListener('change', function () { L.qty = num(kq.value); kc(); });
        ksel.addEventListener('change', function () { K.size = ksel.value; kg.hidden = K.size !== 'custom'; if (K.size === 'custom' && !K.gal) { kg.focus(); return; } kc(); });
        kg.addEventListener('change', function () { K.gal = num(kg.value); kc(); });
        kp.addEventListener('change', function () { L.unit_price = num(kp.value); kc(); });
        ppt.addEventListener('change', function () { var v = num(ppt.value), o = kOz(); if (v != null && o) { L.unit_price = r2(v * o / pint); kc(); } });
        if (L.pack == null || L.pack === '') { var x0 = KEGS.filter(function (y) { return y[0] === K.size; })[0]; L.pack = K.size === 'custom' ? (K.gal ? K.gal + ' gal' : '') : x0[1].replace(' · ', ' '); }
        return [h('label', null, ['Received ', kq, ' keg' + (L.qty === 1 ? '' : 's')]), h('label', null, ['· Size ', ksel]), kg,
          h('label', null, ['· $', kp, ' / keg']), h('label', null, ['= $', ppt, ' / ' + pint + ' oz pint']),
          oz0 ? h('span', { cls: 'is-u', text: Math.round(oz0 / pint) + ' pints a keg' }) : null];
      }
      if (k === 'wine') {   // receiving wine and spirits: number received · case or bottle · bottle size · price each · price per oz
        var ML = function (t) { var q = String(t || '').toLowerCase().match(/(\d+(?:\.\d+)?)\s*(ml|l|lt|liter|litre)\b/); return q ? (/ml/.test(q[2]) ? +q[1] : +q[1] * 1000) : null; };
        if (L.rcv == null) {   // first time: fill in what the invoice says
          var u0 = canon(L.unit), cs = BIG.test(u0) || (!!L.cases && !L.bottles) || (!L.unit && !L.bottles);
          L.rcv = { unit: cs ? 'case' : 'bottle', qty: L.cases && L.bottles ? null : L.qty != null ? L.qty : cs ? L.cases : L.bottles, bpc: L.bottles_per_case || packCount(p) || (cs ? 12 : null), ml: L.bottle_ml || ML(p) || 750 };
          if (L.rcv.qty == null && L.cases && L.bottles && L.rcv.bpc) { L.rcv.unit = 'bottle'; L.rcv.qty = L.cases * L.rcv.bpc + L.bottles; }
          // the line takes these straight away, so the bottles per case here and the item's units always agree
          if (L.rcv.unit === 'case' && L.rcv.bpc) L.bottles_per_case = L.rcv.bpc;
          if (!L.pack) L.pack = (L.rcv.unit === 'case' && L.rcv.bpc ? L.rcv.bpc + '/' : '') + (L.rcv.ml % 1000 === 0 ? L.rcv.ml / 1000 + 'L' : L.rcv.ml + 'ml');
          if (it && !L.sized) L.per = guessPer(L, it);
        }
        if (!it && L.item === '__new' && !L.sized) L.per = L.rcv.unit === 'case' ? (L.rcv.bpc || 1) : 1;
        var R = L.rcv, ozOne = function () { return R.ml / 29.5735 * (R.unit === 'case' ? (R.bpc || 0) : 1); };
        var qn = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-n', value: R.qty == null ? '' : String(R.qty), 'aria-label': 'Number received' });
        var us = sel([['case', 'Case'], ['bottle', 'Bottle']], R.unit, 'Case or bottle');
        var bp = h('input', { type: 'text', inputmode: 'numeric', cls: 'is-n', value: R.bpc || '', placeholder: '12', 'aria-label': 'Bottles in a case', hidden: R.unit !== 'case' });
        var szv = R.ml === 750 ? '750' : R.ml === 375 ? '375' : R.ml === 1000 ? '1000' : 'custom';
        var s1 = sel([['750', '750 ml'], ['375', '375 ml'], ['1000', '1 L'], ['custom', 'Custom…']], szv, 'Bottle size');
        var c1 = h('input', { type: 'text', cls: 'is-pk', value: szv === 'custom' ? (R.ml >= 1000 ? R.ml / 1000 + ' L' : R.ml + ' ml') : '', placeholder: 'e.g. 1.5 L, 500 ml', 'aria-label': 'Custom bottle size', hidden: szv !== 'custom' });
        var pr = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', value: L.unit_price == null ? '' : String(r2(L.unit_price)), 'aria-label': 'Price per case or bottle' });
        var oz = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', 'aria-label': 'Price per oz' });
        var pb = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', 'aria-label': 'Price per bottle' });   // a case: what one bottle comes to
        var showOz = function () { var o = ozOne(); oz.value = L.unit_price != null && o ? String(Math.round(L.unit_price / o * 1000) / 1000) : ''; pb.value = L.unit_price != null && R.unit === 'case' && R.bpc ? String(r2(L.unit_price / R.bpc)) : ''; };
        showOz();
        var commit = function () {   // put the boxes back on the line, then let the row recalculate (units, new cost)
          L.unit = R.unit; L.qty = R.qty; L.bottle_ml = R.ml;
          if (R.unit === 'case') { L.bottles_per_case = R.bpc || null; L.cases = R.qty; L.bottles = null; } else { L.bottles = R.qty; L.cases = null; }
          var size = R.ml % 1000 === 0 ? R.ml / 1000 + 'L' : R.ml + 'ml';
          L.pack = (R.unit === 'case' && R.bpc ? R.bpc + '/' : '') + size;
          if (L.unit_price != null && R.qty != null) L.extended = r2(L.unit_price * R.qty);
          if (!it && L.item === '__new') { L.per = R.unit === 'case' ? (R.bpc || 1) : 1; L.costOver = null; }   // a new wine or spirit is counted by the bottle
          changed();
        };
        qn.addEventListener('change', function () { R.qty = num(qn.value); commit(); });
        us.addEventListener('change', function () {   // switching between a case and a bottle: the price and number follow, when the case size is known
          var was = R.unit, known = R.bpc; R.unit = us.value; bp.hidden = R.unit !== 'case';
          if (R.unit === 'case' && !R.bpc) R.bpc = 12;   // the usual case; change it if not
          if (!known) { commit(); return; }
          if (R.bpc && L.unit_price != null && was !== R.unit) { if (R.unit === 'bottle') { L.unit_price = r4(L.unit_price / R.bpc); if (R.qty != null) R.qty = r2(R.qty * R.bpc); } else { L.unit_price = r4(L.unit_price * R.bpc); if (R.qty != null) R.qty = r2(R.qty / R.bpc); } }
          commit();
        });
        bp.addEventListener('change', function () { R.bpc = num(bp.value); commit(); });
        s1.addEventListener('change', function () { c1.hidden = s1.value !== 'custom'; if (s1.value === 'custom') { c1.focus(); return; } R.ml = +s1.value; commit(); });
        c1.addEventListener('change', function () { var v = ML(c1.value) || (num(c1.value) ? (num(c1.value) < 10 ? num(c1.value) * 1000 : num(c1.value)) : null); if (v) { R.ml = v; commit(); } });
        pr.addEventListener('change', function () { L.unit_price = num(pr.value); commit(); });
        pb.addEventListener('change', function () { var v = num(pb.value); if (v != null && R.bpc) { L.unit_price = r4(v * R.bpc); commit(); } });
        oz.addEventListener('change', function () { var v = num(oz.value), o = ozOne(); if (v != null && o) { L.unit_price = r4(v * o); commit(); } });
        return [h('label', null, ['Received ', qn]), us, h('label', { hidden: R.unit !== 'case' }, ['of ', bp, ' bottles']), h('label', null, ['Bottle ', s1]), c1,
          h('label', null, ['$', pr, R.unit === 'case' ? ' / case' : ' / bottle']), R.unit === 'case' ? h('label', null, ['$', pb, ' / bottle']) : null, h('label', null, ['$', oz, ' / oz'])];
      }
      var units = k === 'coffee' ? [['oz', 'oz'], ['lb', 'lb'], ['g', 'grams']] : k === 'food' ? [['each', 'each'], ['lb', 'lb'], ['oz', 'oz'], ['kg', 'kg'], ['g', 'grams'], ['gal', 'gal'], ['qt', 'qt'], ['dozen', 'dozen'], ['bunch', 'bunches']] : [['each', 'each'], ['can', 'cans'], ['bottle', 'bottles'], ['oz', 'oz'], ['lb', 'lb'], ['gal', 'gal'], ['qt', 'qt'], ['l', 'L']];
      if (k === 'food') {   // measurements typed in before (from the inventory's case sizes), then "Other…"
        learnedUnits().forEach(function (u) { if (!units.some(function (o) { return o[0] === u; })) units.push([u, u]); });
        units.push(['__other', 'Other…']);
      }
      var uv = units[0][0], cu = '';
      if ((m = p.match(/^(\d+(?:\.\d+)?)\s*(?:\/|x|×)?\s*([a-z#][a-z# ]*)/))) {
        n.value = m[1]; var u2 = normU(m[2]);
        if (units.some(function (o) { return o[0] === u2; })) uv = u2; else if (k === 'food' && u2) { uv = '__other'; cu = u2; }
      } else if ((m = p.match(/^(\d+)\s*(?:\/|x|×)\s*\d/))) n.value = m[1];   // "12/28 oz": 12 bottles of 28 oz → a case holds 12 each
      n.setAttribute('aria-label', k === 'coffee' ? 'Case size' : 'How many in a case'); n.placeholder = k === 'coffee' ? '5' : '24';
      var s2 = sel(units, uv, 'Unit');
      var c2 = h('input', { type: 'text', cls: 'is-pk', value: cu, placeholder: 'e.g. flat, tray, sleeve', 'aria-label': 'Other measurement', hidden: uv !== '__other' });
      var upd2 = function () {
        c2.hidden = s2.value !== '__other';
        var cnt = num(n.value), u = s2.value === '__other' ? normU(c2.value) : s2.value;
        if (s2.value === '__other' && !u) return;
        L.pack = cnt ? cnt + ' ' + u : ''; L.bottles_per_case = k === 'other' && cnt ? cnt : L.bottles_per_case; L.setUnit = undefined; changed();
      };
      n.addEventListener('change', upd2); c2.addEventListener('change', upd2);
      s2.addEventListener('change', function () { if (s2.value === '__other') { c2.hidden = false; c2.focus(); } else upd2(); });
      // what was received and what it costs, in the invoice's unit (a case, or the lb / each it's priced by)
      var inner = s2.value === '__other' ? normU(c2.value) : s2.value;
      var rUnits = [['case', 'case']].concat(units.filter(function (o) { return o[0] !== '__other'; }).map(function (o) { return [o[0], o[1]]; }));
      var lu = canon(L.unit) === 'cs' ? 'case' : normU(canon(L.unit) || '');
      if (lu && !rUnits.some(function (o) { return o[0] === lu; })) rUnits.push([lu, lu]);
      if (inner && !rUnits.some(function (o) { return o[0] === inner; })) rUnits.push([inner, inner]);
      var rq = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-n', value: L.qty == null ? '' : String(L.qty), 'aria-label': 'Number received' });
      var ru = sel(rUnits, BIG.test(lu) ? 'case' : lu || 'case', 'Received by');
      var rp = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-pr', value: L.unit_price == null ? '' : String(r2(L.unit_price)), 'aria-label': 'Price per unit received' });
      var cnt0 = num(n.value), perCaseTxt = '';
      if (L.unit_price != null && cnt0 && inner) perCaseTxt = ru.value === 'case' ? '= $' + r2(L.unit_price / cnt0) + ' / ' + inner : ru.value === inner ? '= $' + r2(L.unit_price * cnt0) + ' / case' + (L.qty ? ' · ' + r2(L.qty / cnt0) + (L.qty / cnt0 === 1 ? ' case' : ' cases') + ' received' : '') : '';
      // food received by the pound (or any weight, or each) is listed that way: no case size needed, and the item is counted in that unit
      var byUnit = k === 'food' && ru.value !== 'case' && (it ? it.category === 'food' : L.newKind !== 'paper');
      // food is counted by weight or by the each, never by the case: by the pound → by the pound; a case → what the case holds
      var setU = function () {
        var x = it || { unit: '', category: L.newKind || 'food' }, tgt = byUnit ? ru.value : (num(n.value) && (s2.value === '__other' ? normU(c2.value) : s2.value)) || null;
        var isFood = (it ? it.category : (L.newKind === 'food' || !L.newKind ? 'food' : L.newKind)) === 'food' || (!it && L.newKind === 'na');   // food, and new soft drinks (sold by the each): paper goods stay by the case
        L.setUnit = isFood && tgt && normU(canon(x.unit)) !== normU(tgt) && !(wq(x.unit) && wq(tgt)) ? tgt : null;
      };
      setU();
      var recv = function () { L.qty = num(rq.value); L.unit = ru.value; L.unit_price = num(rp.value); if (L.qty != null && L.unit_price != null) L.extended = r2(L.qty * L.unit_price); L.costOver = null; byUnit = k === 'food' && ru.value !== 'case'; setU(); changed(); };
      rq.addEventListener('change', recv); ru.addEventListener('change', recv); rp.addEventListener('change', recv);
      // the case size lives in the Units column: [number] [lb / gal / each…] per case
      L._caseUI = h('span', { cls: 'is-case' }, [n, s2, c2, h('span', { cls: 'is-u', text: 'per case' })]);
      L._caseNote = byUnit ? 'Received by the ' + ru.value + ': the case size is only for ordering' : perCaseTxt || '';
      L._caseMiss = ru.value === 'case' && !num(n.value);
      L._byUnit = byUnit;
      return [h('label', null, ['Received ', rq]), ru, h('label', null, ['· $', rp, ' / ' + (ru.value === 'case' ? 'case' : ru.value)]),
        L._caseMiss ? h('em', { text: 'Add what the case holds in the Units column, to cost it by the ' + (wu(inner) ? inner : 'each') }) : null,
        L.setUnit && it ? h('span', { cls: 'is-u is-setu', text: it.name + ' will be counted by the ' + L.setUnit + ' (was by the ' + (it.unit || 'unit') + ')' }) : null];
    }
    // a new wine or spirit: which one on the wine list / spirits list it is (names it and links it to the list)
    function listPick(L) {
      var kind = L.newKind === 'spirits' ? 'spirits' : 'wine', W = wineList(kind);
      if (!W.length) return null;
      var dw = norm(L.description).split(' ').filter(function (t) { return t.length > 2; });
      var sc = function (m) { var nm = norm(m.name); return dw.filter(function (t) { return nm.indexOf(t) >= 0; }).length; };
      var sl = h('select', { cls: 'is-lpick', 'aria-label': kind === 'wine' ? 'Wine on the wine list' : 'Spirit on the spirits list' });
      var what = kind === 'wine' ? 'wine' : 'spirit';
      sl.appendChild(h('option', { value: '', text: '+ Add a new ' + what + ' (not on the list)' }));   // first: a bottle that isn't on the list yet
      var idx = W.map(function (x, i) { return { x: x, i: i, s: sc(x.m) }; }), seen = {};
      var best = idx.filter(function (y) { return y.s > 0; }).sort(function (a, b) { return b.s - a.s; }).slice(0, 5);
      var opt = function (y) { var m = y.x.m; return h('option', { value: String(y.i), text: m.name + (y.x.item ? '  (in the inventory)' : '') }); };
      if (best.length) sl.appendChild(h('optgroup', { label: 'Best matches' }, best.map(opt)));
      var groups = {}; idx.forEach(function (y) { var k = norm(y.x.m.name); if (seen[k]) return; seen[k] = 1; (groups[y.x.m.group || 'Other'] = groups[y.x.m.group || 'Other'] || []).push(y); });
      Object.keys(groups).forEach(function (g) { sl.appendChild(h('optgroup', { label: g }, groups[g].sort(function (a, b) { return String(a.x.m.name).localeCompare(String(b.x.m.name)); }).map(opt))); });
      if (L.wine) { var cur = W.map(function (x) { return x.m; }).indexOf(L.wine); if (cur >= 0) sl.value = String(cur); }
      // a new one: its name, starting from the invoice line (tidied up)
      var tidy = function (t) { return String(t || '').toLowerCase().replace(/\b\d+\s*(ml|l|lt)\b/g, '').replace(/\s+/g, ' ').trim().replace(/\b([a-z])/g, function (c) { return c.toUpperCase(); }); };
      if (L.newName == null) L.newName = tidy(L.description);
      var nm = h('input', { type: 'text', cls: 'is-lname', value: L.newName, placeholder: 'Name of the ' + what, 'aria-label': 'Name of the new ' + what, hidden: !!L.wine });
      nm.addEventListener('input', function () { L.newName = nm.value.trim(); });
      sl.addEventListener('change', function () {
        var y = W[+sl.value];
        if (sl.value === '' || !y) { L.wine = null; paintRow(L); return; }
        if (y.item) { L.item = y.item.id; L.wine = null; L.per = guessPer(L, y.item); L.costOver = null; L.how = 'picked'; L.use = true; paintRow(L); count(); return; }   // already in the inventory: use it
        L.wine = y.m; paintRow(L);
      });
      return h('label', { cls: 'is-lpw' }, [h('span', { text: kind === 'wine' ? 'On the wine list' : 'On the spirits list' }), sl, nm, L.wine ? null : h('small', { cls: 'is-u', text: 'Or pick it from the list above, once it’s on the menu.' })]);
    }
    function newCost(L) { return L.per ? r4(L.unit_price / L.per) : null; }
    function paintRow(L) {
      var tr = L.tr; tr.innerHTML = '';
      var it = L.item && L.item !== '__new' ? item(L.item) : null, isNew = L.item === '__new';
      if (isNew && !L.newKind) L.newKind = guessKind(L);
      if (L.item && L.rcv == null && kindOf(L, it) === 'wine') sizeFields(L, it, function () {});   // fill in the receiving boxes first, so the units and cost below use them
      if (L.item && kindOf(L, it) === 'food') { var su0 = L.setUnit || null; sizeFields(L, it, function () {}); if ((L.setUnit || null) !== su0 || L.setUnit) L.per = guessPer(L, it || { unit: '' }); }   // received by weight or each: counted that way
      // a new drink or paper good that comes by the case of 12: counted (and priced) by what's inside, not by the case
      if (isNew && kindOf(L, it) === 'other' && BIG.test(canon(L.unit))) {
        var pm = String(L.pack || '').toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(?:\/|x|×)?\s*([a-z][a-z ]*)?/), cnt = pm ? +pm[1] : +L.bottles_per_case || 0;
        var inn = cnt > 1 ? normU((pm && pm[2] ? pm[2].trim() : '') || 'each') : null;
        if (inn && BIG.test(inn)) inn = null;
        if ((L.setUnit || null) !== inn || (inn && L.per !== cnt)) { L.setUnit = inn; L.per = inn ? cnt : 1; L.costOver = null; }
      } else if (isNew && kindOf(L, it) === 'other' && L.setUnit) L.setUnit = null;
      var nc = L.costOver != null ? L.costOver : newCost(L);
      var old = it && it.cost != null && !L.setUnit ? +it.cost : null, ch = old && nc != null ? (nc - old) / old : null;
      var use = h('input', { type: 'checkbox', checked: !!L.use && !!L.item, disabled: !L.item, 'aria-label': 'Use this line' });
      use.addEventListener('change', function () { L.use = use.checked; tr.classList.toggle('is-on', L.use); count(); });
      var flip = flipped(L, it) || (L.per > 0 && L.per < 1);
      var per = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-per', value: String(flip ? Math.round(1 / L.per * 100) / 100 : L.per), disabled: !L.item, 'aria-label': flip ? 'Invoice units in one counting unit' : 'Counting units per invoice unit' });
      per.addEventListener('change', function () { var v = num(per.value); if (v > 0) { L.per = flip ? 1 / v : v; L.costOver = null; } paintRow(L); });
      var nci = h('input', { type: 'text', inputmode: 'decimal', cls: 'is-cost', value: nc == null ? '' : String(nc), disabled: !L.item, 'aria-label': 'New cost per counting unit' });
      nci.addEventListener('change', function () { var v = num(nci.value); L.costOver = v; paintRow(L); });
      if (isNew && !L.newKind) L.newKind = guessKind(L);
      var unitName = L.setUnit ? L.setUnit : isNew ? (NEW_AS[L.newKind] && NEW_AS[L.newKind].recv === 'wine' ? 'bottle' : canon(L.unit) || 'unit') : it ? (it.unit || 'unit') : '';
      var big = ch != null && Math.abs(ch) >= 0.5;
      tr.className = 'is-row' + (L.use && L.item ? ' is-on' : '') + (big ? ' is-big' : '');
      tr.appendChild(h('td', { cls: 'is-use' }, use));
      // the case size, for receiving: fill it in when the reader couldn't make it out
      var sizeBox = sizeFields(L, it, function () { if (it) L.per = guessPer(L, it); L.costOver = null; L.sized = true; paintRow(L); });
      var recvWine = kindOf(L, it) === 'wine';
      var noSize = !recvWine && kindOf(L, it) !== 'food' && !L.pack && (BIG.test(canon(L.unit)) || !L.unit);
      tr.appendChild(h('td', { cls: 'is-line' }, [
        h('b', { text: L.description }),
        h('span', { cls: 'is-meta', text: [L.code ? '#' + L.code : '', qtyText(L), money(L.unit_price) + (L.unit ? ' / ' + L.unit : ''), L.extended != null ? '= ' + money(L.extended) : ''].filter(Boolean).join(' · ') }),
        h('span', { cls: 'is-size' + (noSize ? ' is-miss' : '') }, sizeBox.concat([noSize ? h('em', { text: 'Size not read: add it' }) : null])),
        L.note ? h('span', { cls: 'is-note', text: L.note }) : null
      ]));
      if (isNew && !L.newKind) L.newKind = guessKind(L);
      tr.appendChild(h('td', { cls: 'is-it' }, [itemSelect(L, function (v) {
        L.wine = null;
        if (/^__wine:/.test(v)) { var wx = wineList('wine')[+v.slice(7)]; L.wine = wx ? wx.m : null; L.newKind = 'wine'; v = '__new'; L.rcv = null; }   // a wine from the list, new to the inventory
        if (/^__spirit:/.test(v)) { var sx = wineList('spirits')[+v.slice(9)]; L.wine = sx ? sx.m : null; L.newKind = 'spirits'; v = '__new'; L.rcv = null; }
        if (/^__new:/.test(v)) { L.newKind = v.slice(6); v = '__new'; L.rcv = null; }
        L.item = v; L.costOver = null; L.how = v ? 'picked' : '';
        var x = v && v !== '__new' ? item(v) : null; L.per = x ? guessPer(L, x) : 1; L.use = !!v; paintRow(L); count();
      }, { wine: (it ? it.category === 'bev' && /wine/i.test(it.section || '') : guessKind(L) === 'wine') || /wine|vin/i.test((f && f.vendor && f.vendor.value) || inv.vendor || ''),
        spirit: it ? it.category === 'bev' && !/wine|beer|draught|soft|coffee/i.test(it.section || '') : catGuess(L) === 'bev' && guessKind(L) === 'spirits' }), L.how === 'remembered' ? h('span', { cls: 'is-tag ok', text: 'Remembered from a past invoice' + (L.remembered ? ', with how it was received' : '') }) : L.how === 'suggested' ? h('span', { cls: 'is-tag', text: 'Suggested: tick if it’s right' }) : null, isNew && (L.newKind === 'wine' || L.newKind === 'spirits') ? listPick(L) : null]));
      // food only: the ingredient name recipes know it by. Shown when the item has one; typed for a new item (or one without)
      var newCat = isNew ? (NEW_AS[L.newKind] ? NEW_AS[L.newKind].cat : catGuess(L)) : null;
      var isFoodRow = it ? it.category === 'food' : isNew && newCat === 'food';
      var rcell = h('td', { cls: 'is-rec' });
      if (isFoodRow && it && it.ingredient) rcell.appendChild(h('span', { text: it.ingredient }));
      else if (isFoodRow && A.ingCol) {
        if (!document.getElementById('isIngs')) document.body.appendChild(h('datalist', { id: 'isIngs' }, (A.ingNames ? A.ingNames() : []).map(function (v) { return h('option', { value: v }); })));
        var ingIn = h('input', { type: 'text', list: 'isIngs', value: L.ingName || '', placeholder: 'e.g. Edible flowers', 'aria-label': 'Ingredient name for ' + L.description });
        ingIn.addEventListener('input', function () { L.ingName = ingIn.value.trim(); });
        rcell.appendChild(ingIn);
      }
      // food only: which section of the inventory it goes in (a new item, or move an existing one)
      if (isFoodRow && A.sections) {
        var cur = L.section != null ? L.section : it ? it.section || '' : '';
        var secs = A.sections('food'); if (cur && secs.indexOf(cur) < 0) secs.push(cur);
        var ssel = h('select', { 'aria-label': 'Inventory section for ' + L.description }, [h('option', { value: '', text: it ? '— No section —' : '— Pick a section —' })].concat(secs.map(function (x) { return h('option', { value: x, text: x }); })).concat([h('option', { value: '__other', text: 'New section…' })]));
        var snew = h('input', { type: 'text', placeholder: 'New section', 'aria-label': 'New section', hidden: true });
        ssel.value = cur;
        ssel.addEventListener('change', function () { snew.hidden = ssel.value !== '__other'; if (!snew.hidden) { snew.focus(); L.section = snew.value.trim(); } else L.section = ssel.value; });
        snew.addEventListener('input', function () { L.section = snew.value.trim(); });
        rcell.appendChild(h('label', { cls: 'is-sec' }, [h('span', { text: 'Section' }), ssel, snew]));
      }
      tr.appendChild(rcell);
      var kk = kindOf(L, it), caseCol = L.item && L._caseUI && (kk === 'food' || kk === 'coffee' || kk === 'other');
      if (caseCol) {   // food, coffee, drinks and paper: the case size here, and what the line comes to in the counting unit
        var cnv = [L._caseUI];
        cnv.push(h('span', { cls: 'is-u', text: L._caseNote || ('= ' + (Math.round((flip ? 1 / L.per : L.per) * 100) / 100) + ' ' + unitName + ' per ' + (L.unit || 'invoice unit')) }));
        tr.appendChild(h('td', { cls: 'is-conv' + (L._caseMiss ? ' is-miss' : '') }, cnv));
      } else
      tr.appendChild(h('td', { cls: 'is-conv' }, L.item && recvWine ? [h('b', { cls: 'is-perv', text: String(Math.round((flip ? 1 / L.per : L.per) * 100) / 100) }), h('span', { cls: 'is-u', text: (flip ? (L.unit || 'invoice unit') + ' per ' + unitName : unitName + ' per ' + (L.unit || 'invoice unit')) + ' (from the case size)' })] : L.item ? [per, h('span', { cls: 'is-u', text: flip ? (L.unit || 'invoice unit') + ' per ' + unitName : unitName + ' per ' + (L.unit || 'invoice unit') })] : null));
      tr.appendChild(h('td', { cls: 'is-new' }, L.item ? [h('span', { cls: 'is-dl' }, ['$', nci]), h('span', { cls: 'is-u', text: 'per ' + unitName })] : null));
      tr.appendChild(h('td', { cls: 'is-old' }, it ? [h('span', { text: L.setUnit ? (it.cost != null ? cost(+it.cost) + ' / ' + (it.unit || 'unit') : 'No cost yet') : old == null ? 'No cost yet' : cost(old) }),
        ch != null ? h('span', { cls: 'is-ch ' + (ch > 0.005 ? 'up' : ch < -0.005 ? 'down' : ''), text: (ch > 0 ? '+' : '') + Math.round(ch * 100) + '%' }) : null,
        big ? h('span', { cls: 'is-note', text: 'Big change: check the units' }) : null] : isNew ? h('span', { cls: 'is-u', text: 'New item' }) : null));
    }
    function count() {
      var n = inv.lines.filter(function (L) { return L.use && L.item; }).length;
      applyBtn.textContent = n ? 'Update ' + n + ' price' + (n === 1 ? '' : 's') : 'Update prices'; applyBtn.disabled = !n;
    }
    inv.lines.forEach(function (L) { L.tr = h('tr'); tbody.appendChild(L.tr); paintRow(L); });
    var ext = r2(inv.lines.reduce(function (a, L) { return a + (+L.extended || 0); }, 0));
    var feeSum = r2(inv.fees.reduce(function (a, f) { return a + (+f.amount || 0); }, 0)), all = r2(ext + feeSum);
    sumNote.textContent = inv.lines.length + ' line' + (inv.lines.length === 1 ? '' : 's') + ' adding up to ' + money(ext) +
      (inv.fees.length ? ', plus ' + inv.fees.map(function (f) { return f.description + ' ' + money(f.amount); }).join(', ') + ' = ' + money(all) : '') +
      (inv.total != null ? (Math.abs(all - inv.total) > 0.05 ? '. The invoice total is ' + money(inv.total) + ' (taxes or a missed line?).' : ', the same as the invoice total.') : '.');
    var sugg = inv.lines.filter(function (L) { return L.how === 'suggested'; }).length;
    var tickAll = sugg ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Tick all suggested (' + sugg + ')', on: { click: function () { inv.lines.forEach(function (L) { if (L.how === 'suggested') { L.use = true; paintRow(L); } }); count(); } } }) : null;

    var m = A.modal('Check the invoice lines' + (opts.step ? ' · invoice ' + opts.step : ''), [
      inv.filed && inv.filed.link ? h('p', { cls: 'sc-small is-filed' }, ['Filed in Google Drive: Eden Invoices → Filed → ' + inv.filed.folder + (inv.filed.made ? ' (new folder)' : '') + ' → ', h('a', { href: inv.filed.link, target: '_blank', rel: 'noopener', text: inv.filed.name })]) : inv.filed && inv.filed.note ? h('p', { cls: 'sc-small', text: inv.filed.note + '.' }) : null,
      h('div', { cls: 'sc-row3 is-head' }, [lbl('Vendor', f.vendor), lbl('Invoice #', f.no), lbl('Date', f.date)]),
      h('p', { cls: 'sc-small', text: 'Tick each line that’s matched to the right inventory item. Check the units: the new cost is the invoice price ÷ how many of the item’s counting units come in one invoice unit. Lines you tick are remembered for next time.' }),
      sumNote,
      h('div', { cls: 'is-wrap' }, h('table', { cls: 'is-table' }, [h('thead', null, h('tr', null, ['Use', 'Invoice line', 'Inventory item', 'Ingredient & section', 'Units', 'New cost', 'Was'].map(function (t) { return h('th', { text: t }); }))), tbody])),
      msg
    ], [tickAll, h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: opts.onCancel ? 'Skip to the next invoice' : 'Cancel', on: { click: function () { m.close(); if (opts.onCancel) opts.onCancel(); } } }), applyBtn], true);
    m.el.classList.add('is-scan');
    count();

    function newNameOf(L) { return String((L.wine && L.wine.name) || ((L.newKind === 'wine' || L.newKind === 'spirits') && L.newName) || L.description || '').trim().replace(/\s+/g, ' '); }
    function apply() {
      var vendor = f.vendor.value.trim();
      if (!vendor) { msg.className = 'sc-msg err'; msg.textContent = 'Type who the invoice is from, so the lines can be remembered.'; f.vendor.focus(); return; }
      if (window.EdenConfirmNewVendor && !window.EdenConfirmNewVendor(vendor)) { f.vendor.focus(); f.vendor.select && f.vendor.select(); return; }
      var use = inv.lines.filter(function (L) { return L.use && L.item; });
      var bad = use.filter(function (L) { var c = L.costOver != null ? L.costOver : newCost(L); return c == null || !isFinite(c); });
      if (bad.length) { msg.className = 'sc-msg err'; msg.textContent = 'Fix the cost on: ' + bad.map(function (L) { return L.description; }).join(', '); return; }
      // a new item has to have a name: never store a nameless one
      var nameless = use.filter(function (L) { return L.item === '__new' && !newNameOf(L); });
      if (nameless.length) { msg.className = 'sc-msg err'; msg.textContent = nameless.length === 1 ? 'A new item has no name. Type a name for it, or match the line to an existing item.' : nameless.length + ' new items have no name. Type a name for each, or match them to existing items.'; return; }
      // already saved? (the same vendor, date and invoice # or total): say so once, and save again only if clicked again
      var dkey = vendor.toLowerCase() + '|' + (f.date.value || '') + '|' + f.no.value.trim() + '|' + inv.total;
      if (applyBtn.dataset.dupOk !== dkey) {
        applyBtn.disabled = true;
        A.sb.from('inventory_invoices').select('id,invoice_no,total,created_at').ilike('vendor', vendor).eq('invoice_date', f.date.value || '1900-01-01').limit(20).then(function (r) {
          applyBtn.disabled = false;
          var no = f.no.value.trim(), same = r.error ? [] : (r.data || []).filter(function (x) { return no ? String(x.invoice_no || '').trim() === no : inv.total != null && Math.abs(+x.total - +inv.total) < 0.01; });
          if (same.length) { applyBtn.dataset.dupOk = dkey; msg.className = 'sc-msg err'; msg.textContent = 'This invoice was already saved (' + new Date(same[0].created_at).toLocaleString() + '). Saving it again counts it twice. Click Update again only if it’s a different invoice.'; return; }
          applyBtn.dataset.dupOk = dkey; apply();
        }, function () { applyBtn.disabled = false; applyBtn.dataset.dupOk = dkey; apply(); });
        return;
      }
      applyBtn.disabled = true; msg.className = 'sc-msg is-info'; msg.textContent = 'Saving…';
      var date = f.date.value || null, changed = {}, adds = [], hist = [], linkRows = {}, older = [];
      var cats = {}; use.forEach(function (L) { var x = item(L.item); if (x) cats[x.category] = (cats[x.category] || 0) + 1; });
      var newCat = Object.keys(cats).sort(function (a, b) { return cats[b] - cats[a]; })[0] || null;   // new items join the inventory the rest of the invoice is in
      use.forEach(function (L) {
        var c = r4(L.costOver != null ? L.costOver : newCost(L)), it;
        if (L.item === '__new') {
          var as = NEW_AS[L.newKind] || null;
          if (as && L.newKind === 'na' && COFFEE_RE.test(L.description)) as = { cat: 'bev', section: 'Coffee & tea', recv: 'coffee' };
          if (as && L.newKind === 'beer' && L.keg) as = { cat: 'bev', section: 'Draught beer', recv: 'keg' };
          it = Object.assign({ id: A.uid(), category: as ? as.cat : newCat || catGuess(L), section: as ? as.section : '', name: L.description, unit: L.setUnit || (as && as.recv === 'wine' ? 'bottle' : L.keg || kegKg(L.unit, L.description + ' ' + ((as && as.section) || '') + ' ' + (L.newKind || '')) ? 'keg' : canon(L.unit)), pack: L.setUnit ? '' : L.pack || '', vendor: vendor, par: null, cost: c, sort: 0 }, orderInfo(L, null));
          if (L.ingName && it.category === 'food') it.ingredient = L.ingName;
          if (L.section != null && it.category === 'food') it.section = L.section;
          if (!L.wine && (L.newKind === 'wine' || L.newKind === 'spirits') && L.newName) it.name = L.newName;   // a new bottle, named as typed
          if (L.wine) { it.name = L.wine.name; if (A.menuRefs) it.menu_refs = [{ tab: L.wine.tab, name: L.wine.name }]; }   // named as on the wine list, and linked to it
          it.name = newNameOf(L);
          adds.push(it); L.item = it.id; L.old = null;
        } else {
          it = item(L.item); L.old = it.cost == null ? null : +it.cost;
          changed[it.id] = Object.assign({}, changed[it.id] || it, { cost: c, vendor: it.vendor || vendor }, L.sized && L.pack ? { pack: L.pack } : {}, orderInfo(L, it), L.setUnit ? { unit: L.setUnit, pack: '' } : {}, L.ingName && it.category === 'food' && !it.ingredient ? { ingredient: L.ingName } : {}, L.section != null && it.category === 'food' && L.section !== (it.section || '') ? { section: L.section } : {});
        }
        L.newCost = c;
        linkRows[vendorKey(vendor) + '|' + lineKey(L)] = { vendor_key: vendorKey(vendor), line_key: lineKey(L), item_id: it.id, per_unit: L.per, updated_at: new Date().toISOString(), recv: recvOf(L) };
      });
      var upd = Object.keys(changed).map(function (k) { return changed[k]; });
      var clean = function (L) { return { code: L.code, description: L.description, pack: L.pack, bottle_ml: L.bottle_ml || null, cases: L.cases, bottles: L.bottles, qty: L.qty, unit: L.unit, unit_price: L.unit_price, extended: L.extended, note: L.note || '', item_id: L.use ? L.item : null, per_unit: L.use ? L.per : null, new_cost: L.use ? L.newCost : null }; };
      A.sb.auth.getSession().then(function (x) {
        var who = (x && x.data && x.data.session && x.data.session.user && x.data.session.user.email) || '';
        var row = { vendor: vendor, invoice_no: f.no.value.trim(), invoice_date: date, total: inv.total == null ? null : inv.total, lines: inv.lines.map(clean), source: inv.source || '', created_by: who };
        var withFees = Object.assign({ fees: inv.fees, fees_total: feeSum, lines_total: ext }, row);
        return A.sb.from('inventory_invoices').insert(withFees).select('id').single().then(function (r) {
          if (r.error && /fees|lines_total|column/i.test(r.error.message || '') && r.error.code !== '42501') return A.sb.from('inventory_invoices').insert(row).select('id').single();   // invoice-vendors.sql not run yet
          return r;
        });
      }).then(function (r) {
        if (r.error) throw r.error;
        var invId = savedId = r.data.id;
        // an invoice older than the item's newest price only goes into the history: it doesn't change today's cost
        var upIds = upd.map(function (n) { return n.id; });
        var newer = !date || !upIds.length ? Promise.resolve([]) : A.sb.from('inventory_prices').select('item_id,price_date').in('item_id', upIds).gt('price_date', date).then(function (q) { return q.error ? [] : q.data || []; }, function () { return []; });
        return newer.then(function (nw) {
          var keep = {}; nw.forEach(function (x) { keep[x.item_id] = 1; });
          upd.forEach(function (n) { if (keep[n.id]) { var o = item(n.id); n.cost = o ? o.cost : n.cost; older.push(n.name); } });
          return A.saveItems(adds.concat(upd));
        }).then(function () {
          use.forEach(function (L) { hist.push({ item_id: L.item, invoice_id: invId, price_date: date || undefined, vendor: vendor, invoice_line: L.description, invoice_price: L.unit_price, invoice_unit: L.unit || '', per_unit: L.per, unit_cost: L.newCost, old_cost: L.old }); });
          return Promise.all([
            A.sb.from('inventory_prices').insert(hist),
            saveLinks(Object.keys(linkRows).map(function (k) { return linkRows[k]; }))
          ]);
        });
      }).then(function (res) {
        adds.forEach(function (it) { A.items.push(it); });
        upd.forEach(function (n) { var it = item(n.id); if (it) Object.assign(it, n); });
        var warn = res.some(function (x) { return x && x.error; });
        m.close();
        A.status('Updated ' + use.length + ' price' + (use.length === 1 ? '' : 's') + ' from ' + vendor + (f.no.value.trim() ? ' invoice ' + f.no.value.trim() : '') + '.' + (older.length ? ' ' + older.length + ' item' + (older.length === 1 ? ' has' : 's have') + ' a newer invoice price, so ' + (older.length === 1 ? 'its' : 'their') + ' cost stayed; this price is in the history.' : '') + (warn ? ' (Price history or matching memory didn’t save.)' : ''), warn ? 'err' : 'ok');
        if (opts.after) opts.after(savedId);
        A.done();
      }).catch(function (e) {
        if (window.console) console.error('Update prices failed', e);
        applyBtn.disabled = false; msg.className = 'sc-msg err';
        msg.textContent = isMissing(e) ? 'One-time setup: run supabase/invoices.sql in Supabase first.' : (e && /security|permission/i.test(e.message || '')) ? 'Your role can’t change the inventory.' : 'Couldn’t save. Check your connection and try again.';
      });
    }
  }
  function lbl(text, input) { return h('label', { cls: 'sc-f' }, [h('span', { text: text }), input]); }


  /* ---------- the scanner's Google Drive folder: scans waiting to be checked ---------- */
  var D = { st: null, inbox: [], at: 0, missing: false, busy: false };
  function post(path, body) {
    return A.sb.auth.getSession().then(function (x) {
      var jwt = x && x.data && x.data.session && x.data.session.access_token || '';
      return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + jwt }, body: JSON.stringify(body || {}) });
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._ok = r.ok; return j; }); }, function () { return { _ok: false, message: 'Couldn’t reach the staff site. Check your connection.' }; });
  }
  function ago(t) {
    if (!t) return 'not yet';
    var m = Math.round((Date.now() - new Date(t).getTime()) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function loadBar() {
    return Promise.all([
      A.sb.rpc('inv_drive_status'),
      A.sb.from('inventory_inbox').select('id,file_id,file_name,file_created,status,invoice,error,created_at').in('status', ['waiting', 'error']).order('created_at', { ascending: false }).limit(40)
    ]).then(function (res) {
      D.at = Date.now();
      if (res[0].error) { D.missing = true; D.st = null; return; }
      D.missing = false; D.st = res[0].data || null; D.inbox = res[1].error ? [] : res[1].data || [];
    }, function () { D.at = Date.now(); });
  }
  function bar(api) {
    A = api;
    var el = h('div', { cls: 'is-bar', hidden: true });
    var paint = function () { paintBar(el, paint); };
    if (D.at) paint();
    if (Date.now() - D.at > 60000) loadBar().then(paint);
    return el;
  }
  function paintBar(el, again) {
    D.again = again;
    if (!D.processing && (D.inbox || []).some(function (x) { return x.status === 'waiting' && x.invoice && x.invoice.pending === 'scan' && !(D.tried && D.tried[x.id]); })) setTimeout(processAll, 0);
    var st = D.st; el.innerHTML = '';
    if (D.missing || !st || st.error) { el.hidden = true; return; }
    if (!st.address) {
      if (!st.can_change) { el.hidden = true; return; }
      el.hidden = false;
      el.appendChild(h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: 'Scanner' }), h('span', { text: 'Scans saved into a Google Drive folder show up here, read and ready to check.' })]),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Connect Google Drive', on: { click: connect } })]));
      return;
    }
    el.hidden = false;
    var waiting = D.inbox.filter(function (x) { return x.status === 'waiting'; }), bad = D.inbox.filter(function (x) { return x.status === 'error'; });
    var line = st.status === 'reconnect' ? 'Google Drive needs to be connected again.' : !st.folder ? 'No folder picked yet.' :
      'Folder “' + st.folder + '” · checked ' + ago(st.last_check) + (st.last_error ? ' · ' + st.last_error : '');
    var check = h('button', { type: 'button', cls: 'ed-btn small', text: D.busy ? 'Checking…' : 'Check now', disabled: D.busy || !st.folder, on: { click: function () {
      D.busy = true; again();
      checkAll().then(function (j) {
        D.busy = false;
        if (!j._ok) A.status(j.message || 'Couldn’t check the folder.', 'err');
        else A.status(j.added || j.failed ? (j.added ? j.added + ' new invoice' + (j.added === 1 ? '' : 's') + ' ready to check.' : '') + (j.failed ? ' ' + j.failed + ' couldn’t be read.' : '') + (j.more ? ' ' + j.more + ' more on the next check.' : '') : 'No new scans.', 'ok');
        return loadBar();
      }).then(again);
    } } });
    var tools = [check];
    if (st.can_change) {
      if (st.status === 'reconnect') tools.unshift(h('button', { type: 'button', cls: 'ed-btn small', text: 'Reconnect', on: { click: connect } }));
      tools.push(h('button', { type: 'button', cls: 'ed-btn small', text: st.folder ? 'Change folder' : 'Find folder', on: { click: folderDialog } }));
    }
    el.appendChild(h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: waiting.length ? waiting.length + ' scanned invoice' + (waiting.length === 1 ? '' : 's') + ' waiting' : 'Scanner' }), h('span', { text: line })]), h('div', { cls: 'is-bar-t' }, tools)]));
    if (!waiting.length && !bad.length) return;
    el.appendChild(h('ul', { cls: 'is-inbox' }, waiting.concat(bad).map(function (x) {
      var inv = x.invoice || {}, n = (inv.lines || []).length;
      var dismiss = h('button', { type: 'button', cls: 'ed-btn small', text: 'Dismiss', title: 'Remove from this list (the file stays in Google Drive)', on: { click: function () {
        A.sb.from('inventory_inbox').update({ status: 'dismissed', done_at: new Date().toISOString() }).eq('id', x.id).then(function () { D.inbox = D.inbox.filter(function (y) { return y.id !== x.id; }); again(); });
      } } });
      if (inv.pending === 'scan' && x.status === 'waiting') return h('li', null, [h('div', null, [h('b', { text: x.file_name }), h('span', { text: D.processing ? 'Reading… keep this page open (a big stack takes a minute or two)' : 'Waiting to be read' })]), h('div', { cls: 'is-bar-t' }, [dismiss])]);
      if (inv.pending) return h('li', null, [h('div', null, [h('b', { text: x.file_name }), h('span', { text: 'iPhone photo: read when you open it' })]),
        h('div', { cls: 'is-bar-t' }, [h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Read & check', on: { click: function () { openWaiting(x, again); } } }), dismiss])]);
      return h('li', { cls: x.status === 'error' ? 'is-bad' : '' }, [
        h('div', null, [h('b', { text: x.status === 'error' ? x.file_name : (inv.vendor || 'Unknown vendor') + (inv.invoice_no ? ' · #' + inv.invoice_no : '') }),
          h('span', { text: x.status === 'error' ? 'Couldn’t read it: ' + (x.error || 'unknown problem') : [inv.date, n + ' line' + (n === 1 ? '' : 's'), inv.total != null ? money(inv.total) : '', inv.filed && inv.filed.folder ? 'filed in ' + inv.filed.folder + (inv.filed.made ? ' (new folder)' : '') : x.file_name].filter(Boolean).join(' · ') })]),
        h('div', { cls: 'is-bar-t' }, [!(inv.filed && inv.filed.link) && !/#\d+$/.test(x.file_id || '') && !inv.pending ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Read again', title: 'Read this scan again (and file it in its vendor folder, if Google Drive allows it). A few cents.', on: { click: function () { readAgain(x, again); } } }) : null,
          inv.filed && inv.filed.link ? h('a', { cls: 'ed-btn small', href: inv.filed.link, target: '_blank', rel: 'noopener', text: 'PDF', title: 'Open the filed PDF in Google Drive' }) : null,
          x.status === 'waiting' ? h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Check lines', on: { click: function () { openWaiting(x, again); } } }) : null, dismiss])
      ]);
    })));
  }
  function readPending(x) {   // an iPhone HEIC photo saved in the scanner folder: download, convert to JPEG, read
    A.status('Converting and reading the photo… about 30 seconds.', 'dirty');
    return A.sb.auth.getSession().then(function (y) {
      var jwt = y && y.data && y.data.session && y.data.session.access_token || '';
      return fetch('drive/file', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + jwt }, body: JSON.stringify({ file_id: x.file_id }) });
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || 'Couldn’t download it from Google Drive.'); });
      return r.blob();
    }).then(function (blob) {
      var f = new File([blob], x.file_name || 'photo.heic', { type: (x.invoice && x.invoice.mime) || 'image/heic' });
      return shrink(f);
    }).then(function (part) { return readAI([{ name: x.file_name, type: 'image/jpeg' }], [part]); }).then(function (list) {
      var inv = list[0];
      x.invoice = inv; A.status('', '');
      A.sb.from('inventory_inbox').update({ invoice: inv }).eq('id', x.id).then(function () {});
      return inv;
    });
  }
  /* ---------- scans from the Drive folder: read here in the browser, then filed into vendor folders ---------- */
  function vendorDate(inv, x) { var d = /^\d{4}-\d\d-\d\d$/.test(inv.date || '') ? inv.date : String((x.invoice && x.invoice.created) || x.file_created || '').slice(0, 10); return [inv.vendor || 'Unknown vendor', d, inv.invoice_no ? '#' + inv.invoice_no : ''].filter(Boolean).join(' '); }
  function fileScanned(x, invs, r) {   // returns the filed info per invoice (or notes); never fails the read
    var base = String(x.file_id || ''), ext = /png/.test((x.invoice && x.invoice.mime) || '') ? '.png' : /jpe?g/.test((x.invoice && x.invoice.mime) || '') ? '.jpg' : '.pdf';
    var used = {}, nameFor = function (inv) { var n = vendorDate(inv, x), k = n, i = 2; while (used[k]) k = n + ' (' + i++ + ')'; used[k] = 1; return k; };
    if (invs.length === 1 || !r) {
      return post('drive/move', { file_id: base, vendor: invs[0].vendor, name: nameFor(invs[0]), ext: ext }).then(function (j) {
        if (!j._ok) return invs.map(function () { return { note: j.message || 'Couldn’t file it in Google Drive' }; });
        return invs.map(function (v, i) { return i === 0 ? { name: j.name, folder: j.folder, id: j.id, link: j.link, made: j.made } : { folder: j.folder, note: 'Filed with the first invoice in this scan' }; });
      });
    }
    var out = [], chain = Promise.resolve(), stop = null;
    invs.forEach(function (inv, i) {
      chain = chain.then(function () {
        if (stop) { out[i] = { note: stop }; return; }
        var pages = (inv.pages || []).filter(function (p) { return p >= 1 && p <= r.total; }).map(function (p) { return p - 1; });
        if (!pages.length) { out[i] = { note: 'Its pages couldn’t be told apart, so it stays in the original scan' }; return; }
        return r.L.PDFDocument.create().then(function (doc) { return doc.copyPages(r.src, pages).then(function (pg) { pg.forEach(function (p) { doc.addPage(p); }); return doc.save(); }); }).then(function (bytes) {
          return A.sb.auth.getSession().then(function (y) {
            var jwt = y && y.data && y.data.session && y.data.session.access_token || '';
            var q = new URLSearchParams({ file_id: base, vendor: inv.vendor || '', name: nameFor(inv) });
            return fetch('drive/put?' + q, { method: 'POST', headers: { 'content-type': 'application/pdf', authorization: 'Bearer ' + jwt }, body: bytes });
          }).then(function (res) { return res.json().catch(function () { return {}; }).then(function (j) {
            if (!res.ok) { stop = j.message || 'Couldn’t file it in Google Drive'; out[i] = { note: stop }; return; }
            out[i] = { name: j.name, folder: j.folder, id: j.id, link: j.link, made: j.made, pages: inv.pages };
          }); });
        });
      });
    });
    return chain.then(function () { if (out.some(function (o) { return o && o.link; })) return post('drive/move', { file_id: base, to: 'originals' }); }).then(function () { return out; });
  }
  function processScan(x) {
    var base = String(x.file_id || ''), mime = (x.invoice && x.invoice.mime) || 'application/pdf', name = x.file_name || 'scan';
    A.status('Reading ' + name + '…', 'dirty');
    return A.sb.auth.getSession().then(function (y) {
      var jwt = y && y.data && y.data.session && y.data.session.access_token || '';
      return fetch('drive/file', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + jwt }, body: JSON.stringify({ file_id: base }) });
    }).then(function (res) {
      if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || 'Couldn’t download it from Google Drive.'); });
      return res.arrayBuffer();
    }).then(function (buf) {
      if (/pdf/i.test(mime)) return readPdfBuf(buf, name, function (d, n) { A.status('Reading ' + name + '… ' + d + ' of ' + n + ' parts' + (n > 2 ? ' (a big stack takes a minute or two)' : '') + '.', 'dirty'); });
      return shrink(new File([buf], name, { type: mime })).then(function (part) { return readAI([{ name: name, type: 'image/jpeg' }], [part]); }).then(function (list) { return { invoices: list }; });
    }).then(function (r) {
      var invs = r.invoices;
      invs.forEach(function (inv, i) { inv.source = 'scan: ' + name + (invs.length > 1 ? ' (invoice ' + (i + 1) + ' of ' + invs.length + ')' : ''); });
      A.status('Filing ' + name + ' in Google Drive…', 'dirty');
      return fileScanned(x, invs, r.src ? r : null).then(function (filed) { invs.forEach(function (inv, i) { if (filed[i]) inv.filed = filed[i]; }); return invs; }, function () { return invs; });
    }).then(function (invs) {
      return post('drive/save', { file_id: base, name: name, created: x.file_created, invoices: invs }).then(function () { return invs.length; });
    }, function (e) {
      return post('drive/save', { file_id: base, name: name, created: x.file_created, invoices: [], error: e.message || 'Couldn’t read it.' }).then(function () { throw e; });
    });
  }
  // read every waiting scan, one after another, while the Inventory page is open
  function processAll() {
    if (D.processing) return Promise.resolve();
    D.tried = D.tried || {};
    var todo = (D.inbox || []).filter(function (x) { return x.status === 'waiting' && x.invoice && x.invoice.pending === 'scan' && !D.tried[x.id]; });
    todo.forEach(function (x) { D.tried[x.id] = 1; });   // once per visit to the page
    if (!todo.length) return Promise.resolve();
    D.processing = true; if (D.again) D.again();
    var ok = 0, bad = 0, chain = Promise.resolve();
    todo.forEach(function (x, i) {
      chain = chain.then(function () {
        if (todo.length > 1) A.status('Reading scan ' + (i + 1) + ' of ' + todo.length + '…', 'dirty');
        return processScan(x).then(function (n) { ok += n; }, function () { bad++; });
      });
    });
    return chain.then(function () {
      D.processing = false;
      A.status((ok ? ok + ' invoice' + (ok === 1 ? '' : 's') + ' ready to check.' : '') + (bad ? ' ' + bad + ' scan' + (bad === 1 ? '' : 's') + ' couldn’t be read (the reason is under each one).' : ''), bad && !ok ? 'err' : 'ok');
      return loadBar().then(function () { if (D.again) D.again(); });
    });
  }
  // the server reads one scan per request: keep asking until the folder is caught up, showing progress
  function checkAll() {
    var tot = { _ok: true, added: 0, failed: 0, more: 0 }, n = 0;
    function step() {
      n++;
      return post('drive/check').then(function (j) {
        if (!j._ok) { if (n === 1) return j; tot.message = j.message; return tot; }
        tot.added += j.added || 0; tot.failed += j.failed || 0; tot.more = j.more || 0;
        if (j.more && n < 25) { A.status('Reading scans… ' + (tot.added + tot.failed) + ' done, ' + j.more + ' to go. A big stack takes a minute or two each.', 'dirty'); loadBar().then(function () { if (D.again) D.again(); }); return step(); }
        return tot;
      });
    }
    return step();
  }
  // forget this scan (and the other invoices split from it) so the next check reads and files it again
  function readAgain(x, again) {
    D.tried = {};
    var base = String(x.file_id || '').replace(/#\d+$/, '');
    if (!base) return;
    A.status('Reading the scan again… a large stack can take a minute or two.', 'dirty');
    A.sb.from('inventory_inbox').delete().or('file_id.eq.' + base + ',file_id.like.' + base + '#*').then(function (r) {
      if (r.error) { A.status('Couldn’t reset it. Try again.', 'err'); return; }
      D.inbox = D.inbox.filter(function (y) { return String(y.file_id || '').replace(/#\d+$/, '') !== base; }); again();
      return checkAll().then(function (j) {
        A.status(!j._ok ? (j.message || 'Couldn’t check the folder.') : j.added ? j.added + ' invoice' + (j.added === 1 ? '' : 's') + ' ready to check.' : 'Nothing new found. If the scan was already filed, it’s in Filed now.', j._ok ? 'ok' : 'err');
        return loadBar();
      }).then(again);
    });
  }
  function openWaiting(x, again) {
    var ready = x.invoice && x.invoice.pending ? readPending(x) : Promise.resolve(x.invoice);
    ready.then(function () { return loadLinks(); }).then(function (links) {
      var inv = JSON.parse(JSON.stringify(x.invoice || {}));
      review(inv, links, { after: function (invId) {
        A.sb.from('inventory_inbox').update({ status: 'done', invoice_id: invId, done_at: new Date().toISOString() }).eq('id', x.id).then(function () {});
        D.inbox = D.inbox.filter(function (y) { return y.id !== x.id; }); again();
      } });
    }, function (e) { A.status(e.message, 'err'); });
  }
  function connect() {
    A.status('Opening Google…', 'dirty');
    post('drive/start').then(function (j) { if (j._ok && j.url) location.href = j.url; else A.status(j.message || 'Couldn’t start the Google sign-in.', 'err'); });
  }
  function folderDialog() {
    var name = h('input', { type: 'text', value: (D.st && D.st.folder) || 'Eden Invoices' }), msg = h('p', { cls: 'sc-msg', role: 'status' });
    var m = A.modal('Scanner folder', [
      h('p', { cls: 'sc-sub', text: 'The Google Drive folder your scanner saves into (connected as ' + D.st.address + '). New scans from the last 30 days are read, then each invoice is filed into Filed → its vendor’s folder (a stack is split into one PDF per invoice). Nothing is deleted.' }),
      lbl('Folder name in Google Drive', name), msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Disconnect', on: { click: function () {
      if (!confirm('Disconnect Google Drive? Scans waiting here stay; new scans won’t come in until you connect again.')) return;
      post('drive/remove').then(function () { m.close(); return loadBar(); }).then(function () { A.done(); });
    } } }), h('button', { type: 'button', cls: 'ed-btn', text: 'Find folder', on: { click: function () {
      msg.className = 'sc-msg is-info'; msg.textContent = 'Looking…';
      post('drive/folder', { name: name.value.trim() }).then(function (j) {
        if (!j._ok) { msg.className = 'sc-msg'; msg.textContent = j.message || 'Couldn’t look in Google Drive.'; return; }
        if (!j.folder) { msg.className = 'sc-msg'; msg.textContent = j.message; return; }
        m.close(); A.status('Scanner folder: ' + j.folder + '. New scans are checked every 5 minutes.', 'ok'); loadBar().then(function () { A.done(); });
      });
    } } })]);
  }
  // back from Google's sign-in: #inventory/drive?k=… or ?err=…
  function handleArg(api, arg) {
    A = api;
    var q = new URLSearchParams(String(arg || '').replace(/^drive\??/, ''));
    var err = q.get('err');
    if (err) { A.status({ denied: 'Google Drive wasn’t connected (permission not given).', scope: 'Allow access to your Google Drive files when Google asks, then connect again.', norefresh: 'Google didn’t give a lasting permission. Connect again.', driveapi: 'Turn on the Google Drive API in Google Cloud (APIs & Services → Library → Google Drive API → Enable), then connect again.', expired: 'That sign-in took too long. Connect again.' }[err] || 'Google sign-in didn’t work. Try again.', 'err'); return; }
    var k = q.get('k'); if (!k) return;
    A.status('Connecting Google Drive…', 'dirty');
    post('drive/finish', { k: k }).then(function (j) {
      if (!j._ok) { A.status(j.message || 'Couldn’t connect Google Drive.', 'err'); return; }
      A.status(j.folder ? 'Connected ' + j.address + '. Scanner folder: ' + j.folder + '. New scans are checked every 5 minutes.' : j.message, j.folder ? 'ok' : 'err');
      return loadBar().then(function () { A.done(); if (!j.folder) folderDialog(); });
    });
  }


  /* ---------- Invoice dates: flag ones that look off (the Financials page puts each invoice in the week of its date) ---------- */
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function wdOf(d) { return new Date(d + 'T12:00:00').getDay(); }
  function dayDiff(a, b) { return Math.round((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 864e5); }
  function usualDay(list) {   // a vendor's delivery day, when most of its invoices fall on one
    var c = [0, 0, 0, 0, 0, 0, 0], n = 0;
    list.forEach(function (o) { if (o.x.invoice_date) { c[wdOf(o.x.invoice_date)]++; n++; } });
    if (n < 4) return null;
    var top = c.indexOf(Math.max.apply(null, c));
    return c[top] / n >= 0.6 ? top : null;
  }
  function dateFlag(x, usual) {
    var d = x.invoice_date, today = new Date(), t = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
    var made = x.created_at ? String(x.created_at).slice(0, 10) : null;
    if (!d) return 'No date: it isn’t on the Financials page';
    if (d > t) return 'Date is in the future';
    if (made && dayDiff(made, d) > 60) return 'More than 60 days before it was scanned (' + made + ')';
    if (made && dayDiff(d, made) > 1) return 'After the day it was scanned (' + made + ')';
    if (usual != null) { var w = wdOf(d), dist = Math.min(Math.abs(w - usual), 7 - Math.abs(w - usual)); if (dist >= 2) return 'A ' + WD[w] + '; this vendor’s invoices are usually ' + WD[usual]; }
    return '';
  }

  /* ---------- Vendors: spend and delivery charges, from the invoices put into the inventory ---------- */
  function vendors(api) {
    A = api;
    A.sb.from('inventory_invoices').select('*').order('invoice_date', { ascending: false }).limit(1000).then(function (r) {
      if (r.error) { A.status(isMissing(r.error) ? 'Run supabase/invoices.sql in Supabase first.' : 'Couldn’t load the invoices.', 'err'); return; }
      var by = {};
      (r.data || []).forEach(function (x) {
        var k = norm(x.vendor) || '(no vendor)', v = by[k] || (by[k] = { name: x.vendor || '(no vendor)', list: [], spend: 0, fees: 0, feeN: 0 });
        var fees = Array.isArray(x.fees) ? x.fees : [], fs = x.fees_total != null ? +x.fees_total : fees.reduce(function (a, f) { return a + (+f.amount || 0); }, 0);
        var lt = x.lines_total != null ? +x.lines_total : (x.lines || []).reduce(function (a, l) { return a + (+l.extended || 0); }, 0);
        v.list.push({ x: x, fees: fees, fs: r2(fs), lt: r2(lt) });
        v.spend += x.total != null ? +x.total : lt + fs; v.fees += fs; if (fs) v.feeN++;
      });
      var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return b.spend - a.spend; });
      var nFlag = 0;
      list.forEach(function (v) { v.usual = usualDay(v.list); v.flags = 0; v.list.forEach(function (o) { o.flag = dateFlag(o.x, v.usual); if (o.flag) { v.flags++; nFlag++; } }); });
      var since = list.length ? list.reduce(function (m, v) { var d = v.list[v.list.length - 1].x.invoice_date; return !m || (d && d < m) ? d : m; }, '') : '';
      var body = [h('p', { cls: 'sc-sub', text: list.length ? 'From the invoices put into the inventory' + (since ? ' since ' + since : '') + '. Tap a vendor to see its invoices; click a date to correct it (the Financials page puts each invoice in the week of its date).' : 'No invoices yet. Scan an invoice and update its prices; it shows up here.' })];
      var flagNote = h('p', { cls: 'is-dflag-sum', hidden: !nFlag });
      var paintNote = function () { flagNote.hidden = !nFlag; flagNote.textContent = nFlag + (nFlag === 1 ? ' invoice date looks' : ' invoice dates look') + ' off. Those vendors are open below; check each flagged date against the paper invoice.'; };
      paintNote(); body.push(flagNote);
      if (list.length) {
        var tb = h('tbody');
        list.forEach(function (v) {
          var avg = v.list.length ? v.fees / v.list.length : 0;
          var row = h('tr', { cls: 'is-vrow' }, [h('td', null, h('b', { text: v.name })), h('td', { cls: 'r', text: String(v.list.length) }), h('td', { cls: 'r', text: money(v.spend) }),
            h('td', { cls: 'r', text: money(v.fees) }), h('td', { cls: 'r', text: v.fees ? money(avg) : '—' }), h('td', { cls: 'r', text: v.spend ? Math.round(v.fees / v.spend * 1000) / 10 + '%' : '—' }), h('td', { text: v.list[0].x.invoice_date || '' })]);
          var det = h('tr', { cls: 'is-vdet', hidden: true }, h('td', { colspan: '7' }, h('table', { cls: 'is-vinv' }, [h('thead', null, h('tr', null, ['Date', 'Invoice #', 'Items', 'Delivery & fees', 'Total'].map(function (t) { return h('th', { text: t }); }))),
            h('tbody', null, v.list.map(function (o) { return h('tr', { cls: o.flag ? 'is-dflagged' : '' }, [dateCell(o, v), h('td', { text: o.x.invoice_no || '' }), h('td', { cls: 'r', text: money(o.lt) }),
              h('td', { cls: 'r', title: o.fees.map(function (f) { return f.description + ' ' + money(f.amount); }).join(', '), text: o.fs ? money(o.fs) + (o.fees.length ? ' (' + o.fees.map(function (f) { return f.description; }).join(', ') + ')' : '') : '—' }),
              h('td', { cls: 'r', text: o.x.total != null ? money(o.x.total) : money(o.lt + o.fs) })]); }))])));
          row.addEventListener('click', function () { det.hidden = !det.hidden; row.classList.toggle('open', !det.hidden); });
          if (v.flags) { det.hidden = false; row.classList.add('open'); row.firstChild.appendChild(h('span', { cls: 'is-dflag-n', text: ' ⚠ ' + v.flags }));  }
          tb.appendChild(row); tb.appendChild(det);
        });
        body.push(h('div', { cls: 'is-wrap' }, h('table', { cls: 'is-vtable' }, [h('thead', null, h('tr', null, ['Vendor', 'Invoices', 'Spent', 'Delivery & fees', 'Avg per invoice', 'Of spend', 'Last invoice'].map(function (t, i) { return h('th', { cls: i && i < 6 ? 'r' : '', text: t }); }))), tb])));
      }
      // an invoice's date, editable: it moves the invoice (and its price history) to that day
      function dateCell(o, v) {
        var inp = h('input', { type: 'date', value: o.x.invoice_date || '', 'aria-label': 'Invoice date' });
        var fl = h('small', { cls: 'is-dflag', text: o.flag ? '⚠ ' + o.flag : '' });
        var td = h('td', { cls: 'is-dcell' }, [inp, fl]);
        inp.addEventListener('click', function (e) { e.stopPropagation(); });
        inp.addEventListener('change', function () {
          var nd = inp.value || null, was = o.x.invoice_date;
          if (nd === was) return;
          inp.disabled = true; fl.textContent = 'Saving…';
          A.sb.from('inventory_invoices').update({ invoice_date: nd }).eq('id', o.x.id).then(function (r) {
            inp.disabled = false;
            if (r.error) { inp.value = was || ''; fl.textContent = /permission|security|42501/i.test((r.error.message || '') + r.error.code) ? 'Your role can’t change invoices.' : 'Couldn’t save: ' + r.error.message; return; }
            if (nd) A.sb.from('inventory_prices').update({ price_date: nd }).eq('invoice_id', o.x.id).then(function () {}, function () {});   // its prices move with it
            o.x.invoice_date = nd;
            var had = !!o.flag; o.flag = dateFlag(o.x, v.usual);
            if (had && !o.flag) { nFlag--; v.flags--; } else if (!had && o.flag) { nFlag++; v.flags++; }
            fl.textContent = o.flag ? '⚠ ' + o.flag : 'Saved: moved from ' + (was || 'no date') + '.';
            td.parentNode.classList.toggle('is-dflagged', !!o.flag); paintNote();
            A.status('Invoice date saved. The Financials page now counts it in the week of ' + (nd || 'no date') + '.', 'ok');
          });
        });
        return td;
      }
      var m = A.modal('Vendors', body, [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn', text: 'Done', on: { click: function () { m.close(); } } })], true);
      m.el.classList.add('is-scan');
    });
  }
  // Financials → Invoices: read files (no review yet), then review one read invoice into the inventory
  function readFiles(api, files) {
    A = api; files = [].slice.call(files || []);
    var sheet = files.filter(function (f) { return /\.(csv|xlsx|xls)$/i.test(f.name); })[0];
    return sheet ? readSheet(sheet) : readAI(files);
  }
  function reviewRead(api, inv, after) { A = api; return loadLinks().then(function (links) { review(inv, links, { after: after }); }); }
  window.EdenInvoiceScan = { open: open, readFiles: readFiles, reviewRead: reviewRead, vendors: vendors, bar: bar, handleArg: handleArg, _test: { match: match, guessPer: guessPer, canon: canon, score: score, readSheet: readSheet, review: function (api, inv, links) { A = api; review(inv, links); } } };
})();

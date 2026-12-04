/* Eden staff site: Inventory → Wine list ↔ Square (#inventory/wine-match).
 *
 * Lines up three lists that drifted apart: the wine list guests see (the menu's Wine tab), the beverage
 * inventory, and the wines rung up in Square. Square isn't read live: drop Square's item export
 * (Items → Item library → Actions → Export library, Excel or CSV) on the page and it's kept until the next one.
 *
 * For every wine on the list it finds the Square bottle (and the by-the-glass button, if it's poured by the glass)
 * and the inventory item, even under a different name ("N/B Lieb Cellars Merlot" ↔ "2022 Lieb Cellars North Fork
 * of Long Island Estate Merlot"), and flags what differs: name, price, missing. Square items that aren't on the list
 * are listed with what's on hand, to archive or put back on the list. Matches can be changed by hand; they're kept
 * in Supabase (supabase/wine-match.sql). Inventory links are saved on the inventory item itself (menu_refs), the
 * same link the count sheet and the cost % use. "Square changes" downloads what to change in Square as a CSV.
 */
(function () {
  'use strict';

  var W = { api: null, data: null, loaded: false, loading: false, missing: false, local: false, view: 'rec', saveT: null, q: '', invTick: {}, editKey: null, showDone: false, rq: '', rf: 'todo', openId: null, ddq: '', recEdit: null, addId: null, addDraft: null, facts: null, detTick: {} };
  var LS = 'eden-wine-match';

  /* ---------- matching ---------- */
  function strip(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function norm(s) { return strip(s).toLowerCase().replace(/[’'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
  // bin numbers and the old shorthand at the front of Square names: "123 ", "N/B ", "N/V ", "L/S ", "Misc ", "C "
  var BIN = /^\s*(\d{3}|c|l\/s|misc|n\/b|n\/v)\s+/i;
  function noBin(s) { return String(s || '').replace(BIN, '').trim(); }
  var STOP = {};
  ('the of de du la le les del di e i y and vineyard vineyards winery wine wines cellar cellars estate family vino domaine chateau ' +
   'bodegas bodega tenuta cantina weingut vina finger lakes new york ny seneca lake cayuga north fork long island region valley county ' +
   'ml 750 375 nv blend red white sparkling rose dry').split(' ').forEach(function (w) { STOP[w] = 1; });
  // shorthand and misspellings seen in Square and on invoices → one word
  var SYN = { chard: 'chardonnay', chardonay: 'chardonnay', sauv: 'sauvignon', cab: 'cabernet', fruilano: 'friulano', tocai: 'friulano',
    gewurtz: 'gewurztraminer', zinfendel: 'zinfandel', blaufrankish: 'blaufrankisch', lemberger: 'blaufrankisch', rngy: 'rgny', hjw: 'wiemer',
    weimer: 'wiemer', dr: 'frank', konstantin: 'frank', txakou: 'txakolina', getariako: 'txakolina', txakolino: 'txakolina', getoriako: 'txakolina',
    renau: 'reneau', fillatreau: 'filliatreau', chaamery: 'chamery', shiraz: 'syrah', granach: 'garnacha', biedona: 'bideona', parceles: 'parcelas',
    mayaleto: 'malayeto', laitte: 'lafitte', livingroots: 'living roots', palmeyer: 'pahlmeyer', esate: 'estate', veuvre: 'veuve', cresant: 'crescent',
    silverthread: 'silver thread', signing: 'singing', wanger: 'wagner', rg: 'rgny', raffult: 'raffault' };
  // loose: keep the colour and style words (by-the-glass buttons are often just "Rose", "Pinot noir", "Sparkling Rose")
  function toks(s, loose) {
    var t = norm(noBin(s)).replace(/\b(19|20)\d\d\b/g, ' '), out = [];
    t.split(' ').forEach(function (w) {
      if (!w) return;
      String(SYN[w] || w).split(' ').forEach(function (u) { if (u.length > 1 && (!STOP[u] || (loose && LOOSE[u])) && out.indexOf(u) < 0) out.push(u); });
    });
    return out;
  }
  var LOOSE = { red: 1, white: 1, rose: 1, sparkling: 1, blend: 1, dry: 1 };
  // a grape or style in the Square name that the wine on the list doesn't have rules the pair out
  // (Hermann J Wiemer Gewürztraminer isn't the HJW Dry Riesling; an RGNY sparkling isn't the RGNY rosé)
  var GRAPES = 'riesling chardonnay pinot merlot cabernet franc sauvignon syrah malbec gamay vidal port chenin blaufrankisch zinfandel nebbiolo tempranillo gewurztraminer gruner viognier barbera sangiovese garnacha friulano rkatsiteli saperavi semillon catawba crescent scheurebe'.split(' ');
  function styleOf(t) { t = ' ' + t + ' '; return / (sparkling|brut|pet nat|petnat|cava|champagne|cremant|frizzante|spumante|bubbly) /.test(t) ? 'sparkling' : / (rose|rosato) /.test(t) ? 'rose' : / (port|ice) /.test(t) ? 'dessert' : / (red|rosso|tinto|rouge) /.test(t) ? 'red' : / (white|bianco|blanco) /.test(t) ? 'white' : ''; }
  function groupStyle(g) { g = norm(g); return /sparkl/.test(g) ? 'sparkling' : /ros/.test(g) ? 'rose' : /dessert/.test(g) ? 'dessert' : /red/.test(g) ? 'red' : /white/.test(g) ? 'white' : ''; }
  function penalty(l, sName) {
    var lt = ' ' + toks(l.name + ' ' + (l.m.desc || ''), true).join(' ') + ' ', st = toks(sName, true), p = 0;
    GRAPES.forEach(function (g) { if (st.indexOf(g) >= 0 && lt.indexOf(' ' + g) < 0) p += 0.3; });
    var ss = styleOf(norm(sName)), ls = groupStyle(l.group) || styleOf(norm(l.name));
    if (ss && ls && ss !== ls && !(ss === 'dessert' && ls === 'white') && !(ss === 'rose' && ls === 'sparkling') && !(ss === 'white' && ls === 'sparkling')) p += 0.25;
    return Math.min(p, 0.6);
  }
  function vintage(s) { var m = String(s || '').match(/\b(19|20)\d\d\b/); return m ? m[0] : ''; }
  function tmatch(a, b) {
    if (a === b) return 1;
    if (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) return 0.85;
    if (a.length >= 4 && b.length >= 4 && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) return 0.8;
    return 0;
  }
  function makeScorer(names) {
    var df = {}, n = names.length || 1;
    names.forEach(function (s) { toks(s).forEach(function (t) { df[t] = (df[t] || 0) + 1; }); });
    function w(t) { return Math.log(1 + n / (df[t] || 1)); }
    return function (A, B, loose) {
      var ta = toks(A, loose), tb = toks(B, loose); if (!ta.length || !tb.length) return 0;
      var s = 0, wa = 0, wb = 0;
      ta.forEach(function (a) { var best = 0; tb.forEach(function (b) { var x = tmatch(a, b); if (x > best) best = x; }); s += best * w(a); wa += w(a); });
      tb.forEach(function (b) { wb += w(b); });
      if (loose) {   // a short by-the-glass button ("Blaufrankish", "Pinot noir"): how much of the button's name is in the wine
        var sb = 0; tb.forEach(function (b) { var best = 0; ta.forEach(function (a) { var x = tmatch(a, b); if (x > best) best = x; }); sb += best * w(b); });
        return 0.85 * sb / wb;
      }
      return s / (Math.min(wa, wb) * 0.6 + Math.max(wa, wb) * 0.4);
    };
  }
  var MIN = 0.45;

  /* ---------- the three lists ---------- */
  function money(n) { return n == null || n === '' ? '' : '$' + (+n % 1 ? (+n).toFixed(2) : String(+n)); }
  function keyOf(m) { return norm(m.name) + '|' + norm(m.desc || ''); }
  // the wine list: every wine on the menu's Wine tab, with its glass and bottle price
  function listWines() {
    var C = window.EdenCosting; if (!C) return [];
    var raws = {};   // the menu's own price text ("25 (375ml)", "9 glass"), which menuList turns into plain numbers
    ((W.api.menu() || {}).tabs || []).forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (x) { if (x && x.name) raws[t.id + '|' + x.name + '|' + (x.desc || '')] = [x.price, x.glass, x.bottle, x.size, x.desc].join(' '); }); }); });
    return C.menuList(W.api.menu()).filter(function (m) { return C.kindOf(m) === 'wine'; }).map(function (m) {
      var raw = String(raws[m.tab + '|' + m.name + '|' + (m.desc || '')] || '') + ' ' + m.name;
      var glassOnly = /glass/i.test(raw) && !/bottle|btl/i.test(raw) && (m.bottle == null || m.bottle === m.glass);
      var half = /375|half/i.test(raw) && !/750/.test(raw);
      return { key: keyOf(m), m: m, name: m.name, group: m.group || '', glass: m.glass, bottle: glassOnly ? null : (m.bottle || (!m.glass ? m.price : null)), half: half, glassOnly: glassOnly };
    });
  }
  // Square rows from the export: bottles are items; by-the-glass and half bottles are variations of one item
  function squareRows() {
    var sq = W.data && W.data.square; if (!sq || !sq.rows) return [];
    return sq.rows.filter(function (r) { return !r.archived && !/corkage/i.test(r.item); }).map(function (r) {
      var glass = /^wine\s*-\s*glass/i.test(r.item) || /glass/i.test(r.category || ''), halfItem = /half bottle/i.test(r.item);
      var multi = glass || halfItem;
      if (multi && /^regular$/i.test(r.variation || '')) return null;
      return { id: r.token || (r.item + '|' + r.variation), kind: glass ? 'glass' : halfItem ? 'half' : 'bottle', name: multi ? r.variation : r.item, item: r.item, variation: r.variation, price: r.price, category: r.category || '' };
    }).filter(Boolean);
  }
  function wineItems() { return W.api.items().filter(function (it) { return it.category === 'bev' && W.api.subOf(it) === 'wine' && it.active !== false; }); }

  // the whole picture: one row per wine on the list, plus what's only in Square / only in the inventory
  function build() {
    var L = listWines(), S = squareRows(), INV = wineItems(), C = window.EdenCosting, menuAll = C ? C.menuList(W.api.menu()) : [];
    var score = makeScorer(L.map(function (x) { return x.name; }).concat(S.map(function (x) { return x.name; }), INV.map(function (x) { return x.name; })));
    var picks = (W.data && W.data.picks) || {}, byId = {}; S.forEach(function (s) { byId[s.id] = s; });
    function priceFor(l, s) { return s.kind === 'glass' ? l.glass : l.bottle; }
    function fits(l, s, kind) {
      if (kind === 'glass') return s.kind === 'glass';
      if (s.kind === 'glass') return false;
      return l.half ? true : s.kind === 'bottle';
    }
    // scores for every pair, best first; a matching price nudges a near tie
    function ranked(kind) {
      var pairs = [];
      L.forEach(function (l, i) {
        if (kind === 'glass' ? l.glass == null : l.glassOnly) return;
        S.forEach(function (s, j) {
          if (!fits(l, s, kind)) return;
          var sc = kind === 'glass' ? score(l.name + ' ' + (l.m.desc || ''), s.name, true) : score(l.name, s.name);
          if (sc < 0.3) return;
          sc -= penalty(l, s.name);
          if (kind === 'bottle' && s.kind === 'half' && !l.half) sc -= 0.2;
          if (kind === 'bottle' && l.half) sc += s.kind === 'half' ? 0.15 : -0.15;
          var p = priceFor(l, s); if (s.price != null && p != null && Math.abs(s.price - p) < 0.01) sc += kind === 'glass' ? 0.25 : 0.12;
          pairs.push({ sc: sc, i: i, j: j });
        });
      });
      return pairs.sort(function (a, b) { return b.sc - a.sc; });
    }
    var taken = {}, rows = L.map(function (l) { return { l: l, bottle: null, glass: null, inv: [], invGuess: null }; });
    // picks made by hand come first and keep their Square item
    rows.forEach(function (r) {
      var p = picks[r.l.key] || {};
      ['bottle', 'glass'].forEach(function (k) {
        if (p[k] === 'none') { r[k] = { none: true, confirmed: true }; return; }
        if (p[k] && byId[p[k]]) { r[k] = { s: byId[p[k]], confirmed: true, sc: 1 }; taken[p[k]] = 1; }
      });
    });
    ['bottle', 'glass'].forEach(function (kind) {
      ranked(kind).forEach(function (x) {
        var r = rows[x.i], s = S[x.j];
        if (r[kind] || taken[s.id] || x.sc < MIN) return;
        r[kind] = { s: s, sc: x.sc }; taken[s.id] = 1;
      });
    });
    // inventory: the item already linked to this wine (by its menu link, or the same name); else the closest unlinked wine
    var linked = {};
    rows.forEach(function (r) {
      r.inv = INV.filter(function (it) { return C && C.linksFor(it, menuAll).some(function (m) { return m.tab === r.l.m.tab && m.name === r.l.m.name && (m.desc || '') === (r.l.m.desc || ''); }); });
      r.inv.forEach(function (it) { linked[it.id] = 1; });
    });
    var free = INV.filter(function (it) { return !linked[it.id] && !(C && C.linksFor(it, menuAll).length); });
    var gpairs = [];
    rows.forEach(function (r, i) { if (r.inv.length) return; free.forEach(function (it) { var sc = score(r.l.name, it.name) - penalty(r.l, it.name); if (sc >= MIN) gpairs.push({ sc: sc, i: i, it: it }); }); });
    gpairs.sort(function (a, b) { return b.sc - a.sc; }).forEach(function (x) { var r = rows[x.i]; if (r.invGuess || linked[x.it.id]) return; r.invGuess = { it: x.it, sc: x.sc }; linked[x.it.id] = 1; });
    // status of each row
    rows.forEach(function (r) {
      var f = [];
      ['bottle', 'glass'].forEach(function (k) {
        var want = k === 'glass' ? r.l.glass != null : !r.l.glassOnly; if (!want) return;
        var x = r[k], word = k === 'glass' ? 'Glass' : r.l.half ? 'Half bottle' : 'Bottle';
        if (!x || x.none) { f.push({ k: 'miss', t: word + ' not in Square' }); return; }
        var p = k === 'glass' ? r.l.glass : r.l.bottle;
        if (p != null && x.s.price != null && Math.abs(x.s.price - p) >= 0.01) f.push({ k: 'price', t: word + ' ' + money(x.s.price) + ' in Square, ' + money(p) + ' on the list' });
        var vl = vintage(r.l.name), vs = vintage(x.s.name); if (vl && vs && vl !== vs) f.push({ k: 'vint', t: 'Square says ' + vs + ', the list ' + vl });
        if (!x.confirmed && x.sc < 0.75) f.push({ k: 'check', t: word + ' match is a guess: check it' });
      });
      if (!r.inv.length) f.push(r.invGuess ? { k: 'inv', t: 'Inventory may be “' + r.invGuess.it.name + '”' } : { k: 'noinv', t: 'Not in the inventory' });
      r.flags = f;
      r.ok = !f.some(function (x) { return x.k !== 'vint'; });
    });
    var sqOnly = S.filter(function (s) { return !taken[s.id]; }).map(function (s) {
      var best = null; INV.forEach(function (it) { var sc = score(s.name, it.name); if (sc >= MIN && (!best || sc > best.sc)) best = { it: it, sc: sc }; });
      return { s: s, inv: best, oh: best ? W.api.onHandNow(best.it) : null, act: ((W.data && W.data.sqAct) || {})[s.id] || '' };
    });
    var invOnly = INV.filter(function (it) { return !linked[it.id] && !(C && C.linksFor(it, menuAll).length); }).map(function (it) { return { it: it, oh: W.api.onHandNow(it) }; });
    return { rows: rows, sqOnly: sqOnly, invOnly: invOnly, S: S, L: L, score: score };
  }

  /* ---------- saving ---------- */
  function load() {
    W.loading = true;
    return W.api.sb().from('wine_match').select('data').eq('id', 'current').maybeSingle().then(function (r) {
      W.loading = false; W.loaded = true;
      if (r.error) { W.missing = W.api.isMissing(r.error); W.local = true; W.data = fromLocal(); return; }
      W.data = (r.data && r.data.data) || {};
    }, function () { W.loading = false; W.loaded = true; W.local = true; W.data = fromLocal(); });
  }
  function fromLocal() { try { return JSON.parse(localStorage.getItem(LS) || '{}'); } catch (e) { return {}; } }
  function save() {
    clearTimeout(W.saveT);
    W.saveT = setTimeout(function () {
      if (W.local) { try { localStorage.setItem(LS, JSON.stringify(W.data)); } catch (e) { W.api.status('Couldn’t keep the matches on this computer.', 'err'); } return; }
      W.api.sb().from('wine_match').upsert({ id: 'current', data: W.data, updated_by: W.api.name() || '' }, { onConflict: 'id' }).then(function (r) {
        if (r.error) W.api.status(W.api.isPerm(r.error) ? 'Your role can’t change the wine match.' : 'Couldn’t save the match. Check your connection.', 'err');
        else W.api.status('Saved.', 'ok');
      });
    }, 300);
  }
  function pick(lkey, kind, val) { W.data.picks = W.data.picks || {}; var p = W.data.picks[lkey] = W.data.picks[lkey] || {}; if (val == null) delete p[kind]; else p[kind] = val; save(); }

  /* ---------- Square export ---------- */
  function parseCSV(t) {
    var out = [], row = [], f = '', q = false;
    for (var i = 0; i < t.length; i++) {
      var c = t[i];
      if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); out.push(row); }
    return out;
  }
  function readRows(file) {
    if (/\.xlsx?$/i.test(file.name)) {
      return (window.XLSX ? Promise.resolve() : W.api.loadScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js')).then(function () { return file.arrayBuffer(); }).then(function (buf) {
        var wb = window.XLSX.read(buf, { type: 'array' }), rows = [];
        // Square's export has a short note on top of some sheets: use the sheet with an "Item Name" header
        wb.SheetNames.forEach(function (n) { if (rows.length) return; var a = window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' }); if (a.some(function (r) { return r.some(function (c) { return /^item name$/i.test(String(c).trim()); }); })) rows = a; });
        return rows;
      });
    }
    return file.text().then(function (t) { return parseCSV(t.replace(/^﻿/, '')); });
  }
  function importSquare(file) {
    return readRows(file).then(function (rows) {
      var hi = -1; rows.some(function (r, i) { if (r.some(function (c) { return /^item name$/i.test(String(c).trim()); })) { hi = i; return true; } return false; });
      if (hi < 0) throw new Error(file.name + ' isn’t a Square item export (no “Item Name” column). In Square: Items → Item library → Actions → Export library.');
      var H = rows[hi].map(function (c) { return String(c).trim().toLowerCase(); });
      function col(re) { for (var i = 0; i < H.length; i++) if (re.test(H[i])) return i; return -1; }
      var ti = col(/^token$/), ni = col(/^item name$/), vi = col(/^variation name$/), ci = col(/^categor(y|ies)$/), ri = col(/^reporting category$/),
        pi = col(/^price$/), ai = col(/^archived$/);
      if (pi < 0) pi = col(/^price\b(?!.*sale)/);
      var out = [];
      rows.slice(hi + 1).forEach(function (r) {
        var item = String(r[ni] || '').trim(); if (!item) return;
        var cat = [ci >= 0 ? r[ci] : '', ri >= 0 ? r[ri] : ''].join(' ').trim();
        if (!/wine|bottle|glass/i.test(cat) && !/^wine\s*-\s*glass|half bottle/i.test(item)) return;
        var p = parseFloat(String(pi >= 0 ? r[pi] : '').replace(/[$,\s]/g, ''));
        out.push({ token: ti >= 0 ? String(r[ti] || '').trim() : '', item: item, variation: vi >= 0 ? String(r[vi] || '').trim() : '', category: cat, price: isNaN(p) ? null : p, archived: ai >= 0 && /^(y|yes|true)$/i.test(String(r[ai]).trim()) });
      });
      if (!out.length) throw new Error('No wines found in ' + file.name + '. The export needs the wine categories (Wine By The Bottle / Wine By The Glass).');
      W.data.square = { at: new Date().toISOString(), file: file.name, by: W.api.name() || '', rows: out };
      save(); W.api.status(out.length + ' Square wine rows loaded from ' + file.name + '.', 'ok'); draw();
    }).catch(function (e) { W.api.status(e.message || 'Couldn’t read that file.', 'err'); });
  }

  /* ---------- Square changes, as a CSV ---------- */
  function csvCell(v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function changes(B) {
    var out = [['Change', 'Square item', 'Square option (glass / half bottle)', 'Now', 'Change to', 'Square ID', 'Wine list']];
    B.rows.forEach(function (r) {
      ['bottle', 'glass'].forEach(function (k) {
        var want = k === 'glass' ? r.l.glass != null : !r.l.glassOnly; if (!want) return;
        var x = r[k], p = k === 'glass' ? r.l.glass : r.l.bottle;
        if (!x || x.none) { out.push(['Add to Square', k === 'glass' ? 'Wine by the glass' : r.l.half ? 'Half Bottle' : 'New bottle', k === 'glass' || r.l.half ? r.l.name : '', '', r.l.name + ' ' + money(p), '', r.l.name]); return; }
        var multi = x.s.kind !== 'bottle', now = x.s.name;
        if (norm(now) !== norm(r.l.name)) out.push(['Rename', x.s.item, multi ? x.s.variation : '', now, r.l.name, x.s.id, r.l.name]);
        if (p != null && x.s.price != null && Math.abs(x.s.price - p) >= 0.01) out.push(['Price', x.s.item, multi ? x.s.variation : '', money(x.s.price), money(p), x.s.id, r.l.name]);
      });
    });
    B.sqOnly.forEach(function (o) {
      if (o.act === 'archive') out.push(['Archive', o.s.item, o.s.kind !== 'bottle' ? o.s.variation : '', money(o.s.price), '', o.s.id, '']);
      else if (o.act === 'list') out.push(['Put on the wine list', o.s.item, o.s.kind !== 'bottle' ? o.s.variation : '', money(o.s.price), '', o.s.id, '']);
    });
    return out;
  }
  function download(B) {
    var rows = changes(B);
    if (rows.length < 2) { W.api.status('Nothing to change in Square.', 'ok'); return; }
    var blob = new Blob(['﻿' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n')], { type: 'text/csv' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Square wine changes ' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---------- drawing ---------- */
  var VIEWS = [['inv', 'Inventory names'], ['look', 'Needs a look'], ['all', 'All on the list'], ['miss', 'Not in Square'], ['price', 'Price differs'], ['sqonly', 'Only in Square'], ['invonly', 'Only in inventory']];
  function draw() {
    var h = W.api.h, el = W.el; if (!el) return;
    var keepY = window.scrollY;
    el.innerHTML = '';
    var wrap = h('div', { cls: 'iv-in wm' }); el.appendChild(wrap);
    if (!W.loaded) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'Loading…' })); return; }
    var B = build(), sq = W.data.square;
    W._B = B; loadFacts();
    if (W.view === 'details') { drawDetails(wrap); window.scrollTo(0, keepY); return; }
    if (W.view === 'rec') { drawRec(wrap, B); window.scrollTo(0, keepY); return; }
    wrap.appendChild(h('p', { cls: 'wm-backrec' }, h('button', { type: 'button', cls: 'wm-fix', text: '← Back to the wine reconciliation', on: { click: function () { W.view = 'rec'; draw(); } } })));
    var file = h('input', { type: 'file', accept: '.xlsx,.xls,.csv', hidden: true, on: { change: function () { if (file.files[0]) importSquare(file.files[0]); file.value = ''; } } });
    wrap.appendChild(h('div', { cls: 'iv-titlebar' }, [
      h('div', null, [h('p', { cls: 'sc-eyebrow' }, h('a', { href: '#inventory', cls: 'iv-back', text: '← Inventory' })), h('h1', { cls: 'sc-week', text: 'Wine list ↔ Square' })]),
      h('div', { cls: 'iv-tools' }, [file,
        h('button', { type: 'button', cls: 'ed-btn small' + (sq ? '' : ' pr-accent'), text: sq ? 'New Square export' : 'Load Square export', on: { click: function () { file.click(); } } }),
        sq ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Square changes (CSV)', title: 'Renames, prices, wines to add and items to archive', on: { click: function () { download(B); } } }) : null,
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Print', on: { click: function () { window.print(); } } })
      ])
    ]));
    if (W.missing) wrap.appendChild(h('p', { cls: 'wm-note', text: 'One-time setup: run supabase/wine-match.sql in Supabase so matches are shared. Until then they’re kept on this computer only.' }));
    var drop = h('div', { cls: 'wm-drop' + (sq ? ' small' : '') }, sq ? [
      h('span', { text: 'Square items from ' + sq.file + ' · loaded ' + new Date(sq.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + (sq.by ? ' by ' + sq.by : '') + ' · ' + B.S.length + ' wines. Drop a newer export here after changing Square.' })
    ] : [
      h('b', { text: 'Drop Square’s item export here' }),
      h('span', { text: 'In Square: Items → Item library → Actions → Export library (Excel or CSV). Only the wines are kept.' })
    ]);
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
    drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('over'); var f = e.dataTransfer.files[0]; if (f) importSquare(f); });
    drop.addEventListener('click', function () { file.click(); });
    wrap.appendChild(drop);
    if (!B.L.length) {
      wrap.appendChild(h('p', { cls: 'sc-empty', text: 'Loading the wine list…' }));
      W.tries = (W.tries || 0) + 1; if (W.tries < 20) setTimeout(function () { if (W.el && W.el.isConnected && W.el.querySelector('.wm')) draw(); }, 800);
      return;
    }
    W.tries = 0;

    var nMiss = B.rows.filter(function (r) { return r.flags.some(function (f) { return f.k === 'miss'; }); }).length;
    var nPrice = B.rows.filter(function (r) { return r.flags.some(function (f) { return f.k === 'price'; }); }).length;
    var nName = B.rows.filter(function (r) { return ['bottle', 'glass'].some(function (k) { return r[k] && r[k].s && norm(r[k].s.name) !== norm(r.l.name); }); }).length;
    var nInv = B.rows.filter(function (r) { return r.inv.length; }).length;
    wrap.appendChild(h('div', { cls: 'iv-summary' }, [
      W.api.stat('On the wine list', String(B.L.length)),
      W.api.stat('Matched in Square', sq ? (B.rows.length - nMiss) + ' of ' + B.rows.length : '—'),
      W.api.stat('Not in Square', sq ? String(nMiss) : '—'),
      W.api.stat('Price differs', sq ? String(nPrice) : '—'),
      W.api.stat('Name differs', sq ? String(nName) : '—'),
      W.api.stat('Only in Square', sq ? String(B.sqOnly.length) : '—'),
      W.api.stat('Linked to inventory', nInv + ' of ' + B.rows.length)
    ]));
    var invB = invRows(B);
    var counts = { inv: invB.todo.length, look: B.rows.filter(function (r) { return !r.ok; }).length, all: B.rows.length, miss: nMiss, price: nPrice, sqonly: B.sqOnly.length, invonly: B.invOnly.length };
    wrap.appendChild(h('div', { cls: 'iv-subtabs', role: 'tablist' }, VIEWS.map(function (v) {
      return h('button', { type: 'button', role: 'tab', 'aria-selected': W.view === v[0] ? 'true' : 'false', on: { click: function () { W.view = v[0]; draw(); } } }, [v[1], h('span', { text: String(counts[v[0]]) })]);
    })));
    var find = h('input', { type: 'search', cls: 'iv-find', placeholder: 'Find a wine…', value: W.q, 'aria-label': 'Find a wine' });
    find.addEventListener('input', function () { W.q = find.value; filterRows(); });
    var sug = B.rows.filter(function (r) { return ['bottle', 'glass'].some(function (k) { return r[k] && r[k].s && !r[k].confirmed; }); });
    wrap.appendChild(h('div', { cls: 'iv-bar' }, [h('div', { cls: 'iv-findwrap' }, [find]),
      sq && sug.length && (W.view === 'all' || W.view === 'look') ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Accept all ' + sug.length + ' suggested matches', title: 'Keep every match the page found (you can still change any of them)', on: { click: function () {
        if (!window.confirm('Keep all ' + sug.length + ' suggested Square matches? Check the ones marked “a guess” first; any match can still be changed.')) return;
        sug.forEach(function (r) { ['bottle', 'glass'].forEach(function (k) { if (r[k] && r[k].s && !r[k].confirmed) pick(r.l.key, k, r[k].s.id); }); }); draw();
      } } }) : null,
      W.view === 'sqonly' || W.view === 'invonly' || W.view === 'inv' ? null : h('span', { cls: 'iv-hint', text: 'Pick the right Square item from the list if the match is wrong. Matches in italics are suggestions until you accept them.' })]));

    if (W.view === 'inv') wrap.appendChild(invNamesView(B, invB));
    else if (W.view === 'sqonly') wrap.appendChild(sqOnlyTable(B));
    else if (W.view === 'invonly') wrap.appendChild(invOnlyTable(B));
    else wrap.appendChild(listTable(B));
    function filterRows() {
      var q = norm(W.q);
      wrap.querySelectorAll('[data-find]').forEach(function (tr) { tr.hidden = !!q && tr.getAttribute('data-find').indexOf(q) < 0; });
      wrap.querySelectorAll('tr.wm-group').forEach(function (g) {   // hide a section heading with nothing left under it
        var n = g.nextElementSibling, any = false;
        while (n && !n.classList.contains('wm-group')) { if (!n.hidden) any = true; n = n.nextElementSibling; }
        g.hidden = !any;
      });
    }
    filterRows();
    window.scrollTo(0, keepY);
  }

  function sqSelect(r, kind, B) {
    var h = W.api.h, cur = r[kind], l = r.l;
    var cands = B.S.filter(function (s) { return kind === 'glass' ? s.kind === 'glass' : s.kind !== 'glass'; })
      .map(function (s) { return { s: s, sc: (kind === 'glass' ? B.score(l.name + ' ' + (l.m.desc || ''), s.name, true) : B.score(l.name, s.name)) - penalty(l, s.name) }; }).sort(function (a, b) { return b.sc - a.sc || a.s.name.localeCompare(b.s.name); });
    var top = cands.slice(0, 8), rest = cands.slice(8).sort(function (a, b) { return a.s.name.localeCompare(b.s.name); });
    function opt(c) { var s = c.s; return h('option', { value: s.id, text: (s.kind === 'glass' ? s.item.replace(/^wine\s*-\s*/i, '') + ' · ' : s.kind === 'half' ? 'Half bottle · ' : '') + s.name + (s.price != null ? '  ' + money(s.price) : '') }); }
    var sel = h('select', { cls: 'wm-sel' + (cur && cur.s && !cur.confirmed ? ' guess' : ''), 'aria-label': 'Square ' + kind + ' for ' + l.name }, [
      h('option', { value: '', text: '— Not in Square —' }),
      h('optgroup', { label: 'Closest' }, top.map(opt)),
      rest.length ? h('optgroup', { label: 'Everything else' }, rest.map(opt)) : null
    ]);
    sel.value = cur && cur.s ? cur.s.id : '';
    sel.addEventListener('change', function () { pick(l.key, kind, sel.value || 'none'); draw(); });
    var p = kind === 'glass' ? l.glass : l.bottle, diff = cur && cur.s && p != null && cur.s.price != null && Math.abs(cur.s.price - p) >= 0.01;
    var ok = cur && cur.s && !cur.confirmed ? h('button', { type: 'button', cls: 'wm-ok', title: 'This match is right', text: '✓', on: { click: function () { pick(l.key, kind, cur.s.id); draw(); } } }) : null;
    return h('div', { cls: 'wm-sq' }, [h('div', { cls: 'wm-selrow' }, [sel, ok]), cur && cur.s ? h('small', { cls: diff ? 'iv-warn' : '', text: 'Square ' + money(cur.s.price) + (diff ? ' · list ' + money(p) : '') }) : null]);
  }
  function invCell(r) {
    var h = W.api.h;
    if (r.inv.length) return h('div', null, r.inv.map(function (it) { var oh = W.api.onHandNow(it); return h('div', { cls: 'wm-inv' }, [h('span', { text: it.name }), h('small', { text: oh ? oh.n + ' on hand' : 'not counted' })]); }));
    if (r.invGuess) {
      var it = r.invGuess.it, oh = W.api.onHandNow(it);
      return h('div', { cls: 'wm-inv guess' }, [h('span', { text: it.name }), h('small', { text: (oh ? oh.n + ' on hand · ' : '') + 'same wine?' }),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Link', title: 'Link this inventory item to the wine on the list (used by the count sheet and cost %)', on: { click: function () { linkInv(it, r.l.m); } } })]);
    }
    return h('small', { cls: 'iv-muted', text: 'Not in the inventory' });
  }
  function linkInv(it, m) {
    var refs = Array.isArray(it.menu_refs) ? it.menu_refs.slice() : [];
    if (!refs.some(function (x) { return x.tab === m.tab && x.name === m.name && (x.desc || '') === (m.desc || ''); })) refs.push({ tab: m.tab, name: m.name, desc: m.desc || '' });
    it.menu_refs = refs;
    W.api.saveItems([it]).then(function () { W.api.status('Linked ' + it.name + ' to ' + m.name + '.', 'ok'); draw(); }, function (e) { W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t link it. Run supabase/inventory-costing.sql if you haven’t.', 'err'); });
  }
  function listTable(B) {
    var h = W.api.h, sq = W.data.square;
    var rows = B.rows.filter(function (r) {
      if (W.view === 'look') return !r.ok;
      if (W.view === 'miss') return r.flags.some(function (f) { return f.k === 'miss'; });
      if (W.view === 'price') return r.flags.some(function (f) { return f.k === 'price'; });
      return true;
    });
    if (!rows.length) return h('p', { cls: 'sc-empty', text: W.view === 'look' ? 'Every wine on the list matches Square and the inventory.' : 'Nothing here.' });
    var groups = []; rows.forEach(function (r) { var g = groups.filter(function (x) { return x.t === r.l.group; })[0]; if (!g) groups.push(g = { t: r.l.group, rows: [] }); g.rows.push(r); });
    return h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, [
      h('thead', null, h('tr', null, [h('th', { text: 'On the wine list' }), h('th', { cls: 'r', text: 'Glass / bottle' }), h('th', { text: 'Inventory' }), sq ? h('th', { text: 'Square bottle' }) : null, sq ? h('th', { text: 'Square glass' }) : null, h('th', { text: 'What’s different' })])),
      h('tbody', null, [].concat.apply([], groups.map(function (g) {
        return [h('tr', { cls: 'wm-group' }, h('td', { colspan: sq ? 6 : 4, text: g.t || 'Wine' }))].concat(g.rows.map(function (r) {
          var l = r.l, find = norm([l.name, r.bottle && r.bottle.s && r.bottle.s.name, r.glass && r.glass.s && r.glass.s.name, r.inv.map(function (x) { return x.name; }).join(' ')].join(' '));
          return h('tr', { 'data-find': find, cls: r.ok ? 'wm-ok-row' : '' }, [
            h('td', null, [h('b', { text: l.name }), l.m.desc ? h('small', { text: l.m.desc }) : null]),
            h('td', { cls: 'r nowrap', text: [l.glass != null ? money(l.glass) + ' gl' : '', l.bottle != null ? money(l.bottle) + (l.half ? ' ½ btl' : ' btl') : ''].filter(Boolean).join(' · ') }),
            h('td', null, invCell(r)),
            sq ? h('td', null, l.glassOnly ? h('small', { cls: 'iv-muted', text: 'by the glass only' }) : sqSelect(r, 'bottle', B)) : null,
            sq ? h('td', null, l.glass != null ? sqSelect(r, 'glass', B) : h('small', { cls: 'iv-muted', text: '—' })) : null,
            h('td', null, r.flags.length ? h('ul', { cls: 'wm-flags' }, r.flags.map(function (f) { return h('li', { cls: 'wm-f-' + f.k, text: f.t }); })) : h('span', { cls: 'wm-good', text: 'Matches' }))
          ]);
        }));
      })))
    ]));
  }
  /* ---------- Inventory names: make each wine's inventory name (and so its vintage) the name on the wine list ---------- */
  // one row per wine on the list: its inventory item (linked, picked by hand, or the closest guess) and whether the name differs
  function invRows(B) {
    var INV = wineItems(), byId = {}, picks = (W.data && W.data.invPick) || {}, used = {};
    INV.forEach(function (it) { byId[it.id] = it; });
    var rows = B.rows.map(function (r) {
      var p = picks[r.l.key], it = null, how = '';
      if (p === 'none') how = 'none';
      else if (p && byId[p]) { it = byId[p]; how = 'picked'; }
      else if (r.inv.length) { it = r.inv[0]; how = 'linked'; }
      else if (r.invGuess) { it = r.invGuess.it; how = r.invGuess.sc >= 0.75 ? 'close' : 'guess'; }
      if (it) used[it.id] = (used[it.id] || 0) + 1;
      return { r: r, l: r.l, it: it, how: how, extra: r.inv.slice(1) };
    });
    rows.forEach(function (x) {
      x.same = !!x.it && norm(x.it.name) === norm(x.l.name);
      x.waiting = !!(x.it && x.it.replaces);                       // a new vintage waiting keeps its own (newer) name
      x.dup = !!x.it && used[x.it.id] > 1;
      var vl = vintage(x.l.name), vi = x.it ? vintage(x.it.name) : '';
      x.vint = x.it && vl !== vi ? (vi ? vi + ' → ' + (vl || 'no vintage') : 'add ' + vl) : '';
    });
    return { all: rows, todo: rows.filter(function (x) { return x.it && !x.same && !x.waiting; }), none: rows.filter(function (x) { return !x.it; }), done: rows.filter(function (x) { return x.same; }) };
  }
  function invTicked(x) { var t = W.invTick[x.l.key]; return t == null ? (x.how === 'linked' || x.how === 'picked' || x.how === 'close') && !x.dup : t; }
  function invPickSel(x) {
    var h = W.api.h, B = W._B, INV = wineItems().slice().sort(function (a, b) { return B.score(x.l.name, b.name) - B.score(x.l.name, a.name) || a.name.localeCompare(b.name); });
    var top = INV.slice(0, 8), rest = INV.slice(8).sort(function (a, b) { return a.name.localeCompare(b.name); });
    function opt(it) { var oh = W.api.onHandNow(it); return h('option', { value: it.id, text: it.name + (oh ? '  (' + oh.n + ' on hand)' : '') }); }
    var sel = h('select', { cls: 'wm-sel' + (x.how === 'guess' || x.how === 'close' ? ' guess' : ''), 'aria-label': 'Inventory item for ' + x.l.name }, [
      h('option', { value: 'none', text: '— Not in the inventory —' }), h('optgroup', { label: 'Closest' }, top.map(opt)), rest.length ? h('optgroup', { label: 'Every wine' }, rest.map(opt)) : null]);
    sel.value = x.it ? x.it.id : 'none';
    sel.addEventListener('change', function () { W.data.invPick = W.data.invPick || {}; W.data.invPick[x.l.key] = sel.value; delete W.invTick[x.l.key]; save(); draw(); });
    return sel;
  }
  function renameInv(list) {
    if (!list.length) return;
    var items = list.map(function (x) {
      var it = x.it, m = x.l.m, refs = Array.isArray(it.menu_refs) ? it.menu_refs.slice() : [];
      if (!refs.some(function (y) { return y.tab === m.tab && y.name === m.name && (y.desc || '') === (m.desc || ''); })) refs.push({ tab: m.tab, name: m.name, desc: m.desc || '' });
      return { it: it, name: x.l.name, refs: refs, old: it.name, oldRefs: it.menu_refs };
    });
    items.forEach(function (y) { y.it.name = y.name; y.it.menu_refs = y.refs; });
    W.api.saveItems(items.map(function (y) { return y.it; })).then(function () {
      W.api.status(items.length + ' inventory name' + (items.length === 1 ? '' : 's') + ' changed to the wine list.', 'ok'); draw();
    }, function (e) {
      items.forEach(function (y) { y.it.name = y.old; y.it.menu_refs = y.oldRefs; });   // nothing saved: put the names back on screen
      W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t rename them. Check your connection and try again.', 'err'); draw();
    });
  }
  // "Fix name": one correct name for the wine, saved on the menu (published to the website) and on the inventory item.
  // Inventory items linked to the old menu name are moved to the new one, and this page's saved matches follow it.
  function fixName(x, to) {
    to = String(to || '').trim().replace(/\s+/g, ' ');
    if (!to) { W.api.status('Type the wine’s name.', 'err'); return; }
    var m = x.l.m, from = m.name, desc = m.desc || '', menuToo = to !== from;
    if (menuToo && !W.api.canEditMenu()) { W.api.status('Your role can’t change the menu. Ask a manager to fix the name on the wine list.', 'err'); return; }
    var what = menuToo ? (x.it && x.it.name !== to ? 'the wine list (live on the website) and the inventory' : 'the wine list (live on the website)') : 'the inventory';
    if (!window.confirm('Change the name on ' + what + ' to:\n\n' + to)) return;
    W.api.status('Saving…');
    (menuToo ? W.api.renameMenuItem({ tab: m.tab, name: from, desc: desc, to: to }) : Promise.resolve(true)).then(function (ok) {
      if (!ok) { W.api.status('Couldn’t change the name on the menu. Check your connection and try again.', 'err'); return null; }
      var list = [], same = function (r) { return r.tab === m.tab && r.name === from && (r.desc || '') === desc; };
      if (menuToo) wineItems().forEach(function (it) {   // keep every inventory link pointing at the wine's new name
        var refs = Array.isArray(it.menu_refs) ? it.menu_refs : [];
        if (refs.some(same)) { it.menu_refs = refs.map(function (r) { return same(r) ? { tab: m.tab, name: to, desc: desc } : r; }); list.push(it); }
      });
      if (x.it) {
        var refs = Array.isArray(x.it.menu_refs) ? x.it.menu_refs.slice() : [];
        if (!refs.some(function (r) { return r.tab === m.tab && r.name === to && (r.desc || '') === desc; })) refs.push({ tab: m.tab, name: to, desc: desc });
        x.it.menu_refs = refs; x.it.name = to;
        if (list.indexOf(x.it) < 0) list.push(x.it);
      }
      if (menuToo) {   // this page's saved matches are keyed by the menu name: move them along
        var nk = norm(to) + '|' + norm(desc), ok2 = x.l.key;
        ['picks', 'invPick'].forEach(function (k) { var o = W.data[k]; if (o && o[ok2] != null) { o[nk] = o[ok2]; delete o[ok2]; } });
        if (W.invTick[ok2] != null) { W.invTick[nk] = W.invTick[ok2]; delete W.invTick[ok2]; }
        save();
      }
      W.editKey = null;
      return (list.length ? W.api.saveItems(list) : Promise.resolve()).then(function () {
        W.api.status('Saved: “' + to + '”' + (menuToo ? ' is on the wine list' + (x.it ? ' and in the inventory.' : '.') : ' in the inventory.'), 'ok'); draw();
      });
    }).catch(function (e) { W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save the inventory name. Try again.', 'err'); draw(); });
  }
  // the wine-list column: the name, and a "Fix name" editor that writes one name to both places
  function nameCell(x) {
    var h = W.api.h;
    if (W.editKey !== x.l.key) return h('td', null, [h('b', { text: x.l.name }), h('small', { text: x.l.group }),
      h('button', { type: 'button', cls: 'wm-fix', text: 'Fix name', title: 'Type the correct name once: it’s saved on the wine list and on the inventory item', on: { click: function () { W.editKey = x.l.key; draw(); } } })]);
    var inp = h('textarea', { cls: 'wm-fixinp', rows: '2', 'aria-label': 'Correct name for ' + x.l.name });
    inp.value = x.it && x.it.name !== x.l.name && W.fixFrom === 'inv' ? x.it.name : x.l.name;
    setTimeout(function () { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }, 0);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); fixName(x, inp.value); } if (e.key === 'Escape') { W.editKey = null; draw(); } });
    return h('td', { cls: 'wm-fixcell' }, [inp,
      h('small', { text: 'Vintage first, as on the wine list. Saved on the wine list (the website)' + (x.it ? ' and on the inventory item “' + x.it.name + '”.' : '.') }),
      h('div', { cls: 'wm-fixbtns' }, [
        h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: x.it ? 'Save to the menu and inventory' : 'Save to the menu', on: { click: function () { fixName(x, inp.value); } } }),
        x.it && x.it.name !== x.l.name ? h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Start from the inventory name', on: { click: function () { inp.value = x.it.name; inp.focus(); } } }) : null,
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Cancel', on: { click: function () { W.editKey = null; draw(); } } })])]);
  }
  function invNamesView(B, IB) {
    var h = W.api.h; W._B = B;
    var tick = IB.todo.filter(invTicked);
    var kids = [h('p', { cls: 'iv-hint wm-lead', text: 'Each wine on the list next to its inventory item. Ticked rows get the wine list’s name, vintage included; counts and history stay with the item. Pick a different inventory item if the match is wrong. Italic matches are guesses: check them before ticking. If the wine list’s name is wrong too, click Fix name and type it once: it’s saved on the menu and the inventory item together.' })];
    kids.push(h('div', { cls: 'iv-bar' }, [
      h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Rename ' + tick.length + ' ticked to the wine list', disabled: tick.length ? null : true, on: { click: function () {
        var t = IB.todo.filter(invTicked); if (!t.length) return;
        if (!window.confirm('Rename ' + t.length + ' inventory item' + (t.length === 1 ? '' : 's') + ' to the names on the wine list?')) return;
        renameInv(t);
      } } }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Tick all', on: { click: function () { IB.todo.forEach(function (x) { W.invTick[x.l.key] = true; }); draw(); } } }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Untick all', on: { click: function () { IB.todo.forEach(function (x) { W.invTick[x.l.key] = false; }); draw(); } } }),
      h('span', { cls: 'iv-hint', text: IB.done.length + ' already match · ' + IB.todo.length + ' differ · ' + IB.none.length + ' not found in the inventory' })]));
    if (!IB.todo.length) kids.push(h('p', { cls: 'sc-empty', text: 'Every wine in the inventory already has its wine-list name.' }));
    else kids.push(h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, [
      h('thead', null, h('tr', null, [h('th', { text: '' }), h('th', { text: 'Inventory item now' }), h('th', { text: 'Name on the wine list' }), h('th', { text: 'Vintage' }), h('th', { cls: 'r', text: 'On hand' })])),
      h('tbody', null, IB.todo.map(function (x) {
        var cb = h('input', { type: 'checkbox', 'aria-label': 'Rename ' + x.it.name });
        cb.checked = invTicked(x);
        cb.addEventListener('change', function () { W.invTick[x.l.key] = cb.checked; draw(); });
        var oh = W.api.onHandNow(x.it);
        return h('tr', { 'data-find': norm(x.it.name + ' ' + x.l.name) }, [
          h('td', null, cb),
          h('td', null, [invPickSel(x), h('small', { text: x.how === 'linked' ? 'linked to this wine' : x.how === 'picked' ? 'picked by hand' : x.how === 'close' ? 'close match' : 'a guess: check it' }),
            x.dup ? h('small', { cls: 'iv-warn', text: 'Also matched to another wine on the list' }) : null,
            x.extra.length ? h('small', { cls: 'iv-warn', text: 'Also linked: ' + x.extra.map(function (e) { return e.name; }).join(', ') }) : null]),
          nameCell(x),
          h('td', { cls: 'nowrap' + (x.vint ? ' iv-warn' : ''), text: x.vint || 'same' }),
          h('td', { cls: 'r', text: oh ? String(oh.n) : '—' })
        ]);
      }))
    ])));
    if (IB.done.length) kids.push(h('div', null, [
      h('button', { type: 'button', cls: 'wm-fold', 'aria-expanded': W.showDone ? 'true' : 'false', text: (W.showDone ? '▾ ' : '▸ ') + IB.done.length + ' already have the wine list’s name', on: { click: function () { W.showDone = !W.showDone; draw(); } } }),
      W.showDone ? h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, h('tbody', null, IB.done.map(function (x) {
        var oh = W.api.onHandNow(x.it);
        return h('tr', { 'data-find': norm(x.l.name) }, [nameCell(x), h('td', { cls: 'r', text: oh ? oh.n + ' on hand' : '' })]);
      })))) : null]));
    var waiting = IB.all.filter(function (x) { return x.waiting && !x.same; });
    if (waiting.length) kids.push(h('p', { cls: 'iv-hint wm-lead', text: 'Left alone (new vintage waiting to take over): ' + waiting.map(function (x) { return x.it.name; }).join(', ') + '.' }));
    if (IB.none.length) kids.push(h('div', null, [h('h3', { cls: 'wm-h3', text: 'On the wine list, not found in the inventory (' + IB.none.length + ')' }),
      h('p', { cls: 'iv-hint wm-lead', text: 'Pick the inventory item if it’s there under another name, or add the wine on the Beverages page.' }),
      h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, h('tbody', null, IB.none.map(function (x) {
        return h('tr', { 'data-find': norm(x.l.name) }, [nameCell(x), h('td', null, invPickSel(x))]);
      }))))]));
    return h('div', null, kids);
  }

  /* ---------- Wine reconciliation (the page's main view): every wine in the inventory, its wine-list name, its Square name ----------
   * Four steps per wine, shown as a strip on the left and summed in the progress bar:
   *   1 Menu   linked to a wine on the wine list (or marked "not on the wine list")
   *   2 Name   the inventory name is the wine list's name, vintage included
   *   3 Square its Square item is confirmed (filled in later, from a Square export)
   *   4 Bin    its bin number (filled in later, with the new bin system) */
  var STEPS = [['menu', 'Menu'], ['name', 'Name'], ['square', 'Square'], ['bin', 'Bin']];
  function recRows(B) {
    var C = window.EdenCosting, menuAll = C ? C.menuList(W.api.menu()) : [], notOn = (W.data && W.data.notOnMenu) || {}, picks = (W.data && W.data.picks) || {};
    var byKey = {}; B.L.forEach(function (l) { byKey[l.m.tab + '|' + l.m.name + '|' + (l.m.desc || '')] = l; });
    var rowOf = {}; B.rows.forEach(function (r) { rowOf[r.l.key] = r; });
    var claimed = {};
    var rows = wineItems().map(function (it) {
      var links = (C ? C.linksFor(it, menuAll) : []).map(function (m) { return byKey[m.tab + '|' + m.name + '|' + (m.desc || '')]; }).filter(Boolean);
      links.forEach(function (l) { claimed[l.key] = (claimed[l.key] || []).concat([it]); });
      return { it: it, l: links[0] || null, more: links.slice(1), not: !!notOn[it.id], oh: W.api.onHandNow(it) };
    });
    // a suggestion for unlinked wines: the closest wine on the list that no other inventory item has
    var pairs = [];
    rows.forEach(function (x, i) { if (x.l || x.not) return; B.L.forEach(function (l) { if (claimed[l.key]) return; var sc = B.score(x.it.name, l.name) - penalty(l, x.it.name); if (sc >= MIN) pairs.push({ sc: sc, i: i, l: l }); }); });
    var took = {};
    pairs.sort(function (a, b) { return b.sc - a.sc; }).forEach(function (p) { var x = rows[p.i]; if (x.sug || took[p.l.key]) return; x.sug = p.l; x.sugSc = p.sc; took[p.l.key] = 1; });
    rows.forEach(function (x) {
      var r = x.l ? rowOf[x.l.key] : null, pk = x.l ? picks[x.l.key] || {} : {};
      x.sq = r && r.bottle && r.bottle.s ? r.bottle.s : r && r.glass && r.glass.s ? r.glass.s : null;
      x.sqOk = !!(x.l && (pk.bottle && pk.bottle !== 'none' || pk.glass && pk.glass !== 'none'));
      x.shared = x.l ? (claimed[x.l.key] || []).filter(function (o) { return o !== x.it; }) : [];
      x.done = {
        menu: !!x.l || x.not,
        name: x.not || (!!x.l && norm(x.it.name) === norm(x.l.name)),
        square: !x.not && x.sqOk,
        bin: !!(x.it.bin || x.it.bin_no)
      };
      x.n = STEPS.filter(function (s) { return x.done[s[0]]; }).length;
    });
    return rows.sort(function (a, b) { return String(a.it.section || '').localeCompare(String(b.it.section || '')) || a.it.name.localeCompare(b.it.name); });
  }
  function setMenuLink(x, l) {
    var it = x.it;
    W.data.notOnMenu = W.data.notOnMenu || {};
    if (l === 'not') { it.menu_refs = []; W.data.notOnMenu[it.id] = 1; }
    else if (l === null) { it.menu_refs = []; delete W.data.notOnMenu[it.id]; }
    else { it.menu_refs = [{ tab: l.m.tab, name: l.m.name, desc: l.m.desc || '' }]; delete W.data.notOnMenu[it.id]; }
    save(); W.openId = null; W.ddq = '';
    W.api.saveItems([it]).then(function () {
      W.api.status(l === 'not' ? it.name + ': marked not on the wine list.' : l === null ? 'Link removed.' : 'Linked ' + it.name + ' to the wine list.', 'ok'); draw();
    }, function (e) { W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save the link. Run supabase/inventory-costing.sql if you haven’t, then try again.', 'err'); draw(); });
  }
  function useMenuName(x) {
    var it = x.it, old = it.name; it.name = x.l.name;
    W.api.saveItems([it]).then(function () { W.api.status('Renamed to “' + it.name + '”.', 'ok'); draw(); }, function (e) { it.name = old; W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t rename it. Try again.', 'err'); draw(); });
  }
  function stepStrip(x) {
    var h = W.api.h;
    return h('div', { cls: 'wm-steps', title: STEPS.map(function (s) { return s[1] + ': ' + (x.done[s[0]] ? 'done' : 'to do'); }).join(' · '), 'aria-label': x.n + ' of 4 steps done' }, [
      h('div', { cls: 'wm-segs' }, STEPS.map(function (s) { return h('span', { cls: 'wm-seg' + (x.done[s[0]] ? ' on' : '') + (s[0] === 'square' || s[0] === 'bin' ? ' later' : '') }); })),
      h('small', { text: x.n === 4 ? 'Done' : x.n + ' of 4' })]);
  }
  /* ---------- wine details: grape, appellation, country and section (style) ----------
   * data/wine-facts.json holds checked corrections for wines on the list ("menu", by exact name) and details for wines
   * that aren't on it ("more"). "Check wine details" lists the corrections to apply; "Add to the wine list" starts from
   * the closest known wine, or from what the name says (grape and region words). */
  function loadFacts() {
    if (W.facts || W.factsLoading) return;
    W.factsLoading = true;
    fetch('data/wine-facts.json?v=20261204a').then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { W.facts = j || { menu: [], more: [] }; W.factsLoading = false; draw(); }, function () { W.facts = { menu: [], more: [] }; W.factsLoading = false; });
  }
  // every wine on the menu with all its fields (menuList keeps only names and prices)
  function menuWines() {
    var C = window.EdenCosting, out = [];
    ((W.api.menu() || {}).tabs || []).forEach(function (t) {
      if (!C || C.kindOf({ tab: t.id, tabLabel: t.label || '', group: '' }) !== 'wine') return;
      (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (it && it.name) out.push({ tab: t.id, gid: g.id, section: g.title || '', it: it }); }); });
    });
    return out;
  }
  var GRAPE_WORDS = [['cabernet franc', 'Cabernet Franc'], ['cab franc', 'Cabernet Franc'], ['cabernet sauvignon', 'Cabernet Sauvignon'], ['cab sauv', 'Cabernet Sauvignon'], ['pinot noir', 'Pinot Noir'], ['pinot gris', 'Pinot Gris'], ['pinot grigio', 'Pinot Gris'], ['pinot blanc', 'Pinot Blanc'], ['pinot bianco', 'Pinot Blanc'], ['weissburgunder', 'Pinot Blanc'], ['sauvignon blanc', 'Sauvignon Blanc'], ['sauv blanc', 'Sauvignon Blanc'], ['chardonnay', 'Chardonnay'], ['riesling', 'Riesling'], ['gewurztraminer', 'Gewürztraminer'], ['gruner', 'Grüner Veltliner'], ['chenin', 'Chenin Blanc'], ['viognier', 'Viognier'], ['merlot', 'Merlot'], ['syrah', 'Syrah'], ['shiraz', 'Syrah'], ['malbec', 'Malbec'], ['zinfandel', 'Zinfandel'], ['blaufrankisch', 'Blaufränkisch'], ['lemberger', 'Blaufränkisch'], ['gamay', 'Gamay'], ['nebbiolo', 'Nebbiolo'], ['barolo', 'Nebbiolo'], ['barbaresco', 'Nebbiolo'], ['barbera', 'Barbera'], ['sangiovese', 'Sangiovese'], ['chianti', 'Sangiovese'], ['montepulciano', 'Montepulciano'], ['tempranillo', 'Tempranillo'], ['garnacha', 'Garnacha'], ['grenache', 'Grenache'], ['saperavi', 'Saperavi'], ['rkatsiteli', 'Rkatsiteli'], ['vidal', 'Vidal Blanc'], ['vermentino', 'Vermentino'], ['friulano', 'Friulano'], ['ribolla', 'Ribolla Gialla'], ['albarino', 'Albariño'], ['catawba', 'Catawba'], ['la crescent', 'La Crescent'], ['aligote', 'Aligoté'], ['sancerre', 'Sauvignon Blanc'], ['chablis', 'Chardonnay'], ['champagne', 'Champagne Blend'], ['bordeaux', 'Bordeaux Blend'], ['meritage', 'Red Blend'], ['port', 'Port'], ['lambrusco', 'Lambrusco']];
  var PLACE_WORDS = [['seneca lake', 'Seneca Lake, New York', 'United States'], ['cayuga lake', 'Cayuga Lake, New York', 'United States'], ['keuka', 'Finger Lakes, New York', 'United States'], ['finger lakes', 'Finger Lakes, New York', 'United States'], ['north fork', 'North Fork of Long Island, New York', 'United States'], ['hamptons', 'The Hamptons, New York', 'United States'], ['long island', 'Long Island, New York', 'United States'], ['hudson', 'Hudson River Region, New York', 'United States'], ['napa', 'Napa Valley, California', 'United States'], ['sonoma', 'Sonoma County, California', 'United States'], ['russian river', 'Russian River Valley, California', 'United States'], ['dry creek', 'Dry Creek Valley, California', 'United States'], ['willamette', 'Willamette Valley, Oregon', 'United States'], ['wahluke', 'Wahluke Slope, Washington', 'United States'], ['champagne', 'Champagne, France', 'France'], ['bordeaux', 'Bordeaux, France', 'France'], ['pauillac', 'Bordeaux, France', 'France'], ['margaux', 'Bordeaux, France', 'France'], ['saint estephe', 'Bordeaux, France', 'France'], ['saint julien', 'Bordeaux, France', 'France'], ['pomerol', 'Bordeaux, France', 'France'], ['burgundy', 'Burgundy, France', 'France'], ['bourgogne', 'Burgundy, France', 'France'], ['pommard', 'Burgundy, France', 'France'], ['sancerre', 'Sancerre, Loire, France', 'France'], ['chinon', 'Loire, France', 'France'], ['vouvray', 'Loire, France', 'France'], ['rhone', 'Rhône, France', 'France'], ['beaujolais', 'Beaujolais, France', 'France'], ['rioja', 'Rioja, Spain', 'Spain'], ['priorat', 'Priorat, Catalonia, Spain', 'Spain'], ['txakolina', 'País Vasco, Spain', 'Spain'], ['navarra', 'Navarra, Spain', 'Spain'], ['mosel', 'Mosel, Germany', 'Germany'], ['piedmont', 'Piedmont, Italy', 'Italy'], ['langhe', 'Piedmont, Italy', 'Italy'], ['barolo', 'Piedmont, Italy', 'Italy'], ['tuscany', 'Tuscany, Italy', 'Italy'], ['toscana', 'Tuscany, Italy', 'Italy'], ['chianti', 'Tuscany, Italy', 'Italy'], ['etna', 'Sicily, Italy', 'Italy'], ['sicily', 'Sicily, Italy', 'Italy'], ['abruzzo', 'Abruzzo, Italy', 'Italy'], ['mendoza', 'Mendoza, Argentina', 'Argentina'], ['marlborough', 'Marlborough, New Zealand', 'New Zealand'], ['adelaide', 'Adelaide Hills, South Australia, Australia', 'Australia'], ['porto', 'Porto and Douro, Portugal', 'Portugal']];
  // what to suggest for a wine that isn't on the list: the closest known wine, else what its name says
  function suggestDetails(name) {
    var B = W._B, best = null;
    function consider(n, d) { if (!B) return; var sc = B.score(name, n); if (sc >= 0.6 && (!best || sc > best.sc)) best = { sc: sc, n: n, d: d }; }
    ((W.facts && W.facts.more) || []).forEach(function (f) { consider(f.n, { grape: f.g, appellation: f.a, country: f.c, section: f.s, check: f.check }); });
    menuWines().forEach(function (w) { consider(w.it.name, { grape: w.it.grape, appellation: w.it.appellation, country: w.it.country, section: w.section }); });
    if (best) return Object.assign({ from: best.n }, best.d);
    var t = ' ' + norm(name) + ' ', d = { from: '' };
    GRAPE_WORDS.some(function (g) { if (t.indexOf(' ' + g[0] + ' ') >= 0) { d.grape = g[1]; return true; } return false; });
    PLACE_WORDS.some(function (p) { if (t.indexOf(' ' + p[0] + ' ') >= 0) { d.appellation = p[1]; d.country = p[2]; return true; } return false; });
    return d;
  }
  // corrections waiting on the menu: one line per field that differs
  function detailChanges() {
    var secs = wineSections(), by = {};
    menuWines().forEach(function (w) { by[w.it.name] = w; });
    var out = [];
    ((W.facts && W.facts.menu) || []).forEach(function (f) {
      var w = by[f.n]; if (!w) return;
      var ch = [];
      [['g', 'grape', 'Grape'], ['a', 'appellation', 'Appellation'], ['c', 'country', 'Country']].forEach(function (k) {
        if (f[k[0]] != null && String(w.it[k[1]] || '') !== f[k[0]]) ch.push({ key: k[1], label: k[2], from: w.it[k[1]] || '', to: f[k[0]] });
      });
      if (f.s && norm(w.section) !== norm(f.s)) { var to = secs.filter(function (x) { return norm(x.title) === norm(f.s); })[0]; if (to) ch.push({ key: 'section', label: 'Section', from: w.section, to: to.title, gid: to.gid }); }
      if (ch.length || f.note) out.push({ w: w, f: f, ch: ch, id: f.n });
    });
    return out;
  }
  function detTicked(x) { var t = W.detTick[x.id]; return t == null ? !x.f.check && x.ch.length > 0 : t; }
  function applyDetails(list) {
    if (!W.api.canEditMenu()) { W.api.status('Your role can’t change the menu. Ask a manager to apply these.', 'err'); return; }
    var i = 0, done = 0;
    (function next() {
      if (i >= list.length) { W.api.status(done + ' wine' + (done === 1 ? '' : 's') + ' updated on the wine list.', done === list.length ? 'ok' : 'err'); draw(); return; }
      var x = list[i++], set = {}, toGid = null;
      x.ch.forEach(function (c) { if (c.key === 'section') toGid = c.gid; else set[c.key] = c.to; });
      W.api.status('Updating ' + i + ' of ' + list.length + '…');
      W.api.updateMenuItem({ tab: x.w.tab, name: x.w.it.name, desc: x.w.it.desc || '', set: set, toGid: toGid }).then(function (ok) { if (ok) { done++; delete W.detTick[x.id]; } next(); }, next);
    })();
  }
  function drawDetails(wrap) {
    var h = W.api.h;
    wrap.appendChild(h('div', { cls: 'iv-titlebar' }, [
      h('div', null, [h('p', { cls: 'sc-eyebrow' }, h('button', { type: 'button', cls: 'wm-fix', text: '← Wine reconciliation', on: { click: function () { W.view = 'rec'; draw(); } } })), h('h1', { cls: 'sc-week', text: 'Check wine details' })])]));
    if (!W.facts) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'Loading…' })); loadFacts(); return; }
    var all = detailChanges(), fix = all.filter(function (x) { return x.ch.length; }), notes = all.filter(function (x) { return !x.ch.length; });
    var tick = fix.filter(detTicked);
    wrap.appendChild(h('p', { cls: 'iv-hint wm-lead', text: 'Every wine on the list was checked for its grape, appellation (region), country and section. These are the ones that look wrong or out of date. Ticked rows are applied to the wine list, live on the website. Rows marked “check the label” are unticked: confirm them first.' }));
    if (!fix.length && !notes.length) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'Every wine’s grape, appellation, country and section look right.' })); return; }
    wrap.appendChild(h('div', { cls: 'iv-bar' }, [
      h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Apply ' + tick.length + ' ticked to the wine list', disabled: tick.length ? null : true, on: { click: function () {
        var t = fix.filter(detTicked); if (!t.length) return;
        if (!window.confirm('Update ' + t.length + ' wine' + (t.length === 1 ? '' : 's') + ' on the wine list? It’s published to the website.')) return;
        applyDetails(t);
      } } }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Tick all', on: { click: function () { fix.forEach(function (x) { W.detTick[x.id] = true; }); draw(); } } }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Untick all', on: { click: function () { fix.forEach(function (x) { W.detTick[x.id] = false; }); draw(); } } }),
      h('span', { cls: 'iv-hint', text: fix.length + (fix.length === 1 ? ' wine' : ' wines') + ' to correct · ' + notes.length + (notes.length === 1 ? ' name' : ' names') + ' to look at' })]));
    if (fix.length) wrap.appendChild(h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, [
      h('thead', null, h('tr', null, [h('th', { text: '' }), h('th', { text: 'Wine on the list' }), h('th', { text: 'Now' }), h('th', { text: 'Change to' })])),
      h('tbody', null, fix.map(function (x) {
        var cb = h('input', { type: 'checkbox', 'aria-label': 'Apply to ' + x.w.it.name }); cb.checked = detTicked(x);
        cb.addEventListener('change', function () { W.detTick[x.id] = cb.checked; draw(); });
        return h('tr', null, [h('td', null, cb),
          h('td', null, [h('b', { text: x.w.it.name }), h('small', { text: x.w.section }), x.f.check ? h('small', { cls: 'iv-warn', text: 'Check the label' }) : null, x.f.note ? h('small', { text: x.f.note }) : null, x.f.why ? h('small', { text: x.f.why }) : null]),
          h('td', null, x.ch.map(function (c) { return h('div', { cls: 'wm-detl' }, [h('small', { text: c.label }), h('span', { cls: 'wm-was', text: c.from || '(blank)' })]); })),
          h('td', null, x.ch.map(function (c) { return h('div', { cls: 'wm-detl' }, [h('small', { text: c.label }), h('b', { text: c.to })]); }))]);
      }))]))); 
    if (notes.length) wrap.appendChild(h('div', null, [h('h3', { cls: 'wm-h3', text: 'Names to look at (' + notes.length + ')' }),
      h('p', { cls: 'iv-hint wm-lead', text: 'Nothing to apply here: fix these in the Menu editor, or with “Fix both names” on the reconciliation page.' }),
      h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, h('tbody', null, notes.map(function (x) {
        return h('tr', null, [h('td', null, [h('b', { text: x.w.it.name }), h('small', { text: x.w.section })]), h('td', { text: x.f.note })]);
      }))))]));
  }

  // "Add to the wine list": a new wine on the menu (published), linked to this inventory wine in the same step
  function wineSections() {
    var C = window.EdenCosting, out = [];
    ((W.api.menu() || {}).tabs || []).forEach(function (t) {
      if (!C || C.kindOf({ tab: t.id, tabLabel: t.label || '', group: '' }) !== 'wine') return;
      (t.groups || []).forEach(function (g) { if (g.id) out.push({ tab: t.id, gid: g.id, title: g.title || 'Wine' }); });
    });
    return out;
  }
  function guessSection(it, secs) {
    var t = norm(it.name + ' ' + (it.section || '')), want =
      /\b(sparkling|brut|cava|champagne|cremant|pet nat|prosecco|bubbly|spumante)\b/.test(t) ? /sparkl/ :
      /\b(port|ice wine|icewine|sauternes|late harvest|dessert)\b/.test(t) ? /dessert/ :
      /\b(rose|rosato)\b/.test(t) ? /ros/ : /\bred\b/.test(norm(it.section || '')) ? /red/ : /\bwhite\b/.test(norm(it.section || '')) ? /white/ :
      /\b(pinot noir|cabernet|cab|merlot|syrah|shiraz|malbec|zinfandel|nebbiolo|barolo|barbaresco|sangiovese|chianti|tempranillo|rioja|gamay|beaujolais|blaufrankisch|lemberger|saperavi|grenache|garnacha|graciano|bordeaux|pomerol|pauillac|margaux|chinon|rosso|tinto|rouge|red blend|meritage|petit verdot|tannat|mencia|cotes du rhone|chateauneuf)\b/.test(t) ? /red/ :
      /\b(riesling|chardonnay|chard|sauvignon blanc|sauv blanc|chenin|gruner|pinot gris|pinot grigio|gewurztraminer|viognier|albarino|vermentino|friulano|ribolla|txakolina|vidal|semillon|muscadet|sancerre|chablis|white blend|aligote|rkatsiteli|la crescent|frontenac gris|scheurebe|xarel)\b/.test(t) ? /white/ : null;
    var hit = want ? secs.filter(function (s) { return want.test(norm(s.title)); })[0] : null;
    return (hit || secs[0] || {}).gid || '';
  }
  function addForm(x) {
    var h = W.api.h, it = x.it, secs = wineSections();
    if (!secs.length) return [h('p', { cls: 'iv-warn', text: 'Couldn’t find the wine list’s sections. Open Menu once, then try again.' }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Cancel', on: { click: function () { W.addId = null; draw(); } } })];
    var d = W.addDraft && W.addDraft.id === it.id ? W.addDraft : null;
    if (!d) {
      var nm = W.ddq && W.ddq.length > 3 ? W.ddq : it.name, sg = suggestDetails(nm);
      var sgSec = sg.section ? secs.filter(function (x) { return norm(x.title) === norm(sg.section); })[0] : null;
      d = W.addDraft = { id: it.id, name: nm, gid: sgSec ? sgSec.gid : guessSection(it, secs), bottle: '', glass: '', grape: sg.grape || '', appellation: sg.appellation || '', country: sg.country || '', from: sg.from || '', check: !!sg.check, guessed: !!(sg.grape || sg.appellation) };
    }
    function fld(label, key, ph, cls) {
      var i = h('input', { type: 'text', cls: 'wm-addin' + (cls ? ' ' + cls : ''), placeholder: ph || '', value: d[key] || '', 'aria-label': label });
      i.addEventListener('input', function () { d[key] = i.value; });
      return h('label', { cls: 'wm-addf' + (cls ? ' ' + cls : '') }, [h('span', { text: label }), i]);
    }
    var sel = h('select', { cls: 'wm-addin', 'aria-label': 'Section' }, secs.map(function (s) { return h('option', { value: s.gid, text: s.title }); }));
    sel.value = d.gid; sel.addEventListener('change', function () { d.gid = sel.value; });
    var nameF = fld('Name on the wine list', 'name', 'Vintage first: 2022 Producer Place Wine', 'wide');
    setTimeout(function () { var n = nameF.querySelector('input'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 0);
    return [h('div', { cls: 'wm-add' }, [
      h('b', { cls: 'wm-addh', text: 'Add to the wine list' }),
      nameF,
      h('label', { cls: 'wm-addf' }, [h('span', { text: 'Section' }), sel]),
      fld('Bottle price', 'bottle', '68'), fld('Glass price', 'glass', 'optional'),
      fld('Grape', 'grape', 'Riesling'), fld('Appellation', 'appellation', 'Finger Lakes, New York'), fld('Country', 'country', 'USA'),
      d.guessed ? h('small', { cls: 'wm-addnote wm-sugnote', text: (d.from ? 'Grape, appellation, country and section suggested from “' + d.from + '”' : 'Grape and region suggested from the name') + (d.check ? ': check them against the label.' : '. Check them against the label.') }) : null,
      h('small', { cls: 'wm-addnote', text: 'It goes live on the website at the end of its section, linked to “' + it.name + '”. Move it or add a description in the Menu editor.' }),
      h('div', { cls: 'wm-fixbtns' }, [
        h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Add to the wine list', on: { click: function () { addToList(x, d); } } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Cancel', on: { click: function () { W.addId = null; W.addDraft = null; draw(); } } })])])];
  }
  function addToList(x, d) {
    var it = x.it, name = String(d.name || '').trim().replace(/\s+/g, ' '), sec = wineSections().filter(function (s) { return s.gid === d.gid; })[0];
    var bottle = String(d.bottle || '').replace(/[$\s]/g, ''), glass = String(d.glass || '').replace(/[$\s]/g, '');
    if (!name) { W.api.status('Type the wine’s name.', 'err'); return; }
    if (!sec) { W.api.status('Pick a section.', 'err'); return; }
    if (!bottle && !glass) { W.api.status('Add a bottle or glass price.', 'err'); return; }
    if (!W.api.canEditMenu()) { W.api.status('Your role can’t change the menu. Ask a manager to add it.', 'err'); return; }
    var dup = (W._B ? W._B.L : []).filter(function (l) { return norm(l.name) === norm(name); })[0];
    if (dup && !window.confirm('“' + dup.name + '” is already on the wine list (' + dup.group + '). Add it again anyway?')) return;
    var item = { name: name, country: String(d.country || '').trim(), appellation: String(d.appellation || '').trim(), grape: String(d.grape || '').trim(), bottle: bottle, desc: '', price: bottle || (glass + ' glass') };
    if (glass) item.glass = glass;
    W.api.status('Adding to the wine list…');
    W.api.addMenuItem({ tab: sec.tab, gid: sec.gid, item: item }).then(function (ok) {
      if (!ok) { W.api.status('Couldn’t add it to the menu. Check your connection and try again.', 'err'); return null; }
      it.menu_refs = [{ tab: sec.tab, name: name, desc: '' }];
      if (W.data.notOnMenu) delete W.data.notOnMenu[it.id];
      W.addId = null; W.addDraft = null; W.openId = null; W.ddq = '';
      return W.api.saveItems([it]).then(function () { W.api.status('“' + name + '” is on the wine list (' + sec.title + ') and linked.', 'ok'); draw(); });
    }).catch(function (e) { W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Added to the menu, but couldn’t save the link. Use Search the wine list to link it.', 'err'); draw(); });
  }
  // the wine-list column: the linked wine, or a search box over every wine on the list
  function menuCell(x, B) {
    var h = W.api.h, it = x.it;
    if (W.addId === it.id) return h('td', { cls: 'wm-ddcell' }, addForm(x));
    if (W.openId === it.id) return h('td', { cls: 'wm-ddcell' }, menuPicker(x, B));
    var kids = [];
    if (x.not) kids.push(h('span', { cls: 'wm-not', text: 'Not on the wine list' }));
    else if (x.l) {
      kids.push(h('b', { text: x.l.name }), h('small', { text: [x.l.group, x.l.glass != null ? money(x.l.glass) + ' gl' : '', x.l.bottle != null ? money(x.l.bottle) + (x.l.half ? ' ½ btl' : ' btl') : ''].filter(Boolean).join(' · ') }));
      if (x.shared.length) kids.push(h('small', { cls: 'iv-warn', text: 'Also linked to: ' + x.shared.map(function (o) { return o.name; }).join(', ') }));
      if (x.more.length) kids.push(h('small', { cls: 'iv-warn', text: 'Also linked to the menu’s ' + x.more.map(function (l) { return l.name; }).join(', ') }));
    } else if (x.sug) {
      kids.push(h('div', { cls: 'wm-sug' }, [h('span', { text: x.sug.name }), h('small', { text: 'Suggested · ' + x.sug.group })]),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Use this', on: { click: function () { setMenuLink(x, x.sug); } } }));
    } else kids.push(h('span', { cls: 'iv-muted', text: 'Not linked yet' }));
    var acts = [h('button', { type: 'button', cls: 'wm-fix', text: x.l || x.not ? 'Change' : 'Search the wine list', on: { click: function () { W.openId = it.id; W.ddq = ''; draw(); } } })];
    if (!x.l) acts.push(h('button', { type: 'button', cls: 'wm-fix', text: '+ Add to the wine list', title: 'Not on the wine list yet: add it to the menu and link it', on: { click: function () { W.addId = it.id; W.ddq = ''; draw(); } } }));
    if (x.l && !x.done.name) acts.push(h('button', { type: 'button', cls: 'wm-fix', text: 'Use this name in the inventory', title: 'Rename the inventory item to the wine list’s name', on: { click: function () { useMenuName(x); } } }),
      h('button', { type: 'button', cls: 'wm-fix', text: 'Fix both names…', title: 'Type the correct name once: saved on the wine list and on the inventory item', on: { click: function () { W.recEdit = it.id; draw(); } } }));
    if (x.l && W.recEdit === it.id) {
      var inp = h('textarea', { cls: 'wm-fixinp', rows: '2', 'aria-label': 'Correct name' }); inp.value = x.l.name;
      setTimeout(function () { inp.focus(); }, 0);
      kids.push(inp, h('small', { text: 'Saved on the wine list (the website) and on this inventory item.' }), h('div', { cls: 'wm-fixbtns' }, [
        h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Save to both', on: { click: function () { W.recEdit = null; fixName({ l: x.l, it: it }, inp.value); } } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Start from the inventory name', on: { click: function () { inp.value = it.name; inp.focus(); } } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Cancel', on: { click: function () { W.recEdit = null; draw(); } } })]));
    } else kids.push(h('div', { cls: 'wm-acts' }, acts));
    return h('td', null, kids);
  }
  function menuPicker(x, B) {
    var h = W.api.h, it = x.it, claimed = {};
    W._rec.forEach(function (o) { if (o.l && o.it !== it) claimed[o.l.key] = o.it.name; });
    var inp = h('input', { type: 'search', cls: 'wm-ddin', placeholder: 'Type part of the name, producer, grape or vintage…', value: W.ddq, 'aria-label': 'Search the wine list' });
    var list = h('div', { cls: 'wm-ddlist', role: 'listbox' });
    function fill() {
      var q = norm(inp.value), qt = q ? q.split(' ') : [];
      var cands = B.L.map(function (l) { return { l: l, sc: B.score(q || it.name, l.name) }; }).filter(function (c) {
        if (!qt.length) return true; var hay = norm(c.l.name + ' ' + c.l.group + ' ' + (c.l.m.desc || '')); return qt.every(function (t) { return hay.indexOf(t) >= 0; });
      }).sort(function (a, b) { return b.sc - a.sc || a.l.name.localeCompare(b.l.name); }).slice(0, 40);
      list.innerHTML = '';
      cands.forEach(function (c, i) {
        var o = h('button', { type: 'button', cls: 'wm-ddopt' + (i === 0 ? ' first' : ''), role: 'option' }, [h('span', { text: c.l.name }),
          h('small', { text: [c.l.group, c.l.glass != null ? money(c.l.glass) + ' gl' : '', c.l.bottle != null ? money(c.l.bottle) + ' btl' : '', claimed[c.l.key] ? 'already linked to ' + claimed[c.l.key] : ''].filter(Boolean).join(' · ') })]);
        o.addEventListener('click', function () { setMenuLink(x, c.l); });
        list.appendChild(o);
      });
      if (!cands.length) list.appendChild(h('div', { cls: 'wm-ddnone' }, [h('p', { cls: 'iv-muted', text: 'No wine on the list matches “' + inp.value + '”.' }),
        h('button', { type: 'button', cls: 'ed-btn small', text: '+ Add it to the wine list', on: { click: function () { W.addId = it.id; W.openId = null; draw(); } } })]));
    }
    inp.addEventListener('input', function () { W.ddq = inp.value; fill(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { W.openId = null; draw(); }
      if (e.key === 'Enter') { e.preventDefault(); var f = list.querySelector('.wm-ddopt'); if (f) f.click(); }
    });
    fill(); setTimeout(function () { inp.focus(); }, 0);
    return h('div', { cls: 'wm-dd' }, [inp, list, h('div', { cls: 'wm-fixbtns' }, [
      h('button', { type: 'button', cls: 'ed-btn small', text: '+ Add to the wine list', title: 'Not on the wine list yet: add it to the menu and link it', on: { click: function () { W.addId = it.id; W.openId = null; draw(); } } }),
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Not on the wine list', title: 'This wine isn’t sold from the list (stock, cellar, events…)', on: { click: function () { setMenuLink(x, 'not'); } } }),
      x.l || x.not ? h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Remove link', on: { click: function () { setMenuLink(x, null); } } }) : null,
      h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Cancel', on: { click: function () { W.openId = null; draw(); } } })])]);
  }
  function squareCell(x) {
    var h = W.api.h;
    if (x.not) return h('td', null, h('small', { cls: 'iv-muted', text: '—' }));
    if (x.sq) return h('td', null, [h('span', { cls: x.sqOk ? '' : 'wm-guesstext', text: x.sq.name }), h('small', { text: (x.sqOk ? 'Confirmed' : 'Suggested') + (x.sq.price != null ? ' · ' + money(x.sq.price) : '') })]);
    return h('td', null, h('small', { cls: 'iv-muted', text: 'Later' }));
  }
  var RF = [['todo', 'To do'], ['nomenu', 'Not linked to the menu'], ['name', 'Name differs'], ['done', 'Menu & name done'], ['not', 'Not on the wine list'], ['all', 'All']];
  function drawRec(wrap, B) {
    var h = W.api.h, rows = recRows(B); W._rec = rows; W._B = B;
    var N = rows.length || 1, tot = { menu: 0, name: 0, square: 0, bin: 0 }, steps = 0;
    rows.forEach(function (x) { STEPS.forEach(function (s) { if (x.done[s[0]]) { tot[s[0]]++; steps++; } }); });
    var pct = Math.round(100 * steps / (N * STEPS.length)), full = rows.filter(function (x) { return x.n === 4; }).length;
    wrap.appendChild(h('div', { cls: 'iv-titlebar' }, [
      h('div', null, [h('p', { cls: 'sc-eyebrow' }, h('a', { href: '#inventory', cls: 'iv-back', text: '← Inventory' })), h('h1', { cls: 'sc-week', text: 'Wine reconciliation' })]),
      h('div', { cls: 'iv-tools' }, [
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Check wine details' + (W.facts ? ' (' + detailChanges().filter(function (x) { return x.ch.length; }).length + ')' : ''), title: 'Grape, appellation, country and section of every wine on the list', on: { click: function () { W.view = 'details'; window.scrollTo(0, 0); draw(); } } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Square matching tools', title: 'Load a Square export and match it to the wine list', on: { click: function () { W.view = 'look'; draw(); } } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Print', on: { click: function () { window.print(); } } })])]));
    if (W.missing) wrap.appendChild(h('p', { cls: 'wm-note', text: 'One-time setup: run supabase/wine-match.sql in Supabase so “not on the wine list” marks are shared. Until then they’re kept on this computer only.' }));
    // the progress bar: every wine × 4 steps
    wrap.appendChild(h('div', { cls: 'wm-prog' }, [
      h('div', { cls: 'wm-progtop' }, [h('b', { text: pct + '% done' }), h('span', { text: full + ' of ' + rows.length + ' wines fully matched' })]),
      h('div', { cls: 'wm-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, STEPS.map(function (s) {
        return h('span', { cls: 'wm-bar-' + s[0], style: 'width:' + (100 * tot[s[0]] / (N * STEPS.length)) + '%' });
      })),
      h('div', { cls: 'wm-proglegend' }, STEPS.map(function (s) {
        return h('span', null, [h('i', { cls: 'wm-key wm-bar-' + s[0] }), s[1] + ' ' + tot[s[0]] + '/' + rows.length + (s[0] === 'square' || s[0] === 'bin' ? ' (later)' : '')]);
      }))]));
    var cnt = {
      todo: rows.filter(function (x) { return !x.done.menu || !x.done.name; }).length,
      nomenu: rows.filter(function (x) { return !x.done.menu; }).length,
      name: rows.filter(function (x) { return x.l && !x.done.name; }).length,
      done: rows.filter(function (x) { return x.done.menu && x.done.name && !x.not; }).length,
      not: rows.filter(function (x) { return x.not; }).length, all: rows.length };
    wrap.appendChild(h('div', { cls: 'iv-subtabs', role: 'tablist' }, RF.map(function (f) {
      return h('button', { type: 'button', role: 'tab', 'aria-selected': W.rf === f[0] ? 'true' : 'false', on: { click: function () { W.rf = f[0]; W.openId = null; draw(); } } }, [f[1], h('span', { text: String(cnt[f[0]]) })]);
    })));
    var find = h('input', { type: 'search', cls: 'iv-find', placeholder: 'Find a wine…', value: W.rq, 'aria-label': 'Find a wine' });
    var sug = rows.filter(function (x) { return x.sug && !x.l && !x.not && x.sugSc >= 0.75; });
    wrap.appendChild(h('div', { cls: 'iv-bar' }, [h('div', { cls: 'iv-findwrap' }, [find]),
      sug.length ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Use ' + sug.length + ' close suggestions', title: 'Link every unlinked wine whose suggestion is a close match. Check the rest one by one.', on: { click: function () {
        if (!window.confirm('Link ' + sug.length + ' inventory wines to their suggested wine on the list? You can change any of them afterwards.')) return;
        sug.forEach(function (x) { x.it.menu_refs = [{ tab: x.sug.m.tab, name: x.sug.m.name, desc: x.sug.m.desc || '' }]; });
        W.api.saveItems(sug.map(function (x) { return x.it; })).then(function () { W.api.status(sug.length + ' wines linked.', 'ok'); draw(); }, function (e) { W.api.status(W.api.isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save the links. Try again.', 'err'); draw(); });
      } } }) : null,
      h('span', { cls: 'iv-hint', text: 'Link each inventory wine to its wine on the list, then make the names match. Square names and bin numbers come next.' })]));
    var show = rows.filter(function (x) {
      var f = W.rf;
      if (f === 'todo') return !x.done.menu || !x.done.name;
      if (f === 'nomenu') return !x.done.menu;
      if (f === 'name') return x.l && !x.done.name;
      if (f === 'done') return x.done.menu && x.done.name && !x.not;
      if (f === 'not') return x.not;
      return true;
    });
    if (!rows.length) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'No wines in the inventory yet. Add them on the Beverages page.' })); return; }
    if (!show.length) { wrap.appendChild(h('p', { cls: 'sc-empty', text: W.rf === 'todo' ? 'Every wine is linked to the wine list and named to match. Square names and bin numbers are next.' : 'Nothing here.' })); return; }
    var tb = h('tbody', null, show.map(function (x) {
      return h('tr', { 'data-find': norm(x.it.name + ' ' + (x.l ? x.l.name : '') + ' ' + (x.sug ? x.sug.name : '')), cls: x.n >= 2 ? 'wm-rowdone' : '' }, [
        h('td', null, stepStrip(x)),
        h('td', null, [h('b', { text: x.it.name }), h('small', { text: [x.it.section, x.oh ? x.oh.n + ' on hand' : 'not counted'].filter(Boolean).join(' · ') })]),
        menuCell(x, B),
        squareCell(x)]);
    }));
    wrap.appendChild(h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table wm-rec' }, [
      h('thead', null, h('tr', null, [h('th', { text: 'Progress' }), h('th', { text: 'Wine in the inventory' }), h('th', { text: 'Name on the wine list' }), h('th', { text: 'Square name · bin (later)' })])), tb])));
    function filt() { var q = norm(W.rq); tb.querySelectorAll('tr[data-find]').forEach(function (tr) { tr.hidden = !!q && tr.getAttribute('data-find').indexOf(q) < 0; }); }
    find.addEventListener('input', function () { W.rq = find.value; filt(); }); filt();
  }

  var ACTS = [['', 'Decide…'], ['archive', 'Archive in Square'], ['list', 'Put it on the wine list'], ['keep', 'Keep as is']];
  function sqOnlyTable(B) {
    var h = W.api.h;
    if (!W.data.square) return h('p', { cls: 'sc-empty', text: 'Load a Square export first.' });
    if (!B.sqOnly.length) return h('p', { cls: 'sc-empty', text: 'Every wine in Square is on the list.' });
    var list = B.sqOnly.slice().sort(function (a, b) { return (b.oh ? b.oh.n : -1) - (a.oh ? a.oh.n : -1) || a.s.name.localeCompare(b.s.name); });
    return h('div', null, [
      h('p', { cls: 'iv-hint wm-lead', text: 'In Square but not on the wine list. With bottles on hand, it may belong back on the list; with none, archive it (archiving hides it from the register and keeps its sales history).' }),
      h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, [
        h('thead', null, h('tr', null, [h('th', { text: 'In Square' }), h('th', { cls: 'r', text: 'Price' }), h('th', { text: 'Inventory (closest)' }), h('th', { cls: 'r', text: 'On hand' }), h('th', { text: 'Do' })])),
        h('tbody', null, list.map(function (o) {
          var sel = h('select', { 'aria-label': 'What to do with ' + o.s.name }, ACTS.map(function (a) { return h('option', { value: a[0], text: a[1] }); }));
          sel.value = o.act;
          sel.addEventListener('change', function () { W.data.sqAct = W.data.sqAct || {}; if (sel.value) W.data.sqAct[o.s.id] = sel.value; else delete W.data.sqAct[o.s.id]; save(); });
          return h('tr', { 'data-find': norm(o.s.name + ' ' + (o.inv ? o.inv.it.name : '')) }, [
            h('td', null, [h('b', { text: o.s.name }), o.s.kind !== 'bottle' ? h('small', { text: o.s.item }) : null]),
            h('td', { cls: 'r', text: money(o.s.price) }),
            h('td', { text: o.inv ? o.inv.it.name : '—' }),
            h('td', { cls: 'r' + (o.oh && o.oh.n > 0 ? ' wm-has' : ''), text: o.oh ? String(o.oh.n) : '—' }),
            h('td', null, sel)
          ]);
        }))
      ]))
    ]);
  }
  function invOnlyTable(B) {
    var h = W.api.h;
    if (!B.invOnly.length) return h('p', { cls: 'sc-empty', text: 'Every wine in the inventory is linked to the list.' });
    var list = B.invOnly.slice().sort(function (a, b) { return (b.oh ? b.oh.n : -1) - (a.oh ? a.oh.n : -1) || a.it.name.localeCompare(b.it.name); });
    return h('div', null, [
      h('p', { cls: 'iv-hint wm-lead', text: 'Wines in the beverage inventory that aren’t linked to anything on the wine list. If one is a wine on the list under another name, link it from the list (All on the list → Link).' }),
      h('div', { cls: 'iv-scroll' }, h('table', { cls: 'iv-mini wm-table' }, [
        h('thead', null, h('tr', null, [h('th', { text: 'Inventory item' }), h('th', { text: 'Section' }), h('th', { cls: 'r', text: 'On hand' }), h('th', { text: 'Closest on the list' })])),
        h('tbody', null, list.map(function (o) {
          var best = null; B.L.forEach(function (l) { var sc = B.score(o.it.name, l.name); if (sc >= 0.35 && (!best || sc > best.sc)) best = { l: l, sc: sc }; });
          return h('tr', { 'data-find': norm(o.it.name) }, [
            h('td', null, h('b', { text: o.it.name })), h('td', { text: o.it.section || '' }),
            h('td', { cls: 'r' + (o.oh && o.oh.n > 0 ? ' wm-has' : ''), text: o.oh ? String(o.oh.n) : '—' }),
            h('td', null, best ? h('div', { cls: 'wm-inv guess' }, [h('span', { text: best.l.name }),
              h('button', { type: 'button', cls: 'ed-btn small', text: 'Link', on: { click: function () { linkInv(o.it, best.l.m); } } })]) : h('small', { cls: 'iv-muted', text: 'Nothing close' }))
          ]);
        }))
      ]))
    ]);
  }

  window.EdenWineMatch = {
    // api: h, sb, status, stat, menu, items, subOf, onHandNow, saveItems, loadScript, isMissing, isPerm, name
    show: function (el, api) {
      W.el = el; W.api = api;
      if (!W.loaded && !W.loading) { draw(); load().then(draw); } else draw();
    },
    _test: { toks: toks, makeScorer: makeScorer, build: build, W: W, changes: changes, importSquare: importSquare }
  };
})();

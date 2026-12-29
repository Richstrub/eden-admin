/* Eden staff site: inventory.
 *
 * Three inventories, each its own page (#inventory/food, /beverages, /dry) under an overview (#inventory): Food, Dry goods, and Beverages (Beer, Wine, Liquor, N/A). Each has a list of
 * items (grouped by section, with unit, pack size, vendor, par and cost) and dated counts. Pick a count
 * date, type what's on hand, and it saves as you go; the last count, what to order (par minus on hand)
 * and the value on hand are worked out for you.
 *
 * Data: Supabase tables inventory_items and inventory_counts (supabase/inventory.sql).
 */
(function () {
  'use strict';
  var CATS = [
    { id: 'food', label: 'Food', short: 'Food' },
    { id: 'paper', label: 'Dry goods', short: 'Dry goods' },
    { id: 'bev', label: 'Beverages', short: 'Beverage' }
  ];
  // Beverages is split into Beer, Wine, Liquor and N/A (non-alcoholic) by each item's section
  var SUBS = [['all', 'All'], ['beer', 'Beer'], ['wine', 'Wine'], ['liquor', 'Liquor'], ['na', 'N/A']];
  var NA_RE = /soft|juice|soda|water|coffee|tea\b|n\/a|non.?alc|mocktail|kombucha|lemonade|tonic|ginger beer/i;
  // non-alcoholic by name too (coffee, tea, soda, juice, tonic, NA beer…), wherever it's filed
  var NA_NAME = /\b(coffee|espresso|decaf|tea|chai|matcha|oolong|soda|cola|coke|pepsi|sprite|ginger ale|ginger beer|tonic|club soda|seltzer|sparkling water|mineral water|water|juice|lemonade|limeade|kombucha|root beer|mocktail|non.?alcoholic|alcohol.?free|n\/a|na beer|zero proof|0\.0%?)\b/i;
  var BOOZE = /\b(gin|vodka|rum|whiske?y|bourbon|rye|tequila|mezcal|brandy|cognac|liqu?eu?r|liquor|cordial|schnapps|amaretto|aquavit|grappa|absinthe|spirits?|amaro|vermouth|wine|ale|ipa|lager|stout|pils)\b/i;
  function subOf(it) {
    var s = String(it.section || '').toLowerCase(), nm = String(it.name || '') + ' ' + String(it.pack || '');
    if (NA_RE.test(s)) return 'na';
    // filed in a beer, wine or spirits section: that decides it, whatever words are in the name
    // (St. George Coffee Liqueur is a liqueur; olive juice in Liqueurs & mixers sits with the liquor)
    if (/beer|draught|draft|cider|keg/.test(s)) return 'beer';
    if (/wine|sparkling|ros[eé]|champagne|sake|dessert|port\b/.test(s)) return 'wine';
    if (/aperitif|bourbon|rye|malt|scotch|whisk|gin|vodka|agave|tequila|mezcal|rum|specialty|digestif|liqueur|liquor|mixer|bitters|syrup|garnish|cordial|brandy|cognac|amar[oi]|spirit|vermouth/.test(s)) return 'liquor';
    if (NA_NAME.test(nm) && (!BOOZE.test(nm) || /non.?alcoholic|alcohol.?free|zero proof|\bna\b|0\.0/i.test(nm)) && !/coffee liqu?eu?r|tea.?infused/i.test(nm)) return 'na';
    if (/beer|draught|draft|cider|can(ned|s)?\b|keg/.test(s)) return 'beer';
    if (/wine|sparkling|ros[eé]|red|white|dessert|port|champagne|sake/.test(s)) return 'wine';
    return 'liquor';
  }
  var SECTIONS = {
    food: ['Produce', 'Protein', 'Seafood', 'Dairy & eggs', 'Dry goods', 'Spices', 'Oils & vinegars', 'Bread & bakery', 'Frozen', 'Menu ingredients'],
    paper: ['To-go', 'Front of house', 'Kitchen', 'Restroom', 'Cleaning'],
    bev: ['Draught beer', 'Canned beer', 'Sparkling wine', 'White wine', 'Rosé', 'Red wine', 'Dessert wine', 'Aperitif', 'Bourbon', 'Rye', 'Malt', 'Gin', 'Vodka', 'Agave', 'Rum', 'Specialty', 'Digestif', 'Liqueurs & mixers', 'Soft drinks & juice', 'Coffee & tea', 'Water']
  };
  var UNITS = ['each', 'case', 'lb', 'oz', 'gal', 'qt', 'bottle', 'keg', 'can', 'box', 'bag', 'roll', 'sleeve', 'pack', 'bunch', 'dozen'];
  var PAPER_STARTER = [
    ['To-go', 'To-go containers, small', 'case'], ['To-go', 'To-go containers, large', 'case'], ['To-go', 'Soup containers 16 oz with lids', 'case'],
    ['To-go', 'Portion cups 2 oz', 'sleeve'], ['To-go', 'Portion cup lids 2 oz', 'sleeve'], ['To-go', 'To-go bags', 'bundle'], ['To-go', 'Cutlery kits', 'case'],
    ['To-go', 'Hot cups 12 oz', 'sleeve'], ['To-go', 'Hot cup lids', 'sleeve'],
    ['Front of house', 'Dinner napkins', 'case'], ['Front of house', 'Cocktail napkins', 'case'], ['Front of house', 'Straws', 'box'],
    ['Front of house', 'Guest check pads', 'pack'], ['Front of house', 'Receipt paper rolls', 'case'], ['Front of house', 'Coasters', 'pack'],
    ['Kitchen', 'Plastic wrap', 'roll'], ['Kitchen', 'Aluminum foil', 'roll'], ['Kitchen', 'Parchment sheets', 'case'], ['Kitchen', 'Deli paper', 'box'],
    ['Kitchen', 'Gloves, medium', 'box'], ['Kitchen', 'Gloves, large', 'box'], ['Kitchen', 'Date labels', 'roll'],
    ['Restroom', 'Toilet paper', 'case'], ['Restroom', 'Paper towels', 'case'],
    ['Cleaning', 'Trash bags', 'case'], ['Cleaning', 'Sanitizer test strips', 'pack']
  ];
  var TEMPLATE = 'templates/eden-inventory.xlsx';
  var SHEETJS = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';

  var I = { ctx: null, el: null, cat: 'food', date: iso(new Date()), items: [], counts: [], loaded: false, loading: false, missing: false,
    saveT: null, saving: false, pending: false, filter: '', sub: 'all' };

  /* ---------- helpers ---------- */
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { e.addEventListener(ev, v[ev]); });
      else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function uid() { return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function parseDay(t) { var p = String(t || '').split('-'); return new Date(+p[0], (+p[1] || 1) - 1, +p[2] || 1); }
  function dayLabel(t) { return parseDay(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }); }
  function keyOf(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }
  function num(v) { if (v === '' || v == null) return null; var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; }
  function qty(n) { return n == null ? '' : String(Math.round(n * 100) / 100); }
  function money(n) { return '$' + (Math.round((n || 0) * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function sb() { return I.ctx.sb; }
  function status(t, k) { if (I.ctx && I.ctx.status) I.ctx.status(t, k); }
  function catOf(id) { return CATS.filter(function (c) { return c.id === id; })[0]; }
  function isMissing(e) { return e && (e.code === 'PGRST205' || e.code === '42P01' || /schema cache|does not exist/i.test(e.message || '')); }
  function isPerm(e) { return e && (e.code === '42501' || /row-level security|permission/i.test(e.message || '')); }
  function loadScript(src) { return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Could not load ' + src)); }; document.head.appendChild(s); }); }

  function catItems() {
    var order = SECTIONS[I.cat] || [];
    return I.items.filter(function (it) { return it.category === I.cat && (I.cat !== 'bev' || !I.sub || I.sub === 'all' || subOf(it) === I.sub); }).sort(function (a, b) {
      var ia = order.indexOf(a.section), ib = order.indexOf(b.section);
      if (ia === -1) ia = 999; if (ib === -1) ib = 999;
      return ia - ib || String(a.section).localeCompare(b.section) || (sortMode() === 'az' ? 0 : (a.sort || 0) - (b.sort || 0)) || showName(a).localeCompare(showName(b), undefined, { sensitivity: 'base', numeric: true });
    });
  }
  // A–Z inside each section (the default), or the order you dragged things into
  function sortMode() { if (!I.sortMode) { try { I.sortMode = localStorage.getItem('eden-inv-sort') || 'az'; } catch (x) { I.sortMode = 'az'; } } return I.sortMode; }
  function setSortMode(m) { I.sortMode = m; try { localStorage.setItem('eden-inv-sort', m); } catch (x) {} render(); }
  function countRow() { return I.counts.filter(function (c) { return c.category === I.cat && c.count_date === I.date; })[0] || null; }
  // a count stays "in progress" (finished_at empty) until Save inventory — it can run over several days
  function isDone(c) { return !I.finCol || !!c.finished_at; }
  // saved (finished) inventories with something counted, newest first: these can be opened and corrected
  function savedRows(cid) {
    return I.counts.filter(function (c) { return (cid == null || c.category === cid) && isDone(c) && c.counts && Object.keys(c.counts).length; })
      .sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; });
  }
  // the count to go back to after correcting a past one: the inventory in progress, else today
  function currentDate(cid) { var o = openRows(cid)[0]; return o ? o.count_date : iso(new Date()); }
  function editPast(cid, day) {
    flush(); I.date = day; I.filter = '';
    var toBar = function (n) { var pb = I.el && I.el.querySelector('.iv-pastbar'); if (pb) pb.scrollIntoView({ block: 'center' }); else if (n < 20) setTimeout(function () { toBar(n + 1); }, 150); };
    setTimeout(function () { toBar(0); }, 100);
    if (I.page === 'cat' && I.cat === cid) { render(); status('Editing the saved ' + catOf(cid).label.toLowerCase() + ' inventory of ' + dayLabel(day) + '. Changes save to it as you type.', 'ok'); return; }
    I.wantDate = day; location.hash = '#inventory/' + SLUG[cid];
  }
  function pastInventories() {
    var all = savedRows(null); if (!all.length) return null;
    var days = []; all.forEach(function (r) { if (days.indexOf(r.count_date) < 0) days.push(r.count_date); });
    var open = false, shown = days.slice(0, 6);
    var tbody = h('tbody');
    function fill() {
      tbody.innerHTML = '';
      (open ? days : shown).forEach(function (d) {
        tbody.appendChild(h('tr', null, [h('td', { text: dayLabel(d) })].concat(CATS.map(function (c) {
          var r = all.filter(function (x) { return x.category === c.id && x.count_date === d; })[0];
          return h('td', null, r ? h('button', { type: 'button', cls: 'iv-pastlink', title: 'Open the ' + c.label.toLowerCase() + ' inventory of ' + dayLabel(d) + ' to fix a count', text: 'Edit · ' + Object.keys(r.counts).length, on: { click: function () { editPast(c.id, d); } } }) : h('span', { cls: 'iv-dim', text: '—' }));
        }))));
      });
    }
    fill();
    var more = days.length > shown.length ? h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Show all ' + days.length, on: { click: function () { open = !open; more.textContent = open ? 'Show fewer' : 'Show all ' + days.length; fill(); } } }) : null;
    return h('div', { cls: 'iv-card iv-pastcard' }, [
      h('div', { cls: 'iv-card-h' }, [h('b', { text: 'Past inventories' }), h('span', { text: 'Missed something? Open a saved inventory and fix it. The number is how many items were counted.' })]),
      h('table', { cls: 'iv-mini' }, [h('thead', null, h('tr', null, [h('th', { text: 'Date' })].concat(CATS.map(function (c) { return h('th', { text: c.label }); })))), tbody]),
      more
    ]);
  }
  function openRows(cid) {
    if (!I.finCol) return [];
    return I.counts.filter(function (c) { return c.category === cid && !c.finished_at && c.counts && Object.keys(c.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? -1 : 1; });
  }
  // counts in progress on more than one day (yesterday and today) become one inventory, under the first day
  function mergeOpen(cid) {
    var rows = openRows(cid); if (rows.length < 2) return Promise.resolve(false);
    var keep = rows[0], counts = {}, by = [];
    rows.forEach(function (r) { Object.keys(r.counts || {}).forEach(function (k) { if (r.counts[k] != null) counts[k] = r.counts[k]; }); String(r.counted_by || '').split(/,\s*/).forEach(function (n) { if (n && by.indexOf(n) === -1) by.push(n); }); });
    var drop = rows.slice(1).map(function (r) { return r.id; });
    return sb().from('inventory_counts').upsert({ id: keep.id, category: keep.category, count_date: keep.count_date, counts: counts, counted_by: by.join(', ') }, { onConflict: 'id' }).then(function (x) {
      if (x.error) throw x.error;
      return sb().from('inventory_counts').delete().in('id', drop);
    }).then(function () {
      keep.counts = counts; keep.counted_by = by.join(', ');
      I.counts = I.counts.filter(function (c) { return drop.indexOf(c.id) === -1; });
      status('Put the ' + rows.map(function (r) { return dayLabel(r.count_date); }).join(' and ') + ' ' + catOf(cid).label.toLowerCase() + ' counts together into one inventory (' + Object.keys(counts).length + ' items). It stays open until you press Save inventory.', 'ok');
      return true;
    }, function () { return false; });
  }
  function prevRow() {
    return I.counts.filter(function (c) { return c.category === I.cat && c.count_date < I.date && isDone(c) && c.counts && Object.keys(c.counts).length; })
      .sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0] || null;
  }
  function onHand(it) { var r = countRow(); return r && r.counts && r.counts[it.id] != null ? r.counts[it.id] : null; }

  /* ---------- data ---------- */
  function load() {
    I.loading = true;
    // price alerts, invoice lines and invoices don't need the items: fetch them alongside, not after
    var early = Promise.all([loadAlerts(), loadInvLines(), loadMatch()]);
    return Promise.all([
      sb().from('inventory_items').select('*').order('section').then(function (r) { if (r.error) throw r.error; return r.data || []; }),
      sb().from('inventory_counts').select('*').order('count_date', { ascending: false }).then(function (r) { if (r.error) throw r.error; return r.data || []; }),
      sb().from('inventory_items').select('order_unit,per_case').limit(1).then(function (r) { return !r.error; }, function () { return false; }),
      sb().from('inventory_items').select('menu_refs').limit(1).then(function (r) { return !r.error; }, function () { return false; }),
      sb().from('inventory_settings').select('*').eq('id', 1).maybeSingle().then(function (r) { return r.error ? null : r.data; }, function () { return null; }),
      sb().from('recipes').select('id,name,ingredients').order('name').then(function (r) { return r.error ? [] : r.data || []; }, function () { return []; }),
      sb().from('inventory_items').select('ingredient').limit(1).then(function (r) { return !r.error; }, function () { return false; }),
      sb().from('inventory_counts').select('finished_at').limit(1).then(function (r) { return !r.error; }, function () { return false; }),
      sb().from('inventory_items').select('max_qty').limit(1).then(function (r) { return !r.error; }, function () { return false; }),
      sb().from('inventory_items').select('replaces').limit(1).then(function (r) { return !r.error; }, function () { return false; })
    ]).then(function (res) {
      I.ingCol = res[6]; I.finCol = res[7]; I.maxCol = res[8]; I.vintCol = res[9];
      I.recipes = res[5].map(function (x) { x.ingredients = Array.isArray(x.ingredients) ? x.ingredients : []; return x; });
      I.items = res[0]; I.counts = res[1]; I.orderCols = res[2]; I.costCols = res[3]; I.loaded = true; I.missing = false; I.loading = false;
      if (res[4] && window.EdenCosting) window.EdenCosting.setSettings(res[4]);
      // soft drinks, juice, coffee and tea moved from Food to Beverages → N/A
      // beer counted in "kg" came from invoices where KG means keg: count it by the keg (5.16 gal)
      var kegs = I.items.filter(function (it) { return it.category === 'bev' && /^kgs?$/i.test(String(it.unit || '').trim()) && (subOf(it) === 'beer' || /beer|draught|draft|keg/i.test(it.section || '')); });
      if (kegs.length) { kegs.forEach(function (it) { it.unit = 'keg'; if (!/gal/i.test(it.pack || '')) it.pack = '5.16 gal' + (it.pack ? ' ' + it.pack : ''); }); saveItems(kegs).then(function () { status(kegs.length + ' beer' + (kegs.length === 1 ? ' was' : 's were') + ' set to count in kg; now counted by the keg (5.16 gal).', 'ok'); }, function () {}); }
      var move = I.items.filter(function (it) { return it.category === 'food' && NA_RE.test(String(it.section || '')); });
      if (move.length) { move.forEach(function (it) { it.category = 'bev'; }); saveItems(move).then(function () { status('Moved ' + move.length + ' soft drink, juice, coffee and tea item' + (move.length === 1 ? '' : 's') + ' to Beverages → N/A.', 'ok'); }, function () {}); }
      I.settingsOn = !!res[4];
      I.vendCol = !!(res[4] && 'vendors' in res[4]); I.vendInfo = (res[4] && res[4].vendors && typeof res[4].vendors === 'object') ? res[4].vendors : {};
      dropNameless();
      return Promise.all([early, loadAudit()]);
    }, function (e) {
      I.loading = false; I.loaded = true;
      if (isMissing(e)) I.missing = true;
      else status(isPerm(e) ? 'Your role can’t open the inventory.' : 'Couldn’t load the inventory. Check your connection and reload.', 'err');
    });
  }
  function hasName(it) { return !!String((it && it.name) || '').trim(); }
  function saveItems(list) {
    I._vl = null; I._vcat = null;
    // never store an item without a name
    var nameless = list.filter(function (it) { return !hasName(it); });
    if (nameless.length) { status(nameless.length === 1 ? 'An item has no name, so it wasn’t saved. Give it a name first.' : nameless.length + ' items have no name, so they weren’t saved. Give them names first.', 'err'); list = list.filter(hasName); }
    if (!list.length) return Promise.reject(new Error('Every inventory item needs a name.'));
    return sb().from('inventory_items').upsert(list.map(function (it) {
      var row = { id: it.id, category: it.category, section: it.section || '', name: it.name, unit: it.unit || '', pack: it.pack || '', vendor: it.vendor || '', par: it.par, cost: it.cost, sort: it.sort || 0, active: it.active !== false };
      if (I.orderCols) { row.order_unit = it.order_unit || ''; row.per_case = it.per_case == null || it.per_case === '' ? null : +it.per_case; }   // supabase/invoice-vendors.sql
      if (I.costCols) row.menu_refs = Array.isArray(it.menu_refs) ? it.menu_refs : [];   // supabase/inventory-costing.sql
      if (I.ingCol) row.ingredient = it.ingredient || '';   // supabase/ingredient-name.sql
      if (I.maxCol) row.max_qty = it.max_qty == null || it.max_qty === '' ? null : +it.max_qty;   // supabase/inventory-max.sql
      if (I.vintCol) row.replaces = it.replaces || null;   // supabase/wine-vintage.sql
      return row;
    }), { onConflict: 'id' }).then(function (r) { if (r.error) throw r.error; try { window.dispatchEvent(new CustomEvent('eden-inventory-changed')); } catch (x) {} });
  }
  /* Items without a name are deleted when a manager opens the inventory, and so are counts in the last
     beverage inventory for items that no longer exist (they print as rows with no name). */
  function dropNameless() {
    if (I._nlDone || !I.ctx || !/owner|manager/.test(I.ctx.role || '')) return;
    I._nlDone = true;
    var gone = I.items.filter(function (it) { return !hasName(it); }), ids = gone.map(function (it) { return it.id; });
    var have = {}; I.items.forEach(function (it) { if (hasName(it)) have[it.id] = 1; });
    var last = I.counts.filter(function (c) { return c.category === 'bev' && c.counts && Object.keys(c.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0];
    var orph = last ? Object.keys(last.counts).filter(function (id) { return !have[id]; }) : [];
    if (!ids.length && !orph.length) return;
    var jobs = [];
    if (ids.length) jobs.push(sb().from('inventory_items').delete().in('id', ids).then(function (r) { if (r.error) throw r.error; I.items = I.items.filter(hasName); }));
    if (orph.length) {
      var nc = Object.assign({}, last.counts); orph.forEach(function (id) { delete nc[id]; });
      jobs.push(sb().from('inventory_counts').update({ counts: nc }).eq('id', last.id).then(function (r) { if (r.error) throw r.error; last.counts = nc; }));
    }
    Promise.all(jobs).then(function () {
      var bits = [];
      if (ids.length) bits.push(ids.length + ' item' + (ids.length === 1 ? '' : 's') + ' with no name');
      if (orph.length) bits.push(orph.length + ' nameless line' + (orph.length === 1 ? '' : 's') + ' from the ' + dayLabel(last.count_date) + ' beverage inventory');
      status('Deleted ' + bits.join(' and ') + '.', 'ok'); render();
    }, function (e) { I._nlDone = false; status(isPerm(e) ? 'Your role can’t delete inventory items.' : 'Couldn’t delete the items with no name. Reload to try again.', 'err'); });
  }
  function saveErr(e) { status(isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save. Check your connection; your changes are kept here and will retry.', 'err'); }

  function scheduleCountSave() {
    I.pending = true; status('Saving count…', 'dirty');
    clearTimeout(I.saveT); I.saveT = setTimeout(saveCount, 600);
  }
  function saveCount() {
    if (I.saving) { I.saveT = setTimeout(saveCount, 300); return; }
    var r = countRow(); if (!r) return;
    I.saving = true; I.pending = false;
    sb().from('inventory_counts').upsert({ id: r.id, category: r.category, count_date: r.count_date, counts: r.counts, counted_by: r.counted_by || '' }, { onConflict: 'id' }).then(function (res) {
      I.saving = false;
      if (res.error) { I.pending = true; saveErr(res.error); clearTimeout(I.saveT); I.saveT = setTimeout(saveCount, 4000); return; }
      if (!I.pending) status('Count saved.', 'ok');
    });
  }
  // save the count now (not on the timer) and tell how it went
  function saveNow() {
    clearTimeout(I.saveT);
    return new Promise(function (res) {
      (function go() {
        if (I.saving) { setTimeout(go, 200); return; }
        var r = countRow(); if (!r) { I.pending = false; res(null); return; }
        I.saving = true; I.pending = false;
        sb().from('inventory_counts').upsert({ id: r.id, category: r.category, count_date: r.count_date, counts: r.counts, counted_by: r.counted_by || '' }, { onConflict: 'id' }).then(function (x) {
          I.saving = false; if (x.error) { I.pending = true; res({ error: x.error }); } else res({ row: r });
        }, function (e) { I.saving = false; I.pending = true; res({ error: e }); });
      })();
    });
  }
  function startCount() {
    flush();
    var cat = catOf(I.cat), d = h('input', { type: 'date', value: iso(new Date()) }), info = h('p', { cls: 'sc-sub' });
    var open = openRows(I.cat)[0];
    if (open) d.value = open.count_date;
    function paint() {
      var r = I.counts.filter(function (c) { return c.category === I.cat && c.count_date === d.value; })[0], n = r ? Object.keys(r.counts || {}).length : 0;
      if (open && r === open) { info.textContent = 'You have a ' + cat.label.toLowerCase() + ' inventory in progress, started ' + dayLabel(open.count_date) + ', with ' + n + ' item' + (n === 1 ? '' : 's') + ' counted. Starting keeps going on it. Pick another date for a separate count.'; clr.hidden = false; return; }
      info.textContent = n ? 'There’s already a ' + cat.label.toLowerCase() + ' count for that day with ' + n + ' item' + (n === 1 ? '' : 's') + ' in it. Starting opens it so you can keep going.' : 'Every On hand box starts empty. The last count shows beside each item.';
      clr.hidden = !n;
    }
    var clr = h('button', { type: 'button', cls: 'ed-btn small danger', text: 'Clear that count and start over', on: { click: function () {
      var r = I.counts.filter(function (c) { return c.category === I.cat && c.count_date === d.value; })[0]; if (!r) return;
      if (!confirm('Clear the ' + dayLabel(d.value) + ' ' + cat.label.toLowerCase() + ' count? What was typed for that day is erased.')) return;
      r.counts = {}; I.date = d.value; saveNow().then(function () { m.close(); render(); focusFirst(); status('Cleared. Start counting.', 'ok'); });
    } } });
    d.addEventListener('change', paint);
    var m = modal('Start a new inventory · ' + cat.label, [lbl('Count date', d), info],
      [clr, h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
        h('button', { type: 'button', cls: 'ed-btn', text: 'Start counting', on: { click: function () { if (!d.value) return; I.date = d.value; I.filter = ''; m.close(); render(); focusFirst(); status('Counting ' + cat.label.toLowerCase() + ' for ' + dayLabel(I.date) + '. Type what’s on hand; it saves as you go.', 'ok'); } } })]);
    paint();
  }
  function focusFirst() { var f = I.el.querySelector('.iv-oh'); if (f) { f.scrollIntoView({ block: 'center' }); f.focus(); } }
  function saveInventory() {
    var cat = catOf(I.cat), r0 = countRow();
    if (!I.finCol || !r0 || !Object.keys(r0.counts || {}).length) return finishSave(cat, null);
    // pick the date the inventory goes in the reports under: the day it was finished, or the day it was started
    var today = iso(new Date()), d = h('input', { type: 'date', value: r0.finished_at ? r0.count_date : (today > r0.count_date ? today : r0.count_date) });
    var m = modal('Save inventory · ' + cat.label, [
      h('p', { cls: 'sc-sub', text: (r0.finished_at ? 'Saved before, on ' + dayLabel(r0.count_date) + '. ' : 'Started ' + dayLabel(r0.count_date) + '. ') + Object.keys(r0.counts).length + ' items counted. Which date should this inventory go under in the reports?' }),
      lbl('Inventory date', d)
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Save inventory', on: { click: function () { if (!d.value) return; m.close(); finishSave(cat, d.value); } } })]);
  }
  function finishSave(cat, day) {
    var items = catItems();
    status('Saving the inventory…', 'dirty');
    saveNow().then(function (x) {
      if (!x || x.error || !I.finCol || !day) return x;
      // mark it finished (moving it to the chosen date if that's different)
      var r = x.row, now = new Date().toISOString();
      if (day === r.count_date) return sb().from('inventory_counts').update({ finished_at: now }).eq('id', r.id).then(function (y) { if (y.error) return { error: y.error }; r.finished_at = now; return x; });
      var there = I.counts.filter(function (c) { return c.category === r.category && c.count_date === day && c !== r; })[0];
      var counts = Object.assign({}, there ? there.counts : {}, r.counts), nid = r.category + ':' + day;
      var row = { id: there ? there.id : nid, category: r.category, count_date: day, counts: counts, counted_by: r.counted_by || '', finished_at: now };
      return sb().from('inventory_counts').upsert(row, { onConflict: 'id' }).then(function (y) {
        if (y.error) return { error: y.error };
        return sb().from('inventory_counts').delete().eq('id', r.id).then(function () {
          I.counts = I.counts.filter(function (c) { return c !== r && c !== there; }); I.counts.push(row); I.date = day; return { row: row };
        });
      });
    }).then(function (x) {
      if (!x) { status('Nothing counted yet for ' + dayLabel(I.date) + '.', 'err'); return; }
      if (x.error) { saveErr(x.error); return; }
      var r = x.row, counted = items.filter(function (it) { return r.counts[it.id] != null; }), left = items.filter(function (it) { return r.counts[it.id] == null; });
      var val = counted.reduce(function (a, it) { return a + (hasCost(it) ? r.counts[it.id] * +it.cost : 0); }, 0);
      var below = counted.filter(function (it) { return it.par != null && r.counts[it.id] < +it.par; }).length;
      status('Inventory saved.', 'ok'); render();
      var m = modal('Inventory saved · ' + cat.label, [
        h('p', { cls: 'iv-pcalc', text: money(val) + ' on hand' }),
        h('p', { cls: 'sc-sub', text: dayLabel(I.date) + ' · ' + counted.length + ' of ' + items.length + ' counted' + (below ? ' · ' + below + ' below par' : '') + (r.counted_by ? ' · counted by ' + r.counted_by : '') }),
        left.length ? h('div', null, [h('b', { text: left.length + ' not counted' }), h('ul', { cls: 'iv-rlist2' }, left.slice(0, 25).map(function (it) { return h('li', { text: showName(it) + (it.section ? ' · ' + it.section : '') }); }).concat(left.length > 25 ? [h('li', { cls: 'iv-muted', text: '…and ' + (left.length - 25) + ' more' })] : []))]) : h('p', { text: 'Every item is counted.' })
      ], [h('button', { type: 'button', cls: 'ed-btn small', text: 'Open the report', on: { click: function () { m.close(); report(I.date); } } }), h('span', { cls: 'sc-sp' }),
        left.length ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Keep counting', on: { click: function () { m.close(); var it = left[0], inp = I.el.querySelector('[data-oh="' + it.id + '"]'); if (inp) { inp.scrollIntoView({ block: 'center' }); inp.focus(); } } } }) : null,
        h('button', { type: 'button', cls: 'ed-btn', text: 'Done', on: { click: function () { m.close(); } } })]);
    });
  }
  function setCount(it, v) {
    var r = countRow();
    if (!r) { r = { id: I.cat + ':' + I.date, category: I.cat, count_date: I.date, counts: {}, counted_by: I.ctx.name || '' }; I.counts.push(r); }
    if (v == null) delete r.counts[it.id]; else r.counts[it.id] = v;
    r.counted_by = I.ctx.name || r.counted_by || '';
    scheduleCountSave();
  }

  /* ---------- rendering ---------- */
  function render() {
    I._vl = null; I._vcat = null;   // vendor lists are worked out once per draw
    var oldSc = I.el && I.el.querySelector('.iv-scroll'); I.scPos = oldSc ? [oldSc.scrollTop, oldSc.scrollLeft] : I.scPos;
    var el = I.el; if (!el) return;
    var keep = document.activeElement && el.contains(document.activeElement) && document.activeElement.getAttribute('data-oh');
    el.innerHTML = '';
    var wrap = h('div', { cls: 'iv-in' }); el.appendChild(wrap);
    if (!I.loaded) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'Loading the inventory…' })); return; }
    if (I.missing) {
      wrap.appendChild(h('div', { cls: 'iv-setup' }, [
        h('p', { cls: 'sc-eyebrow', text: 'One-time setup' }), h('h1', { cls: 'sc-week', text: 'Inventory' }),
        h('p', { text: 'The inventory tables aren’t in Supabase yet. In Supabase, open SQL Editor → New query, paste the contents of supabase/inventory.sql from the eden-admin repository, and click Run. Then reload this page.' })
      ]));
      return;
    }
    if (I.page === 'overview') { renderOverview(wrap); return; }
    if (I.page === 'winematch') {
      if (!window.EdenWineMatch) { wrap.appendChild(h('p', { cls: 'sc-empty', text: 'The wine match page didn’t load. Reload the page.' })); return; }
      window.EdenWineMatch.show(el, { h: h, sb: sb, status: status, stat: stat, menu: menu, items: function () { return I.items; }, subOf: subOf, onHandNow: onHandNow,
        saveItems: saveItems, loadScript: loadScript, isMissing: isMissing, isPerm: isPerm, name: function () { return I.ctx && I.ctx.name; },
        canEditMenu: function () { return !!(I.ctx && I.ctx.canAddMenu && I.ctx.canAddMenu() && I.ctx.renameMenuItem); }, addMenuItem: function (o) { return I.ctx && I.ctx.addMenuItem ? I.ctx.addMenuItem(o) : Promise.resolve(false); }, updateMenuItem: function (o) { return I.ctx && I.ctx.updateMenuItem ? I.ctx.updateMenuItem(o) : Promise.resolve(false); }, renameMenuItem: function (o) { return I.ctx && I.ctx.renameMenuItem ? I.ctx.renameMenuItem(o) : Promise.resolve(false); } });
      return;
    }
    var cat = catOf(I.cat), items = catItems();
    var counts = {}; CATS.forEach(function (c) { counts[c.id] = I.items.filter(function (it) { return it.category === c.id; }).length; });

    // title, tabs, tools
    var date = h('input', { type: 'date', value: I.date, 'aria-label': 'Count date' });
    date.addEventListener('change', function () { if (date.value) { flush(); I.date = date.value; render(); } });
    wrap.appendChild(h('div', { cls: 'iv-titlebar' }, [
      h('div', null, [h('p', { cls: 'sc-eyebrow' }, h('a', { href: '#inventory', cls: 'iv-back', text: '← Inventory' })), h('div', { cls: 'iv-h1row' }, [h('h1', { cls: 'sc-week', text: cat.label }), h('button', { type: 'button', cls: 'ed-btn', text: '+ Add item', on: { click: function () { editItem(null); } } })])]),
      h('div', { cls: 'iv-tools' }, [
        h('label', { cls: 'sc-f iv-date' }, [h('span', { text: 'Count date' }), date]),
        window.EdenInvoiceScan ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Scan invoice', title: 'Put an invoice’s prices into the inventory', on: { click: scanInvoice } }) : null,
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Order list', on: { click: orderList } }),
        I.cat === 'bev' ? h('a', { cls: 'ed-btn small', href: '#inventory/wine-match', text: 'Wine list ↔ Square', title: 'Match the wine list, the wine inventory and Square' }) : null,
      ])
    ]));
    if (I.cat === 'bev') {
      var bevAll = I.items.filter(function (it) { return it.category === 'bev'; });
      wrap.appendChild(h('div', { cls: 'iv-subtabs', role: 'tablist', 'aria-label': 'Beverages' }, SUBS.map(function (x) {
        var n = x[0] === 'all' ? bevAll.length : bevAll.filter(function (it) { return subOf(it) === x[0]; }).length;
        return h('button', { type: 'button', role: 'tab', 'aria-selected': (I.sub || 'all') === x[0] ? 'true' : 'false', on: { click: function () { if (I.sub !== x[0]) { flush(); I.sub = x[0]; I.filter = ''; render(); } } } },
          [x[1], h('span', { text: String(n) })]);
      })));
    }

    wrap.appendChild(toolsCard());
    wrap.appendChild(catPricing());
    wrap.appendChild(h('h2', { cls: 'iv-h2', text: 'Items & counts' }));
    var curRow = countRow(), ncount = curRow ? Object.keys(curRow.counts || {}).length : 0;
    wrap.appendChild(h('div', { cls: 'iv-startbar' }, [
      h('span', { cls: curRow && I.finCol && !curRow.finished_at && ncount ? 'iv-open' : '', text: curRow && I.finCol && curRow.finished_at ? 'Saved inventory of ' + dayLabel(I.date) + ' · ' + ncount + ' counted · changes still save to it' : (I.finCol && ncount ? 'Inventory in progress · started ' + dayLabel(I.date) + ' · ' + ncount + ' counted so far · not saved until you press Save inventory' : 'Counting ' + cat.label.toLowerCase() + ' for ' + dayLabel(I.date) + (ncount ? ' · ' + ncount + ' counted so far' : ' · nothing counted yet')) })
    ]));
    var past = savedRows(I.cat);
    if (past.length) {
      var pick = h('select', { cls: 'iv-pastsel', 'aria-label': 'Edit a past inventory' }, [h('option', { value: '', text: 'Edit a past inventory…' })].concat(past.slice(0, 60).map(function (r) {
        return h('option', { value: r.count_date, text: dayLabel(r.count_date) + ' · ' + Object.keys(r.counts).length + ' counted' + (r.count_date === I.date ? ' (open now)' : '') });
      })));
      pick.addEventListener('change', function () { if (pick.value) editPast(I.cat, pick.value); });
      wrap.querySelector('.iv-startbar').appendChild(pick);
    }
    if (curRow && I.finCol && curRow.finished_at && I.date !== currentDate(I.cat)) {
      wrap.appendChild(h('div', { cls: 'iv-pastbar', role: 'status' }, [
        h('div', null, [h('b', { text: 'Editing the saved inventory of ' + dayLabel(I.date) }),
          h('span', { text: 'Fix any count you missed or got wrong: changes save to this inventory as you type, and the reports use the new numbers.' })]),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Done, back to the current count', on: { click: function () { flush(); I.date = currentDate(I.cat); render(); status('Back to the current count.', 'ok'); } } })
      ]));
    }
    var unm = unmatchedCard(); if (unm) wrap.appendChild(unm);
    var ufc = useFirstCard(I.cat); if (ufc) wrap.appendChild(ufc);
    var dvc = dupVendorCard(); if (dvc) wrap.appendChild(dvc);
    if (I.cat === 'bev') wineNeedCards().forEach(function (nc) { wrap.insertBefore(nc, wrap.querySelector('.iv-cpricing') || null); });
    if (I.cat === 'bev') { var vc = vintageCard(); if (vc) wrap.insertBefore(vc, wrap.querySelector('.iv-cpricing') || null); }
    // summary
    var cur = countRow(), prev = prevRow(), value = 0, counted = 0, prevValue = 0, below = 0;
    items.forEach(function (it) {
      var oh = onHand(it); if (oh != null) { counted++; value += oh * (it.cost || 0); if (it.par != null && oh < it.par) below++; }
      if (prev && prev.counts[it.id] != null) prevValue += prev.counts[it.id] * (it.cost || 0);
    });
    wrap.appendChild(h('div', { cls: 'iv-summary' }, [
      stat('Counted', items.length ? counted + ' of ' + items.length : '–'),
      stat('Value on hand', money(value)),
      stat('Below par', String(below)),
      stat('Last count', prev ? dayLabel(prev.count_date).replace(/, \d{4}$/, '') + ' · ' + money(prevValue) : 'None yet'),
      cur && cur.counted_by ? stat('Counted by', cur.counted_by) : null
    ]));

    if (!items.length) { wrap.appendChild(emptyState()); return; }

    // search
    var find = h('input', { type: 'search', cls: 'iv-find', placeholder: 'Find an item or vendor…', value: I.filter, 'aria-label': 'Find an item' });
    var findX = h('button', { type: 'button', cls: 'iv-findx', 'aria-label': 'Clear the search', title: 'Clear', text: '✕', hidden: !I.filter, on: { click: function () { find.value = ''; I.filter = ''; findX.hidden = true; applyFilter(); find.focus(); } } });
    find.addEventListener('input', function () { I.filter = find.value; findX.hidden = !find.value; applyFilter(); });
    find.addEventListener('keydown', function (e) { if (e.key === 'Escape' && find.value) { e.preventDefault(); findX.click(); } });
    var vlist = uniq(items.map(function (x) { return x.vendor; })).sort(function (a, b) { return a.localeCompare(b); });
    if (I.vendor && vlist.indexOf(I.vendor) === -1 && I.vendor !== '__none') I.vendor = '';
    var vsel = h('select', { cls: 'iv-vsel', 'aria-label': 'Vendor' }, [h('option', { value: '', text: 'All vendors' })].concat(vlist.map(function (v) { return h('option', { value: v, text: v }); }), [h('option', { value: '__none', text: 'No vendor set' })]));
    vsel.value = I.vendor || '';
    vsel.addEventListener('change', function () { I.vendor = vsel.value; applyFilter(); });
    var elsewhere = h('p', { cls: 'iv-elsewhere', hidden: true });
    var sortSeg = h('div', { cls: 'iv-seg iv-sortseg', role: 'group', 'aria-label': 'Order of the list' }, [['az', 'A–Z'], ['custom', 'Your order']].map(function (o) {
      return h('button', { type: 'button', 'aria-selected': sortMode() === o[0] ? 'true' : 'false', title: o[0] === 'az' ? 'Alphabetical in each section' : 'The order you dragged items into', text: o[1], on: { click: function () { if (sortMode() !== o[0]) setSortMode(o[0]); } } });
    }));
    wrap.appendChild(h('div', { cls: 'iv-bar' }, [h('div', { cls: 'iv-findwrap' }, [find, findX]), vsel, sortSeg, I.cat === 'bev' && (!I.sub || I.sub === 'all' || I.sub === 'wine' || I.sub === 'liquor') ? h('span', { cls: 'iv-offkey', text: 'Shaded: wine & spirits not on the menu' }) : null, h('span', { cls: 'iv-hint', text: 'Type the amount on hand; Enter jumps to the next item. Counts save automatically. Click a name to rename it; click what’s under On the invoice to match invoice names.' })]));
    wrap.appendChild(elsewhere);

    // the count sheet
    I.menuList = window.EdenCosting ? window.EdenCosting.menuList(menu()) : [];
    // beverages: "On the menu" and "Cost %" sit at the far right instead of mid-table
    I.showCost = I.cat !== 'bev' && !!window.EdenCosting && items.some(function (it) { return window.EdenCosting.linksFor(it, I.menuList).length; });
    var ncol = (I.showCost ? 13 : 11) + 2 + (I.cat === 'bev' ? 2 : 0) + (I.maxCol ? 1 : 0);
    wrap.appendChild(datalist('ivVendRow', vendorList()));
    var table = h('table', { cls: 'iv-table' + (I.showCost ? ' iv-wide' : '') });
    table.appendChild(h('thead', null, h('tr', null, [
      h('th', { cls: 'iv-drag', 'aria-label': 'Drag to reorder' }),
      h('th', { cls: 'iv-name', text: 'Item', title: 'Our name for it — click to type.' + (I.cat === 'food' ? ' Recipes use this name.' : '') }), h('th', { cls: 'r iv-ohh', text: 'On hand' }), h('th', { cls: 'r', text: 'Order' }), h('th', { cls: 'iv-inv', text: 'On the invoice', title: 'What vendors call it on their invoices — click to match names' }), h('th', { cls: 'iv-vend', text: 'Vendor' }), h('th', { cls: 'iv-rcv', text: 'Received in' }), h('th', { text: 'Counted in' }), h('th', { cls: 'r', text: 'Par' }), I.maxCol ? h('th', { cls: 'r', text: 'Max', title: 'The most to have on hand; over it = use first' }) : null, h('th', { cls: 'r', text: 'Last' }),
      h('th', { cls: 'r', text: 'Cost' }),
      I.showCost ? h('th', { cls: 'iv-menu', text: 'Menu price' }) : null, I.showCost ? h('th', { cls: 'iv-pct', text: 'Cost %', title: 'Cost per serving ÷ menu price. Wine by the glass: ' + window.EdenCosting.settings.glass_oz + ' oz pour; spirits: ' + window.EdenCosting.settings.pour_oz + ' oz pour' }) : null,
      h('th', { cls: 'r', text: 'Value' }), h('th', { cls: 'iv-tool' }), I.cat === 'bev' ? h('th', { cls: 'iv-pmenu', text: 'On the menu' }) : null,
      I.cat === 'bev' && window.EdenCosting ? h('th', { cls: 'iv-pcog', text: 'Cost %', title: 'Cost of goods: cost per serving ÷ menu price. Wine by the glass: ' + window.EdenCosting.settings.glass_oz + ' oz pour; spirits: ' + window.EdenCosting.settings.pour_oz + ' oz pour' }) : null
    ])));
    I.menuAll = window.EdenCosting ? window.EdenCosting.menuList(menu()) : [];
    var lastSec = null, tb = null, lastSub = null;
    items.forEach(function (it) {
      if (it.section !== lastSec) {
        lastSec = it.section;
        var newSub = I.cat === 'bev' && lastSub != null && subOf(it) !== lastSub; lastSub = subOf(it);
        tb = h('tbody', { cls: 'iv-group' + (newSub ? ' iv-newsheet' : ''), 'data-sec': it.section || '' });
        var secItems = items.filter(function (x) { return x.section === it.section; });
        (function (sec) {
          tb.appendChild(h('tr', { cls: 'iv-sec' }, h('td', { colspan: String(ncol) }, h('div', { cls: 'iv-secin' }, [h('b', { text: sec || 'Other' }), h('span', { text: secItems.length + ' item' + (secItems.length === 1 ? '' : 's') }),
            h('button', { type: 'button', cls: 'iv-secadd', title: 'Add an item to ' + (sec || 'Other'), text: '+ Add item', on: { click: function () { editItem(null, { section: sec || '' }); } } })]))));
        })(it.section);
        table.appendChild(tb);
      }
      tb.appendChild(itemRow(it, prev));
    });
    var foot = h('tfoot', null, h('tr', null, [h('td', { colspan: String(ncol - 2 - (I.cat === 'bev' ? 2 : 0) - (I.showCost ? 2 : 0)), text: 'Total value on hand' }), I.showCost ? h('td', { cls: 'iv-menu' }) : null, I.showCost ? h('td', { cls: 'iv-pct' }) : null, h('td', { cls: 'r', id: 'ivTotal', text: money(value) }), h('td', { cls: 'iv-tool' }), I.cat === 'bev' ? h('td', { cls: 'iv-pmenu' }) : null, I.cat === 'bev' && window.EdenCosting ? h('td', { cls: 'iv-pcog' }) : null]));
    table.appendChild(foot);
    var scBox = h('div', { cls: 'sc-scroll iv-scroll' }, table);
    wrap.appendChild(scBox);
    if (I.scPos && I.scCat === I.cat) setTimeout(function () { scBox.scrollTop = I.scPos[0]; scBox.scrollLeft = I.scPos[1]; }, 0);
    I.scCat = I.cat;
    wrap.appendChild(h('div', { cls: 'iv-savebar' }, [
      h('span', { text: 'Counts save as you type. Save inventory makes sure everything is in, and shows what’s left.' }),
      h('button', { type: 'button', cls: 'ed-btn iv-savebtn', text: 'Save inventory', on: { click: saveInventory } })
    ]));
    wrap.appendChild(h('div', { cls: 'iv-more' }, moreTools()));
    // print header (only shows when printing)
    wrap.insertBefore(h('div', { cls: 'iv-printhead' }, [h('b', { text: 'EDEN · ' + cat.label + ' inventory' }), h('span', { text: dayLabel(I.date) + (cur && cur.counted_by ? ' · counted by ' + cur.counted_by : '') })]), wrap.firstChild);
    applyFilter();
    if (keep) { var again = el.querySelector('[data-oh="' + keep + '"]'); if (again) again.focus(); }
  }
  function stat(k, v) { return h('div', { cls: 'iv-stat' }, [h('span', { text: k }), h('b', { text: v })]); }

  function itemRow(it, prev) {
    var oh = onHand(it), last = prev && prev.counts[it.id] != null ? prev.counts[it.id] : null;
    var inp = h('input', { type: 'text', inputmode: 'decimal', cls: 'iv-oh', value: qty(oh), 'data-oh': it.id, 'aria-label': 'On hand: ' + it.name, autocomplete: 'off' });
    var order = h('td', { cls: 'r iv-order' }), val = h('td', { cls: 'r iv-val' });
    function refresh() {
      var v = onHand(it);
      var retiring = !!nextOf(it);   // a new vintage takes over: don't reorder the old one
      var need = !retiring && it.par != null && v != null ? Math.max(0, it.par - v) : null;
      var over = it.max_qty != null && it.max_qty !== '' && v != null && v > +it.max_qty;
      order.textContent = need ? qty(need) : retiring && v != null ? 'new vintage' : over ? 'Use first' : (v != null && it.par != null ? '–' : '');
      order.classList.toggle('need', !!need); order.classList.toggle('over', !!over);
      inp.classList.toggle('over', !!over); inp.title = over ? qty(v - +it.max_qty) + ' over the maximum of ' + qty(+it.max_qty) + ' — use it first' : '';
      val.textContent = v != null && it.cost != null ? money(v * it.cost) : '';
    }
    inp.addEventListener('input', function () {
      var v = inp.value.trim() === '' ? null : num(inp.value);
      inp.classList.toggle('bad', inp.value.trim() !== '' && v == null);
      if (inp.value.trim() !== '' && v == null) return;
      setCount(it, v); refresh(); totals();
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || (e.key === 'ArrowDown') || (e.key === 'ArrowUp')) {
        e.preventDefault();
        var all = [].slice.call(I.el.querySelectorAll('.iv-oh')).filter(function (x) { return x.closest('tr').style.display !== 'none'; });
        var i = all.indexOf(inp) + (e.key === 'ArrowUp' ? -1 : 1);
        if (all[i]) { all[i].focus(); all[i].select(); }
      }
    });
    inp.addEventListener('focus', function () { inp.select(); });
    var cc = I.showCost ? window.EdenCosting.cells(it, I.menuList) : null;
    var tip = cc ? cc.sv.map(function (x) { return x.label + ': ' + window.EdenCosting.money(x.price) + ' on the menu, costs ' + (x.cost != null ? money(x.cost) : '? (no cost yet)') + ' = ' + window.EdenCosting.pctText(x.pct); }).join('\n') : '';
    var names = invNames(it);
    var grip = h('span', { cls: 'iv-handle', title: 'Drag to move', 'aria-label': 'Drag to move ' + showName(it), text: '⠿' });
    // wine and spirits that aren't on the menu or linked to a menu item: shaded
    var off = it.category === 'bev' && (subOf(it) === 'wine' || subOf(it) === 'liquor') && window.EdenCosting && !window.EdenCosting.linksFor(it, I.menuAll || []).length;
    var tr = h('tr', { cls: 'iv-row' + (off ? ' iv-offmenu' : ''), title: off ? 'Not on the menu or linked to a menu item — click ✎ to link it' : null, 'data-id': it.id, 'data-name': keyOf(it.name + ' ' + (it.ingredient || '') + ' ' + names.map(function (s) { return s.desc; }).join(' ') + ' ' + it.vendor + ' ' + it.pack), 'data-vendor': it.vendor || '' }, [
      h('td', { cls: 'iv-drag' }, grip),
      h('td', { cls: 'iv-name' }, [nameInput(it), h('div', { cls: 'iv-namesub' }, [it.pack ? h('small', { text: it.pack }) : null, secSelect(it), it.category === 'bev' && I.costCols && window.EdenCosting ? menuSelect(it) : null, vintageBadge(it)])]),
      h('td', { cls: 'r iv-ohc' }, inp),
      order,
      h('td', { cls: 'iv-inv' }, [h('button', { type: 'button', cls: 'iv-invbtn' + (names.length ? '' : ' none'), title: names.length ? names.map(function (s) { return s.vendor + ': ' + s.desc; }).join('\n') + '\n\nClick to match invoice names' : 'Match invoice names to this item', on: { click: function () { matchDialog(it); } } },
        names.length ? [h('span', { text: names[0].desc }), names.length > 1 ? h('small', { text: ' +' + (names.length - 1) }) : null] : (I.invLine && I.invLine[it.id] ? h('span', { cls: 'iv-histname', title: 'Only in the price history — not matched to an invoice line. Click to match it or remove those prices.', text: I.invLine[it.id] }) : h('span', { text: 'Match…' }))), priceBtn(it)]),
      h('td', { cls: 'iv-vend' }, [vendorInput(it), h('span', { cls: 'iv-unittext', text: it.vendor || '' })]),
      h('td', { cls: 'iv-unit iv-rcv' }, I.orderCols ? [rcvEditor(it), h('span', { cls: 'iv-unittext', text: rcvText(it) })] : rcvText(it)),
      h('td', { cls: 'iv-unit' }, [unitSelect(it), h('span', { cls: 'iv-unittext', text: unitText(it) })]),
      h('td', { cls: 'r iv-parc' }, parInput(it, function () { refresh(); totals(); })),
      I.maxCol ? h('td', { cls: 'r iv-parc' }, parInput(it, function () { refresh(); totals(); }, 'max_qty')) : null,
      h('td', { cls: 'r iv-last', text: qty(last) }),
      (function () {
        // liquor (and wine): always the cost per fluid ounce, from the bottle's cost and size (750 ml if the size isn't written down)
        if (it.category === 'bev' && (subOf(it) === 'liquor' || subOf(it) === 'wine') && window.EdenCosting && /^(bottle|btl|bottles|case|cs|cases|each|ea)?$/i.test(String(it.unit || '').trim())) {
          var C = window.EdenCosting, one = C.oneCost(it), ml = C.bottleMl(it), sized = !!packMl(it), oz = ml / 29.5735;
          var per = one != null && oz ? one / oz : null;
          return h('td', { cls: 'r iv-cost', title: per != null ? money(one) + ' a bottle ÷ ' + (Math.round(oz * 10) / 10) + ' fl oz (' + mlLabel(ml) + (sized ? '' : ', assumed — set the size in Counted in') + ') = ' + money(per) + ' per fl oz' : 'No cost yet' + (/^(case|cs)/i.test(it.unit || '') && one == null ? ' per bottle: put how many bottles are in a case' : '') },
            [it.cost != null && it.cost !== '' ? money(it.cost) : '', h('small', { cls: 'iv-cpo iv-floz' + (per == null ? ' none' : sized ? '' : ' guess'), text: per != null ? '$' + per.toFixed(2) + '/fl oz' + (sized ? '' : '*') : 'no cost / fl oz' })]);
        }
        var fr = it.category !== 'paper' && it.cost != null ? forRecipes(it) : null;
        return h('td', { cls: 'r iv-cost', title: fr && fr.parts.length ? 'For recipes & cocktails: ' + fr.parts.join(' · ') : '' }, [it.cost != null ? money(it.cost) : '',
          fr && fr.short && !/^(lb|oz|g|kg|1\/4 lb|1\/2 lb)$/.test(it.unit || '') ? h('small', { cls: 'iv-cpo', text: fr.short }) : null]);
      })(),
      I.showCost ? h('td', { cls: 'iv-menu', title: tip, text: cc ? cc.menu : '' }) : null,
      I.showCost ? h('td', { cls: 'iv-pct' + (cc && cc.worst >= 0.35 ? ' hi' : ''), title: tip, text: cc ? cc.pct : '' }) : null,
      val,
      h('td', { cls: 'iv-tool' }, [h('button', { type: 'button', cls: 'iv-edit', 'aria-label': 'Edit ' + it.name, title: 'Edit item', text: '✎', on: { click: function () { editItem(it); } } }),
        h('button', { type: 'button', cls: 'iv-edit iv-rm', 'aria-label': 'Remove ' + it.name, title: 'Remove from the inventory', text: '✕', on: { click: function () { removeItem(it); } } })]),
      I.cat === 'bev' ? h('td', { cls: 'iv-pmenu' }, [h('span', { cls: 'iv-pmtext', text: onMenuText(it, I.menuAll || []) })]) : null,
      I.cat === 'bev' && window.EdenCosting ? (function () { var b = window.EdenCosting.cells(it, I.menuAll || []); return h('td', { cls: 'iv-pcog' + (b && b.worst >= 0.35 ? ' hi' : ''), title: b ? b.sv.map(function (x) { return x.label + ': ' + window.EdenCosting.money(x.price) + ' on the menu, costs ' + (x.cost != null ? money(x.cost) : '? (no cost yet)') + ' = ' + window.EdenCosting.pctText(x.pct); }).join('\n') : '', text: b ? b.pct : '' }); })() : null
    ]);
    refresh();
    grip.addEventListener('pointerdown', function (e) { dragRow(e, tr, it, grip); });
    tr.addEventListener('click', function (e) { if (e.target.closest('input,select,button,a,textarea,label,.iv-handle')) return; editItem(it); });
    return tr;
  }
  // drag a row by its handle to another spot, in its section or another one (mouse, finger or pencil)
  function dragRow(e, tr, it, grip) {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    var table = tr.closest('table'), line = h('div', { cls: 'iv-dropline' }), slot = null, moved = false, sy = e.clientY;
    document.body.appendChild(line);
    try { grip.setPointerCapture(e.pointerId); } catch (x) {}
    function slots() {
      var out = [];
      [].forEach.call(table.querySelectorAll('tbody.iv-group'), function (tb) {
        var rows = [].filter.call(tb.querySelectorAll('tr.iv-row'), function (r) { return r.offsetParent !== null; });
        rows.forEach(function (r, i) { out.push({ tb: tb, before: r, y: r.getBoundingClientRect().top }); });
        if (rows.length) out.push({ tb: tb, before: null, y: rows[rows.length - 1].getBoundingClientRect().bottom });
      });
      return out;
    }
    var timer = null, lastY = sy;
    function place(y) {
      var best = null, bd = 1e9; slots().forEach(function (sl) { var d = Math.abs(sl.y - y); if (d < bd) { bd = d; best = sl; } });
      slot = best; if (!best) return;
      var r = (table.closest('.iv-scroll') || table).getBoundingClientRect();
      line.style.top = (best.y - 1) + 'px'; line.style.left = Math.max(r.left, 0) + 'px'; line.style.width = Math.min(r.width, window.innerWidth) + 'px'; line.style.display = 'block';
    }
    function scroller() { var box = table.closest('.iv-scroll'), br = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }, top = Math.max(br.top, 0) + 50, bot = Math.min(br.bottom, window.innerHeight) - 50, y = lastY, d = y < top ? -14 : y > bot ? 14 : 0; if (d) { if (box) box.scrollTop += d; window.scrollBy(0, d); place(y); } }
    function move(ev) { lastY = ev.clientY; if (!moved && Math.abs(ev.clientY - sy) < 4) return; if (!moved) { moved = true; tr.classList.add('iv-dragging'); timer = setInterval(scroller, 30); } place(ev.clientY); }
    function up() {
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', cancel);
      clearInterval(timer); line.remove(); tr.classList.remove('iv-dragging');
      if (!moved || !slot) return;
      var sec = slot.tb.getAttribute('data-sec') || '';
      var ids = [].map.call(slot.tb.querySelectorAll('tr.iv-row'), function (r) { return r.getAttribute('data-id'); }).filter(function (id) { return id !== it.id; });
      var at = slot.before ? ids.indexOf(slot.before.getAttribute('data-id')) : ids.length; if (at < 0) at = ids.length;
      ids.splice(at, 0, it.id);
      var byId = byIdMap(), changed = [], from = it.section || '';
      if (sortMode() === 'az') { if ((it.section || '') !== sec) { it.section = sec; changed.push(it); } else { status('The list is A–Z, so items keep their place. Switch to “Your order” to arrange them by hand.', 'dirty'); return; } }
      else ids.forEach(function (id, i) { var x = byId[id]; if (!x) return; if (x.sort !== i * 10 || (x.id === it.id && (x.section || '') !== sec)) { x.sort = i * 10; if (x.id === it.id) x.section = sec; changed.push(x); } });
      if (!changed.length) return;
      var sc = document.scrollingElement, y0 = sc ? sc.scrollTop : 0;
      status('Saving the new order…', 'dirty');
      saveItems(changed).then(function () { status(from !== sec ? 'Moved ' + showName(it) + ' to ' + (sec || 'Other') + '.' : 'Order saved.', 'ok'); }, saveErr);
      render(); if (sc) sc.scrollTop = y0;
      var row = I.el.querySelector('tr[data-id="' + it.id + '"]'); if (row) row.classList.add('iv-moved');
    }
    function cancel() { moved = false; up(); }
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', cancel);
  }
  // food: the Item cell is your own name for it (saved as the ingredient name recipes use; the item's name if that column isn't set up)
  // match a beverage to what guests see on the menu (wine list, spirits, bar, beer & soft drinks, coffee & tea), right from its row
  // a search box with a drop-down list: type to narrow it, arrows + Enter or a tap to pick
  function searchPick(o) {
    var inp = h('input', { type: 'search', cls: 'iv-sp-in' + (o.cls ? ' ' + o.cls : ''), value: o.value || '', placeholder: o.placeholder || 'Search…', autocomplete: 'off', spellcheck: 'false', 'aria-label': o.label || 'Search', 'aria-autocomplete': 'list' });
    var pop = null, hits = [], at = -1;
    function close() { if (pop) { pop.remove(); pop = null; } window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); }
    function place() { if (!pop) return; var r = inp.getBoundingClientRect(), below = window.innerHeight - r.bottom; pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8)) + 'px'; pop.style.minWidth = Math.max(r.width, 300) + 'px'; if (below < 260 && r.top > below) { pop.style.top = ''; pop.style.bottom = (window.innerHeight - r.top + 4) + 'px'; pop.style.maxHeight = Math.min(360, r.top - 16) + 'px'; } else { pop.style.bottom = ''; pop.style.top = (r.bottom + 4) + 'px'; pop.style.maxHeight = Math.min(360, below - 16) + 'px'; } }
    function paint() {
      var words = normS(inp.value === o.value ? '' : inp.value).split(' ').filter(Boolean);
      hits = (o.extra || []).filter(function (x) { return !words.length; }).concat(o.items.filter(function (x) { var t = normS(x.label + ' ' + (x.sub || '') + ' ' + (x.group || '')); return words.every(function (w) { return t.indexOf(w) !== -1; }); }).slice(0, 80));
      var typed = inp.value.trim();
      if (o.addNew && words.length && !o.items.some(function (x) { return normS(x.label) === normS(typed); })) hits.unshift({ key: '__add', special: true, add: true, text: typed, label: o.addNew(typed) });
      if (!pop) { pop = h('div', { cls: 'iv-sp-pop', role: 'listbox' }); document.body.appendChild(pop); window.addEventListener('scroll', place, true); window.addEventListener('resize', place); }
      pop.innerHTML = ''; at = hits.length && words.length ? 0 : -1;
      var lastG = null;
      hits.forEach(function (x, i) {
        if (x.group && x.group !== lastG) { lastG = x.group; pop.appendChild(h('div', { cls: 'iv-sp-g', text: x.group })); }
        var b = h('button', { type: 'button', cls: 'iv-sp-o' + (x.special ? ' sp' : '') + (x.add ? ' add' : '') + (i === at ? ' on' : ''), role: 'option', 'data-i': String(i) }, [h('span', { text: x.label }), x.sub ? h('small', { text: x.sub }) : null]);
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { pick(x); });
        pop.appendChild(b);
      });
      if (!hits.length) pop.appendChild(h('div', { cls: 'iv-sp-none', text: (o.none || 'Nothing on the menu matches') + ' “' + inp.value + '”.' }));
      place();
    }
    function mark() { if (!pop) return; [].forEach.call(pop.querySelectorAll('.iv-sp-o'), function (b) { var on = +b.getAttribute('data-i') === at; b.classList.toggle('on', on); if (on) b.scrollIntoView({ block: 'nearest' }); }); }
    function pick(x) { close(); inp.blur(); o.onPick(x); }
    inp.addEventListener('focus', function () { inp.select(); paint(); });
    inp.addEventListener('input', paint);
    inp.addEventListener('blur', function () { setTimeout(function () { close(); if (document.activeElement !== inp) inp.value = o.value || ''; }, 150); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (!pop) paint(); at = Math.min(hits.length - 1, at + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (hits[at]) pick(hits[at]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); inp.value = o.value || ''; close(); inp.blur(); }
    });
    return inp;
  }
  // the guest menu as search choices: name, what it is, and where it sits
  function menuChoices(list, sub, kinds) {
    var rank = function (m) {
      var t = (m.tab + ' ' + (m.tabLabel || '')).toLowerCase();
      var order = sub === 'wine' ? [/wine/, /bar|cocktail/, /spirit/] : sub === 'liquor' ? [/spirit/, /bar|cocktail/, /wine/] : sub === 'beer' ? [/beer/, /soft/] : [/soft|beer/, /coffee|tea/, /bar|cocktail/];
      for (var i = 0; i < order.length; i++) if (order[i].test(t)) return i; return 9;
    };
    return list.map(function (m, i) { return { m: m, i: i, r: rank(m) }; }).filter(function (x) { return !/m-food|kitchen/.test((x.m.tab + ' ' + (x.m.tabLabel || '')).toLowerCase()) && (!kinds || kinds(x.m)); })
      .sort(function (a, b) { return a.r - b.r || a.i - b.i; })
      .map(function (x) {
        var m = x.m, pr = [m.glass ? '$' + m.glass + ' gl' : '', m.bottle ? '$' + m.bottle + ' btl' : (!m.glass && m.price ? '$' + m.price : '')].filter(Boolean).join(' · ');
        return { key: String(x.i), m: m, label: m.name, sub: [pr, m.desc && !/wine/i.test(m.tab) ? String(m.desc).slice(0, 60) : ''].filter(Boolean).join(' · '), group: (m.tabLabel || m.tab) + ' · ' + (m.group || '') };
      });
  }
  function menuSelect(it) {
    var C = window.EdenCosting, list = I.menuAll || C.menuList(menu());
    var linked = C.linksFor(it, list), refs = Array.isArray(it.menu_refs) ? it.menu_refs : [];
    var extra = linked.length ? [{ key: '__none', special: true, label: refs.length ? 'Unlink (match by name again)' : 'Not on the menu' }] : [];
    var inp = searchPick({ cls: 'iv-menusel' + (linked.length ? '' : ' none'), value: linked.length > 1 ? linked.length + ' menu items' : linked.length ? linked[0].name : '', placeholder: 'Not on the menu — search to match…', label: 'Menu item for ' + showName(it),
      items: menuChoices(list, subOf(it)), extra: extra,
      onPick: function (x) {
        var old = it.menu_refs;
        it.menu_refs = x.key === '__none' ? [] : [{ tab: x.m.tab, name: x.m.name, desc: x.m.desc || '' }];
        status('Saving…', 'dirty');
        saveItems([it]).then(function () { status(x.key === '__none' ? 'Unlinked ' + showName(it) + ' from the menu.' : 'Matched ' + showName(it) + ' to “' + x.m.name + '” on the menu.', 'ok'); }, function (e) { it.menu_refs = old; render(); saveErr(e); });
        var sc = document.scrollingElement, y = sc ? sc.scrollTop : 0; render(); if (sc) sc.scrollTop = y;
      } });
    inp.title = linked.map(function (m) { return (m.tabLabel || m.tab) + ' · ' + m.name; }).join('\n') || 'Search the menu guests see';
    return inp;
  }
  // "Counted in", picked on the row from the units that fit what's being counted
  var BOTTLE_ML = [750, 1000, 375, 1500, 1750, 500, 200, 50];
  function mlLabel(ml) { return ml >= 1000 ? (ml / 1000) + ' L' : ml + ' ml'; }
  function packMl(it) { var t = String((it.pack || '') + ' ' + (it.name || '')).toLowerCase(), m; if ((m = t.match(/(\d+(?:\.\d+)?)\s*ml\b/))) return +m[1]; if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:l|lt|ltr|liter|litre)\b/))) return Math.round(+m[1] * 1000); return null; }
  function isBrew(it) { return /coffee|espresso|decaf|\btea\b|chai|matcha|oolong|rooibos|tisane/i.test((it.section || '') + ' ' + (it.name || '')); }
  function unitChoices(it) {
    var g = it.category === 'bev' ? subOf(it) : it.category;
    if (g === 'wine' || g === 'liquor') return { bottles: true, groups: [['Bottles', BOTTLE_ML.map(function (ml) { return ['bottle@' + ml, mlLabel(ml) + ' bottle']; })], ['Other', [['case', 'case'], ['each', 'each']].concat(g === 'wine' ? [['keg', 'keg']] : [])]] };
    if (g === 'beer') return { kegs: true, groups: [['Beer', [['can', 'can'], ['bottle', 'bottle'], ['keg@5.16', 'keg (5.16 gal)'], ['keg', 'keg, other size'], ['case', 'case'], ['each', 'each']]]] };
    if (g === 'na' && isBrew(it)) return { groups: [['By weight', [['lb', 'lb'], ['oz', 'oz'], ['g', 'g'], ['kg', 'kg']]], ['Other', [['bag', 'bag'], ['box', 'box'], ['each', 'each']]]] };
    if (g === 'na') return { groups: [['', [['each', 'each'], ['can', 'can'], ['bottle', 'bottle'], ['case', 'case'], ['gal', 'gal'], ['qt', 'qt']]]] };
    if (g === 'food') return { groups: [['By weight', [['lb', 'lb'], ['1/4 lb', '1/4 lb'], ['1/2 lb', '1/2 lb'], ['oz', 'oz'], ['kg', 'kg'], ['g', 'g']]], ['By count', [['each', 'each'], ['case', 'case'], ['dozen', 'dozen'], ['bunch', 'bunch']]], ['By volume', [['gal', 'gal'], ['qt', 'qt'], ['pt', 'pt']]]] };
    return { groups: [['', [['each', 'each'], ['case', 'case'], ['box', 'box'], ['pack', 'pack'], ['sleeve', 'sleeve'], ['roll', 'roll'], ['bag', 'bag']]]] };
  }
  function unitSelect(it) {
    var ch = unitChoices(it), u = it.unit || '';
    var cur = ch.bottles && /^(bottle|btl|bottles)$/i.test(u) ? 'bottle@' + (packMl(it) || 750) : ch.kegs && /^keg$/i.test(u) && /\b5\.16\s*gal/i.test(it.pack || '') ? 'keg@5.16' : u;
    var sel = h('select', { cls: 'iv-unitsel', 'aria-label': 'Counted in: ' + showName(it), title: 'What it’s counted in' });
    if (!u) sel.appendChild(h('option', { value: '', text: 'Pick a unit…' }));
    var have = {};
    ch.groups.forEach(function (g) { var og = g[0] ? h('optgroup', { label: g[0] }) : sel; g[1].forEach(function (o) { have[o[0]] = 1; og.appendChild(h('option', { value: o[0], text: o[1] })); }); if (og !== sel) sel.appendChild(og); });
    if (cur && !have[cur]) sel.insertBefore(h('option', { value: cur, text: cur.indexOf('bottle@') === 0 ? mlLabel(+cur.slice(7)) + ' bottle' : cur }), sel.firstChild);
    sel.value = cur;
    sel.addEventListener('change', function () {
      var v = sel.value; if (!v || v === cur) return;
      var old = { unit: it.unit, pack: it.pack, cost: it.cost, par: it.par }, said = '';
      var nu = v.indexOf('bottle@') === 0 ? 'bottle' : v === 'keg@5.16' ? 'keg' : v;
      if (v === 'keg@5.16') { var kp = String(it.pack || '').replace(/\b\d+(?:\.\d+)?\s*(gal|gallons?)\b/i, '').replace(/[⅙½¼]\s*keg|1\/[246]\s*(bbl|barrel|keg)?|sixtel|half\s*barrel/ig, '').trim(); it.pack = '5.16 gal' + (kp ? ' ' + kp : ''); }
      if (v.indexOf('bottle@') === 0) {
        var ml = +v.slice(7), lab = ml >= 1000 ? (ml / 1000) + 'L' : ml + 'ml', pk = String(it.pack || '');
        it.pack = /(\d+(?:\.\d+)?)\s*(ml|l|lt|ltr|liter|litre)\b/i.test(pk) ? pk.replace(/(\d+(?:\.\d+)?)\s*(ml|l|lt|ltr|liter|litre)\b/i, lab) : (pk ? lab + ' ' + pk : lab);
      }
      var a = GRAMS[old.unit], b = GRAMS[nu];
      if (a && b && old.unit !== nu) {   // lb → oz: the cost and par follow, so the value on hand stays the same
        var k = b / a;
        if (hasCost(it)) it.cost = Math.round(+it.cost * k * 10000) / 10000;
        if (it.par != null) it.par = Math.round(+it.par / k * 100) / 100;
        said = ' Cost is now ' + money(+it.cost || 0) + ' per ' + nu + (it.par != null ? ', par ' + qty(it.par) : '') + '.';
      } else if (old.unit && old.unit !== nu && hasCost(it) && v.indexOf('bottle@') !== 0) said = ' Check the cost: it’s still ' + money(+it.cost) + ', now per ' + nu + '.';
      it.unit = nu;
      status('Saving…', 'dirty');
      saveItems([it]).then(function () { status('Counted in ' + (v.indexOf('bottle@') === 0 ? mlLabel(+v.slice(7)) + ' bottles' : v === 'keg@5.16' ? 'kegs (5.16 gal)' : nu) + '.' + said, 'ok'); }, function (e) { Object.assign(it, old); render(); saveErr(e); });
      var sc = document.scrollingElement, y = sc ? sc.scrollTop : 0; render(); if (sc) sc.scrollTop = y;
    });
    return sel;
  }
  /* ---------- typing a price in by hand, the way a scanned invoice line would: it goes into the price history (a later,
     newer invoice scan replaces it as the cost), and the vendor + name on the invoice are remembered for the scanner ---------- */
  // everything about an item: where it is, when it was added and changed, its counts, invoices, names and recipes
  function itemInfo(it, closeIt) {
    var hs = (I.priceHist && I.priceHist[it.id]) || [], counts = countsOf(it), names = invNames(it), lp = hs[0];
    var when = function (t) { return t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; };
    var facts = [
      ['Inventory', catOf(it.category).label + (it.category === 'bev' ? ' · ' + (SUBN_UI[subOf(it)] || '') : '') + ' · ' + (it.section || 'Other')],
      ['Added', when(it.created_at)], ['Last changed', when(it.updated_at)],
      ['Cost', hasCost(it) ? money(+it.cost) + (it.unit ? ' / ' + it.unit : '') + (lp ? ' · from ' + (lp.invoice_id ? 'an invoice' : 'a typed-in price') + ' ' + shortDay(lp.price_date) : ' · typed in') : 'none yet'],
      ['Last counted', counts.length ? shortDay(counts[0].date) + ' · ' + qty(counts[0].n) + ' ' + (it.unit || '') : 'never'],
      ['On invoices as', names.length ? names.slice(0, 3).map(function (x) { return x.desc + ' (' + x.vendor + ')'; }).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') : 'not matched yet']
    ];
    return h('div', { cls: 'iv-info' }, [
      h('dl', { cls: 'iv-facts' }, facts.reduce(function (a, f) { return a.concat([h('dt', { text: f[0] }), h('dd', { text: f[1] })]); }, [])),
      h('div', { cls: 'iv-info-a' }, [
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Enter a price', on: { click: function () { closeIt(); priceDialog(it); } } }),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Invoice names' + (names.length ? ' (' + names.length + ')' : ''), on: { click: function () { closeIt(); matchDialog(it); } } })
      ])
    ]);
  }
  // the item on the menu guests see: what it says there, and adding it
  function guestMenuFor(it) {
    var C = window.EdenCosting, tabs = menu().tabs || [], out = [];
    if (it.category === 'bev' && C) {
      var links = C.linksFor(it, C.menuList(menu()));
      tabs.forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (m) { if (m && links.some(function (l) { return l.tab === t.id && l.name === m.name && (l.desc || '') === (m.desc || ''); })) out.push({ t: t, g: g, m: m }); }); }); });
    } else if (it.category === 'food') {
      var words = uniq([showName(it), it.name].map(keyOf)).filter(function (w) { return w.length > 2; }), recs = recipesFor(it.id).map(function (r) { return keyOf(r.name); });
      tabs.forEach(function (t) { if (!/food|kitchen/i.test(t.id + ' ' + t.label)) return; (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (m) {
        if (!m || !m.name) return; var txt = keyOf(m.name + ' ' + (m.desc || ''));
        if (recs.indexOf(keyOf(m.name)) !== -1 || words.some(function (w) { return txt.indexOf(w) !== -1; })) out.push({ t: t, g: g, m: m, via: recs.indexOf(keyOf(m.name)) !== -1 ? 'recipe' : 'mentioned' });
      }); }); });
    }
    return out;
  }
  function menuPanel(it, closeIt) {
    if (it.category === 'paper') return h('span');
    var hits = guestMenuFor(it), wine = function (t) { return /wine/i.test(t.id + ' ' + t.label); };
    var priceText = function (t, m) { return wine(t) ? [m.glass ? '$' + String(m.glass).replace(/^\$/, '') + ' glass' : '', (m.bottle || m.price) ? '$' + String(m.bottle || m.price).replace(/^\$/, '') + ' bottle' : ''].filter(Boolean).join(' · ') : m.price ? '$' + String(m.price).replace(/^\$/, '') : ''; };
    var cards = hits.map(function (x) {
      var m = x.m, rows = [['Menu', (x.t.label || x.t.id) + ' · ' + (x.g.title || '')], ['Price', priceText(x.t, m)], ['Description', m.desc], ['Grape', m.grape], ['Region', m.appellation || (wine(x.t) ? m.src : '')], ['Country', m.country], ['Producer / source', wine(x.t) ? '' : m.src], ['Pairing', m.pair ? m.pair + (m.pairPrice ? ' · $' + m.pairPrice : '') : ''], ['Shown to guests', m.hidden ? 'No — hidden' : 'Yes'], x.via ? ['How it’s linked', x.via === 'recipe' ? 'A recipe with this ingredient has this name' : 'Named in the dish'] : null].filter(function (r) { return r && r[1]; });
      return h('div', { cls: 'iv-gm' }, [h('b', { text: m.name }), h('dl', { cls: 'iv-facts' }, rows.reduce(function (a, r) { return a.concat([h('dt', { text: r[0] }), h('dd', { text: r[1] })]); }, []))]);
    });
    var box = h('div', { cls: 'iv-gmenu' }, [h('div', { cls: 'iv-gmh' }, [h('b', { text: 'On the guest menu' }), h('a', { href: '#menu', cls: 'sc-link', text: 'Open the menu editor →', on: { click: function () { closeIt(); } } })])]);
    if (cards.length) cards.forEach(function (c) { box.appendChild(c); });
    else box.appendChild(h('p', { cls: 'iv-muted', text: it.category === 'food' ? 'No dish on the Kitchen menu uses or names this yet.' : 'Not on the menu guests see.' }));
    if (it.category === 'food') return box;   // dishes are added from Recipes, not one ingredient
    box.appendChild(addToMenuForm(it, closeIt, !!cards.length));
    return box;
  }
  function addToMenuForm(it, closeIt, already) {
    var tabs = (menu().tabs || []).filter(function (t) { return !/food|kitchen/i.test(t.id + ' ' + t.label); });
    var can = I.ctx.addMenuItem && (!I.ctx.canAddMenu || I.ctx.canAddMenu());
    var g = subOf(it), want = g === 'wine' ? /wine/i : g === 'liquor' ? /spirit/i : isBrew(it) ? /coffee|tea/i : /beer|soft/i;
    var tabSel = h('select', { 'aria-label': 'Menu' }, tabs.map(function (t) { return h('option', { value: t.id, text: t.label || t.id }); }));
    var def = tabs.filter(function (t) { return want.test(t.id + ' ' + t.label); })[0]; if (def) tabSel.value = def.id;
    var grpSel = h('select', { 'aria-label': 'Section' });
    var C = window.EdenCosting;
    var f = { name: h('input', { type: 'text', value: showName(it) }), desc: h('input', { type: 'text', placeholder: 'What guests read under the name' }),
      price: h('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 14' }), glass: h('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 16' }), bottle: h('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 64' }),
      grape: h('input', { type: 'text', placeholder: 'e.g. Cabernet Franc' }), region: h('input', { type: 'text', placeholder: 'e.g. Finger Lakes, NY' }), src: h('input', { type: 'text', placeholder: 'Producer · place, e.g. Albany Distilling · Albany, NY' }) };
    var wineRows = h('div', null, [h('div', { cls: 'sc-row2' }, [lbl('Glass price ($)', f.glass), lbl('Bottle price ($)', f.bottle)]), h('div', { cls: 'sc-row2' }, [lbl('Grape', f.grape), lbl('Region', f.region)])]);
    var otherRows = h('div', { cls: 'sc-row2' }, [lbl('Price ($)', f.price), lbl('Producer / source', f.src)]);
    var hint = h('p', { cls: 'iv-pcalc' }), msg = h('p', { cls: 'sc-msg', role: 'status' });
    function isWineTab() { return /wine/i.test(tabSel.value + ' ' + (tabSel.selectedOptions[0] || {}).textContent); }
    function paintGroups() {
      var t = tabs.filter(function (x) { return x.id === tabSel.value; })[0]; grpSel.innerHTML = '';
      ((t && t.groups) || []).forEach(function (gr) { grpSel.appendChild(h('option', { value: gr.id, text: gr.title || gr.id })); });
      var sec = keyOf(it.section).replace(/ (wine|beer)$/, ''), best = ((t && t.groups) || []).filter(function (gr) { var k = keyOf(gr.title); return k && (sec.indexOf(k) !== -1 || k.indexOf(sec) !== -1); })[0];
      if (best) grpSel.value = best.id;
      wineRows.hidden = !isWineTab(); otherRows.hidden = isWineTab(); paintHint();
    }
    function paintHint() {   // the cost % it would run at
      if (!C || !hasCost(it)) { hint.textContent = ''; return; }
      var one = C.oneCost(it), ml = C.bottleMl(it), S = C.settings, parts = [];
      if (isWineTab()) { var gp = num(f.glass.value), bp = num(f.bottle.value); if (gp) parts.push(C.pctText(one * S.glass_oz * 29.5735 / ml / gp) + ' by the glass'); if (bp) parts.push(C.pctText(one / bp) + ' by the bottle'); }
      else { var p = num(f.price.value); if (p) parts.push(C.pctText((g === 'liquor' ? one * S.pour_oz * 29.5735 / ml : one) / p) + (g === 'liquor' ? ' for a ' + S.pour_oz + ' oz pour' : '')); }
      hint.textContent = parts.length ? 'Cost ' + parts.join(' · ') : '';
    }
    tabSel.addEventListener('change', paintGroups); [f.glass, f.bottle, f.price].forEach(function (x) { x.addEventListener('input', paintHint); });
    paintGroups();
    var btn = h('button', { type: 'button', cls: 'ed-btn', text: 'Add to the guest menu', disabled: !can, on: { click: add } });
    function add() {
      var name = f.name.value.trim(); if (!name) { msg.textContent = 'Give it the name guests will see.'; return; }
      if (!grpSel.value) { msg.textContent = 'Pick a section of the menu.'; return; }
      var clean = function (x) { var v = num(x.value); return v != null ? String(v) : ''; }, item;
      if (isWineTab()) { var bp = clean(f.bottle), gp = clean(f.glass); if (!bp && !gp) { msg.textContent = 'Put in a glass or bottle price.'; return; } item = { name: name, desc: f.desc.value.trim(), glass: gp, bottle: bp, price: bp || gp, grape: f.grape.value.trim(), appellation: f.region.value.trim(), src: f.region.value.trim() }; }
      else { var pr = clean(f.price); if (!pr) { msg.textContent = 'Put in the menu price.'; return; } item = { name: name, desc: f.desc.value.trim(), price: pr, src: f.src.value.trim() }; }
      btn.disabled = true; msg.textContent = 'Adding to the menu…';
      I.ctx.addMenuItem({ tab: tabSel.value, gid: grpSel.value, item: item }).then(function (ok) {
        if (!ok) { btn.disabled = false; msg.textContent = 'Couldn’t add it to the menu. Open the menu editor and try again.'; return; }
        if (I.costCols) { it.menu_refs = [{ tab: tabSel.value, name: item.name, desc: item.desc }]; saveItems([it]).catch(function () {}); }
        closeIt(); render(); status('Added “' + name + '” to the ' + (tabSel.selectedOptions[0] || {}).textContent + ' menu' + (I.costCols ? ' and linked it to this item' : '') + '. It’s on the website now.', 'ok');
      });
    }
    return h('details', { cls: 'iv-gadd', open: already ? null : '' }, [h('summary', { text: already ? '+ Add it to the menu again (another section or size)' : '+ Add it to the guest menu' }),
      can ? null : h('p', { cls: 'iv-muted', text: 'Only people who can edit the menu can add to it.' }),
      h('div', { cls: 'sc-row2' }, [lbl('Menu', tabSel), lbl('Section', grpSel)]), lbl('Name guests see', f.name), lbl('Description', f.desc), wineRows, otherRows, hint, msg, h('div', { cls: 'iv-info-a' }, [btn])]);
  }
  function countsOf(it) {
    return I.counts.filter(function (c) { return c.category === it.category && c.counts && c.counts[it.id] != null; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })
      .map(function (c) { return { date: c.count_date, n: +c.counts[it.id], by: c.counted_by || '' }; });
  }
  function itemActivity(it) {
    var counts = countsOf(it), lines = [];
    (I.invoices || []).forEach(function (v) { (v.lines || []).forEach(function (L) { if (L && L.item_id === it.id) lines.push({ v: v, L: L }); }); });
    var recs = it.category === 'food' ? recipesFor(it.id) : [];
    var C = window.EdenCosting, menuL = it.category === 'bev' && C ? C.linksFor(it, I.menuAll || C.menuList(menu())) : [];
    var sec = function (title, n, kids, open) { return h('details', { cls: 'iv-act', open: open ? '' : null }, [h('summary', { text: title + ' · ' + n }), kids]); };
    return h('div', { cls: 'iv-acts' }, [
      h('b', { text: 'In the system' }),
      sec('Counts', counts.length, counts.length ? h('table', { cls: 'iv-mini' }, [h('thead', null, h('tr', null, [h('th', { text: 'Date' }), h('th', { cls: 'r', text: 'Count' }), h('th', { cls: 'r', text: 'Value now' }), h('th', { text: 'Counted by' })])),
        h('tbody', null, counts.slice(0, 24).map(function (c) { return h('tr', null, [h('td', { text: shortDay(c.date) }), h('td', { cls: 'r', text: qty(c.n) + ' ' + (it.unit || '') }), h('td', { cls: 'r', text: hasCost(it) ? money(c.n * +it.cost) : '—' }), h('td', { text: c.by })]); }))]) : h('p', { cls: 'iv-muted', text: 'Not counted yet.' }), true),
      sec('On scanned invoices', lines.length, lines.length ? h('table', { cls: 'iv-mini' }, [h('thead', null, h('tr', null, [h('th', { text: 'Date' }), h('th', { text: 'Vendor · line' }), h('th', { cls: 'r', text: 'Qty' }), h('th', { cls: 'r', text: 'Price' }), h('th', { cls: 'r', text: 'Total' })])),
        h('tbody', null, lines.slice(0, 30).map(function (x) { var L = x.L; return h('tr', null, [h('td', { text: shortDay(x.v.invoice_date) }), h('td', null, [x.v.vendor || '', h('small', { text: L.description })]), h('td', { cls: 'r', text: [L.qty != null ? qty(+L.qty) : '', L.unit || ''].join(' ').trim() }), h('td', { cls: 'r', text: L.unit_price != null ? money(+L.unit_price) : '' }), h('td', { cls: 'r', text: L.extended != null ? money(+L.extended) : '' })]); }))]) : h('p', { cls: 'iv-muted', text: 'Not on a scanned invoice in the last year.' })),
      it.category === 'food' ? sec('Used in recipes', recs.length, recs.length ? h('ul', { cls: 'iv-rlist2' }, recs.map(function (r) { return h('li', { text: r.name }); })) : h('p', { cls: 'iv-muted', text: 'Not in a recipe yet.' })) : null,
      null
    ]);
  }
  function priceBtn(it) {
    var lp = lastPrice(it);
    return h('button', { type: 'button', cls: 'iv-pricebtn' + (lp ? '' : ' none'), title: 'Type in a price from an invoice', on: { click: function () { priceDialog(it); } } },
      lp ? [money(+lp.invoice_price || +lp.unit_cost) + (lp.invoice_unit ? ' / ' + lp.invoice_unit : ''), h('small', { text: ' · ' + shortDay(lp.price_date).replace(/, \d{4}$/, '') + (lp.invoice_id ? '' : ' · typed in') })] : '+ Enter price');
  }
  function lastPrice(it) { var hs = (I.priceHist && I.priceHist[it.id]) || []; return hs[0] || null; }
  // type-ahead for a free-text vendor box: as you type, matching vendors drop down under it (tap or Enter to fill;
  // anything typed that isn't on the list is kept as a new vendor). Works on iPad, where <datalist> doesn't.
  function vendSuggest(inp) {
    inp.removeAttribute('list'); inp.setAttribute('autocomplete', 'off'); inp.setAttribute('aria-autocomplete', 'list');
    var pop = null, hits = [], at = -1;
    function close() { if (pop) { pop.remove(); pop = null; } window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); }
    function place() { if (!pop) return; var r = inp.getBoundingClientRect(), below = window.innerHeight - r.bottom; pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8)) + 'px'; pop.style.minWidth = Math.max(r.width, 220) + 'px'; if (below < 220 && r.top > below) { pop.style.top = ''; pop.style.bottom = (window.innerHeight - r.top + 4) + 'px'; pop.style.maxHeight = Math.min(300, r.top - 16) + 'px'; } else { pop.style.bottom = ''; pop.style.top = (r.bottom + 4) + 'px'; pop.style.maxHeight = Math.min(300, below - 16) + 'px'; } }
    function paint() {
      var typed = normS(inp.value), words = typed.split(' ').filter(Boolean);
      hits = vendorList().filter(function (v) { var t = normS(v); return t !== typed && words.every(function (w) { return t.indexOf(w) !== -1; }); })
        .sort(function (a, b) { return (normS(a).indexOf(typed) === 0 ? 0 : 1) - (normS(b).indexOf(typed) === 0 ? 0 : 1) || a.localeCompare(b); }).slice(0, 40);
      if (!hits.length) { close(); return; }
      if (!pop) { pop = h('div', { cls: 'iv-sp-pop iv-vsug', role: 'listbox' }); document.body.appendChild(pop); window.addEventListener('scroll', place, true); window.addEventListener('resize', place); }
      pop.innerHTML = ''; at = words.length ? 0 : -1;
      hits.forEach(function (v, i) {
        var b = h('button', { type: 'button', cls: 'iv-sp-o' + (i === at ? ' on' : ''), role: 'option', 'data-i': String(i) }, [h('span', { text: v })]);
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { pick(v); });
        pop.appendChild(b);
      });
      place();
    }
    function mark() { if (!pop) return; [].forEach.call(pop.querySelectorAll('.iv-sp-o'), function (b) { var on = +b.getAttribute('data-i') === at; b.classList.toggle('on', on); if (on) b.scrollIntoView({ block: 'nearest' }); }); }
    function pick(v) { inp.value = v; close(); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); close(); }
    inp.addEventListener('focus', function () { if (inp._was == null) inp._was = inp.value; paint(); });
    inp.addEventListener('change', function (e) {
      var v = inp.value.trim();
      if (!v || normS(v) === normS(inp._was || '') || vendorExists(v)) { inp._was = inp.value; return; }
      if (confirmNewVendor(v)) { inp._was = inp.value; return; }
      e.stopImmediatePropagation(); inp.value = inp._was || ''; inp.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(function () { inp.focus(); }, 0);
    }, true);
    inp.addEventListener('input', function (e) { if (e.isTrusted !== false) paint(); });
    inp.addEventListener('blur', function () { setTimeout(close, 150); });
    inp.addEventListener('keydown', function (e) {
      if (!pop) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); at = Math.min(hits.length - 1, at + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); at = Math.max(0, at - 1); mark(); }
      else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); e.stopPropagation(); pick(hits[at]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    return inp;
  }
  window.EdenVendSuggest = function (inp) { return vendSuggest(inp); };
  // a vendor name that isn't one of yours yet: ask before it goes in (and point out a close match, in case it's a typo)
  function vendorExists(v) { var k = normS(v); return !k || vendorList().some(function (x) { return normS(x) === k; }); }
  function closeVendor(v) {
    var k = normS(v), lk = looseVendor(v), best = null, bd = 99;
    vendorList().forEach(function (x) {
      var xk = normS(x); if (!xk) return;
      var d = (looseVendor(x) === lk || xk.indexOf(k) === 0 || k.indexOf(xk) === 0) ? 0 : lev(xk, k);
      if (d < bd) { bd = d; best = x; }
    });
    return bd <= Math.max(2, Math.floor(k.length / 5)) ? best : null;
  }
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 99;
    var prev = [], i, j; for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) { var cur = [i]; for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[b.length];
  }
  function confirmNewVendor(v) {
    v = String(v || '').trim(); if (!v || vendorExists(v)) return true;
    var near = closeVendor(v);
    return window.confirm('“' + v + '” isn’t one of your vendors yet.' + (near ? '\n\nDid you mean “' + near + '”?' : '') + '\n\nAdd “' + v + '” as a new vendor?' + (near ? ' (Cancel to go back and pick “' + near + '”.)' : ''));
  }
  window.EdenConfirmNewVendor = confirmNewVendor;
  // every vendor: on items, scanned invoices, prices typed in on the inventory sheet, and ones added on the Vendors card; A–Z
  function vendorList() {
    if (I._vl) return I._vl.slice();
    I._vl = vendorListRaw(); return I._vl.slice();
  }
  function vendorListRaw() {
    var typed = []; Object.keys(I.priceHist || {}).forEach(function (k) { (I.priceHist[k] || []).forEach(function (p) { if (p && p.vendor) typed.push(p.vendor); }); });
    return uniq(I.items.map(function (x) { return x.vendor; }).concat((I.invoices || []).map(function (v) { return v.vendor; }), typed, Object.keys(I.vendInfo || {})).map(function (v) { return String(v || '').trim(); }))
      .sort(function (a, b) { return a.localeCompare(b, undefined, { sensitivity: 'base' }); });
  }
  var RCV_UNITS = ['case', 'each', 'bottle', 'can', 'keg', 'lb', 'oz', 'kg', 'g', 'gal', 'qt', 'box', 'bag', 'pack', 'dozen', 'bunch', 'flat', 'tray', 'sleeve', 'roll'];
  function priceDialog(it) {
    var cu = it.unit || 'each', lp = lastPrice(it);
    var rcvSel = h('select', { 'aria-label': 'Price is per' }, uniq([it.order_unit || cu, cu].concat(RCV_UNITS)).map(function (u) { return h('option', { value: u, text: u === cu ? u + ' (what it’s counted in)' : u }); }));
    var f = {
      line: h('input', { type: 'text', value: (invNames(it)[0] && invNames(it)[0].desc) || (lp && lp.invoice_line) || it.name || '', placeholder: 'What the invoice calls it' }),
      vendor: vendSuggest(h('input', { type: 'text', value: it.vendor || (lp && lp.vendor) || '', placeholder: 'e.g. Sysco' })),
      date: h('input', { type: 'date', value: iso(new Date()) }),
      price: h('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 42.50', value: '' }),
      per: h('input', { type: 'text', inputmode: 'decimal', value: it.per_case != null ? qty(+it.per_case) : '', placeholder: 'e.g. 12' })
    };
    rcvSel.value = it.order_unit || cu;
    var perWrap = lbl('How many ' + cu + ' in one', f.per), perLbl = perWrap.querySelector('span');
    var out = h('p', { cls: 'iv-pcalc' }), msg = h('p', { cls: 'sc-msg', role: 'status' });
    function perUnit() {   // counted units in one received unit
      var r = rcvSel.value;
      if (r === cu) return 1;
      if (GRAMS[r] && GRAMS[cu]) return GRAMS[r] / GRAMS[cu];
      var kg = kegGal(); if (r === 'keg' && cu === 'gal') return kg; if (r === 'gal' && cu === 'keg') return 1 / kg;
      var n = num(f.per.value); return n > 0 ? n : null;
    }
    function kegGal() { var C = window.EdenCosting; return C && C.kegOz ? C.kegOz(it) / 128 : 5.16; }
    function paint() {
      var r = rcvSel.value, conv = r === cu || (GRAMS[r] && GRAMS[cu]) || (r === 'keg' && cu === 'gal') || (r === 'gal' && cu === 'keg');
      perWrap.hidden = !!conv; perLbl.textContent = 'How many ' + cu + ' in one ' + r;
      var p = num(f.price.value), k = perUnit();
      out.textContent = p != null && k ? '= ' + money(p / k) + ' per ' + cu + (hasCost(it) ? ' (now ' + money(+it.cost) + ')' : '') : p != null ? 'Fill in how many ' + cu + ' come in one ' + r + '.' : '';
    }
    [f.price, f.per].forEach(function (x) { x.addEventListener('input', paint); }); rcvSel.addEventListener('change', paint); paint();
    var m = modal('Enter a price · ' + showName(it), [
      h('p', { cls: 'sc-sub', text: 'Type it in the way it’s on the invoice. It goes into the price history like a scanned line, and becomes the cost unless a newer invoice is already in. Scanning a later invoice replaces it.' }),
      h('div', { cls: 'sc-row2' }, [lbl('Name on the invoice', f.line), lbl('Vendor', f.vendor)]),
      h('div', { cls: 'sc-row2' }, [lbl('Invoice price ($)', f.price), lbl('Price is per', rcvSel)]),
      h('div', { cls: 'sc-row2' }, [perWrap, lbl('Invoice date', f.date)]),
      out, msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Save price', on: { click: save } })]);
    setTimeout(function () { f.price.focus(); }, 30);
    f.price.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    function save() {
      var p = num(f.price.value), k = perUnit(), d = f.date.value || iso(new Date()), vendor = f.vendor.value.trim(), line = f.line.value.trim() || it.name, r = rcvSel.value;
      if (p == null || p < 0) { msg.textContent = 'Type the price from the invoice.'; f.price.focus(); return; }
      if (!k) { msg.textContent = 'Fill in how many ' + cu + ' come in one ' + r + '.'; f.per.focus(); return; }
      var c = Math.round(p / k * 10000) / 10000, newest = !lp || String(d) >= String(lp.price_date);
      var row = { item_id: it.id, price_date: d, vendor: vendor, invoice_line: line, invoice_price: p, invoice_unit: r, per_unit: k, unit_cost: c, old_cost: hasCost(it) ? +it.cost : null };
      msg.textContent = 'Saving…';
      sb().from('inventory_prices').insert(row).then(function (res) {
        if (res.error) throw res.error;
        var old = { cost: it.cost, vendor: it.vendor, order_unit: it.order_unit, per_case: it.per_case };
        if (newest) it.cost = c;
        if (vendor) it.vendor = vendor;
        if (I.orderCols) { it.order_unit = r === cu ? '' : r; if (r !== cu && !(GRAMS[r] && GRAMS[cu])) it.per_case = k; }
        var jobs = [saveItems([it]).catch(function (e) { Object.assign(it, old); throw e; })];
        if (vendor && line) jobs.push(sb().from('inventory_item_links').upsert([{ vendor_key: normS(vendor), line_key: 'desc:' + normS(line), item_id: it.id, per_unit: k, updated_at: new Date().toISOString() }], { onConflict: 'vendor_key,line_key' }).then(function () {}, function () {}));
        return Promise.all(jobs);
      }).then(function () {
        m.close();
        status('Saved ' + money(p) + ' per ' + r + (newest ? ': cost is now ' + money(c) + ' per ' + cu + '.' : ' to the history (a newer invoice price is still the cost).'), 'ok');
        return Promise.all([loadInvLines(), loadMatch()]).then(function () { return rechain(it.id, { date: d }); });
      }, function (e) { msg.textContent = isPerm(e) ? 'Your role can’t change prices.' : 'Couldn’t save. Check your connection and try again.'; });
    }
  }
  // vendor, typed on the row
  function vendorInput(it) {
    function setV(v) {
      v = String(v || '').trim(); var old = it.vendor || ''; if (v === old) return;
      it.vendor = v; status('Saving…', 'dirty');
      saveItems([it]).then(function () { status(v ? 'Vendor: ' + v + '.' : 'Vendor cleared.', 'ok'); }, function (e) { it.vendor = old; saveErr(e); });
      var sc = document.scrollingElement, y = sc ? sc.scrollTop : 0; render(); if (sc) sc.scrollTop = y;
    }
    var inp = searchPick({ cls: 'iv-vendinp', value: it.vendor || '', placeholder: 'Vendor', label: 'Vendor for ' + showName(it), none: 'No vendor called',
      items: vendorList().map(function (v) { return { key: v, label: v }; }),
      extra: [{ key: '__new', special: true, add: true, label: '+ New vendor…' }, { key: '__combine', special: true, add: true, label: 'Combine two vendors…' }].concat(it.vendor ? [{ key: '__none', special: true, label: 'No vendor' }] : []),
      addNew: function (t) { return '+ Add “' + t + '” as a new vendor'; },
      onPick: function (x) {
        if (x.key === '__new') { var n = window.prompt('Name of the new vendor:'); if (n && n.trim() && confirmNewVendor(n)) setV(n); return; }
        if (x.key === '__none') { setV(''); return; }
        if (x.key === '__combine') { var g = dupVendors().filter(function (gr) { return gr.indexOf(it.vendor) !== -1; })[0]; combineDialog(g || (it.vendor ? [it.vendor] : null)); return; }
        if (x.add && !confirmNewVendor(x.text)) return;
        setV(x.add ? x.text : x.key);
      } });
    return inp;
  }
  // received in: how it comes on the invoice, and how many counted units are in one
  function rcvEditor(it) {
    var cu = it.unit || 'each';
    var sel = h('select', { cls: 'iv-rcvsel', 'aria-label': 'Received in: ' + showName(it), title: 'How it comes on the invoice' }, [h('option', { value: '', text: 'Same as counted' })].concat(uniq((it.order_unit ? [it.order_unit] : []).concat(RCV_UNITS)).filter(function (u) { return u !== cu; }).map(function (u) { return h('option', { value: u, text: u }); })));
    sel.value = it.order_unit && it.order_unit !== cu ? it.order_unit : '';
    var conv = function (r) { return GRAMS[r] && GRAMS[cu]; };
    var n = h('input', { type: 'text', inputmode: 'decimal', cls: 'iv-pcinp', value: it.per_case != null ? qty(+it.per_case) : '', placeholder: '#', 'aria-label': cu + ' in one ' + (sel.value || 'case') });
    var of = h('span', { cls: 'iv-rcvof' }, ['of ', n, ' ' + cu]);
    of.hidden = !sel.value || !!conv(sel.value);
    function save(msgText) {
      status('Saving…', 'dirty');
      saveItems([it]).then(function () { status(msgText, 'ok'); }, saveErr);
    }
    sel.addEventListener('change', function () {
      it.order_unit = sel.value; of.hidden = !sel.value || !!conv(sel.value);
      if (!sel.value) { save('Received the same way it’s counted.'); return; }
      if (!of.hidden && !n.value) { n.focus(); status('How many ' + cu + ' in one ' + sel.value + '?', 'dirty'); it.per_case = null; }
      save('Received in ' + sel.value + (of.hidden || !n.value ? '' : ' of ' + n.value + ' ' + cu) + '.');
    });
    n.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); n.blur(); } });
    n.addEventListener('change', function () { var v = num(n.value); if (n.value.trim() && !(v > 0)) { n.classList.add('bad'); return; } n.classList.remove('bad'); it.per_case = v; save(sel.value + ' of ' + qty(v) + ' ' + cu + '.'); });
    return h('div', { cls: 'iv-rcved' }, [sel, of]);
  }
  // move an item to another section from its row
  function catSections(cid) { return uniq((SECTIONS[cid] || []).concat(I.items.filter(function (x) { return x.category === cid; }).map(function (x) { return x.section; }))); }
  function secSelect(it) {
    var list = catSections(it.category); if (it.section && list.indexOf(it.section) === -1) list.unshift(it.section);
    var sel = h('select', { cls: 'iv-secsel', 'aria-label': 'Section for ' + showName(it), title: 'Move to another section' },
      (it.section ? [] : [h('option', { value: '', text: 'Other' })]).concat(list.map(function (x) { return h('option', { value: x, text: x }); }), [h('option', { value: '__new', text: 'New section…' })]));
    sel.value = it.section || '';
    sel.addEventListener('change', function () {
      var v = sel.value;
      if (v === '__new') { v = (window.prompt('Name of the new section:') || '').trim(); if (!v) { sel.value = it.section || ''; return; } }
      if (v === (it.section || '')) return;
      var old = it.section, sc = document.scrollingElement, y = sc ? sc.scrollTop : 0;
      it.section = v;
      if (it.category === 'bev' && I.sub && I.sub !== 'all' && subOf(it) !== I.sub) I.sub = 'all';   // moved to Beer/Wine/Liquor/N/A: keep it in view
      status('Moving to ' + v + '…', 'dirty');
      saveItems([it]).then(function () { status('Moved ' + showName(it) + ' to ' + v + '.', 'ok'); }, function (e) { it.section = old; render(); saveErr(e); });
      render(); if (sc) sc.scrollTop = y;
      var row = I.el.querySelector('[data-oh="' + it.id + '"]'); if (row) { var tr = row.closest('tr'); tr.classList.add('iv-moved'); tr.scrollIntoView({ block: 'center' }); }
    });
    return sel;
  }
  // the par, typed right on the sheet; saves on Enter or when you leave the box
  function parInput(it, after, field) {
    field = field || 'par';
    var isMax = field === 'max_qty', nav = isMax ? '.iv-max' : '.iv-par:not(.iv-max)';
    var inp = h('input', { type: 'text', inputmode: 'decimal', cls: 'iv-par' + (isMax ? ' iv-max' : ''), value: qty(it[field]), 'aria-label': (isMax ? 'Maximum: ' : 'Par: ') + showName(it), autocomplete: 'off', title: isMax ? 'Maximum: the most to have on hand. Over it, it goes on the Use first list.' : 'Par: how much to keep on hand' });
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var all = [].slice.call(I.el.querySelectorAll(nav)).filter(function (x) { return x.closest('tr').style.display !== 'none'; });
        var i = all.indexOf(inp) + (e.key === 'ArrowUp' ? -1 : 1);
        if (all[i]) { all[i].focus(); } else inp.blur();
      } else if (e.key === 'Escape') { inp.value = qty(it[field]); inp.blur(); }
    });
    inp.addEventListener('change', function () {
      var t = inp.value.trim(), v = t === '' ? null : num(t);
      if (t !== '' && (v == null || v < 0)) { inp.classList.add('bad'); return; }
      inp.classList.remove('bad');
      if (v === it[field] || (v != null && it[field] != null && +it[field] === v)) return;
      var old = it[field]; it[field] = v; after();
      status(isMax ? 'Saving maximum…' : 'Saving par…', 'dirty');
      saveItems([it]).then(function () { status((isMax ? 'Maximum saved' : 'Par saved') + ' — the order list' + (isMax ? ' and Use first list are' : ' is') + ' up to date.', 'ok'); }, function (e) { it[field] = old; inp.value = qty(old); after(); saveErr(e); });
    });
    return inp;
  }
  // grow each name box to fit its text. Browsers that can do it in CSS (field-sizing) need nothing; otherwise every box is
  // measured in ONE pass per frame (all heights cleared, then all read, then all set) instead of a page layout per row.
  var FIELD_SIZING = !!(window.CSS && CSS.supports && CSS.supports('field-sizing', 'content'));
  var fitQ = [], fitT = 0;
  function fitNow(inp) { if (FIELD_SIZING) return; inp.style.height = 'auto'; inp.style.height = inp.scrollHeight + 'px'; }
  function fitBox(inp) {
    if (FIELD_SIZING) return;
    fitQ.push(inp);
    if (!fitT) fitT = requestAnimationFrame(function () {
      var q = fitQ.filter(function (x) { return x.isConnected; }); fitQ = []; fitT = 0;
      q.forEach(function (x) { x.style.height = 'auto'; });
      var hs = q.map(function (x) { return x.scrollHeight; });
      q.forEach(function (x, i) { x.style.height = hs[i] + 'px'; });
    });
  }
  function nameInput(it) {
    var field = nameField(it);
    var used = recipesFor(it.id).map(function (x) { return x.name; }).join(', ');
    // a box that grows to show the whole name, on as many lines as it takes
    var inp = h('textarea', { cls: 'iv-nameinp', rows: '1', placeholder: it.name, 'aria-label': 'Item name: ' + it.name, autocomplete: 'off', spellcheck: 'false',
      title: used ? 'Used in: ' + used : 'Type your name for this item' });
    inp.value = showName(it);
    var fit = function () { fitBox(inp); };
    inp.addEventListener('input', function () { fitNow(inp); });
    fit();
    if (window.ResizeObserver && !FIELD_SIZING) { var lastW = 0; new ResizeObserver(function (en) { var w = Math.round(en[0].contentRect.width); if (w !== lastW && inp.isConnected) { lastW = w; fit(); } }).observe(inp); }
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } else if (e.key === 'Escape') { inp.value = showName(it); inp.blur(); } });
    inp.addEventListener('change', function () {
      var v = inp.value.trim().replace(/\s+/g, ' ');
      if (field === 'name' && !v) { inp.value = it.name; return; }
      var old = it[field];
      if ((old || '') === v) return;
      it[field] = v;
      if (!v) inp.value = showName(it); fit();
      status('Saving…', 'dirty');
      saveItems([it]).then(function () { status('Saved', 'ok'); }, function (e) { it[field] = old; inp.value = showName(it); saveErr(e); });
    });
    return inp;
  }
  function totals() {
    var value = 0, counted = 0, below = 0, items = catItems();
    items.forEach(function (it) { var oh = onHand(it); if (oh != null) { counted++; value += oh * (it.cost || 0); if (it.par != null && oh < it.par) below++; } });
    var t = I.el.querySelector('#ivTotal'); if (t) t.textContent = money(value);
    var st = I.el.querySelectorAll('.iv-stat b');
    if (st[0]) st[0].textContent = counted + ' of ' + items.length;
    if (st[1]) st[1].textContent = money(value);
    if (st[2]) st[2].textContent = String(below);
  }
  function applyFilter() {
    var f = keyOf(I.filter);
    I.el.querySelectorAll('.iv-group').forEach(function (g) {
      var any = false;
      g.querySelectorAll('.iv-row').forEach(function (r) {
        var v = r.getAttribute('data-vendor') || '';
        var show = (!f || r.getAttribute('data-name').indexOf(f) !== -1) && (!I.vendor || (I.vendor === '__none' ? !v : v === I.vendor));
        r.style.display = show ? '' : 'none'; if (show) any = true;
      });
      g.style.display = any ? '' : 'none';
    });
    var note = I.el.querySelector('.iv-elsewhere');
    if (note) {
      note.innerHTML = ''; note.hidden = true;
      if (f && I.cat === 'bev' && I.sub && I.sub !== 'all') {
        var other = I.items.filter(function (it) { return it.category === 'bev' && subOf(it) !== I.sub && keyOf(it.name + ' ' + (it.ingredient || '') + ' ' + invNames(it).map(function (x) { return x.desc; }).join(' ') + ' ' + it.vendor + ' ' + it.pack).indexOf(f) !== -1; });
        if (other.length) {
          note.hidden = false;
          note.appendChild(h('span', { text: 'Also found under ' + uniq(other.map(function (it) { return SUBN_UI[subOf(it)]; })).join(', ') + ': ' + other.slice(0, 4).map(showName).join(', ') + (other.length > 4 ? ' +' + (other.length - 4) : '') }));
          note.appendChild(h('button', { type: 'button', cls: 'sc-link', text: 'Show all beverages', on: { click: function () { I.sub = 'all'; render(); } } }));
        }
      }
    }
  }
  function flush() { if (I.pending) { clearTimeout(I.saveT); saveCount(); } }

  function emptyState() {
    var box = h('div', { cls: 'iv-empty' }, [
      h('h2', { text: 'No ' + catOf(I.cat).label.toLowerCase() + ' items yet' }),
      h('p', { text: I.cat === 'bev' ? 'Start from the menu: every wine, beer and spirit on it becomes an item, grouped by type. Then add pars and costs.'
        : I.cat === 'food' ? 'Add items one at a time, import a spreadsheet, or start from the menu: the ingredients named on the Kitchen menu, plus the coffee, tea, juice and soda on the drinks menu.'
        : 'Start with a list of common paper goods (to-go, front of house, kitchen, restroom, cleaning) and edit it to match what you buy.' })
    ]);
    box.appendChild(h('div', { cls: 'iv-empty-a' }, moreTools(true)));
    return box;
  }
  function moreTools(big) {
    var cls = big ? 'ed-btn' : 'ed-btn small';
    return [
      I.cat === 'bev' ? h('button', { type: 'button', cls: cls, text: 'Add wines, beers & spirits from the menu', on: { click: fromMenuBev } }) : null,
      I.cat === 'food' ? h('button', { type: 'button', cls: cls, text: 'Add ingredients from the menu (coffee & soft drinks go to Beverages)', on: { click: fromMenuFood } }) : null,
      I.cat === 'paper' ? h('button', { type: 'button', cls: cls, text: 'Add common paper goods', on: { click: paperStarter } }) : null,
      h('label', { cls: 'ed-btn small sc-file' }, ['Import spreadsheet', h('input', { type: 'file', accept: '.xlsx,.xls,.csv', on: { change: function (ev) { var f = ev.target.files[0]; ev.target.value = ''; if (f) importFile(f); } } })]),
      window.EdenCosting && I.settingsOn ? h('button', { type: 'button', cls: cls, text: 'Pour sizes (' + window.EdenCosting.settings.glass_oz + ' oz wine · ' + window.EdenCosting.settings.pour_oz + ' oz spirits)', on: { click: pourSizes } }) : null,
      h('a', { cls: 'sc-link', href: TEMPLATE, download: 'eden-inventory.xlsx', text: 'Download the inventory spreadsheet' })
    ];
  }

  /* ---------- adding items in bulk ---------- */
  function addMany(list, what) {
    var have = {}; I.items.forEach(function (it) { have[it.category + '|' + keyOf(it.name)] = 1; });
    var fresh = list.filter(function (it) { var k = (it.category || I.cat) + '|' + keyOf(it.name); if (!keyOf(it.name) || have[k]) return false; have[k] = 1; return true; });
    if (!fresh.length) { status('Nothing new to add: those items are already on the list.', 'ok'); return Promise.resolve(); }
    fresh.forEach(function (it, i) { it.id = uid(); it.category = it.category || I.cat; it.sort = i; it.par = it.par == null ? null : it.par; it.cost = it.cost == null ? null : it.cost; });
    status('Adding ' + fresh.length + ' items…', 'dirty');
    return saveItems(fresh).then(function () {
      I.items = I.items.concat(fresh); status('Added ' + fresh.length + ' ' + what + '.', 'ok'); render();
    }, saveErr);
  }
  function menu() { return (I.ctx.getMenu && I.ctx.getMenu()) || window.EDEN_MENU_SEED || { tabs: [] }; }
  function shown(it) { return !it.hidden && it.name; }
  function fromMenuBev() {
    var out = [], tabs = menu().tabs || [];
    var WINE = { sparkling: 'Sparkling wine', white: 'White wine', 'rosé': 'Rosé', rose: 'Rosé', red: 'Red wine', dessert: 'Dessert wine' };
    tabs.forEach(function (t) {
      var lab = String(t.label || '').toLowerCase();
      (t.groups || []).forEach(function (g) {
        var gt = String(g.title || '').trim(), gl = gt.toLowerCase();
        (g.items || []).filter(shown).forEach(function (it) {
          if (/wine/.test(lab) || t.id === 'm-wine') {
            var small = /375/.test(it.bottle || '') ? '375ml' : /1\.5|magnum/i.test(it.bottle || '') ? '1.5L' : '750ml';
            out.push({ section: WINE[gl] || (gt + ' wine'), name: it.name, unit: 'bottle', pack: small, vendor: '' });
          } else if (/beer/.test(lab) || t.id === 'm-beer') {
            if (/draught|draft|tap/.test(gl)) out.push({ section: 'Draught beer', name: it.name, unit: 'keg', pack: it.desc || '', vendor: '' });
            else if (/can|bottle/.test(gl)) out.push({ section: 'Canned beer', name: it.name, unit: 'case', pack: it.desc || '', vendor: '' });
          } else if (/spirit|liquor/.test(lab) || t.id === 'm-spirits') {
            out.push({ section: gt, name: it.name, unit: 'bottle', pack: it.desc || '', vendor: '' });
          } else if ((/cocktail|bar/.test(lab) || t.id === 'm-bar') && /aperitif|amaro|liqueur/.test(gl)) {
            out.push({ section: 'Aperitif', name: it.name, unit: 'bottle', pack: it.desc || '', vendor: '' });
          }
        });
      });
    });
    addMany(out, 'wines, beers and spirits from the menu');
  }
  function fromMenuFood() {
    var P = window.EdenPrep && window.EdenPrep._test, out = [], tabs = menu().tabs || [];
    var kitchen = tabs.filter(function (t) { return t.id === 'm-food' || /kitchen|food/i.test(t.label || ''); })[0];
    if (!kitchen || !P) { status('Couldn’t read the Kitchen menu.', 'err'); return; }
    (kitchen.groups || []).forEach(function (g) {
      (g.items || []).filter(shown).forEach(function (it) {
        P.titleParts(it.name).forEach(function (t) { out.push({ section: 'Menu ingredients', name: t.label, unit: '', pack: '', vendor: '' }); });
        P.splitParts(it.desc).forEach(function (p) { out.push({ section: 'Menu ingredients', name: p, unit: '', pack: '', vendor: '' }); });
      });
    });
    // coffee & tea and soft drinks / juice from the drinks menu
    tabs.forEach(function (t) {
      var lab = String(t.label || '').toLowerCase();
      (t.groups || []).forEach(function (g) {
        var gl = String(g.title || '').toLowerCase();
        var sec = (t.id === 'm-coffee' || /coffee|tea/.test(lab)) ? 'Coffee & tea' : ((t.id === 'm-beer' || /beer|soft/.test(lab)) && /juice|soda|soft|water/.test(gl)) ? 'Soft drinks & juice' : null;
        if (sec) (g.items || []).filter(shown).forEach(function (it) { out.push({ category: 'bev', section: sec, name: it.name, unit: sec === 'Coffee & tea' ? 'bag' : 'case', pack: it.desc || '', vendor: '' }); });
      });
    });
    addMany(out, 'items from the menu (kitchen ingredients go in “Menu ingredients”; coffee, tea and soft drinks go in Beverages → N/A)');
  }
  function paperStarter() { addMany(PAPER_STARTER.map(function (r) { return { section: r[0], name: r[1], unit: r[2], pack: '', vendor: '' }; }), 'common paper goods'); }

  /* ---------- spreadsheet import: Section, Item, Unit, Pack size, Vendor, Par, Cost ---------- */
  function importFile(file) {
    status('Reading ' + file.name + '…');
    var isCsv = /\.csv$/i.test(file.name);
    var rowsP = isCsv ? file.text().then(parseCsv) : (window.XLSX ? Promise.resolve() : loadScript(SHEETJS)).then(function () {
      return file.arrayBuffer().then(function (buf) {
        var wb = window.XLSX.read(buf, { type: 'array' });
        var want = I.cat === 'food' ? /food/i : I.cat === 'paper' ? /paper/i : /beer|wine|liquor|bev|bar/i;
        var name = wb.SheetNames.filter(function (n) { return want.test(n); })[0] || wb.SheetNames[0];
        return window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
      });
    });
    rowsP.then(function (rows) {
      var hi = -1, col = {};
      for (var i = 0; i < Math.min(rows.length, 15) && hi < 0; i++) {
        var r = rows[i].map(function (c) { return String(c).toLowerCase().trim(); });
        var n = r.findIndex(function (c) { return /^(item|item name|name|product|description)\*?$/.test(c); });
        if (n >= 0) {
          hi = i; col.name = n;
          col.section = r.findIndex(function (c) { return /^(section|category|type|area)$/.test(c); });
          col.unit = r.findIndex(function (c) { return /^(unit|count unit|uom|counted in)/.test(c); });
          col.pack = r.findIndex(function (c) { return /pack|size/.test(c); });
          col.vendor = r.findIndex(function (c) { return /vendor|supplier|distributor/.test(c); });
          col.par = r.findIndex(function (c) { return /^par/.test(c); });
          col.cost = r.findIndex(function (c) { return /cost|price/.test(c); });
        }
      }
      if (hi < 0) { status('Couldn’t find an “Item” column in that file. Use the Eden inventory spreadsheet.', 'err'); return; }
      var get = function (r, k) { return col[k] >= 0 ? String(r[col[k]] || '').trim() : ''; };
      var add = [], upd = [];
      rows.slice(hi + 1).forEach(function (r) {
        var name = get(r, 'name'); if (!name || /^example/i.test(name)) return;
        var data = { section: get(r, 'section'), name: name, unit: get(r, 'unit'), pack: get(r, 'pack'), vendor: get(r, 'vendor'), par: num(get(r, 'par')), cost: num(get(r, 'cost')) };
        var hit = I.items.filter(function (x) { return x.category === I.cat && keyOf(x.name) === keyOf(name); })[0];
        if (hit) { Object.keys(data).forEach(function (k) { if (data[k] !== '' && data[k] != null) hit[k] = data[k]; }); upd.push(hit); }
        else add.push(data);
      });
      if (!add.length && !upd.length) { status('No items found in that file.', 'err'); return; }
      var p = upd.length ? saveItems(upd) : Promise.resolve();
      return p.then(function () { return add.length ? addMany(add, 'items from ' + file.name) : (render(), status('Updated ' + upd.length + ' items from ' + file.name + '.', 'ok')); }, saveErr);
    }).catch(function () { status('Couldn’t read that file. Save it as .xlsx or .csv and try again.', 'err'); });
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

  /* ---------- food → recipes: an item is linked when a recipe ingredient is costed from it (Recipes → Costed from) ---------- */
  function recipesFor(id) { return (I.recipes || []).filter(function (x) { return x.ingredients.some(function (g) { return g.inv_id === id; }); }); }
  // the wine list, each wine with the inventory item it's sold from (by its saved link, or the same name)
  function wineList(kind) {   // kind 'wine' (the wine list) or 'spirits' (the spirits list)
    var C = window.EdenCosting; if (!C) return [];
    var list = C.menuList(menu()), wines = list.filter(function (m) { return kind === 'spirits' ? C.kindOf(m) === 'pour' && /spirit/i.test(m.tab + ' ' + m.tabLabel) : C.kindOf(m) === 'wine'; });
    var bev = I.items.filter(function (it) { return it.category === 'bev' && it.active !== false; });
    var by = new Map(); bev.forEach(function (it) { C.linksFor(it, list).forEach(function (m) { if (!by.has(m)) by.set(m, it); }); });
    return wines.map(function (m) { return { m: m, item: by.get(m) || null }; });
  }
  function scanApi() { return { wines: wineList, menuRefs: !!I.costCols, recipes: I.recipes || [], recipesFor: recipesFor, ingCol: I.ingCol, ingNames: ingNames, sections: function (cat) { return uniq((SECTIONS[cat] || []).concat(I.items.filter(function (x) { return x.category === cat; }).map(function (x) { return x.section; }))); }, items: I.items, saveItems: saveItems, sb: sb(), status: status, done: function () { render(); Promise.all([loadAlerts(), loadAudit(), loadInvLines(), loadMatch()]).then(render); }, modal: modal, h: h, cat: I.cat, uid: uid, orderCols: I.orderCols }; }
  function rcvText(it) {   // "case (5 lb)", "bottle", or blank when it comes in the way it's counted
    var r = it.order_unit || '';
    if (!r || r === it.unit) return r ? r : '';
    return r + (+it.per_case && it.unit && !(r === 'bottle' && /^(case|cs)s?$/i.test(it.unit)) ? ' (' + qty(+it.per_case) + ' ' + it.unit + ')' : '');
  }
  function orderedBy(it) {   // "by the case of 6", "by the bottle"
    if (!it.order_unit) return '';
    return 'by the ' + it.order_unit + (it.order_unit === 'case' && it.per_case ? ' of ' + qty(+it.per_case) : '');
  }
  function scanInvoice() { flush(); window.EdenInvoiceScan.open(scanApi()); }

  /* ---------- pricing coverage: how many items have a cost and a menu price, by category; items not on the menu ---------- */
  var GROUPS = [['food', 'Food'], ['paper', 'Dry goods'], ['beer', 'Beer'], ['wine', 'Wine'], ['liquor', 'Liquor'], ['na', 'N/A']];
  function groupOf(it) { return it.category === 'bev' ? subOf(it) : it.category; }
  function sellable(g) { return g === 'beer' || g === 'wine' || g === 'liquor' || g === 'na'; }
  function menuText() {   // every word on the menu, for checking kitchen ingredients against it
    if (I._mt && I._mtAt === I.menuStamp) return I._mt;
    var t = [];
    ((menu() || {}).tabs || []).forEach(function (tab) { (tab.groups || []).forEach(function (g) { t.push(g.title || '', g.note || '', g.noteAfter || ''); (g.items || []).forEach(function (m) { if (!m.hidden) t.push(m.name || '', m.desc || ''); }); }); });
    I._mt = ' ' + t.join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ') + ' '; I._mtAt = I.menuStamp;
    return I._mt;
  }
  function onMenu(it, list) {
    if (it.category === 'paper') return null;   // not sold
    if (it.category === 'bev' && window.EdenCosting && window.EdenCosting.linksFor(it, list).length) return true;   // sold as a glass, bottle, pour…
    var n = ' ' + String(it.name || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
    if (n.trim().length < 3) return false;
    var mt = menuText(); if (mt.indexOf(n) !== -1) return true;
    var sing = n.replace(/(es|s) $/, ' '); return mt.indexOf(sing) !== -1;
  }
  function hasMenuPrice(it, list) { if (!window.EdenCosting) return false; var sv = window.EdenCosting.servings(it, list); return sv.some(function (x) { return x.price; }); }
  function pricingPanel() {
    var list = window.EdenCosting ? window.EdenCosting.menuList(menu()) : [];
    var items = I.items.filter(function (it) { return it.active !== false; });
    var rows = GROUPS.map(function (g) {
      var xs = items.filter(function (it) { return groupOf(it) === g[0]; });
      var cost = xs.filter(function (it) { return it.cost != null && it.cost !== ''; }).length;
      var menuP = sellable(g[0]) ? xs.filter(function (it) { return hasMenuPrice(it, list); }).length : null;
      return { id: g[0], label: g[1], n: xs.length, cost: cost, menu: menuP };
    }).filter(function (r) { return r.n; });
    var tot = rows.reduce(function (a, r) { return a + r.n; }, 0), withCost = rows.reduce(function (a, r) { return a + r.cost; }, 0);
    var bevN = rows.filter(function (r) { return r.menu != null; }).reduce(function (a, r) { return a + r.n; }, 0), withMenu = rows.reduce(function (a, r) { return a + (r.menu || 0); }, 0);
    var pct = function (a, b) { return b ? Math.round(a / b * 100) : 0; };
    var off = items.filter(function (it) { return it.category === 'bev' && onMenu(it, list) === false; });   // drinks only: food goes into dishes, not onto the menu by name
    var box = function (label, a, b, sub) { return h('div', { cls: 'iv-pbox' }, [h('span', { text: label }), h('b', { text: a + ' of ' + b }), h('small', { text: pct(a, b) + '%' + (sub ? ' · ' + sub : '') })]); };
    var bar = function (v, n, kind) {
      if (v == null) return h('div', { cls: 'iv-pbar none' }, [h('i'), h('em', { text: '—' })]);
      var p = pct(v, n);
      return h('div', { cls: 'iv-pbar ' + kind, title: v + ' of ' + n + ' (' + p + '%)' }, [h('i', null, h('b', { style: 'width:' + p + '%' })), h('em', { text: p + '%' })]);
    };
    var open = I.pricingOpen !== false;
    var body = h('div', { cls: 'iv-pbody', hidden: !open }, [
      h('div', { cls: 'iv-pboxes' }, [box('Items with a cost', withCost, tot, 'from invoices or typed in'), box('Beverages with a menu price', withMenu, bevN, 'matched to the menu')]),
      h('div', { cls: 'iv-pchart', role: 'table', 'aria-label': 'Percent of items priced, by category' }, [
        h('div', { cls: 'iv-plegend' }, [h('span', { cls: 'k cost', text: 'Has a cost' }), h('span', { cls: 'k menu', text: 'Has a menu price' })]),
      ].concat(rows.map(function (r) {
        return h('div', { cls: 'iv-prow', role: 'row' }, [h('span', { cls: 'iv-plabel', role: 'rowheader', text: r.label }), h('span', { cls: 'iv-pn', text: r.n + (r.n === 1 ? ' item' : ' items') }),
          h('div', { cls: 'iv-pbars' }, [bar(r.cost, r.n, 'cost'), bar(r.menu, r.n, 'menu')])]);
      }))),
      off.length ? h('p', { cls: 'iv-poff' }, h('button', { type: 'button', cls: 'sc-link', text: off.length + (off.length === 1 ? ' beverage in the inventory isn’t' : ' beverages in the inventory aren’t') + ' on the menu →', on: { click: function () { notOnMenu(off); } } })) : h('p', { cls: 'iv-poff', text: 'Every beverage in the inventory is on the menu.' })
    ]);
    var tog = h('button', { type: 'button', cls: 'ed-btn small', text: open ? 'Hide' : 'Show', on: { click: function () { I.pricingOpen = body.hidden; body.hidden = !body.hidden; tog.textContent = body.hidden ? 'Show' : 'Hide'; } } });
    return h('div', { cls: 'is-bar iv-pricing' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: 'Pricing' }), h('span', { text: pct(withCost, tot) + '% of items have a cost · ' + pct(withMenu, bevN) + '% of beverages have a menu price' })]), tog]), body]);
  }
  function notOnMenu(off) {
    var byG = {}; off.forEach(function (it) { (byG[groupOf(it)] = byG[groupOf(it)] || []).push(it); });
    var text = ['Eden inventory items not on the menu'];
    var body = [h('p', { cls: 'sc-sub', text: 'Beverages in the inventory that aren’t matched to anything on the menu. Click one to edit it (link it to a menu item, or mark it inactive). Food and paper goods aren’t listed: food goes into dishes, and paper goods aren’t sold.' })];
    GROUPS.forEach(function (g) {
      var xs = (byG[g[0]] || []).sort(function (a, b) { return String(a.name).localeCompare(b.name); }); if (!xs.length) return;
      text.push('', g[1].toUpperCase()); xs.forEach(function (it) { text.push('• ' + it.name + (it.vendor ? ' (' + it.vendor + ')' : '')); });
      body.push(h('div', { cls: 'iv-ovendor' }, [h('h3', { text: g[1] + ' · ' + xs.length }), h('ul', { cls: 'iv-olist' }, xs.map(function (it) {
        return h('li', null, [h('button', { type: 'button', cls: 'sc-link', text: it.name, on: { click: function () { m.close(); editItem(it); } } }), it.section ? h('small', { text: ' ' + it.section + (it.vendor ? ' · ' + it.vendor : '') }) : null]);
      }))]));
    });
    var m = modal('Not on the menu · ' + off.length, body, [h('span', { cls: 'sc-sp' }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Copy list', on: { click: function (ev) { var b = ev.currentTarget; (navigator.clipboard ? navigator.clipboard.writeText(text.join('\n')) : Promise.reject()).then(function () { b.textContent = 'Copied'; }, function () { window.prompt('Copy the list:', text.join('\n')); }); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Done', on: { click: function () { m.close(); } } })], true);
  }

  /* ---------- price changes from invoices (supabase/inventory-costing.sql): an alert until someone marks them seen ---------- */
  // what each item is called on its newest invoice (by invoice date), for the food sheet's "On the invoice" column
  function loadInvLines() {
    return sb().from('inventory_prices').select('item_id,invoice_id,invoice_line,invoice_price,invoice_unit,price_date,created_at,unit_cost,vendor').order('price_date', { ascending: false }).order('created_at', { ascending: false }).limit(5000).then(function (r) {
      if (r.error) return;
      var m = {}, hist = {}; (r.data || []).forEach(function (p) { if (p.invoice_line && !m[p.item_id]) m[p.item_id] = p.invoice_line; (hist[p.item_id] = hist[p.item_id] || []).push(p); });
      I.invLine = m; I.priceHist = hist;
    }, function () {});
  }
  function invName(it) { var n = invNames(it); return (n[0] && n[0].desc) || (I.invLine && I.invLine[it.id]) || it.name || ''; }
  function showName(it) { return it.category === 'food' && I.ingCol ? (it.ingredient || it.name || '') : (it.name || ''); }
  function nameField(it) { return it.category === 'food' && I.ingCol ? 'ingredient' : 'name'; }
  function loadAlerts() {
    var since = new Date(Date.now() - 90 * 864e5).toISOString();
    return sb().from('inventory_prices').select('id,item_id,price_date,vendor,unit_cost,old_cost,created_at').is('seen_at', null).not('old_cost', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(200).then(function (r) {
      I.alerts = r.error ? null : (r.data || []).filter(function (p) { return +p.old_cost && Math.abs(+p.unit_cost - +p.old_cost) / +p.old_cost >= 0.005; });
      if (!I.alerts || !I.alerts.length) return;
      // the change shown is by invoice date: the newest invoice price against the one before it
      // (scanning an older invoice later doesn't make it the "latest")
      var ids = uniq(I.alerts.map(function (p) { return p.item_id; }));
      return sb().from('inventory_prices').select('item_id,price_date,vendor,unit_cost,created_at').in('item_id', ids).order('price_date', { ascending: false }).order('created_at', { ascending: false }).limit(2000).then(function (r2) {
        if (r2.error) return;
        var by = {}; (r2.data || []).forEach(function (p) { (by[p.item_id] = by[p.item_id] || []).push(p); });
        I.alertByDate = {};
        Object.keys(by).forEach(function (k) { var a = by[k].sort(function (x, y) { return String(y.price_date).localeCompare(String(x.price_date)) || String(y.created_at).localeCompare(String(x.created_at)); }); I.alertByDate[k] = { last: a[0], prev: a[1] || null }; });
      });
    }, function () { I.alerts = null; });
  }
  // after a price-history entry is fixed or deleted: each entry's "was" becomes the entry before it (by invoice date),
  // the changes it touches show again in Price changes, and the card is redrawn
  function rechain(itemId, touched) {
    return sb().from('inventory_prices').select('id,price_date,created_at,unit_cost,old_cost').eq('item_id', itemId).limit(500).then(function (r) {
      if (r.error) return;
      var a = (r.data || []).sort(function (x, y) { return String(x.price_date).localeCompare(String(y.price_date)) || String(x.created_at).localeCompare(String(y.created_at)); });
      // the entry fixed (and the one after it), or after a delete the entry that now follows the gap
      var ti = touched.id ? a.map(function (x) { return x.id; }).indexOf(touched.id) : -1, jobs = [];
      var only = false;
      if (touched.date) { ti = -2; only = true; a.some(function (x, i) { if (String(x.price_date) >= String(touched.date)) { ti = i; return true; } }); }
      a.forEach(function (x, i) {
        if (!i) return;
        var want = +a[i - 1].unit_cost, has = x.old_cost == null ? null : +x.old_cost, row = {};
        if (has == null || Math.abs(has - want) > 0.00005) row.old_cost = want;
        if ((i === ti || (!only && i === ti + 1)) && ti > -2 && want && Math.abs(+x.unit_cost - want) / want >= 0.005) row.seen_at = null;   // a real change now: show it again
        if (Object.keys(row).length) jobs.push(sb().from('inventory_prices').update(row).eq('id', x.id));
      });
      return Promise.all(jobs);
    }).then(function () { return loadAlerts(); }).then(function () { render(); }, function () {});
  }
  /* ---------- Price check: invoice prices saved the wrong way, and invoices saved twice ----------
     Wrong way = a line received by the case for an item counted by something inside the case (a case of 11 lb, counted by the lb)
     but saved as if 1 case = 1 lb ($139.78 / lb instead of $12.71). Twice = the same vendor, invoice # (or total) and date. */
  function caseLike(u, it) { var x = String(u || '').toLowerCase().replace(/[^a-z]/g, ''); return /^(cs|case|cases|ca|bx|box)$/.test(x) || (it.order_unit && x === String(it.order_unit).toLowerCase().replace(/[^a-z]/g, '')); }
  function loadAudit() {
    var since = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
    return Promise.all([
      sb().from('inventory_prices').select('id,item_id,invoice_id,price_date,invoice_price,invoice_unit,per_unit,unit_cost,created_at').gte('price_date', since).limit(5000),
      sb().from('inventory_invoices').select('id,vendor,invoice_no,invoice_date,total,created_at').gte('invoice_date', since).limit(2000)
    ]).then(function (r) {
      if (r[0].error || r[1].error) { I.audit = null; return; }
      var byId = {}; I.items.forEach(function (it) { byId[it.id] = it; });
      // invoices saved twice: keep the first one saved
      var groups = {}, dup = {}, dups = [];
      (r[1].data || []).forEach(function (x) {
        var k = String(x.vendor || '').toLowerCase().trim() + '|' + (x.invoice_date || '') + '|' + (String(x.invoice_no || '').trim() || 'total ' + x.total);
        (groups[k] = groups[k] || []).push(x);
      });
      Object.keys(groups).forEach(function (k) {
        var g = groups[k].sort(function (a, b) { return String(a.created_at).localeCompare(String(b.created_at)); });
        g.slice(1).forEach(function (x) { dup[x.id] = 1; dups.push(x); });
      });
      // prices saved case-as-one-unit
      var wrong = [];
      (r[0].data || []).forEach(function (p) {
        if (dup[p.invoice_id]) return;   // goes with its duplicate invoice
        var it = byId[p.item_id], pc = it ? +it.per_case : 0;
        if (!it || !(pc > 1) || !it.order_unit || it.order_unit === it.unit) return;
        if (p.per_unit != null && +p.per_unit !== 1) return;
        if (!caseLike(p.invoice_unit, it) || !(+p.invoice_price > 0) || Math.abs(+p.unit_cost - +p.invoice_price) > 0.005) return;
        wrong.push({ p: p, it: it, fix: Math.round(+p.invoice_price / pc * 10000) / 10000, pc: pc });
      });
      I.audit = { wrong: wrong, dups: dups, prices: r[0].data || [] };
    }, function () { I.audit = null; });
  }
  function auditCard() {
    var a = I.audit; if (!a || (!a.wrong.length && !a.dups.length)) return null;
    var n = a.wrong.length + a.dups.length;
    var lis = a.wrong.map(function (w) {
      return h('li', null, [h('div', null, [h('b', { text: w.it.name }), h('span', { text: dayLabel(w.p.price_date) + ' · saved as ' + money(+w.p.unit_cost) + ' / ' + (w.it.unit || 'unit') + ' · should be ' + money(w.fix) + ' / ' + (w.it.unit || 'unit') + ' (' + money(+w.p.invoice_price) + ' / ' + (w.p.invoice_unit || 'case') + ' ÷ ' + w.pc + ')' })])]);
    }).concat(a.dups.map(function (x) {
      var k = a.prices.filter(function (p) { return p.invoice_id === x.id; }).length;
      return h('li', null, [h('div', null, [h('b', { text: (x.vendor || 'Invoice') + (x.invoice_no ? ' #' + x.invoice_no : '') + ' saved twice' }), h('span', { text: dayLabel(x.invoice_date) + (x.total != null ? ' · ' + money(+x.total) : '') + ' · removes the second copy' + (k ? ' and its ' + k + ' price' + (k === 1 ? '' : 's') : '') + ', so it isn’t counted twice on Financials' })])]);
    }));
    var fix = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Fix all', on: { click: function () { fix.disabled = true; fixAudit().then(function () { fix.disabled = false; }); } } });
    return h('div', { cls: 'is-bar iv-alerts iv-audit' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: n + (n === 1 ? ' price looks' : ' prices look') + ' wrong' }), h('span', { text: 'Received by the case but saved as if one case were one ' + 'counting unit, or an invoice saved twice.' })]), h('div', { cls: 'is-bar-t' }, [fix])]), h('ul', { cls: 'is-inbox' }, lis)]);
  }
  function fixAudit() {
    var a = I.audit; if (!a) return Promise.resolve();
    status('Fixing prices…', 'dirty');
    var items = {}, jobs = [];
    // 1. the second copies of invoices, and their prices
    a.dups.forEach(function (x) {
      a.prices.forEach(function (p) { if (p.invoice_id === x.id) items[p.item_id] = 1; });
      jobs.push(sb().from('inventory_prices').delete().eq('invoice_id', x.id).then(function (r) { if (r.error) throw r.error; return sb().from('inventory_invoices').delete().eq('id', x.id); }).then(function (r) { if (r && r.error) throw r.error; }));
    });
    // 2. the case-as-one-unit prices
    a.wrong.forEach(function (w) {
      items[w.it.id] = 1;
      jobs.push(sb().from('inventory_prices').update({ unit_cost: w.fix, per_unit: w.pc }).eq('id', w.p.id).then(function (r) { if (r.error) throw r.error; }));
    });
    return Promise.all(jobs).then(function () {
      // 3. each item's cost = its newest invoice price (by date), now that the history is right
      var ids = Object.keys(items);
      return sb().from('inventory_prices').select('item_id,price_date,created_at,unit_cost').in('item_id', ids).limit(5000).then(function (r) {
        if (r.error) throw r.error;
        var last = {}; (r.data || []).forEach(function (p) { var l = last[p.item_id]; if (!l || String(p.price_date) > String(l.price_date) || (p.price_date === l.price_date && String(p.created_at) > String(l.created_at))) last[p.item_id] = p; });
        return Promise.all(ids.map(function (id) {
          var it = I.items.filter(function (x) { return x.id === id; })[0], l = last[id];
          if (!it || !l || Math.abs(+it.cost - +l.unit_cost) < 0.00005) return null;
          return sb().from('inventory_items').update({ cost: +l.unit_cost }).eq('id', id).then(function (q) { if (q.error) throw q.error; it.cost = +l.unit_cost; });
        })).then(function () { return Promise.all(ids.map(function (id) { return rechain(id, { id: null }); })); });
      });
    }).then(function () {
      var n = a.wrong.length + a.dups.length;
      return loadAudit().then(function () { render(); status('Fixed ' + n + (n === 1 ? ' price' : ' prices') + '. Costs, price history and Price changes are updated.', 'ok'); });
    }, function (e) { status('Couldn’t fix them all: ' + (e.message || e), 'err'); return loadAudit().then(render); });
  }
  function alertsCard() {
    var list = I.alerts; if (!list || !list.length) return null;
    var byItem = {}; list.forEach(function (p) { if (!byItem[p.item_id]) byItem[p.item_id] = p; });   // newest change per item
    var rows = Object.keys(byItem).map(function (k) {
      var p = byItem[k], d = I.alertByDate && I.alertByDate[k];
      if (d && d.last && d.prev) return { item_id: k, vendor: d.last.vendor, price_date: d.last.price_date, unit_cost: d.last.unit_cost, old_cost: d.prev.unit_cost };
      return p;
    }).filter(function (p) { return +p.old_cost && Math.abs(+p.unit_cost - +p.old_cost) / +p.old_cost >= 0.005; });
    if (!rows.length) return null;
    var nameOf = function (id) { var x = I.items.filter(function (y) { return y.id === id; })[0]; return x || null; };
    var open = I.alertsOpen;
    var ul = h('ul', { cls: 'is-inbox', hidden: !open }, rows.map(function (p) {
      var it = nameOf(p.item_id), ch = (+p.unit_cost - +p.old_cost) / +p.old_cost;
      var cc = it && window.EdenCosting && I.costCols !== undefined ? window.EdenCosting.cells(it, I.menuList || window.EdenCosting.menuList(menu())) : null;
      return h('li', null, [h('div', null, [h('b', { text: it ? it.name : 'Deleted item' }),
        h('span', { text: [p.vendor, dayLabel(p.price_date), money(+p.old_cost) + ' → ' + money(+p.unit_cost) + (it && it.unit ? ' / ' + it.unit : ''), cc ? 'cost % now ' + cc.pct : ''].filter(Boolean).join(' · ') })]),
        h('div', { cls: 'is-bar-t' }, [h('span', { cls: 'iv-chg ' + (ch > 0 ? 'up' : 'down'), text: (ch > 0 ? '▲ +' : '▼ ') + Math.round(ch * 1000) / 10 + '%' }), it ? h('button', { type: 'button', cls: 'ed-btn small', text: 'History', on: { click: function () { editItem(it); } } }) : null])]);
    }));
    var up = rows.filter(function (p) { return +p.unit_cost > +p.old_cost; }).length;
    var toggle = h('button', { type: 'button', cls: 'ed-btn small', text: open ? 'Hide' : 'Show', on: { click: function () { I.alertsOpen = !I.alertsOpen; ul.hidden = !I.alertsOpen; toggle.textContent = I.alertsOpen ? 'Hide' : 'Show'; } } });
    var seen = h('button', { type: 'button', cls: 'ed-btn small', text: 'Mark all as seen', on: { click: function () {
      var ids = list.map(function (p) { return p.id; });
      sb().from('inventory_prices').update({ seen_at: new Date().toISOString() }).in('id', ids).then(function (r) {
        if (r.error) { status('Couldn’t mark them as seen.', 'err'); return; }
        I.alerts = []; render(); status('Price changes marked as seen.', 'ok');
      });
    } } });
    return h('div', { cls: 'is-bar iv-alerts' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: rows.length + ' price change' + (rows.length === 1 ? '' : 's') + ' from invoices' }), h('span', { text: up + ' went up, ' + (rows.length - up) + ' went down. They stay here until marked as seen.' })]), h('div', { cls: 'is-bar-t' }, [toggle, seen])]), ul]);
  }
  // cost per unit over time, from invoices: a small line chart (oldest → newest)
  function priceChart(pts, unit, onPick) {
    if (pts.length < 2 && !onPick) return null;
    var W = 420, H = 100, P = 8, L = 52, vals = pts.map(function (p) { return +p.unit_cost; }), lo0 = Math.min.apply(null, vals), hi0 = Math.max.apply(null, vals);
    // a $ scale on the left: rounded steps from a little under the lowest price to a little over the highest
    var raw = (hi0 - lo0) || hi0 * 0.2 || 1, mag = Math.pow(10, Math.floor(Math.log10(raw / 3))), step = [1, 2, 2.5, 5, 10].map(function (k) { return k * mag; }).filter(function (k) { return raw / k <= 4; })[0] || raw;
    var lo = Math.max(0, Math.floor(lo0 / step) * step), hi = Math.ceil(hi0 / step) * step; if (hi === lo) hi = lo + step;
    var span = hi - lo;
    var x = function (i) { return pts.length < 2 ? L + (W - L - P) / 2 : L + (W - L - P) * i / (pts.length - 1); }, y = function (v) { return H - P - (H - 2 * P) * (v - lo) / span; };
    var d = vals.map(function (v, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); }).join(' ');
    var ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); svg.setAttribute('class', 'iv-chart'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Cost per ' + (unit || 'unit') + ' from ' + money(vals[0]) + ' to ' + money(vals[vals.length - 1]));
    for (var tv = lo; tv <= hi + step / 1e6; tv += step) {
      var gl = document.createElementNS(ns, 'line'); gl.setAttribute('x1', L - 4); gl.setAttribute('x2', W - P); gl.setAttribute('y1', y(tv)); gl.setAttribute('y2', y(tv)); gl.setAttribute('class', 'iv-chart-g'); svg.appendChild(gl);
      var tx = document.createElementNS(ns, 'text'); tx.setAttribute('x', L - 8); tx.setAttribute('y', y(tv) + 3.5); tx.setAttribute('text-anchor', 'end'); tx.setAttribute('class', 'iv-chart-t');
      tx.textContent = '$' + (step >= 1 ? Math.round(tv).toLocaleString() : tv.toFixed(2)); svg.appendChild(tx);
    }
    var path = document.createElementNS(ns, 'path'); path.setAttribute('d', d); path.setAttribute('class', 'iv-chart-l'); svg.appendChild(path);
    vals.forEach(function (v, i) {
      var c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', x(i)); c.setAttribute('cy', y(v)); c.setAttribute('r', 4); c.setAttribute('class', 'iv-chart-d');
      var t = document.createElementNS(ns, 'title'); t.textContent = dayLabel(pts[i].price_date) + ': ' + money(v) + (unit ? ' / ' + unit : '') + (pts[i].vendor ? ' · ' + pts[i].vendor : ''); c.appendChild(t);
      if (onPick) {   // a bigger, invisible target over each dot
        var hit = document.createElementNS(ns, 'circle'); hit.setAttribute('cx', x(i)); hit.setAttribute('cy', y(v)); hit.setAttribute('r', 12); hit.setAttribute('class', 'iv-chart-hit'); hit.setAttribute('tabindex', '0'); hit.setAttribute('role', 'button');
        hit.setAttribute('aria-label', t.textContent + '. Show and edit');
        var go = function () { svg.querySelectorAll('.iv-chart-d').forEach(function (d) { d.classList.remove('on'); }); c.classList.add('on'); onPick(pts[i]); };
        hit.addEventListener('click', go); hit.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        svg.appendChild(c); svg.appendChild(hit);
      } else svg.appendChild(c);
    });
    var first = vals[0], last = vals[vals.length - 1], ch = first ? (last - first) / first : 0;
    return h('div', { cls: 'iv-chartw' }, [svg, h('span', { cls: 'is-u', text: money(lo0) + ' – ' + money(hi0) + ' · ' + (ch >= 0 ? '+' : '') + Math.round(ch * 1000) / 10 + '% since ' + dayLabel(pts[0].price_date) })]);
  }
  // the menu items this item is sold as, with the cost % of each; add or remove links
  function menuLinks(it) {
    var C = window.EdenCosting, list = C.menuList(menu());
    var box = h('div', { cls: 'iv-mlinks' });
    function paint() {
      box.innerHTML = '';
      var sv = C.servings(it, list), auto = !(Array.isArray(it.menu_refs) && it.menu_refs.length);
      box.appendChild(h('b', { text: 'On the menu' + (auto && sv.length ? ' (matched by name)' : '') }));
      if (!sv.length) box.appendChild(h('p', { cls: 'sc-small', text: 'Not linked to a menu item. Pick one below to see the cost %.' }));
      else box.appendChild(h('ul', null, sv.map(function (x) {
        return h('li', null, [h('span', { text: x.label + (x.part ? '' : ' · ' + x.menu.name) }), h('span', { text: C.money(x.price) + ' · costs ' + (x.cost != null ? money(x.cost) : '—') + ' · ' + C.pctText(x.pct) })]);
      })));
      var pick = searchPick({ value: '', placeholder: '+ Link a menu item: search glass, bottle, pour, or a cocktail it’s the base spirit in…', label: 'Link a menu item',
        items: menuChoices(list, subOf(it), function (m) { return C.kindOf(m) !== 'none'; }),
        onPick: function (x) {
          var m = x.m;
          var refs = (Array.isArray(it.menu_refs) && it.menu_refs.length ? it.menu_refs : C.linksFor(it, list).map(function (y) { return { tab: y.tab, name: y.name, desc: y.desc }; })).slice();
          if (!refs.some(function (r) { return r.tab === m.tab && r.name === m.name && (r.desc || '') === (m.desc || ''); })) refs.push({ tab: m.tab, name: m.name, desc: m.desc || '' });
          it.menu_refs = refs; paint(); box.dataset.dirty = '1';
        } });
      pick.classList.add('iv-linksearch');
      box.appendChild(pick);
      if (!auto) box.appendChild(h('button', { type: 'button', cls: 'sc-link', text: 'Clear links (match by name again)', on: { click: function () { it.menu_refs = []; paint(); box.dataset.dirty = '1'; } } }));
    }
    paint();
    return box;
  }
  function pourSizes() {
    var C = window.EdenCosting, S = C.settings, msg = h('p', { cls: 'sc-msg', role: 'status' });
    var f = { glass_oz: h('input', { type: 'text', inputmode: 'decimal', value: String(S.glass_oz) }), pour_oz: h('input', { type: 'text', inputmode: 'decimal', value: String(S.pour_oz) }),
      draught_oz: h('input', { type: 'text', inputmode: 'decimal', value: String(S.draught_oz) }), keg_oz: h('input', { type: 'text', inputmode: 'decimal', value: String(S.keg_oz) }) };
    var m = modal('Pour sizes for cost %', [
      h('p', { cls: 'sc-sub', text: 'Cost % = the cost of one serving ÷ its menu price. These sizes are used for every item.' }),
      h('div', { cls: 'sc-row2' }, [lbl('Wine by the glass (oz)', f.glass_oz), lbl('Spirits: pour, and base spirit in a cocktail (oz)', f.pour_oz)]),
      h('div', { cls: 'sc-row2' }, [lbl('Draught beer pour (oz)', f.draught_oz), lbl('Keg size (oz): 661 = sixth barrel, 1984 = half', f.keg_oz)]),
      msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), h('button', { type: 'button', cls: 'ed-btn', text: 'Save', on: { click: function () {
      var row = {}; for (var k in f) { var v = num(f[k].value); if (!(v > 0)) { msg.textContent = 'Each size should be a number above 0.'; return; } row[k] = v; }
      row.updated_at = new Date().toISOString();
      sb().from('inventory_settings').update(row).eq('id', 1).then(function (r) {
        if (r.error) { msg.textContent = isMissing(r.error) ? 'Run supabase/inventory-costing.sql in Supabase first.' : isPerm(r.error) ? 'Only the Owner or a manager can change pour sizes.' : 'Couldn’t save.'; return; }
        C.setSettings(row); m.close(); render(); status('Pour sizes saved.', 'ok');
      });
    } } })]);
  }

  /* ---------- dialogs ---------- */
  function modal(title, bodyKids, footKids, wide) {
    var back = h('div', { cls: 'sc-modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' });
    var card = h('div', { cls: 'sc-card' }, [h('div', { cls: 'sc-card-h' }, [h('h2', { text: title }), h('button', { type: 'button', cls: 'sc-x', 'aria-label': 'Close', text: '✕', on: { click: close } })]), h('div', { cls: 'sc-card-b' }, bodyKids), footKids ? h('div', { cls: 'sc-card-f' }, footKids) : null]);
    back.appendChild(card);
    function close() { back.remove(); document.removeEventListener('keydown', esc); }
    function esc(ev) { if (ev.key === 'Escape') close(); }
    back.addEventListener('mousedown', function (ev) { if (ev.target === back) close(); });
    document.addEventListener('keydown', esc);
    document.body.appendChild(back);
    return { el: back, close: close };
  }
  // what an item is counted in: a list (with 1/4 lb and any unit already in use), or Other… to type one
  var COUNT_UNITS = ['each', 'lb', '1/4 lb', '1/2 lb', 'oz', 'kg', 'g', 'case', 'bottle', 'keg', 'can', 'gal', 'qt', 'pt', 'box', 'bag', 'roll', 'sleeve', 'pack', 'bunch', 'dozen', 'flat', 'tray', 'quart container'];
  var GRAMS = { lb: 453.592, '1/4 lb': 113.398, '1/2 lb': 226.796, oz: 28.3495, kg: 1000, g: 1 };
  function unitPicker(cur, onSwap, none, label) {
    var list = COUNT_UNITS.slice();
    uniq(I.items.map(function (x) { return x.unit; })).forEach(function (u) { if (list.indexOf(u) < 0) list.push(u); });
    var sel = h('select', { 'aria-label': label || 'Counted in (unit)' }, [h('option', { value: '', text: none || '— Pick a unit —' })].concat(list.map(function (u) { return h('option', { value: u, text: u === '1/4 lb' ? '1/4 lb (quarter pound)' : u === '1/2 lb' ? '1/2 lb (half pound)' : u }); })).concat([h('option', { value: '__other', text: 'Other…' })]));
    var other = h('input', { type: 'text', placeholder: 'Type the unit', 'aria-label': 'Other unit', hidden: true });
    if (cur && list.indexOf(cur) < 0) { other.value = cur; other.hidden = false; sel.value = '__other'; } else sel.value = cur;
    var prev = sel.value;
    other.addEventListener('input', function () { if (onSwap) onSwap(null); });
    sel.addEventListener('change', function () { other.hidden = sel.value !== '__other'; if (!other.hidden) other.focus(); if (onSwap && GRAMS[prev] && GRAMS[sel.value]) onSwap(GRAMS[sel.value] / GRAMS[prev], sel.value); prev = sel.value; });
    var el = h('div', { cls: 'iv-unitpick' }, [sel, other]);
    return { el: el, get value() { return sel.value === '__other' ? other.value : sel.value; }, focus: function () { sel.focus(); } };
  }
  // the section: a list of this tab's sections (and any already in use), or Other… to type a new one
  function sectionPicker(cur, list) {
    list = uniq(list.concat(cur ? [cur] : []));
    var sel = h('select', { 'aria-label': 'Section' }, [h('option', { value: '', text: '— Pick a section —' })].concat(list.map(function (u) { return h('option', { value: u, text: u }); })).concat([h('option', { value: '__other', text: 'New section…' })]));
    var other = h('input', { type: 'text', placeholder: 'Type the new section', 'aria-label': 'New section', hidden: true });
    sel.value = cur || '';
    sel.addEventListener('change', function () { other.hidden = sel.value !== '__other'; if (!other.hidden) other.focus(); });
    return { el: h('div', { cls: 'iv-unitpick' }, [sel, other]), get value() { return sel.value === '__other' ? other.value : sel.value; } };
  }
  // what recipes and cocktails pay for an item: per lb / oz / g, or per qt / cup / fl oz, or each
  function forRecipes(t) {
    var MCx = window.EdenMenuCost, c = t.cost;
    if (!MCx || !MCx.contents || c == null || c === '') return null;
    c = +c;
    var ct = MCx.contents(t), parts = [], short = '';
    if (ct.dim === 'wt') { var g = c / ct.amt; parts = ['$' + (g * 453.592).toFixed(2) + ' / lb', '$' + (g * 28.3495).toFixed(2) + ' / oz', '$' + g.toFixed(4) + ' / g']; short = '$' + (g * 28.3495).toFixed(2) + '/oz'; }
    else if (ct.dim === 'vol') { var ml = c / ct.amt; parts = ['$' + (ml * 946.353).toFixed(2) + ' / qt', '$' + (ml * 236.588).toFixed(2) + ' / cup', '$' + (ml * 29.5735).toFixed(2) + ' / fl oz', '$' + (ml * 14.7868).toFixed(3) + ' / tbsp']; short = '$' + (ml * 29.5735).toFixed(2) + '/fl oz'; }
    else if (ct.dim === 'each' && ct.amt > 1) { parts = ['$' + (c / ct.amt).toFixed(3) + ' each']; short = '$' + (c / ct.amt).toFixed(2) + ' ea'; }
    return { parts: parts, short: short };
  }
  function lbl(text, input) { return h('label', { cls: 'sc-f' }, [h('span', { text: text }), input]); }
  function datalist(id, vals) { return h('datalist', { id: id }, vals.map(function (v) { return h('option', { value: v }); })); }
  function uniq(list) { var s = {}; return list.filter(function (x) { x = String(x || '').trim(); if (!x || s[x.toLowerCase()]) return false; s[x.toLowerCase()] = 1; return true; }); }

  // food is costed through recipes, never straight to the menu: receiving → recipe → the plate's food cost.
  // Each food item has an ingredient name ("Edible flowers" for "100pc ed. flowers"); recipes pick the item by it.
  function ingNames() {
    var out = I.items.filter(function (x) { return x.category === 'food'; }).map(function (x) { return x.ingredient; });
    (I.recipes || []).forEach(function (r) { r.ingredients.forEach(function (g) { if (!g.head) out.push(g.item); }); });
    return uniq(out).sort(function (a, b) { return a.localeCompare(b); });
  }
  function usedIn(it) {
    var rs = recipesFor(it.id);
    return h('p', { cls: 'sc-sub', text: rs.length ? 'Used in: ' + rs.map(function (x) { return x.name; }).join(', ') + '. The recipe carries the cost to the menu item.' : 'Not in a recipe yet. When you write a recipe, search for this ingredient name to cost it from this item.' });
  }
  function editItem(it, preset) {
    var isNew = !it;
    it = it || Object.assign({ id: uid(), category: I.cat, section: '', name: '', unit: '', pack: '', vendor: '', par: null, cost: null, sort: 0 }, preset || {});
    var isFoodIt = it.category === 'food', histRows = null;
    var catItemsAll = I.items.filter(function (x) { return x.category === I.cat; });
    var f = {
      name: h('input', { type: 'text', value: it.name || '', placeholder: I.cat === 'bev' ? 'e.g. Tito’s Vodka' : I.cat === 'paper' ? 'e.g. To-go containers, large' : 'e.g. Heavy cream' }),
      section: sectionPicker(it.section || '', (SECTIONS[it.category || I.cat] || []).concat(I.items.filter(function (x) { return x.category === (it.category || I.cat); }).map(function (x) { return x.section; }))),
      ingr: h('input', { type: 'text', value: it.ingredient || '', list: 'ivIngs', placeholder: 'e.g. Edible flowers', 'aria-label': 'Ingredient name' }),
      unit: unitPicker(it.unit || '', function (k, u) {   // lb → 1/4 lb: $10 a lb becomes $2.50 a 1/4 lb, par 5 becomes 20
        convLbl();
        if (k == null) return;
        var c = num(f.cost.value), p = num(f.par.value), said = [];
        if (c != null) { f.cost.value = String(Math.round(c * k * 10000) / 10000); said.push('cost to ' + money(+f.cost.value) + ' per ' + u); }
        if (p != null) { f.par.value = qty(Math.round(p / k * 100) / 100); said.push('par to ' + f.par.value); }
        msg.textContent = said.length ? 'Changed ' + said.join(' and ') + ' to match.' : '';
      }),
      pack: h('input', { type: 'text', value: it.pack || '', placeholder: 'e.g. 6/#10 cans, 750ml' }),
      vendor: vendSuggest(h('input', { type: 'text', value: it.vendor || '', placeholder: 'Optional' })),
      par: h('input', { type: 'text', inputmode: 'decimal', value: qty(it.par), placeholder: 'How many to keep on hand' }),
      max: h('input', { type: 'text', inputmode: 'decimal', value: qty(it.max_qty), placeholder: 'The most to have on hand' }),
      cost: h('input', { type: 'text', inputmode: 'decimal', value: it.cost != null ? String(it.cost) : '', placeholder: 'Cost per unit, e.g. 24.50' }),
      ord: unitPicker(it.order_unit || '', function () { convLbl(); }, 'Same as counted in', 'Received in (unit)'),
      pc: h('input', { type: 'text', inputmode: 'decimal', value: it.per_case != null ? qty(+it.per_case) : '', placeholder: 'e.g. 6 or 12' })
    };
    // 1 received unit = how many counted units: a case of mushrooms = 5 lb, a case of wine = 12 bottles
    // what recipes will pay for it: per lb / oz / g (or qt / cup / fl oz), from the cost, the unit and the pack size
    var forRec = h('p', { cls: 'iv-forrec' });
    function paintForRec() {
      if (it.category === 'paper') { forRec.textContent = ''; return; }
      var r = forRecipes({ category: it.category, unit: f.unit.value.trim(), pack: f.pack.value.trim(), per_case: num(f.pc.value), cost: num(f.cost.value) });
      forRec.textContent = !r ? '' : r.parts.length ? (it.category === 'bev' ? 'For cocktails & recipes: ' : 'For recipes & cocktails: ') + r.parts.join(' · ')
        : 'Recipes and cocktails can only use this by the ' + (f.unit.value.trim() || 'unit') + '. To cost it by weight or volume, count it in lb (oz, g) or qt, or put the size in Pack size, e.g. 5 lb or 750ml.';
    }
    var convSpan = h('span'), convRow = lbl('', f.pc); convRow.replaceChild(convSpan, convRow.firstChild);
    function convLbl() {
      var r = f.ord.value.trim(), c = f.unit.value.trim();
      convRow.hidden = !r || !c || r === c;
      convSpan.textContent = 'How many ' + (c || 'units') + ' in 1 ' + (r || 'received unit');
      paintForRec();
    }
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var m;
    var foot = [
      !isNew ? h('button', { type: 'button', cls: 'ed-btn small danger', text: 'Delete item', on: { click: del } }) : h('span'),
      h('span', { cls: 'sc-sp' }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: isNew ? 'Add item' : 'Save', on: { click: save } })
    ];
    var catSel = h('select', { 'aria-label': 'Inventory' }, CATS.map(function (c) { return h('option', { value: c.id, text: c.label }); }));
    catSel.value = it.category || I.cat;
    m = modal(isNew ? 'Add item' : showName(it), [
      isNew ? h('p', { cls: 'sc-sub', text: catOf(I.cat).label }) : itemInfo(it, function () { m.close(); }),
      lbl('Item', f.name),
      isNew ? lbl('Section', f.section.el) : h('div', { cls: 'sc-row2' }, [lbl('Inventory', catSel), lbl('Section', f.section.el)]),
      h('div', { cls: 'sc-row2' }, [lbl('Received in (on the invoice)', f.ord.el), lbl('Counted in (for inventory)', f.unit.el)]),
      I.orderCols ? convRow : h('p', { cls: 'sc-sub', text: 'To save Received in, run supabase/invoice-vendors.sql in Supabase once.' }),
      h('div', { cls: 'sc-row2' }, [lbl('Pack size / notes', f.pack), lbl('Vendor', f.vendor)]),
      h('div', { cls: 'sc-row2' }, [lbl('Par', f.par), I.maxCol ? lbl('Maximum', f.max) : lbl('Cost per unit ($)', f.cost)]),
      I.maxCol ? h('div', { cls: 'sc-row2' }, [lbl('Cost per unit ($)', f.cost), h('span')]) : null,
      forRec,
      datalist('ivSections', uniq((SECTIONS[I.cat] || []).concat(catItemsAll.map(function (x) { return x.section; })))),
      datalist('ivUnits', UNITS), datalist('ivVendors', uniq(I.items.map(function (x) { return x.vendor; }))),
      msg
    ], foot, !isNew);
    m.el.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT') return;
      ev.preventDefault();
      var he = ev.target.closest('.iv-hedit');   // Enter in a price-history entry saves that entry, not the item
      if (he) { var b = he.querySelector('.iv-hsave'); if (b) b.click(); return; }
      save();
    });
    var draft = { name: it.name, pack: it.pack, unit: it.unit, cost: it.cost, per_case: it.per_case, menu_refs: (Array.isArray(it.menu_refs) ? it.menu_refs : []).slice() };
    if (isFoodIt) msg.parentNode.insertBefore(h('div', { cls: 'iv-links' }, [I.ingCol ? lbl('Ingredient name (what recipes call it)', f.ingr) : h('p', { cls: 'sc-sub', text: 'To give items an ingredient name, run supabase/ingredient-name.sql in Supabase once.' }), datalist('ivIngs', ingNames()), isNew ? null : usedIn(it)]), msg);
    else if (!isNew && I.costCols && window.EdenCosting) msg.parentNode.insertBefore(menuLinks(draft), msg);
    if (!isNew) {
      var hist = h('div', { cls: 'iv-hist' }); msg.parentNode.insertBefore(hist, msg);
      var loadHist = function (openId) {   // (histRows: what it loaded, newest first)
        sb().from('inventory_prices').select('id,price_date,vendor,invoice_line,invoice_price,invoice_unit,per_unit,unit_cost,old_cost,invoice_id').eq('item_id', it.id).order('price_date', { ascending: false }).order('created_at', { ascending: false }).limit(24).then(function (r) {
          hist.innerHTML = '';
          if (r.error || !r.data || !r.data.length) return;
          var rows = r.data, edit = h('div', { cls: 'iv-hedit', hidden: true }); histRows = rows;
          var pick = function (p) { openEntry(p, rows[0] === p); };
          var line = function (p) { return [dayLabel(p.price_date) + ' · ' + (p.vendor || ''), money(p.unit_cost) + (it.unit ? ' / ' + it.unit : '') + (p.per_unit && +p.per_unit !== 1 ? ' (' + money(p.invoice_price) + ' / ' + (p.invoice_unit || 'unit') + ' ÷ ' + (+p.per_unit) + ')' : '')]; };
          hist.appendChild(h('b', { text: 'Price history from invoices' }));
          hist.appendChild(h('p', { cls: 'sc-small', text: 'Click a dot or a line to see what was entered, and fix it.' }));
          var ch = priceChart(rows.slice().reverse(), it.unit, pick); if (ch) hist.appendChild(ch);
          hist.appendChild(edit);
          hist.appendChild(h('ul', null, rows.slice(0, 12).map(function (p) { var t = line(p); return h('li', null, h('button', { type: 'button', cls: 'iv-hrow', on: { click: function () { pick(p); } } }, [h('span', { text: t[0] }), h('span', { text: t[1] })])); })));
          function openEntry(p, newest) {
            edit.hidden = false; edit.innerHTML = '';
            var g = {
              date: h('input', { type: 'date', value: p.price_date || '' }),
              vendor: vendSuggest(h('input', { type: 'text', value: p.vendor || '' })),
              line: h('input', { type: 'text', value: p.invoice_line || '' }),
              price: h('input', { type: 'text', inputmode: 'decimal', value: p.invoice_price != null ? String(+p.invoice_price) : '' }),
              unit: h('input', { type: 'text', value: p.invoice_unit || '' }),
              per: h('input', { type: 'text', inputmode: 'decimal', value: p.per_unit != null ? String(+p.per_unit) : '1' }),
              cost: h('input', { type: 'text', inputmode: 'decimal', value: p.unit_cost != null ? String(+p.unit_cost) : '' })
            };
            var also = h('input', { type: 'checkbox', checked: newest }), em = h('p', { cls: 'sc-msg', role: 'status' });
            var recalc = function () { var pr = num(g.price.value), pe = num(g.per.value); if (pr != null && pe > 0) g.cost.value = String(Math.round(pr / pe * 10000) / 10000); };
            g.price.addEventListener('input', recalc); g.per.addEventListener('input', recalc);
            edit.appendChild(h('div', { cls: 'iv-hhead' }, [h('b', { text: 'Entered ' + dayLabel(p.price_date) + (p.vendor ? ' · ' + p.vendor : '') }), h('button', { type: 'button', cls: 'rc-mini', 'aria-label': 'Close', text: '✕', on: { click: function () { edit.hidden = true; } } })]));
            edit.appendChild(h('div', { cls: 'sc-row2' }, [lbl('Invoice date', g.date), lbl('Vendor', g.vendor)]));
            edit.appendChild(lbl('Invoice line', g.line));
            edit.appendChild(h('div', { cls: 'sc-row3' }, [lbl('Invoice price ($)', g.price), lbl('Per (invoice unit)', g.unit), lbl('How many ' + (it.unit || 'units') + ' in 1', g.per)]));
            edit.appendChild(lbl('Cost per ' + (it.unit || 'unit') + ' ($)', g.cost));
            edit.appendChild(h('label', { cls: 'iv-halso' }, [also, h('span', { text: newest ? 'Also make this the item’s cost now (the newest price)' : 'Also make this the item’s cost now' })]));
            edit.appendChild(em);
            edit.appendChild(h('div', { cls: 'iv-hact' }, [
              h('button', { type: 'button', cls: 'ed-btn small danger', text: 'Delete this entry', on: { click: function () {
                if (!confirm('Delete the ' + dayLabel(p.price_date) + ' price from the history? The invoice itself stays.')) return;
                sb().from('inventory_prices').delete().eq('id', p.id).then(function (r) { if (r.error) { em.textContent = 'Couldn’t delete: ' + r.error.message; return; } status('Price entry deleted.', 'ok'); loadHist(); rechain(it.id, { date: p.price_date }); });
              } } }),
              h('span', { cls: 'sc-sp' }),
              h('button', { type: 'button', cls: 'ed-btn small iv-hsave', text: 'Save this entry', on: { click: function () {
                var c = num(g.cost.value), pr = g.price.value.trim() ? num(g.price.value) : null, pe = num(g.per.value);
                if (c == null) { em.textContent = 'Cost should be a number.'; g.cost.focus(); return; }
                if (g.price.value.trim() && pr == null) { em.textContent = 'Invoice price should be a number.'; return; }
                var row = { price_date: g.date.value || p.price_date, vendor: g.vendor.value.trim(), invoice_line: g.line.value.trim(), invoice_price: pr, invoice_unit: g.unit.value.trim(), per_unit: pe > 0 ? pe : null, unit_cost: c };
                em.textContent = 'Saving…';
                sb().from('inventory_prices').update(row).eq('id', p.id).then(function (r) {
                  if (r.error) { em.textContent = isPerm(r.error) ? 'Your role can’t change price history.' : 'Couldn’t save: ' + r.error.message; return; }
                  if (!also.checked) { status('Price entry saved.', 'ok'); loadHist(); rechain(it.id, { id: p.id }); return; }
                  // and the item's cost, saved now too
                  f.cost.value = String(c);
                  sb().from('inventory_items').update({ cost: c }).eq('id', it.id).then(function (r2) {
                    if (r2.error) { em.textContent = 'The entry saved, but the item’s cost didn’t: ' + r2.error.message; return; }
                    it.cost = c; render();
                    status('Price entry saved. ' + it.name + ' now costs ' + money(c) + (it.unit ? ' / ' + it.unit : '') + '.', 'ok'); loadHist(); rechain(it.id, { id: p.id });
                  });
                });
              } } })
            ]));
            edit.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          }
          if (openId) { var o = rows.filter(function (x) { return x.id === openId; })[0]; if (o) pick(o); }
        });
      };
      loadHist();
      msg.parentNode.insertBefore(menuPanel(it, function () { m.close(); }), msg);
      msg.parentNode.insertBefore(itemActivity(it), msg);
    }
    convLbl();
    [f.cost, f.pack, f.pc].forEach(function (e) { e.addEventListener('input', paintForRec); });
    // a new case size reprices the item from its newest by-the-case invoice price, right away
    var oldPc = it.per_case != null ? +it.per_case : null;
    function caseEntries() { return (histRows || []).filter(function (p) { return +p.invoice_price > 0 && (p.per_unit == null || (oldPc && Math.abs(+p.per_unit - oldPc) < 1e-9) || +p.per_unit === 1) && /^(cs|case|cases|ca|bx|box)$/i.test(String(p.invoice_unit || '').replace(/[^a-z]/gi, '') || (f.ord.value || '')); }); }
    f.pc.addEventListener('input', function () {
      var n = num(f.pc.value), last = (histRows || [])[0];
      if (!(n > 0) || !last || !(+last.invoice_price > 0) || caseEntries().indexOf(last) < 0) return;
      f.cost.value = String(Math.round(+last.invoice_price / n * 10000) / 10000);
      msg.textContent = 'Cost per ' + (f.unit.value.trim() || 'unit') + ' is now ' + money(+f.cost.value) + ' (' + money(+last.invoice_price) + ' a case ÷ ' + qty(n) + '). Save to keep it; the price history is fixed too.';
      paintForRec();
    });
    setTimeout(function () { f.name.focus(); }, 30);
    function save() {
      var name = f.name.value.trim();
      if (!name) { msg.textContent = 'Give the item a name.'; f.name.focus(); return; }
      var par = f.par.value.trim() ? num(f.par.value) : null, cost = f.cost.value.trim() ? num(f.cost.value) : null;
      if (f.par.value.trim() && par == null) { msg.textContent = 'Par should be a number.'; f.par.focus(); return; }
      if (f.cost.value.trim() && cost == null) { msg.textContent = 'Cost should be a number, e.g. 24.50.'; f.cost.focus(); return; }
      var dup = I.items.filter(function (x) { return x.category === I.cat && x.id !== it.id && keyOf(x.name) === keyOf(name); })[0];
      if (dup && !confirm('“' + dup.name + '” is already on this list. Add another with the same name?')) return;
      var next = Object.assign({}, it, { name: name, section: f.section.value.trim(), unit: f.unit.value.trim(), pack: f.pack.value.trim(), vendor: f.vendor.value.trim(), par: par, cost: cost });
      if (I.orderCols) { next.order_unit = f.ord.value.trim(); next.per_case = num(f.pc.value); }
      if (I.maxCol) { var mx = f.max.value.trim() ? num(f.max.value) : null; if (f.max.value.trim() && mx == null) { msg.textContent = 'Maximum should be a number.'; f.max.focus(); return; } next.max_qty = mx; }
      if (I.costCols) next.menu_refs = draft.menu_refs;
      if (I.ingCol && isFoodIt) next.ingredient = f.ingr.value.trim();
      if (!isNew && catSel.value !== it.category) next.category = catSel.value;
      var movedTo = !isNew && next.category !== it.category ? catOf(next.category).label : '';
      status('Saving…', 'dirty');
      var newPc = num(f.pc.value), fixHist = !isNew && I.orderCols && newPc > 0 && newPc !== oldPc ? caseEntries().filter(function (p) { return !p.per_unit || Math.abs(+p.per_unit - newPc) > 1e-9; }) : [];
      saveItems([next]).then(function () {
        if (isNew) I.items.push(next); else Object.assign(it, next);
        // the case size changed: the by-the-case prices saved with the old size are repriced, then Price changes is redrawn
        if (fixHist.length) Promise.all(fixHist.map(function (p) { return sb().from('inventory_prices').update({ per_unit: newPc, unit_cost: Math.round(+p.invoice_price / newPc * 10000) / 10000 }).eq('id', p.id); })).then(function () { rechain(it.id, { id: fixHist[0].id }); });
        m.close(); if (movedTo) render(); status(isNew ? 'Added ' + name + '.' : movedTo ? 'Saved, and moved to ' + movedTo + '.' : 'Saved.' + (fixHist.length ? ' ' + fixHist.length + ' invoice price' + (fixHist.length === 1 ? '' : 's') + ' repriced at ' + qty(newPc) + ' a case.' : ''), 'ok'); render();
      }, function (e) { msg.textContent = isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save. Check your connection and try again.'; status('', ''); });
    }
    function del() {
      if (!confirm('Delete “' + it.name + '” from the ' + catOf(I.cat).label.toLowerCase() + ' inventory? Past counts for it are kept but won’t show.')) return;
      sb().from('inventory_items').delete().eq('id', it.id).then(function (r) {
        if (r.error) { msg.textContent = isPerm(r.error) ? 'Your role can’t change the inventory.' : 'Couldn’t delete. Try again.'; return; }
        I.items = I.items.filter(function (x) { return x.id !== it.id; }); m.close(); status('Deleted ' + it.name + '.', 'ok'); render();
      });
    }
  }

  // what to order in the vendor's unit: counted in bottles but ordered by the case of 6 → whole cases, and the other way round
  function orderQty(it, need) {
    var u = String(it.unit || '').toLowerCase(), pc = +it.per_case || 0, plural = function (n, w) { return qty(n) + ' ' + w + (n === 1 ? '' : (/s$/.test(w) ? '' : 's')); };
    if (it.order_unit === 'case' && pc > 1 && !/^(case|cs)s?$/.test(u)) { var c = Math.ceil(need / pc - 1e-9); return { text: plural(c, 'case'), note: 'short ' + plural(need, u || 'unit') + ', ' + qty(pc) + ' per case' }; }
    if (it.order_unit === 'bottle' && pc > 1 && /^(case|cs)s?$/.test(u)) { var b = Math.ceil(need * pc - 1e-9); return { text: plural(b, 'bottle'), note: 'by the bottle' }; }
    if (it.order_unit && it.order_unit !== it.unit && pc > 0 && it.order_unit !== 'bottle') { var n = Math.ceil(need / pc - 1e-9); return { text: plural(n, it.order_unit), note: 'short ' + plural(need, u || 'unit') + ', ' + qty(pc) + ' ' + (it.unit || '') + ' each' }; }
    return { text: qty(need) + ' ' + (it.unit || ''), note: it.order_unit ? 'by the ' + it.order_unit : '' };
  }
  /* ---------- printable count sheet: every item by section, with boxes to write the count in ---------- */
  /* ---------- the monthly count: every item on one page, in the order of the printed sheet, then a report ---------- */
  function sheetOrder(cid) {
    var order = SECTIONS[cid] || [], SO = ['beer', 'wine', 'liquor', 'na'];
    return I.items.filter(function (it) { return it.category === cid && it.active !== false; }).sort(function (a, b) {
      var sa = cid === 'bev' ? SO.indexOf(subOf(a)) : 0, sb2 = cid === 'bev' ? SO.indexOf(subOf(b)) : 0;
      var ia = order.indexOf(a.section), ib = order.indexOf(b.section); if (ia < 0) ia = 999; if (ib < 0) ib = 999;
      return sa - sb2 || ia - ib || String(a.section).localeCompare(b.section) || (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(b.name);
    });
  }
  var SUBN = { beer: 'Beer', wine: 'Wine', liquor: 'Liquor', na: 'N/A (non-alcoholic)' };
  function monthlyStart() {
    flush();
    var d = new Date(), last = new Date(d.getFullYear(), d.getMonth(), 0);   // the last day of last month, early in a month
    var date = h('input', { type: 'date', value: d.getDate() <= 7 ? iso(last) : iso(d) });
    var boxes = CATS.map(function (c) { var cb = h('input', { type: 'checkbox', value: c.id, checked: true }); return [cb, h('label', { cls: 'sc-check' }, [cb, ' ' + c.label])]; });
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var m = modal('Enter the monthly count', [
      h('p', { cls: 'sc-sub', text: 'Type in what’s on hand from the count sheets, in the same order as the printed sheet. Counts already entered for that date are filled in. When you save, you get the inventory report.' }),
      lbl('Count date', date),
      h('div', { cls: 'iv-cs-opts' }, [h('b', { text: 'Sheets' })].concat(boxes.map(function (b) { return b[1]; }))), msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Start', on: { click: function () {
        var cats = boxes.filter(function (b) { return b[0].checked; }).map(function (b) { return b[0].value; });
        if (!date.value) { msg.textContent = 'Pick the count date.'; return; }
        if (!cats.length) { msg.textContent = 'Pick at least one sheet.'; return; }
        m.close(); monthlyEntry(date.value, cats);
      } } })]);
  }
  function monthlyEntry(day, cats) {
    var draft = {}, rowOf = function (cid) { return I.counts.filter(function (c) { return c.category === cid && c.count_date === day; })[0] || null; };
    cats.forEach(function (cid) { var r = rowOf(cid); draft[cid] = Object.assign({}, (r && r.counts) || {}); });
    var prevOf = function (cid) { return I.counts.filter(function (c) { return c.category === cid && c.count_date < day && c.counts && Object.keys(c.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0] || null; };
    var total = 0, prog = h('b'), inputs = [];
    var body = h('div', { cls: 'iv-me' });
    cats.forEach(function (cid) {
      var c = catOf(cid), prev = prevOf(cid), items = sheetOrder(cid), curSub = null, curSec = null;
      total += items.length;
      body.appendChild(h('h3', { cls: 'iv-me-cat', text: c.label + ' · ' + items.length + (items.length === 1 ? ' item' : ' items') + (prev ? ' · last count ' + dayLabel(prev.count_date) : '') }));
      var tb = h('tbody');
      items.forEach(function (it) {
        if (cid === 'bev' && subOf(it) !== curSub) { curSub = subOf(it); curSec = null; tb.appendChild(h('tr', { cls: 'iv-me-sub' }, h('td', { colspan: '4', text: SUBN[curSub] || curSub }))); }
        if ((it.section || 'Other') !== curSec) { curSec = it.section || 'Other'; tb.appendChild(h('tr', { cls: 'iv-me-sec' }, h('td', { colspan: '4', text: curSec }))); }
        var v = draft[cid][it.id], inp = h('input', { type: 'text', inputmode: 'decimal', value: v == null ? '' : String(v), 'aria-label': 'Count for ' + it.name });
        inp.addEventListener('input', function () { var n = num(inp.value); if (inp.value.trim() === '') delete draft[cid][it.id]; else if (n != null && n >= 0) draft[cid][it.id] = n; inp.classList.toggle('bad', inp.value.trim() !== '' && (n == null || n < 0)); paintProg(); });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' || (e.key === 'ArrowDown')) { e.preventDefault(); var i = inputs.indexOf(inp); if (inputs[i + 1]) { inputs[i + 1].focus(); inputs[i + 1].select(); } } else if (e.key === 'ArrowUp') { e.preventDefault(); var j = inputs.indexOf(inp); if (inputs[j - 1]) { inputs[j - 1].focus(); inputs[j - 1].select(); } } });
        inputs.push(inp);
        var last = prev && prev.counts[it.id] != null ? prev.counts[it.id] : null;
        tb.appendChild(h('tr', null, [h('td', { cls: 'iv-me-n' }, [h('b', { text: it.name }), it.pack ? h('small', { text: it.pack }) : null]), h('td', { cls: 'iv-me-u', text: it.unit || '' }),
          h('td', { cls: 'iv-me-l', text: last == null ? '' : 'last ' + (Math.round(last * 100) / 100) + (it.par != null ? ' · par ' + it.par : '') }), h('td', { cls: 'iv-me-c' }, inp)]));
      });
      body.appendChild(h('table', { cls: 'iv-me-t' }, tb));
    });
    function counted() { return cats.reduce(function (a, cid) { return a + sheetOrder(cid).filter(function (it) { return draft[cid][it.id] != null; }).length; }, 0); }
    function paintProg() { prog.textContent = counted() + ' of ' + total + ' counted'; }
    paintProg();
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var saveBtn = h('button', { type: 'button', cls: 'ed-btn', text: 'Save & see the report' });
    var m = modal('Monthly count · ' + dayLabel(day), [h('p', { cls: 'sc-sub' }, [prog, ' · Enter or ↓ moves to the next item. Leave an item blank if it wasn’t counted; type 0 for none on hand.']), body, msg],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { if (counted() && !confirm('Close without saving these counts?')) return; m.close(); } } }), saveBtn], true);
    m.el.classList.add('iv-me-modal');
    setTimeout(function () { if (inputs[0]) inputs[0].focus(); }, 50);
    saveBtn.addEventListener('click', function () {
      if (body.querySelector('input.bad')) { msg.textContent = 'Fix the counts in red (numbers only).'; return; }
      saveBtn.disabled = true; msg.textContent = 'Saving…';
      var rows = cats.map(function (cid) { var r = rowOf(cid); var row = { id: (r && r.id) || cid + ':' + day, category: cid, count_date: day, counts: draft[cid], counted_by: I.ctx.name || (r && r.counted_by) || '' }; if (I.finCol) row.finished_at = new Date().toISOString(); return row; });
      sb().from('inventory_counts').upsert(rows, { onConflict: 'id' }).then(function (res) {
        if (res.error) { saveBtn.disabled = false; msg.textContent = isPerm(res.error) ? 'Your role can’t change the inventory.' : 'Couldn’t save. Check your connection and try again.'; return; }
        rows.forEach(function (row) { var i = I.counts.findIndex(function (c) { return c.id === row.id || (c.category === row.category && c.count_date === row.count_date); }); if (i < 0) I.counts.push(row); else I.counts[i] = row; });
        I.counts.sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; });
        m.close(); status('Count saved for ' + dayLabel(day) + '.', 'ok'); I.date = day; render(); report(day);
      });
    });
  }
  // every date that has a count, newest first
  function reportsList() {
    flush();
    var dates = {}; I.counts.forEach(function (c) { if (c.counts && Object.keys(c.counts).length) (dates[c.count_date] = dates[c.count_date] || []).push(c.category); });
    var keys = Object.keys(dates).sort().reverse();
    var m = modal('Inventory reports', [
      h('p', { cls: 'sc-sub', text: 'A report for each count: what’s on hand and its value, what changed since the count before, what was bought in between (from scanned invoices) and what was used.' }),
      keys.length ? h('ul', { cls: 'iv-rlist' }, keys.map(function (k) { return h('li', null, [h('button', { type: 'button', cls: 'iv-rbtn', on: { click: function () { m.close(); report(k); } } }, [h('b', { text: dayLabel(k) }), h('span', { text: dates[k].map(function (c) { return catOf(c).label; }).join(', ') })])]); })) : h('p', { cls: 'sc-sub', text: 'No counts yet. Use Enter monthly count, or type counts on the Inventory page.' })
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Close', on: { click: function () { m.close(); } } })]);
  }
  function report(day) {
    var w = window.open('', '_blank');
    if (!w) { status('Allow pop-ups for the staff site to open the report.', 'err'); return; }
    w.document.write('<!doctype html><title>Inventory report</title><p style="font:14px sans-serif;padding:24px">Making the report…</p>');
    var prevDay = I.counts.filter(function (c) { return c.count_date < day && c.counts && Object.keys(c.counts).length; }).map(function (c) { return c.count_date; }).sort().reverse()[0] || null;
    var invP = prevDay ? sb().from('inventory_invoices').select('invoice_date,vendor,total,lines,fees_total').gt('invoice_date', prevDay).lte('invoice_date', day).then(function (r) { return r.error ? null : r.data || []; }, function () { return null; }) : Promise.resolve(null);
    var salesP = prevDay ? sb().from('payroll_weeks').select('week_start,summary:rows->_summary').gte('week_start', iso(new Date(parseDay(prevDay).getTime() + 864e5 * -6))).lte('week_start', day).then(function (r) { return r.error ? null : r.data || []; }, function () { return null; }) : Promise.resolve(null);
    Promise.all([invP, salesP]).then(function (res) { writeReport(w, day, prevDay, res[0], res[1]); });
  }
  function writeReport(w, day, prevDay, invs, weeks) {
    var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var q = function (v) { return v == null ? '' : String(Math.round(v * 100) / 100); };
    var M = function (v) { return v == null ? '—' : (v < 0 ? '−' : '') + money(Math.abs(v)); };
    var P = function (v) { return v == null || !isFinite(v) ? '—' : (v * 100).toFixed(1) + '%'; };
    var byId = {}; I.items.forEach(function (it) { byId[it.id] = it; });
    var rowFor = function (cid, d) { return d ? I.counts.filter(function (c) { return c.category === cid && c.count_date === d; })[0] || null : null; };
    // purchases between the two counts, by category (lines by the item they were matched to; the rest with the invoice's main category)
    var buy = { food: 0, paper: 0, bev: 0 }, buyN = 0;
    (invs || []).forEach(function (v) {
      var g = { food: 0, paper: 0, bev: 0 }, loose = 0;
      (v.lines || []).forEach(function (L) { var a = +L.extended || 0, it = L.item_id && byId[L.item_id]; if (it && g[it.category] != null) g[it.category] += a; else loose += a; });
      var top = Object.keys(g).sort(function (a, b) { return g[b] - g[a]; })[0]; g[top] += loose;
      var lsum = g.food + g.paper + g.bev, tot = +v.total > 0 ? +v.total : lsum + (+v.fees_total || 0);
      Object.keys(g).forEach(function (k) { buy[k] += lsum ? g[k] * tot / lsum : 0; }); buyN++;
    });
    // food and beverage sales in the weeks between the counts
    var sales = null;
    if (weeks && weeks.length && prevDay) {
      sales = { food: 0, bev: 0, net: 0, weeks: 0 };
      weeks.forEach(function (x) { var sm = x.summary; if (!sm) return; var end = iso(new Date(parseDay(x.week_start).getTime() + 6 * 864e5)); if (end <= prevDay || x.week_start > day) return; sales.food += +sm.food || 0; sales.bev += +sm.bev || 0; sales.net += +sm.net || 0; sales.weeks++; });
      if (!sales.weeks) sales = null;
    }
    var cats = CATS.filter(function (c) { return rowFor(c.id, day); });
    var sum = [], detail = '', below = [], nocost = [], notCounted = [], moves = [];
    cats.forEach(function (c) {
      var cur = rowFor(c.id, day), prev = rowFor(c.id, prevDay), items = sheetOrder(c.id);
      var val = 0, pval = 0, counted = 0, subs = {};
      var rows = '', curSub = null, curSec = null;
      items.forEach(function (it) {
        var n = cur.counts[it.id], pn = prev && prev.counts[it.id] != null ? prev.counts[it.id] : null, cost = it.cost == null || it.cost === '' ? null : +it.cost;
        if (n != null) counted++; else notCounted.push(it);
        var v = n != null && cost != null ? n * cost : null, pv = pn != null && cost != null ? pn * cost : null;
        if (v != null) { val += v; if (c.id === 'bev') subs[subOf(it)] = (subs[subOf(it)] || 0) + v; }
        if (pv != null) pval += pv;
        if (n != null && cost == null) nocost.push(it);
        if (n != null && it.par != null && n < +it.par) below.push({ it: it, n: n });
        if (v != null || pv != null) moves.push({ it: it, d: (v || 0) - (pv || 0) });
        if (c.id === 'bev' && subOf(it) !== curSub) { curSub = subOf(it); curSec = null; rows += '<tr class="sub"><td colspan="7">' + esc(SUBN[curSub] || curSub) + '</td></tr>'; }
        if ((it.section || 'Other') !== curSec) { curSec = it.section || 'Other'; rows += '<tr class="sec"><td colspan="7">' + esc(curSec) + '</td></tr>'; }
        rows += '<tr' + (n == null ? ' class="nc"' : '') + '><td>' + esc(it.name) + (it.pack ? ' <small>' + esc(it.pack) + '</small>' : '') + '</td><td>' + esc(it.unit) + '</td><td class="r">' + (n == null ? 'not counted' : q(n)) + '</td><td class="r">' + q(pn) + '</td><td class="r">' + (cost == null ? '—' : M(cost)) + '</td><td class="r">' + (v == null ? '—' : M(v)) + '</td><td class="r">' + (it.par != null && n != null && n < +it.par ? 'below par ' + q(+it.par) : '') + '</td></tr>';
      });
      var used = prev ? pval + buy[c.id] - val : null;
      var sl = sales ? (c.id === 'food' ? sales.food : c.id === 'bev' ? sales.bev : sales.net) : null;
      sum.push({ c: c, val: val, pval: prev ? pval : null, buy: prevDay ? buy[c.id] : null, used: used, sales: sl, counted: counted, total: items.length, subs: subs });
      detail += '<section class="cat"><h2>' + esc(c.label) + '</h2><table><thead><tr><th>Item</th><th>Unit</th><th class="r">Count</th><th class="r">Last' + (prevDay ? '<small>' + esc(prevDay.slice(5).replace('-', '/')) + '</small>' : '') + '</th><th class="r">Cost</th><th class="r">Value</th><th class="r"></th></tr></thead><tbody>' + rows + '</tbody><tfoot><tr><td colspan="5">' + esc(c.label) + ' on hand</td><td class="r">' + M(val) + '</td><td></td></tr></tfoot></table></section>';
    });
    var T = sum.reduce(function (a, x) { a.val += x.val; a.pval += x.pval || 0; a.buy += x.buy || 0; a.used += x.used || 0; return a; }, { val: 0, pval: 0, buy: 0, used: 0 });
    var sumRows = sum.map(function (x) { return '<tr><td><b>' + esc(x.c.label) + '</b><small>' + x.counted + ' of ' + x.total + ' counted</small></td><td class="r">' + M(x.val) + '</td><td class="r">' + M(x.pval) + '</td><td class="r">' + (x.pval == null ? '—' : M(x.val - x.pval)) + '</td><td class="r">' + M(x.buy) + '</td><td class="r"><b>' + M(x.used) + '</b></td><td class="r">' + (x.used != null && x.sales ? P(x.used / x.sales) : '—') + '</td></tr>'; }).join('');
    var bevSub = sum.filter(function (x) { return x.c.id === 'bev'; })[0];
    moves.sort(function (a, b) { return Math.abs(b.d) - Math.abs(a.d); });
    var list = function (title, arr, fn) { return arr.length ? '<div class="box"><h3>' + title + ' · ' + arr.length + '</h3><ul>' + arr.slice(0, 30).map(fn).join('') + (arr.length > 30 ? '<li>…and ' + (arr.length - 30) + ' more</li>' : '') + '</ul></div>' : ''; };
    var who = cats.map(function (c) { return rowFor(c.id, day).counted_by; }).filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', ');
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>Eden inventory report ' + esc(day) + '</title><style>' +
      '@page{size:letter;margin:.5in}body{font:10.5pt/1.35 -apple-system,Helvetica,Arial,sans-serif;color:#111;margin:0 auto;max-width:7.5in;padding:20px}' +
      'header{border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-end;gap:12px}h1{font:600 20pt Georgia,serif;margin:0}header span{font-size:9.5pt;color:#555}' +
      '.tools{margin:0 0 14px}.tools button{font:inherit;padding:6px 12px;border:1px solid #111;background:#fff;border-radius:4px;cursor:pointer;margin-right:6px}@media print{.tools{display:none}}' +
      'table{width:100%;border-collapse:collapse;margin-bottom:10px}th{font-size:8pt;text-transform:uppercase;letter-spacing:.05em;text-align:left;border-bottom:1.5px solid #111;padding:4px 6px}th small{display:block;text-transform:none;letter-spacing:0;font-weight:400}' +
      'td{padding:4px 6px;border-bottom:1px solid #ddd;vertical-align:top}td small{display:block;color:#666;font-size:8pt}.r{text-align:right;white-space:nowrap}' +
      'tfoot td{font-weight:700;border-top:1.5px solid #111;border-bottom:0}tr.sec td{background:#eee;font-weight:700;font-size:8.5pt;text-transform:uppercase;letter-spacing:.05em}tr.sub td{font:600 12pt Georgia,serif;padding-top:10px;border-bottom:1.5px solid #111}tr.nc td{color:#999}' +
      'h2{font:600 15pt Georgia,serif;margin:22px 0 6px}h3{font-size:10pt;margin:0 0 6px}.cat{break-before:page;page-break-before:always}' +
      '.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}.box{border:1px solid #ccc;border-radius:6px;padding:10px 12px;break-inside:avoid}.box ul{margin:0;padding-left:16px;font-size:9.5pt}' +
      '.note{font-size:9pt;color:#555}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '</style></head><body><header><div><h1>Eden · Inventory report</h1><span>Count of ' + esc(dayLabel(day)) + (who ? ' · counted by ' + esc(who) : '') + (prevDay ? ' · compared with ' + esc(dayLabel(prevDay)) : ' · the first count, nothing to compare with yet') + '</span></div><span>' + esc(new Date().toLocaleDateString()) + '</span></header>' +
      '<div class="tools"><button onclick="print()">Print</button><button onclick="dl()">Download CSV</button></div>' +
      '<table><thead><tr><th></th><th class="r">On hand</th><th class="r">Last count</th><th class="r">Change</th><th class="r">Bought<small>invoices between</small></th><th class="r">Used<small>last + bought − now</small></th><th class="r">Cost %<small>used ÷ sales</small></th></tr></thead><tbody>' + sumRows + '</tbody>' +
      '<tfoot><tr><td>Total</td><td class="r">' + M(T.val) + '</td><td class="r">' + (prevDay ? M(T.pval) : '—') + '</td><td class="r">' + (prevDay ? M(T.val - T.pval) : '—') + '</td><td class="r">' + (prevDay ? M(T.buy) : '—') + '</td><td class="r">' + (prevDay ? M(T.used) : '—') + '</td><td class="r">' + (sales && prevDay ? P(T.used / sales.net) : '—') + '</td></tr></tfoot></table>' +
      '<p class="note">On hand = count × the item’s cost in the inventory. Bought comes from invoices scanned in Inventory dated after the last count and up to this one' + (invs ? ' (' + buyN + ' invoice' + (buyN === 1 ? '' : 's') + ')' : '') + '. Used is the cost of what went out: food and beverage cost for the period' + (sales ? '; cost % uses food and beverage sales from ' + sales.weeks + ' payroll week' + (sales.weeks === 1 ? '' : 's') + ' in between (paper goods against all net sales)' : '') + '. Items not counted, or with no cost, aren’t in the totals.</p>' +
      (bevSub && Object.keys(bevSub.subs).length ? '<div class="box"><h3>Beverages on hand</h3><ul>' + ['beer', 'wine', 'liquor', 'na'].filter(function (k) { return bevSub.subs[k]; }).map(function (k) { return '<li>' + SUBN[k] + ': ' + M(bevSub.subs[k]) + '</li>'; }).join('') + '</ul></div>' : '') +
      '<div class="grid">' + list('Below par', below, function (x) { return '<li>' + esc(x.it.name) + ': ' + q(x.n) + ' ' + esc(x.it.unit || '') + ' (par ' + q(+x.it.par) + ')</li>'; }) +
      list('Biggest changes in value', moves.filter(function (x) { return Math.abs(x.d) >= 0.5; }).slice(0, 12), function (x) { return '<li>' + esc(x.it.name) + ': ' + (x.d > 0 ? '+' : '−') + money(Math.abs(x.d)) + '</li>'; }) +
      list('Counted but no cost yet', nocost, function (it) { return '<li>' + esc(it.name) + '</li>'; }) +
      list('Not counted', notCounted, function (it) { return '<li>' + esc(it.name) + ' <span style="color:#777">(' + esc(catOf(it.category).label) + ')</span></li>'; }) + '</div>' +
      detail + '</body></html>';
    var csv = [['Category', 'Section', 'Item', 'Pack', 'Unit', 'Count', 'Last count', 'Cost', 'Value']];
    cats.forEach(function (c) { var cur = rowFor(c.id, day), prev = rowFor(c.id, prevDay); sheetOrder(c.id).forEach(function (it) { var n = cur.counts[it.id], pn = prev && prev.counts[it.id] != null ? prev.counts[it.id] : ''; csv.push([c.label, it.section || '', it.name, it.pack || '', it.unit || '', n == null ? '' : n, pn, it.cost == null ? '' : it.cost, n != null && it.cost != null && it.cost !== '' ? (n * it.cost).toFixed(2) : '']); }); });
    var csvText = csv.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
    w.document.open(); w.document.write(html); w.document.close();
    w.dl = function () { var a = w.document.createElement('a'); a.href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv' })); a.download = 'Eden inventory ' + day + '.csv'; w.document.body.appendChild(a); a.click(); a.remove(); };
  }
  /* print a saved inventory exactly as it was counted: every item in the category with its count, the ones with no count marked,
     and counts whose item has since been deleted */
  function printSavedDialog(cid) {
    flush();
    var catSel = h('select', { 'aria-label': 'Inventory' }, CATS.map(function (c) { return h('option', { value: c.id, text: c.label }); })); catSel.value = cid || 'bev';
    var dateSel = h('select', { 'aria-label': 'Date' }), show = h('select', { 'aria-label': 'Show' }), kind = h('select', { 'aria-label': 'Kind' });
    [['all', 'Every item, counted or not'], ['missing', 'Only items with no count'], ['counted', 'Only items that were counted']].forEach(function (x) { show.appendChild(h('option', { value: x[0], text: x[1] })); });
    [['all', 'All beverages'], ['wine', 'Wine'], ['beer', 'Beer'], ['liquor', 'Liquor'], ['na', 'N/A']].forEach(function (x) { kind.appendChild(h('option', { value: x[0], text: x[1] })); });
    var kindL = lbl('Beverages', kind), msg = h('p', { cls: 'sc-msg', role: 'status' });
    function dates() {
      dateSel.innerHTML = '';
      var rows = I.counts.filter(function (c) { return c.category === catSel.value && c.counts && Object.keys(c.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; });
      rows.forEach(function (r) { dateSel.appendChild(h('option', { value: r.id, text: dayLabel(r.count_date) + ' · ' + Object.keys(r.counts).length + ' counted' + (isDone(r) ? '' : ' (not saved yet)') })); });
      var done = rows.filter(isDone)[0]; if (done) dateSel.value = done.id;
      kindL.hidden = catSel.value !== 'bev';
    }
    catSel.addEventListener('change', dates); dates();
    if (I.cat === 'bev' && I.sub && I.sub !== 'all') kind.value = I.sub;
    var m = modal('Print a saved inventory', [h('p', { cls: 'sc-sub', text: 'Every item with the count it got in that inventory. Items with no count print as NOT COUNTED, and anything counted that has since been deleted is listed at the end.' }),
      h('div', { cls: 'sc-row2' }, [lbl('Inventory', catSel), lbl('Date', dateSel)]), h('div', { cls: 'sc-row2' }, [lbl('Show', show), kindL]), msg],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
        h('button', { type: 'button', cls: 'ed-btn', text: 'Print', on: { click: function () {
          var row = I.counts.filter(function (r) { return r.id === dateSel.value; })[0]; if (!row) { msg.textContent = 'There’s no saved inventory to print.'; return; }
          if (printSaved(row, show.value, catSel.value === 'bev' ? kind.value : 'all') === false) { msg.textContent = 'Allow pop-ups for the staff site to print.'; return; }
          m.close();
        } } })]);
  }
  function printSaved(row, show, kind) {
    var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var cid = row.category, c = catOf(cid), order = SECTIONS[cid] || [], counts = row.counts || {};
    var SUBO = ['beer', 'wine', 'liquor', 'na'], SUBN = { beer: 'Beer', wine: 'Wine', liquor: 'Liquor', na: 'N/A' };
    var has = function (it) { return counts[it.id] != null && counts[it.id] !== ''; };
    var all = I.items.filter(function (it) { return it.category === cid && (kind === 'all' || subOf(it) === kind); });
    var items = all.filter(function (it) { return show === 'all' || (show === 'missing' ? !has(it) : has(it)); }).sort(function (a, b) {
      var sa = cid === 'bev' ? SUBO.indexOf(subOf(a)) : 0, sb = cid === 'bev' ? SUBO.indexOf(subOf(b)) : 0;
      var ia = order.indexOf(a.section), ib = order.indexOf(b.section); if (ia < 0) ia = 999; if (ib < 0) ib = 999;
      return sa - sb || ia - ib || String(a.section).localeCompare(b.section) || showName(a).localeCompare(showName(b), undefined, { sensitivity: 'base', numeric: true });
    });
    var nCounted = all.filter(has).length, nMissing = all.length - nCounted, value = 0;
    var have = {}; I.items.forEach(function (it) { have[it.id] = 1; });
    var orphans = Object.keys(counts).filter(function (id) { return !have[id] && counts[id] != null && counts[id] !== ''; });
    var body = '', curSec = null, curSub = null;
    items.forEach(function (it) {
      var sub = cid === 'bev' ? subOf(it) : '';
      if (cid === 'bev' && sub !== curSub) { curSub = sub; curSec = null; body += '<tr class="sub"><td colspan="7">' + esc(SUBN[sub] || sub) + '</td></tr>'; }
      if ((it.section || '') !== curSec) { curSec = it.section || ''; body += '<tr class="sec"><td colspan="7">' + esc(curSec || 'No section') + '</td></tr>'; }
      var n = has(it) ? +counts[it.id] : null, v = n != null && hasCost(it) ? n * +it.cost : null; if (v) value += v;
      body += '<tr' + (n == null ? ' class="miss"' : '') + '><td>' + esc(showName(it)) + (it.active === false ? ' <i>(off)</i>' : '') + (it.replaces ? ' <i>(new vintage)</i>' : '') + '</td><td>' + esc(it.vendor || '') + '</td><td class="r">' + (n == null ? '<b>NOT COUNTED</b>' : esc(qty(n))) + '</td><td>' + esc(it.unit || '') + '</td><td class="r">' + (hasCost(it) ? money(+it.cost) : '') + '</td><td class="r">' + (v != null ? money(v) : '') + '</td><td class="r">' + (it.created_at ? esc(String(it.created_at).slice(0, 10)) : '') + '</td></tr>';
    });
    if (!items.length) body = '<tr><td colspan="7" class="none">Nothing to show.</td></tr>';
    var orph = orphans.length ? '<h2>Counted, but the item has since been deleted (' + orphans.length + ')</h2><p class="note">These counts are still saved in this inventory, but their items are gone. Use Check wines against the last inventory to put them back.</p><table><thead><tr><th>Item id</th><th class="r">Count</th></tr></thead><tbody>' +
      orphans.map(function (id) { return '<tr><td class="id">' + esc(id) + '</td><td class="r">' + esc(qty(+counts[id])) + '</td></tr>'; }).join('') + '</tbody></table>' : '';
    var title = c.label + (kind !== 'all' ? ' · ' + SUBN[kind] : '') + ' inventory · ' + dayLabel(row.count_date);
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>@page{size:letter;margin:.45in}body{font:10pt -apple-system,Helvetica,Arial,sans-serif;color:#111}h1{font:600 17pt Georgia,serif;margin:0 0 4px}h2{font:600 12pt Georgia,serif;margin:18px 0 4px}.meta{color:#444;margin:0 0 12px}.note{color:#555;margin:0 0 6px}' +
      'table{width:100%;border-collapse:collapse}th{text-align:left;font-size:8pt;text-transform:uppercase;letter-spacing:.06em;color:#555;border-bottom:1.5px solid #111;padding:4px 6px}td{padding:3px 6px;border-bottom:1px solid #ddd;vertical-align:top}.r{text-align:right;white-space:nowrap}' +
      'tr.sub td{font:600 12pt Georgia,serif;padding-top:14px;border-bottom:1.5px solid #111}tr.sec td{font-weight:600;font-size:8.5pt;text-transform:uppercase;letter-spacing:.06em;color:#555;background:#f3f0ea}tr.miss td{background:#fff4ec}tr.miss b{color:#b4441c;font-size:8.5pt;letter-spacing:.04em}i{color:#777;font-size:8.5pt}td.id{font-family:Menlo,monospace;font-size:8pt}td.none{color:#777;text-align:center;padding:14px}tr{break-inside:avoid}</style></head><body>' +
      '<h1>' + esc(title) + '</h1><p class="meta">' + (isDone(row) ? 'Saved' : 'Not saved yet (in progress)') + (row.counted_by ? ' · counted by ' + esc(row.counted_by) : '') + ' · ' + all.length + ' items: ' + nCounted + ' counted, <b>' + nMissing + ' not counted</b>' + (orphans.length ? ', and ' + orphans.length + ' counted item' + (orphans.length === 1 ? ' was' : 's were') + ' deleted since' : '') + (show !== 'missing' ? ' · value of what’s shown ' + money(value) : '') + ' · printed ' + esc(dayLabel(iso(new Date()))) + '</p>' +
      '<table><thead><tr><th>Item</th><th>Vendor</th><th class="r">Count</th><th>Unit</th><th class="r">Cost</th><th class="r">Value</th><th class="r">Added</th></tr></thead><tbody>' + body + '</tbody></table>' + orph +
      '<script>window.onload=function(){setTimeout(function(){window.print()},250)}<\/script></body></html>';
    var w = window.open('', '_blank'); if (!w) return false;
    w.document.open(); w.document.write(html); w.document.close();
    return true;
  }
  function countSheet() {
    flush();
    var boxes = CATS.map(function (c) { var n = I.items.filter(function (it) { return it.category === c.id && it.active !== false; }).length; var cb = h('input', { type: 'checkbox', value: c.id }); cb.checked = c.id === I.cat; return [cb, h('label', { cls: 'sc-check' }, [cb, ' ' + c.label + ' (' + n + ')'])]; });
    var optLast = h('input', { type: 'checkbox' }), optPar = h('input', { type: 'checkbox' }), optVendor = h('input', { type: 'checkbox' });
    optLast.checked = true; optPar.checked = true;
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var m = modal('Print a count sheet', [
      h('p', { cls: 'sc-sub', text: 'Each one prints on its own pages, grouped like the inventory, with a box to write the count in. Enter the counts here afterwards.' }),
      h('div', { cls: 'iv-cs-opts' }, [h('b', { text: 'Sheets' })].concat(boxes.map(function (b) { return b[1]; }))),
      h('div', { cls: 'iv-cs-opts' }, [h('b', { text: 'Columns' }), h('label', { cls: 'sc-check' }, [optLast, ' Last count']), h('label', { cls: 'sc-check' }, [optPar, ' Par']), h('label', { cls: 'sc-check' }, [optVendor, ' Vendor'])]),
      msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Print', on: { click: function () {
        var cats = boxes.filter(function (b) { return b[0].checked; }).map(function (b) { return b[0].value; });
        if (!cats.length) { msg.textContent = 'Pick at least one sheet.'; return; }
        if (printSheets(cats, { last: optLast.checked, par: optPar.checked, vendor: optVendor.checked }) === false) { msg.textContent = 'Allow pop-ups for the staff site to print.'; return; }
        m.close();
      } } })]);
  }
  function printSheets(cats, o) {
    var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var num = function (v) { return v == null ? '' : String(Math.round(v * 100) / 100); };
    var SUBN = { beer: 'Beer', wine: 'Wine', liquor: 'Liquor', na: 'N/A (non-alcoholic)' };
    var mlist = window.EdenCosting ? window.EdenCosting.menuList(menu()) : [];
    var pages = cats.map(function (cid) {
      var c = catOf(cid), order = SECTIONS[cid] || [];
      var last = I.counts.filter(function (r) { return r.category === cid && r.counts && Object.keys(r.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0] || null;
      var items = I.items.filter(function (it) { return it.category === cid && it.active !== false; }).sort(function (a, b) {
        var sa = cid === 'bev' ? ['beer', 'wine', 'liquor', 'na'].indexOf(subOf(a)) : 0, sb = cid === 'bev' ? ['beer', 'wine', 'liquor', 'na'].indexOf(subOf(b)) : 0;
        var ia = order.indexOf(a.section), ib = order.indexOf(b.section); if (ia < 0) ia = 999; if (ib < 0) ib = 999;
        return sa - sb || ia - ib || String(a.section).localeCompare(b.section) || (sortMode() === 'az' ? 0 : (a.sort || 0) - (b.sort || 0)) || showName(a).localeCompare(showName(b), undefined, { sensitivity: 'base', numeric: true });
      });
      var cols = '<th class="it">Item</th><th class="u">Unit</th>' + (o.vendor ? '<th class="v">Vendor</th>' : '') + (o.par ? '<th class="p">Par</th>' : '') + (o.last ? '<th class="l">Last' + (last ? '<small>' + esc(last.count_date.slice(5).replace('-', '/')) + '</small>' : '') + '</th>' : '') + '<th class="c">Count</th><th class="nt">Notes</th>' + (cid === 'bev' ? '<th class="mn">On the menu</th><th class="pc">Cost %</th>' : '');
      var ncol = 4 + (cid === 'bev' ? 2 : 0) + (o.vendor ? 1 : 0) + (o.par ? 1 : 0) + (o.last ? 1 : 0);
      // beverages: Beer, Wine, Liquor and N/A each start on a new sheet of paper
      var groups = [];
      if (cid === 'bev') ['beer', 'wine', 'liquor', 'na'].forEach(function (k) { var g = items.filter(function (it) { return subOf(it) === k; }); if (g.length) groups.push({ label: SUBN[k] || k, items: g }); });
      else groups.push({ label: '', items: items });
      return groups.map(function (g) {
        var body = '', curSec = null;
        g.items.forEach(function (it) {
          if ((it.section || 'Other') !== curSec) { curSec = it.section || 'Other'; body += '<tr class="sec"><td colspan="' + ncol + '">' + esc(curSec) + '</td></tr>'; }
          var lv = last && last.counts[it.id] != null ? last.counts[it.id] : null;
          var nm = showName(it), iv = cid === 'food' ? invName(it) : '';
          body += '<tr><td class="it">' + esc(nm) + (iv && keyOf(iv) !== keyOf(nm) ? '<small>' + esc(iv) + '</small>' : '') + (it.pack ? '<small>' + esc(it.pack) + '</small>' : '') + '</td><td class="u">' + esc(unitText(it)) + '</td>' + (o.vendor ? '<td class="v">' + esc(it.vendor) + '</td>' : '') + (o.par ? '<td class="p">' + num(it.par) + '</td>' : '') + (o.last ? '<td class="l">' + num(lv) + '</td>' : '') + '<td class="c"></td><td class="nt"></td>' + (cid === 'bev' ? '<td class="mn">' + esc(onMenuText(it, mlist)) + '</td><td class="pc">' + esc(cogText(it, mlist)) + '</td>' : '') + '</tr>';
        });
        for (var i = 0; i < 4; i++) body += '<tr class="blank"><td class="it"></td><td class="u"></td>' + (o.vendor ? '<td></td>' : '') + (o.par ? '<td></td>' : '') + (o.last ? '<td></td>' : '') + '<td class="c"></td><td class="nt"></td>' + (cid === 'bev' ? '<td class="mn"></td><td class="pc"></td>' : '') + '</tr>';
        return '<section class="page"><header><div><h1>Eden · ' + esc(c.label) + ' inventory' + (g.label ? ' · ' + esc(g.label) : '') + '</h1><span>' + g.items.length + ' items · write in anything missing at the end</span></div><div class="who"><span>Date <i></i></span><span>Counted by <i></i></span></div></header>' +
          '<table><thead><tr>' + cols + '</tr></thead><tbody>' + body + '</tbody></table></section>';
      }).join('');
    }).join('');
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>Eden inventory count sheet</title><style>' +
      '@page{size:letter;margin:.35in}body{font:8.5pt/1.2 -apple-system,Helvetica,Arial,sans-serif;color:#111;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      '.page{break-after:page;page-break-after:always}.page:last-child{break-after:auto;page-break-after:auto}' +
      'header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #111;padding-bottom:6px;margin-bottom:8px;gap:16px}header h1{font:600 13pt Georgia,serif;margin:0}header span{font-size:8.5pt;color:#555}' +
      '.who{display:flex;gap:16px}.who span{font-size:9pt;color:#111;display:flex;align-items:flex-end;gap:6px}.who i{display:inline-block;width:1.3in;border-bottom:1px solid #111;height:14px}' +
      'table{width:100%;border-collapse:collapse}thead{display:table-header-group}th{font-size:6.5pt;text-transform:uppercase;letter-spacing:.06em;text-align:left;border-bottom:1.5px solid #111;padding:2px 4px}th small{display:block;font-weight:400;letter-spacing:0;text-transform:none}' +
      'td{border-bottom:1px solid #bbb;padding:1px 4px;vertical-align:middle;height:.2in}tr{break-inside:avoid;page-break-inside:avoid}' +
      'td.it small{color:#666;font-size:6.5pt;margin-left:5px}td.u,td.p,td.l,td.v{color:#444;font-size:7.5pt;white-space:nowrap}td.p,td.l,th.p,th.l{text-align:right;width:.55in}' +
      'td.c,th.c{width:.75in;text-align:center}td.c{border:1px solid #111;background:#fff}td.nt,th.nt{width:1.3in}td.mn,th.mn{width:1.45in;font-size:7pt;color:#333}td.pc,th.pc{width:.95in;font-size:7pt;color:#333}th.mn,th.pc{font-size:6.5pt;color:#111}table:has(th.mn) td.nt,table:has(th.mn) th.nt{width:.7in}' +
      'tr.sec td{background:#eee;font-weight:700;font-size:7pt;text-transform:uppercase;letter-spacing:.06em;height:auto;padding:2px 4px;border-bottom:1px solid #111}' +
      'tr.sub td{font:600 10.5pt Georgia,serif;height:auto;padding:7px 4px 2px;border-bottom:2px solid #111}' +
      '.backside{break-before:page;page-break-before:always;break-after:page;page-break-after:always;height:9.5in;display:flex;align-items:center;justify-content:center;color:#999;font-size:9pt}' +
      '@media screen{body{width:7.6in;margin:0 auto}}' +
      '</style></head><body>' + pages +
      // printed two-sided, each sheet starts on the front of a new piece of paper: after a sheet with an odd number of pages, add a blank back
      '<script>window.onload=function(){var H=10.3*96,ps=[].slice.call(document.querySelectorAll(".page"));ps.forEach(function(p,i){if(i===ps.length-1)return;var th=p.querySelector("thead"),hh=th?th.offsetHeight:0,h=p.offsetHeight,n=Math.ceil(h/H);n=Math.ceil((h+(n-1)*hh)/H);if(n%2===1){var b=document.createElement("div");b.className="backside";b.textContent="This side intentionally left blank";p.parentNode.insertBefore(b,p.nextSibling);}});setTimeout(function(){window.print()},250)}<\/script></body></html>';
    var w = window.open('', '_blank');
    if (!w) return false;
    w.document.open(); w.document.write(html); w.document.close();
  }
  // how a beverage is on the menu right now (hidden menu items don't count): "$16 glass · $56 bottle · in Negroni"
  function cogText(it, list) { var b = window.EdenCosting ? window.EdenCosting.cells(it, list) : null; return b ? b.pct : ''; }
  // beverages: the counting unit with the bottle size when the pack or name gives one — "bottle · 750 ml", "bottle · 1 L"
  function unitText(it) {
    var u = it.unit || '';
    if (it.category !== 'bev') return u;
    var t = String((it.pack || '') + ' ' + (it.name || '')).toLowerCase(), m, size = '';
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*ml\b/))) size = +m[1] >= 1000 ? +m[1] / 1000 + ' L' : m[1] + ' ml';
    else if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:l|lt|ltr|liter|litre)\b/))) size = m[1] + ' L';
    else if ((m = t.match(/(\d+(?:\.\d+)?)\s*(?:fl\.?\s*)?oz\b/))) size = m[1] + ' oz';
    else if (/magnum/.test(t)) size = '1.5 L';
    else if (/\b(1\/2|half)\s*(bbl|barrel|keg)|1\/2\s*keg/.test(t)) size = '½ keg';
    else if (/\b(1\/6|sixtel)/.test(t)) size = '⅙ keg';
    else if (/^(bottle|btl|bottles)$/i.test(u) && subOf(it) === 'wine') size = '750 ml';
    if (!size || u.toLowerCase().indexOf(size.toLowerCase()) !== -1) return u;
    return u ? u + ' · ' + size : size;
  }
  function onMenuText(it, list) {
    if (!window.EdenCosting) return '';
    var C = window.EdenCosting, sv = C.servings(it, list);
    if (sv.length) return sv.map(function (x) { return x.part ? 'in ' + x.menu.name : C.money(x.price) + ' ' + (/^Glass/.test(x.label) ? 'glass' : x.label === 'Bottle' ? 'bottle' : /pour/.test(x.label) ? x.label : x.label.toLowerCase()); }).filter(function (t, i, a) { return a.indexOf(t) === i; }).join(' · ');
    return C.linksFor(it, list).map(function (m) { return m.name; }).join(' · ');
  }
  function orderList() {
    var items = catItems(), byVendor = {}, notCounted = 0, noPar = 0;
    items.forEach(function (it) {
      var oh = onHand(it);
      if (it.par == null) { noPar++; return; }
      if (oh == null) { notCounted++; return; }
      if (nextOf(it)) return;   // the new vintage gets ordered instead
      var need = it.par - oh; if (need <= 0) return;
      var v = it.vendor || 'No vendor';
      (byVendor[v] = byVendor[v] || []).push({ it: it, need: need });
    });
    var vendors = Object.keys(byVendor).sort(function (a, b) { return a === 'No vendor' ? 1 : b === 'No vendor' ? -1 : a.localeCompare(b); });
    var lines = ['Eden ' + catOf(I.cat).label + ' order · count of ' + dayLabel(I.date)];
    var body = [h('p', { cls: 'sc-sub', text: 'Items below par in the ' + dayLabel(I.date) + ' count. Order = par − on hand.' })];
    if (!vendors.length) body.push(h('p', { cls: 'sc-empty', text: notCounted ? 'Nothing below par among the items counted so far.' : 'Nothing below par.' }));
    vendors.forEach(function (v) {
      lines.push('', v.toUpperCase());
      var ul = h('ul', { cls: 'iv-olist' });
      byVendor[v].forEach(function (x) {
        var o = orderQty(x.it, x.need);
        var t = o.text + ' ' + x.it.name + (x.it.pack ? ' (' + x.it.pack + ')' : '') + (o.note ? ' [' + o.note + ']' : '');
        lines.push('• ' + t.replace(/\s+/g, ' ').trim());
        ul.appendChild(h('li', null, [h('b', { text: o.text }), ' ' + x.it.name, x.it.pack ? h('small', { text: ' ' + x.it.pack }) : null, o.note ? h('small', { text: ' · ' + o.note }) : null]));
      });
      body.push(h('div', { cls: 'iv-ovendor' }, [h('h3', { text: v }), ul]));
    });
    var notes = [];
    if (notCounted) notes.push(notCounted + ' item' + (notCounted === 1 ? ' hasn’t' : 's haven’t') + ' been counted on this date');
    if (noPar) notes.push(noPar + ' item' + (noPar === 1 ? ' has' : 's have') + ' no par set');
    var over = items.filter(function (it) { var v = onHand(it); return it.max_qty != null && it.max_qty !== '' && v != null && v > +it.max_qty; });
    if (over.length) body.push(h('div', { cls: 'iv-ovendor' }, [h('h3', { text: 'Don’t order · over the maximum' }), h('ul', { cls: 'iv-olist' }, over.map(function (it) { return h('li', null, [h('b', { text: qty(onHand(it)) + ' on hand' }), ' ' + showName(it), h('small', { text: ' · max ' + qty(+it.max_qty) + ' — use first' })]); }))]));
    if (notes.length) body.push(h('p', { cls: 'sc-small', text: notes.join(' · ') + '.' }));
    var text = lines.join('\n');
    var m = modal('Order list · ' + catOf(I.cat).label, body, [
      h('span', { cls: 'sc-sp' }),
      vendors.length ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Copy list', on: { click: function (ev) {
        var b = ev.currentTarget;
        (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () { b.textContent = 'Copied'; }, function () { window.prompt('Copy the order list:', text); });
      } } }) : null,
      h('button', { type: 'button', cls: 'ed-btn', text: 'Done', on: { click: function () { m.close(); } } })
    ], true);
    m.el.__text = text;
  }

  /* ---------- pages: Overview (#inventory) and one page each for Food, Beverages and Dry goods ---------- */
  var SLUG = { food: 'food', bev: 'beverages', paper: 'dry' }, FROM_SLUG = { food: 'food', beverages: 'bev', dry: 'paper' };
  function goCat(cid) { location.hash = '#inventory/' + SLUG[cid]; }
  function hasCost(it) { return it.cost != null && it.cost !== ''; }
  function byIdMap() { var m = {}; I.items.forEach(function (it) { m[it.id] = it; }); return m; }
  function latestCount(cid, onOrBefore) {
    return I.counts.filter(function (c) { return c.category === cid && isDone(c) && c.counts && Object.keys(c.counts).length && (!onOrBefore || c.count_date <= onOrBefore); })
      .sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0] || null;
  }
  function countValue(row, byId) {
    if (!row) return 0; byId = byId || byIdMap(); var v = 0;
    Object.keys(row.counts || {}).forEach(function (id) { var it = byId[id], n = row.counts[id]; if (it && n != null && hasCost(it)) v += n * +it.cost; });
    return v;
  }
  function pctOf(a, b) { return b ? Math.round(a / b * 100) : 0; }
  function pctText1(v) { return v == null || !isFinite(v) ? '—' : (v * 100).toFixed(1) + '%'; }
  function shortDay(d) { return d ? parseDay(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; }

  // scanned invoices and the names they use: inventory_invoices (lines carry the item they were matched to) and inventory_item_links
  // (vendor + item code or description → inventory item, which the scanner uses to match the next invoice)
  function normS(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function lineKeyOf(L) { return L.code ? 'code:' + normS(L.code) : 'desc:' + normS(L.description); }
  function loadMatch() {
    var since = iso(new Date(Date.now() - 400 * 864e5));
    return Promise.all([
      sb().from('inventory_invoices').select('id,invoice_date,vendor,invoice_no,total,fees_total,lines,created_at').gte('invoice_date', since).order('invoice_date', { ascending: false }).limit(1000).then(function (r) { return r.error ? null : r.data || []; }, function () { return null; }),
      sb().from('inventory_item_links').select('vendor_key,line_key,item_id,per_unit,updated_at').limit(5000).then(function (r) { return r.error ? null : r.data || []; }, function () { return null; })
    ]).then(function (res) { I.invoices = res[0]; I.links = res[1]; indexNames(); });
  }
  function indexNames() {
    var seen = {};   // vendor_key|line_key → { vendor, desc, date, price, item_id (from the newest invoice line), n }
    (I.invoices || []).forEach(function (v) {
      (v.lines || []).forEach(function (L) {
        if (!L || !L.description) return;
        var k = normS(v.vendor) + '|' + lineKeyOf(L), s = seen[k];
        if (!s) s = seen[k] = { key: k, vendor_key: normS(v.vendor), line_key: lineKeyOf(L), vendor: v.vendor || '', desc: L.description, date: v.invoice_date, price: L.unit_price, unit: L.unit || '', item_id: L.item_id || null, n: 0, inv: [] };
        s.n++; s.inv.push(v.id);
        if (!s.item_id && L.item_id) s.item_id = L.item_id;
      });
    });
    var linked = {}; (I.links || []).forEach(function (l) { linked[l.vendor_key + '|' + l.line_key] = l; });
    var byItem = {};
    Object.keys(seen).forEach(function (k) { var s = seen[k], l = linked[k]; s.link = l || null; s.item = l ? l.item_id : s.item_id; if (s.item) (byItem[s.item] = byItem[s.item] || []).push(s); });
    Object.keys(linked).forEach(function (k) {
      if (seen[k]) return; var l = linked[k];
      (byItem[l.item_id] = byItem[l.item_id] || []).push({ key: k, vendor_key: l.vendor_key, line_key: l.line_key, vendor: l.vendor_key, desc: l.line_key.replace(/^(code|desc):/, (l.line_key.indexOf('code:') === 0 ? 'item # ' : '')), date: String(l.updated_at || '').slice(0, 10), link: l, item: l.item_id, n: 0, inv: [] });
    });
    Object.keys(byItem).forEach(function (id) { byItem[id].sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }); });
    I.names = byItem; I.seenLines = seen;
  }
  function invNames(it) { return (I.names && I.names[it.id]) || []; }
  function hiddenLines() { try { return JSON.parse(localStorage.getItem('ivHideLines') || '{}'); } catch (e) { return {}; } }
  function unmatchedLines() {
    var hid = hiddenLines(), since = iso(new Date(Date.now() - 120 * 864e5));
    return Object.keys(I.seenLines || {}).map(function (k) { return I.seenLines[k]; }).filter(function (s) { return !s.item && !hid[s.key] && String(s.date || '') >= since && !/deliver|fuel|surcharge|deposit|credit|tax|freight|fee\b/i.test(s.desc); })
      .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  }
  // point an invoice name at an item (or at nothing): the link the scanner uses next time, and the item on the invoices already saved
  function setMatch(s, itemId) {
    var ops = [];
    if (itemId) ops.push(sb().from('inventory_item_links').upsert([{ vendor_key: s.vendor_key, line_key: s.line_key, item_id: itemId, per_unit: s.link && +s.link.per_unit > 0 && s.link.item_id === itemId ? +s.link.per_unit : 1, updated_at: new Date().toISOString() }], { onConflict: 'vendor_key,line_key' }).then(function (r) { if (r.error) throw r.error; }));
    else ops.push(sb().from('inventory_item_links').delete().eq('vendor_key', s.vendor_key).eq('line_key', s.line_key).then(function (r) { if (r.error) throw r.error; }));
    (I.invoices || []).forEach(function (v) {
      if (s.inv.indexOf(v.id) === -1) return; var changed = false;
      var lines = (v.lines || []).map(function (L) { if (L && normS(v.vendor) === s.vendor_key && lineKeyOf(L) === s.line_key && (L.item_id || null) !== (itemId || null)) { changed = true; return Object.assign({}, L, { item_id: itemId || null }); } return L; });
      if (changed) { v.lines = lines; ops.push(sb().from('inventory_invoices').update({ lines: lines }).eq('id', v.id).then(function () {}, function () {})); }
    });
    status('Saving…', 'dirty');
    var oldId = s.item && s.item !== itemId ? s.item : null;
    return Promise.all(ops).then(function () { return oldId ? movePrices(s, oldId, itemId || null) : null; }).then(function (moved) {
      return Promise.all([loadMatch(), loadInvLines()]).then(function () { return moved; });
    }).then(function (moved) {
      var it = oldId && I.items.filter(function (x) { return x.id === oldId; })[0];
      status(itemId ? 'Matched. The next invoice with “' + s.desc + '” goes to that item.' + (moved ? ' Its ' + moved + ' price' + (moved === 1 ? '' : 's') + ' went with it.' : '')
        : 'Unmatched “' + s.desc + '”' + (moved ? ' and took off its ' + moved + ' price' + (moved === 1 ? '' : 's') : '') + (it ? '. ' + showName(it) + (hasCost(it) ? ' now costs ' + money(+it.cost) + (it.unit ? ' / ' + it.unit : '') : ' has no cost now') : '') + '.', 'ok');
      if (oldId) return rechain(oldId, { date: '0000-01-01' }).then(function () { if (itemId) return rechain(itemId, { date: '0000-01-01' }); });
      render();
    },
      function (e) { status(isPerm(e) ? 'Your role can’t change invoice matches.' : 'Couldn’t save the match. Try again.', 'err'); });
  }
  // the prices that came in on an invoice name follow it: unmatched → taken off the item; moved → go to the new item.
  // The item's cost then comes from its newest remaining price (none left → no cost).
  function movePrices(s, fromId, toId) {
    return sb().from('inventory_prices').select('id,item_id,price_date,created_at,unit_cost,invoice_line,vendor').in('item_id', toId ? [fromId, toId] : [fromId]).limit(1000).then(function (r) {
      if (r.error) return 0;
      var newest = function (a) { return a.slice().sort(function (x, y) { return String(y.price_date).localeCompare(String(x.price_date)) || String(y.created_at).localeCompare(String(x.created_at)); })[0] || null; };
      var all = r.data || [], mine = all.filter(function (p) { return p.item_id === fromId; });
      var hit = mine.filter(function (p) { return normS(p.invoice_line) === normS(s.desc) && (!p.vendor || !s.vendor_key || normS(p.vendor) === s.vendor_key); });
      if (!hit.length) return 0;
      var ids = hit.map(function (p) { return p.id; });
      var job = toId ? sb().from('inventory_prices').update({ item_id: toId }).in('id', ids) : sb().from('inventory_prices').delete().in('id', ids);
      return job.then(function (x) {
        if (x.error) return 0;
        var save = [], from = I.items.filter(function (x2) { return x2.id === fromId; })[0], to = toId && I.items.filter(function (x2) { return x2.id === toId; })[0];
        var nb = newest(mine), na = newest(mine.filter(function (p) { return ids.indexOf(p.id) === -1; }));
        if (from && nb && ids.indexOf(nb.id) !== -1) { from.cost = na ? +na.unit_cost : null; save.push(from); }   // its cost came from the line that left
        if (to) { var tn = newest(all.filter(function (p) { return p.item_id === toId; }).concat(hit)); if (tn && ids.indexOf(tn.id) !== -1) { to.cost = +tn.unit_cost; save.push(to); } }
        return (save.length ? saveItems(save).catch(function () {}) : Promise.resolve()).then(function () { return hit.length; });
      });
    }, function () { return 0; });
  }
  function itemOptions(cid, cur) {
    var sel = h('select', { cls: 'iv-msel', 'aria-label': 'Match to an item' }, [h('option', { value: '', text: cur ? 'Move to another item…' : 'Match to an item…' })]);
    CATS.filter(function (c) { return !cid || c.id === cid || !cur; }).sort(function (a, b) { return (b.id === cid) - (a.id === cid); }).forEach(function (c) {
      var g = h('optgroup', { label: c.label });
      I.items.filter(function (it) { return it.category === c.id && it.active !== false && it.id !== cur; }).sort(function (a, b) { return showName(a).localeCompare(showName(b)); })
        .forEach(function (it) { g.appendChild(h('option', { value: it.id, text: showName(it) + (it.vendor ? ' · ' + it.vendor : '') })); });
      if (g.children.length) sel.appendChild(g);
    });
    return sel;
  }
  function matchDialog(it) {
    var names = invNames(it), body = [];
    body.push(h('p', { cls: 'sc-sub', text: 'What each vendor calls “' + showName(it) + '” on its invoices. When one of these comes in on a scanned invoice, it’s put on this item automatically. Move a name to another item, or unmatch it, if it was matched wrong.' }));
    if (!I.invoices && !I.links) body.push(h('p', { cls: 'sc-empty', text: 'Scanned invoices aren’t set up yet (supabase/invoices.sql).' }));
    else if (!names.length) body.push(h('p', { cls: 'sc-empty', text: 'No invoice names matched to this item yet.' }));
    else body.push(h('ul', { cls: 'iv-mlist' }, names.map(function (s) {
      var mv = itemOptions(it.category, it.id);
      mv.addEventListener('change', function () { if (mv.value) { m.close(); setMatch(s, mv.value); } });
      return h('li', null, [h('div', null, [h('b', { text: s.desc }), h('span', { text: [s.vendor, s.date ? 'last on ' + shortDay(s.date) : '', s.price != null && s.price !== '' ? money(+s.price) + (s.unit ? ' / ' + s.unit : '') : '', s.n > 1 ? 'on ' + s.n + ' invoices' : ''].filter(Boolean).join(' · ') })]),
        h('div', { cls: 'iv-mtools' }, [mv, h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Unmatch', on: { click: function () { m.close(); setMatch(s, null); } } })])]);
    })));
    // names that are only in the price history (a typed-in price, an old scan, or the spreadsheet): match them, or take their prices off
    var have = {}; names.forEach(function (x) { have[normS(x.desc)] = 1; });
    var hist = {}, hs = (I.priceHist && I.priceHist[it.id]) || [];
    hs.forEach(function (p) { if (!p.invoice_line || have[normS(p.invoice_line)]) return; var k = normS(p.vendor) + '|' + normS(p.invoice_line); var x = hist[k] = hist[k] || { desc: p.invoice_line, vendor: p.vendor || '', vendor_key: normS(p.vendor), n: 0, last: p }; x.n++; });
    var hk = Object.keys(hist);
    if (hk.length) {
      body.push(h('h3', { cls: 'iv-mh', text: 'Only in the price history' }));
      body.push(h('p', { cls: 'sc-sub', text: 'These names came with prices (typed in, from an older scan, or from the spreadsheet) but aren’t matched to an invoice line. That’s why the item shows a name and a price. Match one so the scanner uses it, or take its prices off.' }));
      body.push(h('ul', { cls: 'iv-mlist' }, hk.map(function (k) {
        var x = hist[k], lp = x.last;
        return h('li', null, [h('div', null, [h('b', { text: x.desc }), h('span', { text: [x.vendor || 'no vendor', x.n + ' price' + (x.n === 1 ? '' : 's'), 'last ' + shortDay(lp.price_date), money(+lp.invoice_price || +lp.unit_cost) + (lp.invoice_unit ? ' / ' + lp.invoice_unit : ''), lp.invoice_id ? 'from a scan' : 'typed in'].join(' · ') })]),
          h('div', { cls: 'iv-mtools' }, [
            x.vendor ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Match', title: 'Remember it: the next invoice from ' + x.vendor + ' with this name goes to this item', on: { click: function () {
              m.close(); status('Saving…', 'dirty');
              sb().from('inventory_item_links').upsert([{ vendor_key: x.vendor_key, line_key: 'desc:' + normS(x.desc), item_id: it.id, per_unit: +lp.per_unit > 0 ? +lp.per_unit : 1, updated_at: new Date().toISOString() }], { onConflict: 'vendor_key,line_key' })
                .then(function (r) { if (r.error) throw r.error; return loadMatch(); }).then(function () { status('Matched “' + x.desc + '” to ' + showName(it) + '.', 'ok'); render(); }, function (e) { status(isPerm(e) ? 'Your role can’t change invoice matches.' : 'Couldn’t save the match.', 'err'); });
            } } }) : null,
            h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Remove its prices', on: { click: function () {
              if (!confirm('Take the ' + x.n + ' price' + (x.n === 1 ? '' : 's') + ' for “' + x.desc + '” off ' + showName(it) + '?')) return;
              m.close(); status('Removing…', 'dirty');
              movePrices({ desc: x.desc, vendor_key: x.vendor_key }, it.id, null).then(function (n) { return loadInvLines().then(function () { return n; }); }).then(function (n) {
                status('Took ' + n + ' price' + (n === 1 ? '' : 's') + ' off ' + showName(it) + '. ' + (hasCost(it) ? 'It now costs ' + money(+it.cost) + (it.unit ? ' / ' + it.unit : '') + '.' : 'It has no cost now.'), 'ok');
                return rechain(it.id, { date: '0000-01-01' });
              });
            } } })
          ])]);
      })));
    }
    var un = unmatchedLines();
    if (un.length) {
      var find = h('input', { type: 'search', placeholder: 'Find an invoice line that isn’t matched yet…', 'aria-label': 'Find an invoice line' });
      var ul = h('ul', { cls: 'iv-mlist iv-mpick' });
      var paint = function () {
        var q = normS(find.value); ul.innerHTML = '';
        un.filter(function (s) { return !q || normS(s.desc + ' ' + s.vendor).indexOf(q) !== -1; }).slice(0, 40).forEach(function (s) {
          ul.appendChild(h('li', null, [h('div', null, [h('b', { text: s.desc }), h('span', { text: [s.vendor, shortDay(s.date), s.price != null && s.price !== '' ? money(+s.price) + (s.unit ? ' / ' + s.unit : '') : ''].filter(Boolean).join(' · ') })]),
            h('button', { type: 'button', cls: 'ed-btn small', text: 'Match to this item', on: { click: function () { m.close(); setMatch(s, it.id); } } })]));
        });
        if (!ul.children.length) ul.appendChild(h('li', { cls: 'sc-empty', text: 'No unmatched lines like that.' }));
      };
      find.addEventListener('input', paint); paint();
      body.push(h('h3', { cls: 'iv-mh', text: 'Add an invoice name' }), find, ul);
    }
    var m = modal('Invoice names · ' + showName(it), body, [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn', text: 'Done', on: { click: function () { m.close(); } } })], true);
  }
  function unmatchedCard() {
    if (!I.invoices) return null;
    var un = unmatchedLines(); if (!un.length) return null;
    var open = !!I.unOpen;
    var ul = h('ul', { cls: 'is-inbox iv-mlist', hidden: !open }, un.slice(0, 60).map(function (s) {
      var sel = itemOptions(I.cat, null);
      sel.addEventListener('change', function () { if (sel.value) setMatch(s, sel.value); });
      return h('li', null, [h('div', null, [h('b', { text: s.desc }), h('span', { text: [s.vendor, shortDay(s.date), s.price != null && s.price !== '' ? money(+s.price) + (s.unit ? ' / ' + s.unit : '') : ''].filter(Boolean).join(' · ') })]),
        h('div', { cls: 'iv-mtools' }, [sel, h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Not inventory', title: 'Hide it from this list (on this device)', on: { click: function () { var hd = hiddenLines(); hd[s.key] = 1; try { localStorage.setItem('ivHideLines', JSON.stringify(hd)); } catch (e) {} render(); } } })])]);
    }));
    var tog = h('button', { type: 'button', cls: 'ed-btn small', text: open ? 'Hide' : 'Show', on: { click: function () { I.unOpen = !I.unOpen; ul.hidden = !I.unOpen; tog.textContent = I.unOpen ? 'Hide' : 'Show'; } } });
    return h('div', { cls: 'is-bar iv-unmatched' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: un.length + ' invoice line' + (un.length === 1 ? '' : 's') + ' not matched to an item' }), h('span', { text: 'From the last 4 months of scanned invoices, every vendor. Match each to the item we call it, and the scanner remembers.' })]), tog]), ul]);
  }

  // purchases by category between two dates (after `from`, up to and including `to`): matched lines go to their item's category,
  // the rest of an invoice (and its fees) follows its main category
  function bought(from, to, fromIncl) {
    var byId = byIdMap(), buy = { food: 0, paper: 0, bev: 0, n: 0, vendors: {} };
    (I.invoices || []).forEach(function (v) {
      var d = v.invoice_date; if (!d || d > to || (from && (fromIncl ? d < from : d <= from))) return;
      var g = { food: 0, paper: 0, bev: 0 }, loose = 0;
      (v.lines || []).forEach(function (L) { var a = +L.extended || 0, it = L.item_id && byId[L.item_id]; if (it && g[it.category] != null) g[it.category] += a; else loose += a; });
      var top = Object.keys(g).sort(function (a, b) { return g[b] - g[a]; })[0]; g[top] += loose;
      var lsum = g.food + g.paper + g.bev, tot = +v.total > 0 ? +v.total : lsum + (+v.fees_total || 0);
      Object.keys(g).forEach(function (k) { buy[k] += lsum ? g[k] * tot / lsum : 0; });
      buy.vendors[v.vendor || 'Unknown'] = (buy.vendors[v.vendor || 'Unknown'] || 0) + tot; buy.n++;
    });
    return buy;
  }
  function salesBetween(from, to) {
    if (!I.weeks || !from) return null;
    var s = { food: 0, bev: 0, net: 0, weeks: 0 };
    I.weeks.forEach(function (x) { var sm = x.summary; if (!sm) return; var end = iso(new Date(parseDay(x.week_start).getTime() + 6 * 864e5)); if (end <= from || x.week_start > to) return; s.food += +sm.food || 0; s.bev += +sm.bev || 0; s.net += +sm.net || 0; s.weeks++; });
    return s.weeks ? s : null;
  }
  function loadWeeks() {
    if (I.weeksLoading || I.weeks !== undefined) return;
    I.weeksLoading = true;
    sb().from('payroll_weeks').select('week_start,summary:rows->_summary').gte('week_start', iso(new Date(Date.now() - 400 * 864e5))).then(function (r) { I.weeks = r.error ? null : r.data || []; }, function () { I.weeks = null; })
      .then(function () { I.weeksLoading = false; if (I.page === 'overview') render(); });
  }

  // over the maximum at the latest count: use these first (the count in progress counts — it's what's on the shelf now)
  function useFirst(cid) {
    var out = [];
    CATS.forEach(function (c) {
      if (cid && c.id !== cid) return;
      var row = I.counts.filter(function (r) { return r.category === c.id && r.counts && Object.keys(r.counts).length; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0];
      if (!row) return;
      I.items.forEach(function (it) {
        if (it.category !== c.id || it.active === false || it.max_qty == null || it.max_qty === '') return;
        var v = row.counts[it.id]; if (v == null || +v <= +it.max_qty) return;
        out.push({ it: it, v: +v, max: +it.max_qty, over: +v - +it.max_qty, date: row.count_date });
      });
    });
    return out.sort(function (a, b) { return b.over / (b.max || 1) - a.over / (a.max || 1); });
  }
  function useFirstCard(cid) {
    if (!I.maxCol) return null;
    var list = useFirst(cid); if (!list.length) return null;
    var open = I.ufOpen !== false;
    var ul = h('ul', { cls: 'iv-uf', hidden: !open }, list.map(function (x) {
      return h('li', null, [h('button', { type: 'button', cls: 'sc-link', text: showName(x.it), on: { click: function () { editItem(x.it); } } }),
        h('span', { text: (cid ? '' : catOf(x.it.category).label + ' · ') + qty(x.v) + ' on hand, max ' + qty(x.max) + ' ' + (x.it.unit || '') }), h('b', { text: '+' + qty(x.over) })]);
    }));
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': open ? 'true' : 'false', 'aria-label': 'Show or hide the list' });
    return h('div', { cls: 'is-bar iv-ufcard' }, [h('div', { cls: 'is-bar-h iv-fold', on: { click: function () { I.ufOpen = ul.hidden; ul.hidden = !ul.hidden; tog.setAttribute('aria-expanded', ul.hidden ? 'false' : 'true'); } } }, [
      h('div', null, [h('b', { text: 'Use first · ' + list.length + ' item' + (list.length === 1 ? '' : 's') + ' over the maximum' }), h('span', { text: 'From the latest count. Use these before opening more, and hold off ordering them.' })]), tog]), ul]);
  }
  // the same vendor under two names ("Empire Merchants" / "Empire Merchants LLC"): put them together everywhere
  function looseVendor(v) { return normS(v).replace(/\b(llc|l l c|inc|incorporated|co|corp|corporation|company|ltd|the)\b/g, ' ').replace(/\s+/g, ' ').trim(); }
  function dupVendors() {
    var g = {};
    vendorList().forEach(function (v) { var k = looseVendor(v); if (k) (g[k] = g[k] || []).push(v); });
    return Object.keys(g).filter(function (k) { return g[k].length > 1; }).map(function (k) { return g[k].sort(function (a, b) { return a.length - b.length || a.localeCompare(b); }); });
  }
  function combineVendors(keep, others) {
    status('Combining vendors…', 'dirty');
    var items = I.items.filter(function (it) { return others.indexOf(it.vendor) !== -1; });
    items.forEach(function (it) { it.vendor = keep; });
    var jobs = [items.length ? saveItems(items) : Promise.resolve(),
      sb().from('inventory_invoices').update({ vendor: keep }).in('vendor', others).then(function () {}, function () {}),
      sb().from('inventory_prices').update({ vendor: keep }).in('vendor', others).then(function () {}, function () {})];
    var kk = normS(keep), ok = others.map(normS).filter(function (k) { return k !== kk; });
    var move = (I.links || []).filter(function (l) { return ok.indexOf(l.vendor_key) !== -1; });
    if (move.length) jobs.push(sb().from('inventory_item_links').upsert(move.map(function (l) { return { vendor_key: kk, line_key: l.line_key, item_id: l.item_id, per_unit: l.per_unit, updated_at: new Date().toISOString() }; }), { onConflict: 'vendor_key,line_key' })
      .then(function (r) { if (!r.error) return sb().from('inventory_item_links').delete().in('vendor_key', ok); }).then(function () {}, function () {}));
    (I.invoices || []).forEach(function (v) { if (others.indexOf(v.vendor) !== -1) v.vendor = keep; });
    return Promise.all(jobs).then(function () { return Promise.all([loadMatch(), loadInvLines()]); }).then(function () {
      status('Combined ' + others.map(function (o) { return '“' + o + '”'; }).join(', ') + ' into “' + keep + '”: ' + items.length + ' item' + (items.length === 1 ? '' : 's') + ', and its invoices, prices and invoice names.', 'ok'); render();
    }, function (e) { saveErr(e); render(); });
  }
  function combineDialog(group) {
    var all = vendorList(), keepSel = h('select', { 'aria-label': 'Keep this name' }, all.map(function (v) { return h('option', { value: v, text: v }); }));
    keepSel.value = group ? group[0] : all[0] || '';
    var boxes = h('div', { cls: 'iv-cvlist' });
    function paint() {
      boxes.innerHTML = '';
      all.filter(function (v) { return v !== keepSel.value; }).forEach(function (v) {
        var n = I.items.filter(function (it) { return it.vendor === v; }).length, inv = (I.invoices || []).filter(function (x) { return x.vendor === v; }).length;
        var cb = h('input', { type: 'checkbox', value: v }); if (group && group.indexOf(v) !== -1) cb.checked = true;
        boxes.appendChild(h('label', { cls: 'iv-cv' }, [cb, h('span', { text: v }), h('small', { text: n + ' item' + (n === 1 ? '' : 's') + (inv ? ' · ' + inv + ' invoice' + (inv === 1 ? '' : 's') : '') })]));
      });
    }
    keepSel.addEventListener('change', paint); paint();
    var m = modal('Combine vendors', [h('p', { cls: 'sc-sub', text: 'Pick the name to keep, then tick the names that are the same vendor. Every item, invoice, price and invoice name under those names moves to the one you keep.' }), lbl('Keep this name', keepSel), h('b', { text: 'Combine into it' }), boxes],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
        h('button', { type: 'button', cls: 'ed-btn', text: 'Combine', on: { click: function () {
          var others = [].map.call(boxes.querySelectorAll('input:checked'), function (c) { return c.value; });
          if (!others.length) return;
          m.close(); combineVendors(keepSel.value, others);
        } } })]);
  }
  /* ---------- Vendors: everyone the inventory buys from, with contact details; rename, combine, add, remove ---------- */
  var VFIELDS = [['rep', 'Sales rep'], ['phone', 'Phone'], ['email', 'Email'], ['site', 'Ordering website'], ['account', 'Account #'], ['order_days', 'Order by (days and cutoff)'], ['delivery', 'Delivery days'], ['minimum', 'Order minimum'], ['notes', 'Notes']];
  function saveVendInfo(next) {
    I._vl = null; I._vcat = null;
    if (!I.vendCol) return Promise.reject({ missing: true });
    return sb().from('inventory_settings').update({ vendors: next, updated_at: new Date().toISOString() }).eq('id', 1).then(function (r) { if (r.error) throw r.error; I.vendInfo = next; });
  }
  var VCATS = [['bev', 'Beverages'], ['food', 'Food'], ['paper', 'Dry goods'], ['other', 'Other']];
  // a vendor's category: the one you picked, else what most of its items are (items it's set on, then items it's priced on), else Other
  function vendCat(v) {
    var set = ((I.vendInfo || {})[v] || {}).cat; if (set) return set;
    if (!I._vcat) {   // one pass over the items and price history for every vendor, not one per vendor
      var idx = {}, byId = {}, add = function (vn, cat, w) { if (!vn || !cat) return; var e = idx[vn] || (idx[vn] = { food: 0, paper: 0, bev: 0 }); if (e[cat] != null) e[cat] += w; };
      I.items.forEach(function (it) { byId[it.id] = it; add(it.vendor, it.category, 2); });
      Object.keys(I.priceHist || {}).forEach(function (id) { var it = byId[id]; if (!it) return; var seen = {}; (I.priceHist[id] || []).forEach(function (p) { if (p && p.vendor && !seen[p.vendor]) { seen[p.vendor] = 1; add(p.vendor, it.category, 1); } }); });
      I._vcat = idx;
    }
    var n = I._vcat[v] || { food: 0, paper: 0, bev: 0 };
    var best = 'other', bn = 0; ['bev', 'food', 'paper'].forEach(function (k) { if (n[k] > bn) { bn = n[k]; best = k; } });
    return best;
  }
  function setVendCat(v, cat) {
    var next = Object.assign({}, I.vendInfo || {}); next[v] = Object.assign({}, next[v] || {}, { cat: cat });
    return saveVendInfo(next);
  }
  function vendStats(v) {
    var d90 = iso(new Date(Date.now() - 90 * 864e5)), invs = (I.invoices || []).filter(function (x) { return x.vendor === v; });
    return { items: I.items.filter(function (it) { return it.vendor === v; }).length, invs: invs.length, last: invs.reduce(function (a, x) { return x.invoice_date > a ? x.invoice_date : a; }, ''),
      spend: invs.filter(function (x) { return x.invoice_date >= d90; }).reduce(function (a, x) { return a + (+x.total || 0); }, 0) };
  }
  function vendorsCard() {
    var list = vendorList();
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': I.vendOpen ? 'true' : 'false', 'aria-label': 'Show or hide the vendors' });
    var body = h('div', { cls: 'iv-recbody' }); body.hidden = !I.vendOpen;
    function flip() { I.vendOpen = body.hidden; body.hidden = !body.hidden; tog.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); }
    body.appendChild(h('div', { cls: 'iv-vendtools' }, [
      h('button', { type: 'button', cls: 'ed-btn small', text: '+ Add a vendor', on: { click: function () { vendorDialog(null); } } }),
      list.length > 1 ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Combine vendors…', on: { click: function () { combineDialog(null); } } }) : null,
      I.vendCol ? null : h('span', { cls: 'sc-sub', text: 'To save contact details, run supabase/inventory-vendors.sql in Supabase once. Renaming and combining work now.' })
    ]));
    if (!list.length) body.appendChild(h('p', { cls: 'sc-sub', text: 'No vendors yet. Add one, or set a vendor on an item.' }));
    VCATS.forEach(function (vc) {
      var group = list.filter(function (v) { return vendCat(v) === vc[0]; });
      body.appendChild(h('h3', { cls: 'iv-vendgh', text: vc[1] + ' · ' + group.length }));
      if (!group.length) { body.appendChild(h('p', { cls: 'sc-sub iv-vendnone', text: 'No ' + vc[1].toLowerCase() + ' vendors yet. Move one here with its Category menu.' })); return; }
      body.appendChild(h('table', { cls: 'iv-mini iv-vendt' }, [h('thead', null, h('tr', null, [h('th', { text: 'Vendor' }), h('th', { text: 'Contact' }), h('th', { cls: 'r', text: 'Items' }), h('th', { text: 'Last invoice' }), h('th', { cls: 'r', text: '90-day spend' }), h('th', { text: 'Category' }), h('th')])),
        h('tbody', null, group.map(function (v) {
          var st = vendStats(v), inf = (I.vendInfo || {})[v] || {};
          var contact = [inf.rep, inf.phone, inf.email].filter(Boolean).join(' · ');
          var sel = h('select', { cls: 'iv-vcatsel', 'aria-label': 'Category for ' + v }, VCATS.map(function (x) { return h('option', { value: x[0], text: x[1] }); }));
          sel.value = vc[0];
          sel.addEventListener('change', function () {
            if (!I.vendCol) { sel.value = vc[0]; status('To move vendors between categories, run supabase/inventory-vendors.sql in Supabase once.', 'err'); return; }
            status('Saving…', 'dirty');
            setVendCat(v, sel.value).then(function () { render(); status(v + ' moved to ' + VCATS.filter(function (x) { return x[0] === sel.value; })[0][1] + '.', 'ok'); }, function (e) { sel.value = vc[0]; status(isPerm(e) ? 'Your role can’t change vendors.' : 'Couldn’t save that.', 'err'); });
          });
          return h('tr', null, [h('td', null, h('button', { type: 'button', cls: 'iv-pastlink', text: v, on: { click: function () { vendorDialog(v); } } })), h('td', { cls: contact ? '' : 'iv-dim', text: contact || '—' }), h('td', { cls: 'r', text: String(st.items) }),
            h('td', { text: st.last ? shortDay(st.last) : '—' }), h('td', { cls: 'r', text: st.spend ? money(st.spend) : '—' }), h('td', null, sel), h('td', { cls: 'r' }, h('button', { type: 'button', cls: 'ed-btn small', text: 'Edit', on: { click: function () { vendorDialog(v); } } }))]);
        }))]));
    });
    return h('div', { cls: 'iv-card iv-reccard iv-vendcard', id: 'ivVendors' }, [
      h('div', { cls: 'iv-card-h iv-fold', on: { click: flip } }, [h('div', null, [h('b', { text: 'Vendors · ' + list.length }), h('span', { text: VCATS.map(function (x) { var n = list.filter(function (v) { return vendCat(v) === x[0]; }).length; return n ? n + ' ' + x[1].toLowerCase() : ''; }).filter(Boolean).join(' · ') + '. Rename, combine, add or move vendors, and keep their contact details' })]), tog]),
      body
    ]);
  }
  function vendorDialog(name) {
    var inf = name ? Object.assign({}, (I.vendInfo || {})[name] || {}) : {}, st = name ? vendStats(name) : null;
    var nameIn = h('input', { type: 'text', value: name || '', placeholder: 'e.g. Sysco' }), msg = h('p', { cls: 'sc-msg', role: 'status' });
    var catSel = h('select', null, VCATS.map(function (x) { return h('option', { value: x[0], text: x[1] }); })); catSel.value = name ? vendCat(name) : (I.cat && I.page === 'cat' ? I.cat : 'food');
    var f = {}; VFIELDS.forEach(function (x) { f[x[0]] = x[0] === 'notes' ? h('textarea', { rows: '3' }) : h('input', { type: x[0] === 'email' ? 'email' : x[0] === 'phone' ? 'tel' : 'text', value: inf[x[0]] || '' }); if (x[0] === 'notes') f.notes.value = inf.notes || ''; });
    var rows = [];
    for (var i = 0; i < VFIELDS.length - 1; i += 2) rows.push(h('div', { cls: 'sc-row2' }, [lbl(VFIELDS[i][1], f[VFIELDS[i][0]]), VFIELDS[i + 1] && VFIELDS[i + 1][0] !== 'notes' ? lbl(VFIELDS[i + 1][1], f[VFIELDS[i + 1][0]]) : null]));
    if (VFIELDS.length % 2 === 0) rows.push(lbl(VFIELDS[VFIELDS.length - 2][1], f[VFIELDS[VFIELDS.length - 2][0]]));
    var kids = [h('div', { cls: 'sc-row2' }, [lbl('Vendor name', nameIn), I.vendCol ? lbl('Category', catSel) : null]),
      st ? h('p', { cls: 'sc-sub', text: st.items + ' item' + (st.items === 1 ? '' : 's') + ' · ' + st.invs + ' scanned invoice' + (st.invs === 1 ? '' : 's') + (st.last ? ' · last ' + dayLabel(st.last) : '') + '. Changing the name changes it on every item, invoice and price.' }) : null]
      .concat(I.vendCol ? rows.concat([lbl('Notes', f.notes)]) : [h('p', { cls: 'sc-sub', text: 'Run supabase/inventory-vendors.sql in Supabase once to keep contact details here.' })], [msg]);
    var foot = [name ? h('button', { type: 'button', cls: 'ed-btn small danger', text: 'Remove vendor', on: { click: removeV } }) : null, h('span', { cls: 'sc-sp' }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), h('button', { type: 'button', cls: 'ed-btn', text: 'Save', on: { click: save } })];
    if (!name && !I.vendCol) kids.splice(1, 0, h('p', { cls: 'sc-msg', text: 'Run supabase/inventory-vendors.sql in Supabase once to add a vendor here. Until then, a vendor appears on this list as soon as it’s set on an item, a price or a scanned invoice.' }));
    var m = modal(name ? 'Vendor · ' + name : 'Add a vendor', kids, foot);
    function removeV() {
      if (!confirm('Remove “' + name + '”? It comes off ' + st.items + ' item' + (st.items === 1 ? '' : 's') + ' (they’ll have no vendor) and its contact details are deleted. Scanned invoices keep the name.')) return;
      var items = I.items.filter(function (it) { return it.vendor === name; }); items.forEach(function (it) { it.vendor = ''; });
      var next = Object.assign({}, I.vendInfo || {}); delete next[name];
      Promise.all([items.length ? saveItems(items) : null, I.vendCol ? saveVendInfo(next) : null]).then(function () { m.close(); render(); status('Removed “' + name + '”.', 'ok'); }, function (e) { msg.textContent = isPerm(e) ? 'Your role can’t change vendors.' : 'Couldn’t remove it.'; });
    }
    function save() {
      var nn = nameIn.value.trim().replace(/\s+/g, ' '); if (!nn) { msg.textContent = 'Give the vendor a name.'; return; }
      if (!name && !I.vendCol) { msg.textContent = 'A vendor with no items yet can only be kept once supabase/inventory-vendors.sql is run in Supabase. Until then, set the vendor on an item (its Vendor box) and it shows here.'; return; }
      var clash = vendorList().filter(function (v) { return v !== name && normS(v) === normS(nn); })[0];
      if (clash && !confirm('“' + clash + '” is already a vendor. Combine “' + (name || nn) + '” into it?')) return;
      if (clash) nn = clash;
      var info = {}; if (I.vendCol) { VFIELDS.forEach(function (x) { var v = String(f[x[0]].value || '').trim(); if (v) info[x[0]] = v; }); info.cat = catSel.value; }
      var next = Object.assign({}, I.vendInfo || {});
      if (name && name !== nn) delete next[name];
      next[nn] = Object.assign({}, clash ? next[nn] || {} : {}, info);
      msg.textContent = 'Saving…';
      var jobs = [I.vendCol ? saveVendInfo(next) : Promise.resolve()];
      if (name && name !== nn) jobs.push(combineVendors(nn, [name]));
      Promise.all(jobs).then(function () { m.close(); render(); status(name ? (name !== nn ? 'Renamed “' + name + '” to “' + nn + '”.' : 'Saved ' + nn + '.') : 'Added ' + nn + '.', 'ok'); },
        function (e) { msg.textContent = isPerm(e) ? 'Your role can’t change vendors.' : isMissing(e) ? 'Run supabase/inventory-vendors.sql in Supabase first.' : 'Couldn’t save.'; });
    }
  }
  function dupVendorCard() {
    var d = dupVendors(); if (!d.length) return null;
    return h('div', { cls: 'is-bar iv-dupv' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: d.length === 1 ? 'These look like the same vendor' : d.length + ' vendors are listed under more than one name' }), h('span', { text: d.map(function (g) { return g.join(' / '); }).join(' · ') })]),
      h('div', { cls: 'iv-mtools' }, d.slice(0, 3).map(function (g) { return h('button', { type: 'button', cls: 'ed-btn small', text: d.length === 1 ? 'Combine' : 'Combine ' + g[0], on: { click: function () { combineDialog(g); } } }); }))])]);
  }
  /* ---------- inventory over time: value on hand at each saved count (today's costs), by kind ---------- */
  var IV_SERIES = [
    { k: 'all', label: 'All', color: '#2b2a27', w: 3 },
    { k: 'food', label: 'Food', color: '#b0703f' },
    { k: 'beer', label: 'Beer', color: '#c9971c' },
    { k: 'wine', label: 'Wine', color: '#7d2a3c' },
    { k: 'liquor', label: 'Liquor', color: '#2f6690' },
    { k: 'na', label: 'Non-alcoholic', color: '#3f8a5a' }
  ];
  function trendData() {
    var byId = byIdMap(), rows = I.counts.filter(function (c) { return isDone(c) && c.counts && Object.keys(c.counts).length; })
      .sort(function (a, b) { return a.count_date < b.count_date ? -1 : 1; });
    var per = { food: [], bev: [], paper: [] };
    rows.forEach(function (r) {
      var v = { food: 0, beer: 0, wine: 0, liquor: 0, na: 0, paper: 0, tot: 0 };
      Object.keys(r.counts).forEach(function (id) { var it = byId[id], n = r.counts[id]; if (!it || n == null || !hasCost(it)) return; var x = n * +it.cost, k = r.category === 'bev' ? subOf(it) : r.category; if (v[k] != null) v[k] += x; v.tot += x; });
      if (per[r.category]) per[r.category].push({ d: r.count_date, v: v });
    });
    var dates = uniq(rows.map(function (r) { return r.count_date; })).sort();
    var last = function (list, d) { var o = null; list.forEach(function (p) { if (p.d <= d) o = p; }); return o; };
    var pts = {}; IV_SERIES.forEach(function (s) { pts[s.k] = []; });
    per.food.forEach(function (p) { pts.food.push({ d: p.d, y: p.v.tot }); });
    per.bev.forEach(function (p) { ['beer', 'wine', 'liquor', 'na'].forEach(function (k) { pts[k].push({ d: p.d, y: p.v[k] }); }); });
    dates.forEach(function (d) {   // everything on hand that day: each inventory's latest count on or before it
      var f = last(per.food, d), b = last(per.bev, d), pp = last(per.paper, d);
      if (!f && !b && !pp) return;
      pts.all.push({ d: d, y: (f ? f.v.tot : 0) + (b ? b.v.tot : 0) + (pp ? pp.v.tot : 0) });
    });
    return { pts: pts, dates: dates };
  }
  function trendChart() {
    var data = trendData(), box = h('div', { cls: 'iv-trend' });
    var head = h('div', { cls: 'iv-card-h' }, [h('div', null, [h('b', { text: 'Inventory over time' }), h('span', { text: 'Value on hand at each saved count, at today’s costs. All includes dry goods.' })])]);
    box.appendChild(head);
    if (data.dates.length < 1) { box.appendChild(h('p', { cls: 'iv-muted', text: 'The graph starts once an inventory is saved.' })); return box; }
    I.trendOff = I.trendOff || {};
    var legend = h('div', { cls: 'iv-tlegend', role: 'group', 'aria-label': 'Show or hide a line' }, IV_SERIES.map(function (s) {
      var b = h('button', { type: 'button', 'aria-pressed': I.trendOff[s.k] ? 'false' : 'true' }, [h('i', { style: 'background:' + s.color + (s.k === 'all' ? ';height:4px' : '') }), s.label]);
      b.addEventListener('click', function () { I.trendOff[s.k] = !I.trendOff[s.k]; b.setAttribute('aria-pressed', I.trendOff[s.k] ? 'false' : 'true'); draw(); });
      return b;
    }));
    var plot = h('div', { cls: 'iv-tplot' }), tip = h('div', { cls: 'iv-ttip', hidden: true });
    box.appendChild(legend); box.appendChild(plot); plot.appendChild(tip);
    var NS = 'http://www.w3.org/2000/svg';
    function el(t, a) { var e = document.createElementNS(NS, t); Object.keys(a || {}).forEach(function (k) { e.setAttribute(k, a[k]); }); return e; }
    function ms(d) { return parseDay(d).getTime(); }
    function draw() {
      [].slice.call(plot.querySelectorAll('svg')).forEach(function (x) { x.remove(); });
      var W = Math.max(320, plot.clientWidth || 900), H = 260, L = 64, R = 16, T = 12, B = 30;
      var on = IV_SERIES.filter(function (s) { return !I.trendOff[s.k] && data.pts[s.k].length; });
      var all = []; on.forEach(function (s) { data.pts[s.k].forEach(function (p) { all.push(p); }); });
      var x0 = ms(data.dates[0]), x1 = ms(data.dates[data.dates.length - 1]); if (x1 === x0) { x0 -= 15 * 864e5; x1 += 15 * 864e5; }
      var ymax = Math.max(1, Math.max.apply(null, all.map(function (p) { return p.y; }).concat([0])));
      var step = Math.pow(10, Math.floor(Math.log10(ymax))), nice = [1, 2, 2.5, 5, 10].map(function (k) { return k * step; }).filter(function (v) { return ymax / v <= 5; })[0] || step * 10;
      ymax = Math.ceil(ymax / nice) * nice;
      var X = function (d) { return L + (ms(d) - x0) / (x1 - x0) * (W - L - R); }, Y = function (v) { return T + (1 - v / ymax) * (H - T - B); };
      var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, role: 'img', 'aria-label': 'Inventory value over time' });
      for (var g = 0; g <= ymax + 1e-9; g += nice) {
        svg.appendChild(el('line', { x1: L, x2: W - R, y1: Y(g), y2: Y(g), stroke: g ? 'rgba(0,0,0,.07)' : 'rgba(0,0,0,.25)', 'stroke-width': 1 }));
        var t = el('text', { x: L - 8, y: Y(g) + 4, 'text-anchor': 'end', 'font-size': 11, fill: '#7a7d81' }); t.textContent = '$' + (g >= 1000 ? (g / 1000).toFixed(g % 1000 ? 1 : 0) + 'k' : g); svg.appendChild(t);
      }
      // month ticks
      var md = new Date(x0); md = new Date(md.getFullYear(), md.getMonth() + 1, 1); var months = [];
      while (md.getTime() <= x1) { months.push(new Date(md)); md = new Date(md.getFullYear(), md.getMonth() + 1, 1); }
      var every = Math.max(1, Math.ceil(months.length / Math.floor((W - L - R) / 70)));
      months.forEach(function (m, i) { if (i % every) return; var xx = L + (m.getTime() - x0) / (x1 - x0) * (W - L - R), t2 = el('text', { x: xx, y: H - 10, 'text-anchor': 'middle', 'font-size': 11, fill: '#7a7d81' }); t2.textContent = m.toLocaleDateString(undefined, { month: 'short' }) + (m.getMonth() === 0 || i === 0 ? ' ’' + String(m.getFullYear()).slice(2) : ''); svg.appendChild(t2); });
      if (!months.length) data.dates.forEach(function (d) { var t3 = el('text', { x: X(d), y: H - 10, 'text-anchor': 'middle', 'font-size': 11, fill: '#7a7d81' }); t3.textContent = parseDay(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); svg.appendChild(t3); });
      on.slice().reverse().forEach(function (s) {
        var ps = data.pts[s.k];
        if (ps.length > 1) svg.appendChild(el('path', { d: ps.map(function (p, i) { return (i ? 'L' : 'M') + X(p.d).toFixed(1) + ' ' + Y(p.y).toFixed(1); }).join(''), fill: 'none', stroke: s.color, 'stroke-width': s.w || 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
        ps.forEach(function (p) { svg.appendChild(el('circle', { cx: X(p.d), cy: Y(p.y), r: s.k === 'all' ? 4.5 : 3.5, fill: s.color, stroke: '#fff', 'stroke-width': 2 })); });
      });
      var cross = el('line', { y1: T, y2: H - B, stroke: 'rgba(0,0,0,.3)', 'stroke-dasharray': '3 3', visibility: 'hidden' }); svg.appendChild(cross);
      var hit = el('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' }); svg.appendChild(hit);
      function show(cx) {
        var best = null, bd = 1e9; data.dates.forEach(function (d) { var dd = Math.abs(X(d) - cx); if (dd < bd) { bd = dd; best = d; } });
        if (!best) return;
        cross.setAttribute('x1', X(best)); cross.setAttribute('x2', X(best)); cross.setAttribute('visibility', 'visible');
        tip.innerHTML = ''; tip.hidden = false;
        tip.appendChild(h('b', { text: dayLabel(best) }));
        on.forEach(function (s) { var p = data.pts[s.k].filter(function (q) { return q.d === best; })[0]; if (p) tip.appendChild(h('div', null, [h('i', { style: 'background:' + s.color }), h('span', { text: s.label }), h('em', { text: money(p.y) })])); });
        var px = X(best) / W * plot.clientWidth; tip.style.left = Math.min(Math.max(px + 12, 0), plot.clientWidth - tip.offsetWidth - 4) + 'px';
        if (px + 12 + tip.offsetWidth > plot.clientWidth) tip.style.left = Math.max(0, px - tip.offsetWidth - 12) + 'px';
      }
      function hide() { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; }
      hit.addEventListener('pointermove', function (e) { var r = svg.getBoundingClientRect(); show((e.clientX - r.left) / r.width * W); });
      hit.addEventListener('pointerdown', function (e) { var r = svg.getBoundingClientRect(); show((e.clientX - r.left) / r.width * W); });
      hit.addEventListener('pointerleave', hide);
      plot.insertBefore(svg, tip);
    }
    // draw once it's on the page (it needs the width), and again when the window changes size
    requestAnimationFrame(draw);
    if (window.ResizeObserver) { var rw = 0; new ResizeObserver(function () { var w = plot.clientWidth; if (Math.abs(w - rw) > 8) { rw = w; draw(); } }).observe(plot); }
    // the numbers, for reading or a screen reader
    var tbl = h('details', { cls: 'iv-ttable' }, [h('summary', { text: 'See the numbers' }), h('table', { cls: 'iv-mini' }, [
      h('thead', null, h('tr', null, [h('th', { text: 'Count' })].concat(IV_SERIES.map(function (s) { return h('th', { cls: 'r', text: s.label }); })))),
      h('tbody', null, data.dates.slice().reverse().map(function (d) { return h('tr', null, [h('td', { text: dayLabel(d) })].concat(IV_SERIES.map(function (s) { var p = data.pts[s.k].filter(function (q) { return q.d === d; })[0]; return h('td', { cls: 'r', text: p ? money(p.y) : '' }); }))); }))])]);
    box.appendChild(tbl);
    return box;
  }
  /* ---------- new vintages: the next bottle waits on the sheet; when the old one runs out, switch the wine list ---------- */
  function onHandNow(it) {   // the latest count that has this item (a count in progress counts)
    var r = I.counts.filter(function (c) { return c.category === it.category && c.counts && c.counts[it.id] != null; }).sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; })[0];
    return r ? { n: +r.counts[it.id], d: r.count_date } : null;
  }
  function vintagePairs() {
    if (!I.vintCol) return [];
    var byId = byIdMap();
    return I.items.filter(function (it) { return it.replaces && byId[it.replaces]; }).map(function (nw) {
      var old = byId[nw.replaces], oh = onHandNow(old);
      return { nw: nw, old: old, oh: oh, out: !!oh && oh.n <= 0 };
    });
  }
  function nextOf(it) { return I.vintCol ? I.items.filter(function (x) { return x.replaces === it.id; })[0] || null : null; }
  function vintageBadge(it) {
    if (!I.vintCol || it.category !== 'bev' || subOf(it) !== 'wine') return null;
    var byId = byIdMap(), old = it.replaces && byId[it.replaces], nx = nextOf(it);
    if (old) return h('button', { type: 'button', cls: 'iv-vint new', title: 'Change or clear', text: 'New vintage · replaces ' + showName(old), on: { click: function () { vintageDialog(it); } } });
    if (nx) { var oh = onHandNow(it), out = oh && oh.n <= 0; return h('button', { type: 'button', cls: 'iv-vint' + (out ? ' out' : ''), title: 'Change or clear', text: (out ? 'Out — switch the menu to ' : 'Next vintage: ') + showName(nx), on: { click: function () { vintageDialog(nx); } } }); }
    return h('button', { type: 'button', cls: 'iv-vint add', text: '+ New vintage of…', title: 'This bottle is a new vintage that takes over when an older one runs out', on: { click: function () { vintageDialog(it); } } });
  }
  function vintageDialog(nw) {
    var byId = byIdMap(), cur = nw.replaces && byId[nw.replaces];
    var wines = I.items.filter(function (x) { return x.category === 'bev' && subOf(x) === 'wine' && x.id !== nw.id && x.active !== false; });
    var picked = cur || null, pickedText = h('p', { cls: 'iv-pcalc', text: cur ? 'Replaces ' + showName(cur) : 'Not set' });
    var sp = searchPick({ value: '', placeholder: 'Search the wine inventory for the older vintage…', label: 'Older vintage', none: 'No wine called',
      items: wines.sort(function (a, b) { return showName(a).localeCompare(showName(b)); }).map(function (x) { var oh = onHandNow(x); return { key: x.id, label: showName(x), sub: [x.section, x.vendor, oh ? qty(oh.n) + ' on hand' : ''].filter(Boolean).join(' · '), it: x }; }),
      onPick: function (x) { picked = x.it; pickedText.textContent = 'Replaces ' + showName(picked); } });
    var m = modal('New vintage · ' + showName(nw), [
      h('p', { cls: 'sc-sub', text: 'Pick the older vintage this bottle takes over from. Keep selling the old one; when its count reaches 0, the Beverages sheet and the Today page tell you to switch the wine list to this one.' }),
      sp, pickedText
    ], [cur ? h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Not a new vintage', on: { click: function () { m.close(); setReplaces(nw, null); } } }) : h('span'), h('span', { cls: 'sc-sp' }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }),
      h('button', { type: 'button', cls: 'ed-btn', text: 'Save', on: { click: function () { if (!picked) { sp.focus(); return; } m.close(); setReplaces(nw, picked.id); } } })]);
    setTimeout(function () { sp.focus(); }, 30);
  }
  function setReplaces(nw, oldId) {
    var was = nw.replaces; nw.replaces = oldId || null;
    status('Saving…', 'dirty');
    saveItems([nw]).then(function () { var o = oldId && byIdMap()[oldId]; status(o ? showName(nw) + ' is set to take over from ' + showName(o) + '.' : 'Cleared.', 'ok'); render(); }, function (e) { nw.replaces = was; saveErr(e); });
  }
  // the old vintage is gone and the wine list has been switched: the new bottle takes over its menu link; the old one can go
  function vintageDone(p, removeOld) {
    var nw = p.nw, old = p.old, jobs = [];
    nw.replaces = null;
    if ((!nw.menu_refs || !nw.menu_refs.length) && old.menu_refs && old.menu_refs.length && I.costCols) nw.menu_refs = [];   // matches the renamed menu line by name
    jobs.push(saveItems([nw]));
    if (removeOld) jobs.push(sb().from('inventory_items').delete().eq('id', old.id).then(function (r) { if (r.error) throw r.error; I.items = I.items.filter(function (x) { return x.id !== old.id; }); }));
    status('Saving…', 'dirty');
    Promise.all(jobs).then(function () { status(showName(nw) + ' is the wine on the list now' + (removeOld ? ', and ' + showName(old) + ' is off the inventory.' : '.'), 'ok'); render(); }, saveErr);
  }
  /* Beverages: two folded lists above the new vintages — beverage items with no cost yet, and wines not priced on the menu */
  function foldCard(key, title, sub, kids, cls) {
    var body = h('div', { cls: 'iv-needrows' }, kids); body.hidden = !I[key];
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': I[key] ? 'true' : 'false', 'aria-label': 'Show or hide: ' + title });
    function flip() { I[key] = body.hidden; body.hidden = !body.hidden; tog.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); }
    return h('div', { cls: 'is-bar iv-needcard ' + (cls || '') }, [h('div', { cls: 'is-bar-h iv-fold', on: { click: function (e) { if (e.target.closest('.iv-needrows')) return; flip(); } } }, [h('div', null, [h('b', { text: title }), h('span', { text: sub })]), tog]), body]);
  }
  function wineNeedCards() {
    var byName = function (a, b) { return showName(a).localeCompare(showName(b), undefined, { sensitivity: 'base' }); };
    var bev = I.items.filter(function (it) { return it.category === 'bev' && it.active !== false; }).sort(byName);
    var wines = bev.filter(function (it) { return subOf(it) === 'wine'; });
    if (!bev.length) return [];
    var out = [];
    var noCost = bev.filter(function (it) { return !hasCost(it); });
    var kind = function (it) { return { wine: 'Wine', beer: 'Beer', liquor: 'Liquor', na: 'Non-alcoholic' }[subOf(it)] || ''; };
    out.push(foldCard('needCostOpen', noCost.length ? noCost.length + (noCost.length === 1 ? ' beverage item has' : ' beverage items have') + ' no cost' : 'Every beverage item has a cost',
      noCost.length ? 'No cost yet, so there’s no cost % or inventory value. Scan the invoice, or type the price in.' : 'Nothing to do here.',
      noCost.length ? noCost.map(function (it) {
        return h('div', { cls: 'iv-needrow' }, [h('div', null, [h('button', { type: 'button', cls: 'iv-pastlink', text: showName(it), on: { click: function () { editItem(it); } } }), h('small', { text: [kind(it), it.section, it.vendor].filter(Boolean).join(' · ') })]),
          h('button', { type: 'button', cls: 'ed-btn small', text: 'Enter a price', on: { click: function () { priceDialog(it); } } })]);
      }) : [h('p', { cls: 'sc-sub', text: 'Every beverage item in the inventory has a cost.' })], noCost.length ? 'warn' : 'done'));
    if (!wines.length) return out;
    var C = window.EdenCosting;
    if (C) {
      var list = I.menuAll || C.menuList(menu());
      var noMenu = wines.filter(function (it) { return !hasMenuPrice(it, list); });
      out.push(foldCard('needMenuOpen', noMenu.length ? noMenu.length + (noMenu.length === 1 ? ' wine needs' : ' wines need') + ' a price on the menu' : 'Every wine has a menu price',
        noMenu.length ? 'Not matched to a wine on the guest menu with a glass or bottle price. Match it to the wine list, or add it.' : 'Nothing to do here.',
        noMenu.length ? noMenu.map(function (it) {
          return h('div', { cls: 'iv-needrow' }, [h('div', null, [h('button', { type: 'button', cls: 'iv-pastlink', text: showName(it), on: { click: function () { editItem(it); } } }), h('small', { text: [it.section, hasCost(it) ? money(+it.cost) + (it.unit ? ' / ' + it.unit : '') : 'no cost yet'].filter(Boolean).join(' · ') })]),
            h('div', { cls: 'iv-needact' }, [I.costCols ? menuSelect(it) : null, h('button', { type: 'button', cls: 'ed-btn small', text: '+ Add to the menu', on: { click: function () {
              var m = modal('Put ' + showName(it) + ' on the menu', [addToMenuForm(it, function () { m.close(); }, false)], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Close', on: { click: function () { m.close(); } } })]);
            } } })])]);
        }) : [h('p', { cls: 'sc-sub', text: 'Every wine in the inventory is on the menu with a price.' })], noMenu.length ? 'warn' : 'done'));
    }
    return out;
  }
  function vintageCard() {
    var pairs = vintagePairs(); if (!pairs.length) return null;
    var out = pairs.filter(function (p) { return p.out; }), wait = pairs.filter(function (p) { return !p.out; });
    var kids = [];
    out.forEach(function (p) {
      var rm = h('input', { type: 'checkbox' }); rm.checked = true;
      kids.push(h('div', { cls: 'iv-vrow out' }, [
        h('div', null, [h('b', { text: showName(p.old) + ' is out' }), h('span', { text: 'Counted 0 on ' + dayLabel(p.oh.d) + '. Update the wine list to the new vintage: ' + showName(p.nw) + '.' })]),
        h('div', { cls: 'iv-mtools' }, [h('a', { href: '#menu', cls: 'ed-btn small', text: 'Open the wine list' }),
          h('label', { cls: 'iv-vrm' }, [rm, ' remove the old bottle']),
          h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Done — menu updated', on: { click: function () { vintageDone(p, rm.checked); } } })])]));
    });
    var waitRows = wait.map(function (p) { return h('div', { cls: 'iv-vrow' }, [h('div', null, [h('b', { text: showName(p.nw) }), h('span', { text: 'waiting for ' + showName(p.old) + ' to run out' + (p.oh ? ' · ' + qty(p.oh.n) + ' left at the ' + dayLabel(p.oh.d) + ' count' : ' · not counted yet') })])]); });
    // the vintages still waiting fold away behind an arrow (closed until opened); wines to switch now always show
    var waitFold = null;
    if (wait.length) {
      var wbody = h('div', { cls: 'iv-vrows' }, waitRows); wbody.hidden = !I.vintOpen;
      var wtog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': I.vintOpen ? 'true' : 'false', 'aria-label': 'Show or hide the new vintages waiting' });
      var wflip = function () { I.vintOpen = wbody.hidden; wbody.hidden = !wbody.hidden; wtog.setAttribute('aria-expanded', wbody.hidden ? 'false' : 'true'); };
      waitFold = h('div', { cls: 'iv-vfold' }, [h('div', { cls: 'is-bar-h iv-fold', on: { click: wflip } }, [h('div', null, [h('b', { text: wait.length + ' new vintage' + (wait.length === 1 ? '' : 's') + ' waiting' }), h('span', { text: 'They take over when the old vintage’s count reaches 0.' })]), wtog]), wbody]);
    }
    if (!out.length) return h('div', { cls: 'is-bar iv-vintcard iv-vintwait' }, [waitFold]);
    return h('div', { cls: 'is-bar iv-vintcard alert' }, [h('div', { cls: 'is-bar-h' }, [h('div', null, [h('b', { text: out.length + ' wine' + (out.length === 1 ? '' : 's') + ' to switch on the menu' }), h('span', { text: 'The old vintage ran out. Change the wine list, then press Done.' })])]), h('div', { cls: 'iv-vrows' }, kids), waitFold]);
  }
  function renderOverview(wrap) {
    wrap.appendChild(h('div', { cls: 'iv-titlebar' }, [
      h('div', null, [h('p', { cls: 'sc-eyebrow', text: 'Kitchen & bar' }), h('h1', { cls: 'sc-week', text: 'Inventory' })]),
      h('div', { cls: 'iv-tools' }, [
        window.EdenInvoiceScan ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Scan invoice', title: 'Put an invoice’s prices into the inventory', on: { click: scanInvoice } }) : null,
        window.EdenInvoiceScan && window.EdenInvoiceScan.vendors ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Vendors', title: 'Spending and delivery charges by vendor, from scanned invoices', on: { click: function () { window.EdenInvoiceScan.vendors(scanApi()); } } }) : null,
        h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Enter monthly count', title: 'Type in the month’s count for Food, Dry goods and Beverages, then see the report', on: { click: monthlyStart } }),
        h('a', { cls: 'ed-btn small', href: '#inventory/wine-match', text: 'Wine list ↔ Square', title: 'Match the wine list, the wine inventory and Square' }),
        h('button', { type: 'button', cls: 'ed-btn small', text: 'Print count sheet', on: { click: countSheet } }),
        h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Print this page', on: { click: function () { window.print(); } } })
      ])
    ]));
    wrap.appendChild(h('div', { cls: 'iv-card' }, trendChart()));
    // scanned invoices
    wrap.appendChild(h('h2', { cls: 'iv-h2', text: 'Scanned invoices' }));
    if (window.EdenInvoiceScan && window.EdenInvoiceScan.bar) wrap.appendChild(window.EdenInvoiceScan.bar(scanApi()));
    wrap.appendChild(recentInvoices());
    var dv = dupVendorCard(); if (dv) wrap.appendChild(dv);
    wrap.appendChild(vendorsCard());
    if (I.toVendors) { I.toVendors = false; setTimeout(function () { var vc = document.getElementById('ivVendors'); if (vc) vc.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 300); }
    var audit = auditCard(); if (audit) wrap.appendChild(audit);
    var alerts = alertsCard(); if (alerts) wrap.appendChild(alerts);
    // what's on hand now
    wrap.appendChild(h('h2', { cls: 'iv-h2', text: 'Current inventory' }));
    var uf = useFirstCard(null); if (uf) wrap.appendChild(uf);
    var vco = vintagePairs().some(function (p) { return p.out; }) ? vintageCard() : null; if (vco) wrap.appendChild(vco);
    wrap.appendChild(invOverview());
    var pastCard = pastInventories(); if (pastCard) wrap.appendChild(pastCard);
    // reports
    wrap.appendChild(h('h2', { cls: 'iv-h2', text: 'Reports' }));
    loadWeeks();
    wrap.appendChild(periodReport());
    // pricing
    wrap.appendChild(h('h2', { cls: 'iv-h2', text: 'Pricing' }));
    wrap.appendChild(pricingPanel());
  }
  function recentInvoices() {
    if (!I.invoices) return h('p', { cls: 'sc-sub', text: 'Scanned invoices show here once supabase/invoices.sql is run in Supabase.' });
    var list = I.invoices.slice(0, 8);
    if (!list.length) return h('p', { cls: 'sc-sub', text: 'No invoices scanned yet. Use Scan invoice.' });
    var d30 = iso(new Date(Date.now() - 30 * 864e5)), spent30 = I.invoices.filter(function (v) { return v.invoice_date >= d30; }).reduce(function (a, v) { return a + (+v.total || 0); }, 0);
    // folded behind the round arrow (closed until opened), like the other cards
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': I.recInvOpen ? 'true' : 'false', 'aria-label': 'Show or hide the recent invoices' });
    var body = h('div', { cls: 'iv-recbody' }); body.hidden = !I.recInvOpen;
    function flip() { I.recInvOpen = body.hidden; body.hidden = !body.hidden; tog.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); }
    body.appendChild(h('table', { cls: 'iv-mini' }, [h('thead', null, h('tr', null, [h('th', { text: 'Date' }), h('th', { text: 'Vendor' }), h('th', { cls: 'r', text: 'Lines matched' }), h('th', { cls: 'r', text: 'Total' })])),
        h('tbody', null, list.map(function (v) {
          var ls = (v.lines || []).filter(function (L) { return L && L.description; }), mt = ls.filter(function (L) { return L.item_id; }).length;
          return h('tr', null, [h('td', { text: shortDay(v.invoice_date) }), h('td', { text: (v.vendor || 'Unknown') + (v.invoice_no ? ' · #' + v.invoice_no : '') }), h('td', { cls: 'r' + (mt < ls.length ? ' iv-warn' : ''), text: mt + ' of ' + ls.length }), h('td', { cls: 'r', text: v.total != null ? money(+v.total) : '—' })]);
        }))]));
    return h('div', { cls: 'iv-card iv-reccard' }, [
      h('div', { cls: 'iv-card-h iv-fold', on: { click: flip } }, [h('div', null, [h('b', { text: 'Recent invoices' }), h('span', { text: money(spent30) + ' on invoices dated in the last 30 days' })]), tog]),
      body
    ]);
  }
  function invOverview() {
    var byId = byIdMap(), total = 0;
    var cards = CATS.map(function (c) {
      var items = I.items.filter(function (it) { return it.category === c.id && it.active !== false; });
      var row = latestCount(c.id), val = countValue(row, byId); total += val;
      var counted = row ? items.filter(function (it) { return row.counts[it.id] != null; }).length : 0;
      var below = row ? items.filter(function (it) { var n = row.counts[it.id]; return n != null && it.par != null && n < +it.par; }).length : 0;
      var nocost = items.filter(function (it) { return !hasCost(it); }).length;
      var subs = null;
      if (c.id === 'bev' && row) { subs = {}; items.forEach(function (it) { var n = row.counts[it.id]; if (n != null && hasCost(it)) subs[subOf(it)] = (subs[subOf(it)] || 0) + n * +it.cost; }); }
      return h('a', { cls: 'iv-ocard', href: '#inventory/' + SLUG[c.id] }, [
        h('span', { cls: 'iv-ocard-k', text: c.label }),
        h('b', { text: row ? money(val) : '—' }),
        h('small', { text: row ? 'on hand · counted ' + shortDay(row.count_date) : 'not counted yet' }),
        h('ul', null, [
          h('li', { text: items.length + (items.length === 1 ? ' item' : ' items') + (row ? ' · ' + counted + ' counted' : '') }),
          row ? h('li', { cls: below ? 'iv-warn' : '', text: below + ' below par' }) : null,
          nocost ? h('li', { cls: 'iv-warn', text: nocost + ' without a cost' }) : null
        ].concat(subs ? ['beer', 'wine', 'liquor', 'na'].filter(function (k) { return subs[k]; }).map(function (k) { return h('li', { text: SUBN_UI[k] + ': ' + money(subs[k]) }); }) : [])),
        h('em', { text: 'Open ' + c.label + ' →' })
      ]);
    });
    return h('div', null, [h('div', { cls: 'iv-ocards' }, cards), h('p', { cls: 'iv-ototal', text: 'Total on hand at the latest counts: ' + money(total) })]);
  }
  var SUBN_UI = { beer: 'Beer', wine: 'Wine', liquor: 'Liquor', na: 'N/A' };
  var PERIODS = [['month', 'Month', 1], ['quarter', 'Quarter', 3], ['half', '6 months', 6], ['year', '1 year', 12]];
  function periodReport() {
    var p = PERIODS.filter(function (x) { return x[0] === (I.period || 'month'); })[0];
    var endD = iso(new Date()), s = new Date(); s.setMonth(s.getMonth() - p[2]); var startD = iso(s), byId = byIdMap();
    var seg = h('div', { cls: 'sc-seg iv-seg', role: 'tablist' }, PERIODS.map(function (x) {
      return h('button', { type: 'button', role: 'tab', 'aria-selected': x[0] === p[0] ? 'true' : 'false', text: x[1], on: { click: function () { I.period = x[0]; render(); } } });
    }));
    var rows = CATS.map(function (c) {
      var inP = I.counts.filter(function (r) { return r.category === c.id && r.counts && Object.keys(r.counts).length && r.count_date > startD && r.count_date <= endD; }).sort(function (a, b) { return a.count_date < b.count_date ? -1 : 1; });
      var open = latestCount(c.id, startD) || inP[0] || null, close = latestCount(c.id, endD);
      if (open && close && open.count_date === close.count_date && !latestCount(c.id, startD)) open = null;
      var b = open && close ? bought(open.count_date, close.count_date)[c.id] : null;
      var used = open && close && open !== close ? countValue(open, byId) + b - countValue(close, byId) : null;
      var sl = open && close ? salesBetween(open.count_date, close.count_date) : null;
      var sales = sl ? (c.id === 'food' ? sl.food : c.id === 'bev' ? sl.bev : sl.net) : null;
      return { c: c, open: open, close: close, b: b, used: used, sales: sales, counts: inP };
    });
    var spent = bought(startD, endD, true);
    var M = function (v) { return v == null ? '—' : (v < 0 ? '−' : '') + money(Math.abs(v)); };
    var T = rows.reduce(function (a, r) { if (r.used != null) { a.used += r.used; a.sales += r.sales || 0; } return a; }, { used: 0, sales: 0 });
    var tbl = h('table', { cls: 'iv-mini iv-prep' }, [
      h('thead', null, h('tr', null, [h('th', { text: '' }), h('th', { cls: 'r', text: 'Start count' }), h('th', { cls: 'r', text: 'Bought' }), h('th', { cls: 'r', text: 'End count' }), h('th', { cls: 'r', text: 'Used' }), h('th', { cls: 'r', text: 'Sales' }), h('th', { cls: 'r', text: 'Cost %' })])),
      h('tbody', null, rows.map(function (r) {
        return h('tr', null, [h('td', null, [h('b', { text: r.c.label })]),
          h('td', { cls: 'r' }, r.open ? [M(countValue(r.open, byId)), h('small', { text: shortDay(r.open.count_date) })] : '—'),
          h('td', { cls: 'r', text: M(r.b) }),
          h('td', { cls: 'r' }, r.close ? [M(countValue(r.close, byId)), h('small', { text: shortDay(r.close.count_date) })] : '—'),
          h('td', { cls: 'r' }, [h('b', { text: M(r.used) })]),
          h('td', { cls: 'r', text: r.sales ? M(r.sales) : '—' }),
          h('td', { cls: 'r', text: r.used != null && r.sales ? pctText1(r.used / r.sales) : '—' })]);
      })),
      h('tfoot', null, h('tr', null, [h('td', { text: 'Total' }), h('td'), h('td'), h('td'), h('td', { cls: 'r', text: M(T.used) }), h('td', { cls: 'r', text: T.sales ? M(T.sales) : '—' }), h('td', { cls: 'r', text: T.sales ? pctText1(T.used / T.sales) : '—' })]))
    ]);
    var vend = Object.keys(spent.vendors).sort(function (a, b) { return spent.vendors[b] - spent.vendors[a]; }).slice(0, 8);
    var countsIn = rows.reduce(function (a, r) { r.counts.forEach(function (x) { (a[x.count_date] = a[x.count_date] || []).push(r.c.label); }); return a; }, {});
    var days = Object.keys(countsIn).sort().reverse();
    return h('div', { cls: 'iv-card' }, [
      h('div', { cls: 'iv-card-h' }, [h('div', null, [h('b', { text: 'Inventory report · ' + p[1].toLowerCase().replace(/^1 year$/, 'year') }), h('span', { text: shortDay(startD) + ' – ' + shortDay(endD) })]), seg]),
      tbl,
      h('p', { cls: 'iv-note', text: 'Used = start count + bought − end count, from the count on or before the start of the period to the latest count. Counts are valued at today’s costs. Bought is from scanned invoices between the two counts. Sales come from payroll weeks' + (I.weeks === null ? ' (only the Owner can see them)' : '') + '; dry goods are against all net sales.' }),
      h('div', { cls: 'iv-rgrid' }, [
        h('div', null, [h('h3', { text: 'Spent on invoices · ' + money(spent.food + spent.paper + spent.bev) }),
          h('ul', { cls: 'iv-rlist2' }, [h('li', { text: 'Food: ' + money(spent.food) }), h('li', { text: 'Beverages: ' + money(spent.bev) }), h('li', { text: 'Dry goods: ' + money(spent.paper) }), h('li', { cls: 'iv-muted', text: spent.n + ' invoice' + (spent.n === 1 ? '' : 's') + ' dated in the period' })])]),
        h('div', null, [h('h3', { text: 'Top vendors' }), vend.length ? h('ul', { cls: 'iv-rlist2' }, vend.map(function (v) { return h('li', { text: v + ': ' + money(spent.vendors[v]) }); })) : h('p', { cls: 'iv-muted', text: 'No invoices in this period.' })]),
        h('div', null, [h('h3', { text: 'Counts in the period' }), days.length ? h('ul', { cls: 'iv-rlist2' }, days.map(function (d) { return h('li', null, [h('button', { type: 'button', cls: 'sc-link', text: shortDay(d), on: { click: function () { report(d); } } }), ' · ' + countsIn[d].join(', ')]); })) : h('p', { cls: 'iv-muted', text: 'No counts in this period.' }),
          h('button', { type: 'button', cls: 'ed-btn small', text: 'Every count’s report', on: { click: reportsList } })])
      ])
    ]);
  }

  // a category's own pricing detail
  // the count page's tools, folded behind the round arrow (closed until opened)
  function toolsCard() {
    var body = h('div', { cls: 'iv-toolbtns' }, [
      h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Start a new inventory', on: { click: startCount } }),
      I.cat === 'bev' && I.ctx && /owner|manager/.test(I.ctx.role || '') ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Check wines against the last inventory', title: 'Delete wines with no count, and put back counted wines that were deleted', on: { click: wineCheck } }) : null,
      I.cat === 'bev' && I.ctx && /owner|manager/.test(I.ctx.role || '') ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Check wines against Square', title: 'Upload Square’s item library export and compare it with the inventory and the wine list', on: { click: squareCheck } }) : null,
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Edit pricing', title: 'Open the pricing detail for ' + catOf(I.cat).label.toLowerCase(), on: { click: function () {
        var cp = I.el.querySelector('.iv-cpricing'); if (!cp) return;
        var chev = cp.querySelector('.iv-chev'); if (chev && chev.getAttribute('aria-expanded') !== 'true') chev.click();
        cp.scrollIntoView({ block: 'start', behavior: 'smooth' });
      } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Edit vendors', on: { click: function () { flush(); I.vendOpen = true; I.toVendors = true; location.hash = '#inventory'; } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Print a saved inventory', title: 'Every item with its count in an inventory you pick, and what wasn’t counted', on: { click: function () { printSavedDialog(I.cat); } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Print count sheet', title: 'A blank sheet to count on', on: { click: countSheet } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Print the inventory', title: 'Print this inventory page', on: { click: function () { window.print(); } } })
    ]);
    body.hidden = !I.toolsOpen;
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': I.toolsOpen ? 'true' : 'false', 'aria-label': 'Show or hide the inventory tools' });
    function flip() { I.toolsOpen = body.hidden; body.hidden = !body.hidden; tog.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); }
    return h('div', { cls: 'is-bar iv-toolscard' }, [h('div', { cls: 'is-bar-h iv-fold', on: { click: function (e) { if (e.target.closest('.iv-toolbtns')) return; flip(); } } }, [h('div', null, [h('b', { text: 'Inventory tools' }), h('span', { text: 'Start a new inventory, ' + (I.cat === 'bev' ? 'check wines against the last inventory and Square, ' : '') + 'pricing, vendors and printing' })]), tog]), body]);
  }
  function catPricing() {
    var cid = I.cat, items = I.items.filter(function (it) { return it.category === cid && it.active !== false && (cid !== 'bev' || !I.sub || I.sub === 'all' || subOf(it) === I.sub); });
    var d90 = iso(new Date(Date.now() - 90 * 864e5)), withCost = items.filter(hasCost).length, fresh = 0, stale = [], changes = [];
    items.forEach(function (it) {
      var hs = (I.priceHist && I.priceHist[it.id]) || [], last = hs[0];
      if (last && last.price_date >= d90) fresh++; else if (hasCost(it)) stale.push({ it: it, last: last });
      var win = hs.filter(function (p) { return p.price_date >= d90; });
      if (win.length) {
        var before = hs.filter(function (p) { return p.price_date < d90; })[0] || (win.length > 1 ? win[win.length - 1] : null);
        if (before && +before.unit_cost) { var ch = (+win[0].unit_cost - +before.unit_cost) / +before.unit_cost; if (Math.abs(ch) >= 0.005) changes.push({ it: it, was: before, now: win[0], ch: ch }); }
      }
    });
    changes.sort(function (a, b) { return Math.abs(b.ch) - Math.abs(a.ch); });
    var up = changes.filter(function (x) { return x.ch > 0; }).length;
    var ids = {}; items.forEach(function (it) { ids[it.id] = 1; });
    var vend = {}, spent = 0;
    (I.invoices || []).forEach(function (v) { if (!v.invoice_date || v.invoice_date < d90) return; (v.lines || []).forEach(function (L) { if (L && L.item_id && ids[L.item_id]) { var a = +L.extended || 0; vend[v.vendor || 'Unknown'] = (vend[v.vendor || 'Unknown'] || 0) + a; spent += a; } }); });
    var vlist = Object.keys(vend).sort(function (a, b) { return vend[b] - vend[a]; }).slice(0, 8);
    var link = function (it) { return h('button', { type: 'button', cls: 'sc-link', text: showName(it), on: { click: function () { editItem(it); } } }); };
    var box = function (label, big, sub) { return h('div', { cls: 'iv-pbox' }, [h('span', { text: label }), h('b', { text: big }), h('small', { text: sub })]); };
    var boxes = [box('Have a cost', withCost + ' of ' + items.length, pctOf(withCost, items.length) + '%'), box('Cost from an invoice · 90 days', fresh + ' of ' + items.length, stale.length + ' not updated in 90+ days'), box('Price changes · 90 days', String(changes.length), up + ' up · ' + (changes.length - up) + ' down')];
    var extra = null;
    if (cid === 'bev' && window.EdenCosting) {
      var list = I.menuAll || window.EdenCosting.menuList(menu()), sv = [];
      items.forEach(function (it) { var c = window.EdenCosting.cells(it, list); if (c) c.sv.forEach(function (x) { if (!x.part && x.pct != null) sv.push({ it: it, x: x }); }); });
      var priced = items.filter(function (it) { return hasMenuPrice(it, list); }).length;
      var avg = sv.length ? sv.reduce(function (a, s) { return a + s.x.pct; }, 0) / sv.length : null;
      boxes.push(box('On the menu with a price', priced + ' of ' + items.length, 'average cost ' + pctText1(avg)));
      sv.sort(function (a, b) { return b.x.pct - a.x.pct; });
      extra = h('div', null, [h('h3', { text: 'Highest cost %' }), sv.length ? h('table', { cls: 'iv-mini' }, h('tbody', null, sv.slice(0, 10).map(function (s) { return h('tr', null, [h('td', null, link(s.it)), h('td', { text: s.x.label }), h('td', { cls: 'r', text: window.EdenCosting.money(s.x.price) }), h('td', { cls: 'r' + (s.x.pct >= 0.35 ? ' iv-warn' : ''), text: pctText1(s.x.pct) })]); }))) : h('p', { cls: 'iv-muted', text: 'Nothing matched to a menu price yet.' })]);
    } else if (cid === 'food') {
      var inRec = items.filter(function (it) { return recipesFor(it.id).length; }).length;
      boxes.push(box('Used in a recipe', inRec + ' of ' + items.length, 'recipes cost from these prices'));
      var dear = items.filter(function (it) { return hasCost(it) && forRecipes(it).short; }).map(function (it) { return { it: it, fr: forRecipes(it) }; });
      extra = h('div', null, [h('h3', { text: 'For recipes' }), h('p', { cls: 'iv-muted', text: 'Each item’s cost per lb / oz / g is on its row (under Cost) and in its Edit window.' }),
        dear.length ? h('p', { cls: 'iv-muted', text: dear.length + ' items have a recipe cost per weight.' }) : null]);
    }
    var open = !!I.cpOpen;   // starts folded up: the arrow opens it
    var body = h('div', { cls: 'iv-pbody', hidden: !open }, [
      h('div', { cls: 'iv-pboxes iv-pboxes4' }, boxes),
      h('div', { cls: 'iv-rgrid' }, [
        h('div', null, [h('h3', { text: 'Price changes · last 90 days' }), changes.length ? h('table', { cls: 'iv-mini' }, [h('thead', null, h('tr', null, [h('th', { text: 'Item' }), h('th', { cls: 'r', text: 'Was' }), h('th', { cls: 'r', text: 'Now' }), h('th', { cls: 'r', text: 'Change' })])),
          h('tbody', null, changes.slice(0, 15).map(function (x) { return h('tr', null, [h('td', null, [link(x.it), h('small', { text: (x.now.vendor || '') + ' · ' + shortDay(x.now.price_date) })]), h('td', { cls: 'r', text: money(+x.was.unit_cost) }), h('td', { cls: 'r', text: money(+x.now.unit_cost) }), h('td', { cls: 'r' }, h('span', { cls: 'iv-chg ' + (x.ch > 0 ? 'up' : 'down'), text: (x.ch > 0 ? '▲ +' : '▼ ') + Math.round(x.ch * 1000) / 10 + '%' }))]); }))]) : h('p', { cls: 'iv-muted', text: 'No price changes from invoices in the last 90 days.' })]),
        h('div', null, [h('h3', { text: 'Spend by vendor · last 90 days' + (spent ? ' · ' + money(spent) : '') }), vlist.length ? h('table', { cls: 'iv-mini' }, h('tbody', null, vlist.map(function (v) { return h('tr', null, [h('td', { text: v }), h('td', { cls: 'r', text: money(vend[v]) }), h('td', { cls: 'r iv-muted', text: pctOf(vend[v], spent) + '%' })]); }))) : h('p', { cls: 'iv-muted', text: 'No matched invoice lines in the last 90 days.' })]),
        extra
      ]),
      stale.length ? h('details', { cls: 'iv-stale' }, [h('summary', { text: stale.length + ' cost' + (stale.length === 1 ? '' : 's') + ' not updated from an invoice in 90+ days' }),
        h('ul', { cls: 'iv-rlist2' }, stale.slice(0, 80).map(function (s) { return h('li', null, [link(s.it), ' · ' + money(+s.it.cost) + (s.it.unit ? ' / ' + s.it.unit : '') + ' · ' + (s.last ? 'last invoice ' + shortDay(s.last.price_date) : 'typed in, never from an invoice')]); }))]) : null
    ]);
    var tog = h('button', { type: 'button', cls: 'iv-chev', 'aria-expanded': open ? 'true' : 'false', 'aria-label': open ? 'Hide pricing detail' : 'Show pricing detail', title: open ? 'Hide the detail' : 'Show the detail' });
    function flip() { I.cpOpen = body.hidden; body.hidden = !body.hidden; tog.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); tog.setAttribute('aria-label', body.hidden ? 'Show pricing detail' : 'Hide pricing detail'); tog.title = body.hidden ? 'Show the detail' : 'Hide the detail'; }
    return h('div', { cls: 'is-bar iv-pricing iv-cpricing' }, [h('div', { cls: 'is-bar-h iv-fold', on: { click: function (e) { if (e.target.closest('a,input,select')) return; flip(); } } }, [h('div', null, [h('b', { text: 'Pricing · ' + catOf(cid).label + (cid === 'bev' && I.sub && I.sub !== 'all' ? ' · ' + SUBN_UI[I.sub] : '') }), h('span', { text: pctOf(withCost, items.length) + '% have a cost · ' + changes.length + ' price change' + (changes.length === 1 ? '' : 's') + ' in 90 days · ' + stale.length + ' not updated in 90+ days' })]), tog]), body]);
  }
  /* Beverages: take wines off the inventory that weren't counted in a given month (list shown first, all ticked; untick to keep).
     "Counted" means the wine has a number (0 included) in any beverage count dated in that month. */
  /* Beverages: check the wines against the last saved beverage inventory.
     1) wines with no count in it → delete (ticked; untick to keep). New vintages waiting and wines added after that count are left alone.
     2) counts in it whose item no longer exists (deleted by mistake) → put the item back under the same id, so its counts reconnect.
        The name comes from what still points at that id: scanned invoice lines, Square sales links, cocktail builds. */
  /* ---------- Wines: the inventory, the wine list and Square's item library, side by side ----------
     Square's "Export library" file (xlsx or csv) is read in the browser; nothing is sent to Square.
     Each wine lands in one bucket (all three, missing from one, Square only...), and the answers to
     "is this the same wine?" are remembered in this browser and, for inventory wines, in the Square sales links. */
  var SQ_XLSX = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var SQ_STOP = { the: 1, de: 1, la: 1, le: 1, di: 1, del: 1, du: 1, des: 1, and: 1, wine: 1, wines: 1, vineyard: 1, vineyards: 1, winery: 1, cellars: 1, cellar: 1, btl: 1, bottle: 1, bottles: 1, glass: 1, gls: 1, gl: 1, btg: 1, ml: 1, bin: 1, by: 1, of: 1, y: 1, et: 1, a: 1 };
  function sqNorm(s) {
    s = String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ');
    s = s.replace(/^\s*(?:bin\s*)?#?(?!(?:19|20)\d\d\b)\d{1,4}\s*[-–—.:)|]?\s+/, ' ')   // an old bin number in front: "#12 ", "12 - ", "Bin 12 "
      .replace(/#\s*\d+/g, ' ').replace(/\bbin\s*\d+\b/g, ' ')
      .replace(/\b\d+(\.\d+)?\s*(ml|l|cl|oz)\b/g, ' ').replace(/\bdr\b\.?/g, 'dr');
    return s.replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function sqToks(s) { var y = [], t = []; sqNorm(s).split(' ').forEach(function (w) { if (!w) return; if (/^(19|20)\d\d$/.test(w)) y.push(w); else if (w === 'nv') y.push('nv'); else if (!SQ_STOP[w] && !/^\d+$/.test(w)) t.push(w); }); return { t: uniq(t), y: uniq(y) }; }
  function sqScore(a, b) {   // a, b: sqToks; containment of the shorter name in the longer one
    if (!a.t.length || !b.t.length) return { s: 0 };
    var B = {}; b.t.forEach(function (w) { B[w] = 1; });
    var hit = a.t.filter(function (w) { return B[w]; }).length, small = Math.min(a.t.length, b.t.length);
    if (!hit || (hit < 2 && small > 1)) return { s: 0 };
    var s = hit / small, j = hit / (a.t.length + b.t.length - hit);
    var yd = a.y.length && b.y.length && !a.y.some(function (y) { return b.y.indexOf(y) >= 0; });
    return { s: s, j: j, yd: !!yd };
  }
  function sqRead(file) {
    var isCsv = /\.csv$/i.test(file.name);
    return (isCsv ? file.text().then(function (t) {
      var out = [], row = [], f = '', q = false; t = t.replace(/^﻿/, '');
      for (var i = 0; i < t.length; i++) {
        var c = t[i];
        if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
        else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
        else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(f); out.push(row); row = []; f = ''; }
        else f += c;
      }
      if (f !== '' || row.length) { row.push(f); out.push(row); }
      return out;
    }) : (window.XLSX ? Promise.resolve() : loadScript(SQ_XLSX)).then(function () { return file.arrayBuffer(); }).then(function (buf) {
      var wb = window.XLSX.read(buf, { type: 'array' }), ws = wb.Sheets[wb.SheetNames[0]];
      return window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    })).then(function (rows) {
      var hi = -1;
      for (var i = 0; i < Math.min(rows.length, 15); i++) if ((rows[i] || []).some(function (c) { return String(c).trim().toLowerCase() === 'item name'; })) { hi = i; break; }
      if (hi < 0) throw new Error('That file doesn’t look like a Square item library export (no “Item Name” column).');
      var H = rows[hi].map(function (c) { return String(c).trim().toLowerCase(); });
      var col = function (test) { for (var k = 0; k < H.length; k++) if (test(H[k])) return k; return -1; };
      var ci = { name: col(function (x) { return x === 'item name'; }), vr: col(function (x) { return x === 'variation name'; }), price: col(function (x) { return /^price\b/.test(x); }),
        rcat: col(function (x) { return x === 'reporting category'; }), cats: col(function (x) { return x === 'categories' || x === 'category'; }), arch: col(function (x) { return x === 'archived'; }), sku: col(function (x) { return x === 'sku'; }) };
      var items = {}, order = [], archived = 0;
      rows.slice(hi + 1).forEach(function (r) {
        var name = String(r[ci.name] || '').trim(); if (!name) return;
        if (ci.arch >= 0 && /^(y|yes|true)$/i.test(String(r[ci.arch] || '').trim())) { archived++; return; }
        var key = name.toLowerCase(), it = items[key];
        if (!it) { it = items[key] = { name: name, cat: String((ci.rcat >= 0 && r[ci.rcat]) || (ci.cats >= 0 && r[ci.cats]) || '').trim(), vars: [] }; order.push(it); }
        var p = parseFloat(String(ci.price >= 0 ? r[ci.price] : '').replace(/[$,\s]/g, ''));
        it.vars.push({ v: String(ci.vr >= 0 ? r[ci.vr] : '').trim(), price: isFinite(p) ? p : null, sku: ci.sku >= 0 ? String(r[ci.sku] || '').trim() : '' });
      });
      return { items: order, archived: archived };
    });
  }
  function squareCheck() {
    flush();
    var C = window.EdenCosting, list = I.menuAll || (C ? C.menuList(menu()) : []);
    var KEEP = 'eden-winesq';
    var memo = {}; try { memo = JSON.parse(localStorage.getItem(KEEP) || '{}') || {}; } catch (e) { memo = {}; }
    function remember() { try { localStorage.setItem(KEEP, JSON.stringify(memo)); } catch (e) { /* no storage */ } }
    var file = h('input', { type: 'file', accept: '.xlsx,.xls,.csv' });
    var msg = h('p', { cls: 'sc-msg', role: 'status' }), out = h('div', { cls: 'iv-sqout' });
    var S = { sq: null, links: {}, sold: {}, ticks: {}, extra: {} };
    var body = [
      h('p', { cls: 'sc-sub', text: 'Compares every wine in the inventory, on the wine list and in Square, so you can see what’s missing where. Nothing is changed in Square; you get a to-do list to work through there.' }),
      h('ol', { cls: 'iv-sqsteps' }, [
        h('li', { text: 'In the Square Dashboard, go to Items & services → Items (Item library).' }),
        h('li', { text: 'Click Actions → Export library, and download the file (Excel or CSV).' }),
        h('li', null, ['Choose that file here: ', file])
      ]), msg, out
    ];
    var printBtn = h('button', { type: 'button', cls: 'ed-btn small', text: 'Print the Square to-do list', disabled: true, on: { click: function () { printTodo(); } } });
    var m = modal('Check wines against Square', body, [printBtn, h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn', text: 'Close', on: { click: function () { m.close(); } } })], true);
    // the Square names already tied to inventory items (Product sales → links), and when each Square item last sold
    sb().from('sales_item_links').select('key,kind,ref').eq('kind', 'inv').then(function (r) {
      (r.error ? [] : r.data || []).forEach(function (l) { var p = String(l.key || '').split('|'); if (p[1]) S.links[p[1]] = l.ref; });
    }, function () {});
    var since = iso(new Date(Date.now() - 400 * 864e5));
    sb().from('sales_items').select('item,day,qty').gte('day', since).order('day', { ascending: false }).limit(20000).then(function (r) {
      (r.error ? [] : r.data || []).forEach(function (x) { var k = String(x.item || '').toLowerCase(); if (+x.qty > 0 && (!S.sold[k] || S.sold[k] < x.day)) S.sold[k] = x.day; });
      S.soldOk = !r.error && (r.data || []).length > 0; if (S.sq) paint();
    }, function () {});
    file.addEventListener('change', function () {
      var f = file.files[0]; if (!f) return;
      msg.textContent = 'Reading ' + f.name + '…'; msg.className = 'sc-msg';
      sqRead(f).then(function (res) { S.sq = res; S.ticks = {}; msg.textContent = ''; paint(); printBtn.disabled = false; },
        function (e) { msg.textContent = e.message || String(e); msg.className = 'sc-msg err'; });
    });

    var WINECAT = /wine|sparkl|champagne|cava|prosecco|ros[eé]|\bred\b|\bwhite\b|orange|bottle|\bbtl|glass|\bbtg|by the|vino|vin\b|dessert|port\b|sake/i;
    var NOTWINE = /cocktail|beer|draft|draught|food|kitchen|dessert menu|n\/?a\b|non.?alc|mocktail|coffee|tea\b|soda|merch|gift/i;
    function build() {
      var invWines = I.items.filter(function (it) { return it.category === 'bev' && it.active !== false && subOf(it) === 'wine'; });
      var ents = [], byMenu = {};
      invWines.forEach(function (it) {
        var ml = C ? C.linksFor(it, list).filter(function (x) { return C.kindOf(x) === 'wine'; }) : [];
        var e = { key: 'inv:' + it.id, it: it, menu: ml, sq: [], names: [showName(it)].concat(ml.map(function (x) { return x.name; })) };
        ml.forEach(function (x) { byMenu[x.tab + '|' + x.name] = e; });
        ents.push(e);
      });
      list.forEach(function (x) {
        if (!C || C.kindOf(x) !== 'wine' || byMenu[x.tab + '|' + x.name]) return;
        var e = { key: 'menu:' + x.name, it: null, menu: [x], sq: [], names: [x.name] }; byMenu[x.tab + '|' + x.name] = e; ents.push(e);
      });
      ents.forEach(function (e) { e.tok = e.names.map(sqToks); });
      var byKey = {}; ents.forEach(function (e) { byKey[e.key] = e; });
      var sqWine = [], sqOther = 0, maybes = [];
      S.sq.items.forEach(function (q) {
        q.tok = sqToks(q.name); q.match = null; q.maybe = null;
        var lk = q.name.toLowerCase(), said = memo[lk];
        if (said === 'none') { q.said = 'none'; }
        else if (said && byKey[said]) { q.match = byKey[said]; q.said = 'yes'; }
        else if (S.links[lk] && byKey['inv:' + S.links[lk]]) { q.match = byKey['inv:' + S.links[lk]]; q.said = 'link'; }
        if (!q.match && q.said !== 'none') {
          var best = null, second = 0;
          ents.forEach(function (e) {
            var sc = e.tok.reduce(function (b, t) { var x = sqScore(q.tok, t); return x.s > b.s || (x.s === b.s && (x.j || 0) > (b.j || 0)) ? x : b; }, { s: 0 });
            var v = sc.s + (sc.j || 0) * 0.1 - (sc.yd ? 0.3 : 0);
            if (!best || v > best.v) { if (best) second = Math.max(second, best.v); best = { e: e, v: v, sc: sc }; } else second = Math.max(second, v);
          });
          if (best && best.sc.s >= 0.8 && !best.sc.yd && best.v - second > 0.05) q.match = best.e;
          else if (best && best.sc.s >= 0.5) q.maybe = best;
        }
        var isWine = q.match || q.maybe || (WINECAT.test(q.cat) && !NOTWINE.test(q.cat));
        if (!isWine) { sqOther++; return; }
        sqWine.push(q);
        if (q.match) q.match.sq.push(q); else if (q.maybe) maybes.push(q);
      });
      return { ents: ents, sqWine: sqWine, sqOther: sqOther, maybes: maybes };
    }
    function prices(e) { var p = []; e.menu.forEach(function (x) { if (x.glass) p.push({ l: 'glass', v: x.glass }); var b = x.bottle || (!x.glass ? x.price : null); if (b) p.push({ l: 'bottle', v: b }); }); return p; }
    function sqPrices(e) { var p = []; e.sq.forEach(function (q) { q.vars.forEach(function (v) { if (v.price != null) p.push({ l: v.v || 'Regular', v: v.price }); }); }); return p; }
    function priceOff(e) {
      var mp = prices(e), sp = sqPrices(e); if (!mp.length || !sp.length) return false;
      return mp.some(function (a) { return !sp.some(function (b) { return Math.abs(b.v - a.v) < 0.5; }); });
    }
    function fmtP(p) { return p.map(function (x) { return '$' + (Math.round(x.v * 100) / 100) + ' ' + x.l; }).join(' · '); }
    function lastSold(q) { return S.sold[q.name.toLowerCase()] || null; }
    function staleDays() { return 60; }
    function isStale(q) { var d = lastSold(q); return !d || d < iso(new Date(Date.now() - staleDays() * 864e5)); }
    var R = null;
    function paint() {
      R = build();
      var E = R.ents, inv = function (e) { return !!e.it; }, onM = function (e) { return e.menu.length > 0; }, inS = function (e) { return e.sq.length > 0; };
      var all3 = E.filter(function (e) { return inv(e) && onM(e) && inS(e); });
      var b = {
        all: all3,
        price: all3.filter(priceOff),
        noMenu: E.filter(function (e) { return inv(e) && !onM(e) && inS(e); }),
        noSq: E.filter(function (e) { return onM(e) && !inS(e); }),
        noInv: E.filter(function (e) { return !inv(e) && onM(e) && inS(e); }),
        invOnly: E.filter(function (e) { return inv(e) && !onM(e) && !inS(e); }),
        sqOnly: R.sqWine.filter(function (q) { return !q.match && !q.maybe; })
      };
      R.b = b;
      b.sqOnly.forEach(function (q) { if (S.ticks[q.name] == null) S.ticks[q.name] = isStale(q); });
      var sort = function (a, c) { return a.names[0].localeCompare(c.names[0], undefined, { sensitivity: 'base' }); };
      Object.keys(b).forEach(function (k) { if (k !== 'sqOnly') b[k].sort(sort); });
      b.sqOnly.sort(function (a, c) { return a.name.localeCompare(c.name, undefined, { sensitivity: 'base' }); });
      out.innerHTML = '';
      out.appendChild(h('p', { cls: 'iv-sqsum', text: S.sq.items.length + ' items in the Square file' + (S.sq.archived ? ' (' + S.sq.archived + ' archived, left out)' : '') + ': ' + R.sqWine.length + (R.sqWine.length === 1 ? ' is a wine, ' : ' are wines, ') + R.sqOther + (R.sqOther === 1 ? ' is something else and isn’t checked. ' : ' are other things and aren’t checked. ') +
        E.filter(inv).length + ' wines in the inventory, ' + E.filter(onM).length + ' on the wine list.' + (S.soldOk ? '' : ' (No Square sales are loaded in Product sales, so “last sold” isn’t shown.)') }));
      if (R.maybes.length) out.appendChild(sec('Is this the same wine?', R.maybes.length + ' Square item' + (R.maybes.length === 1 ? ' looks' : 's look') + ' like a wine here but the names don’t match closely. Your answer is remembered.', R.maybes.map(function (q) {
        var e = q.maybe.e;
        return row(q.name, 'Square' + (q.cat ? ' · ' + q.cat : '') + '  ↔  ' + e.names[0] + (e.it ? ' (inventory)' : ' (wine list)') + (q.maybe.sc.yd ? ' · different vintage' : ''), [
          h('button', { type: 'button', cls: 'ed-btn small', text: 'Same wine', on: { click: function () { answer(q, e); } } }),
          h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Not the same', on: { click: function () { memo[q.name.toLowerCase()] = 'none'; remember(); paint(); } } })]);
      }), 'warn', true));
      out.appendChild(sec('In Square only: old wines to archive', b.sqOnly.length ? b.sqOnly.length + ' wine' + (b.sqOnly.length === 1 ? ' is' : 's are') + ' in Square but not in the inventory or on the wine list. Ticked ones go on the to-do list to archive' + (S.soldOk ? ' (ticked: not sold in the last ' + staleDays() + ' days).' : '.') : 'None.', b.sqOnly.map(function (q) {
        var cb = h('input', { type: 'checkbox', 'aria-label': 'Archive ' + q.name }); cb.checked = !!S.ticks[q.name];
        cb.addEventListener('change', function () { S.ticks[q.name] = cb.checked; });
        var d = lastSold(q);
        return row(h('label', { cls: 'iv-sqcb' }, [cb, ' ', q.name]), [q.cat, fmtP(q.vars.map(function (v) { return { l: v.v || 'Regular', v: v.price || 0 }; })), S.soldOk ? (d ? 'last sold ' + dayLabel(d) : 'no sales in the last year') : ''].filter(Boolean).join(' · '), [
          pick(q)]);
      }), b.sqOnly.length ? 'warn' : 'done', true));
      out.appendChild(sec('On the wine list but not in Square', b.noSq.length ? 'Servers can’t ring these in. Add them to Square with the menu prices.' : 'None.', b.noSq.map(function (e) {
        return row(e.names[0], [fmtP(prices(e)), e.it ? 'in the inventory' : 'not in the inventory either'].filter(Boolean).join(' · '));
      }), b.noSq.length ? 'warn' : 'done', true));
      out.appendChild(sec('Prices don’t match', b.price.length ? 'The wine list and Square have different prices.' : 'Every matched wine has the same price in Square and on the list.', b.price.map(function (e) {
        return row(e.names[0], 'Wine list: ' + fmtP(prices(e)) + '  ·  Square: ' + fmtP(sqPrices(e)) + ' (' + e.sq.map(function (q) { return q.name; }).join(', ') + ')');
      }), b.price.length ? 'warn' : 'done', true));
      out.appendChild(sec('In the inventory and Square, but not on the wine list', b.noMenu.length ? 'Put it back on the list, or sell through what’s left and archive it in Square.' : 'None.', b.noMenu.map(function (e) {
        var oh = onHandNow(e.it);
        return row(h('button', { type: 'button', cls: 'iv-pastlink', text: showName(e.it), on: { click: function () { editItem(e.it); } } }), ['Square: ' + e.sq.map(function (q) { return q.name; }).join(', '), oh ? oh.n + ' on hand (' + dayLabel(oh.d) + ')' : 'never counted'].join(' · '), [
          h('button', { type: 'button', cls: 'ed-btn small', text: '+ Add to the menu', on: { click: function () { var mm = modal('Put ' + showName(e.it) + ' on the menu', [addToMenuForm(e.it, function () { mm.close(); I.menuAll = C.menuList(menu()); list = I.menuAll; paint(); }, false)], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Close', on: { click: function () { mm.close(); } } })]); } } })]);
      }), b.noMenu.length ? 'warn' : 'done', true));
      out.appendChild(sec('On the list and in Square, but not in the inventory', b.noInv.length ? 'These sell but are never counted. Add them to the inventory.' : 'None.', b.noInv.map(function (e) {
        return row(e.names[0], 'Square: ' + e.sq.map(function (q) { return q.name; }).join(', '));
      }), b.noInv.length ? 'warn' : 'done', true));
      out.appendChild(sec('In the inventory only', b.invOnly.length ? 'Not on the list and not in Square: count them, then put them on the list or take them off the inventory.' : 'None.', b.invOnly.map(function (e) {
        var oh = onHandNow(e.it);
        return row(h('button', { type: 'button', cls: 'iv-pastlink', text: showName(e.it), on: { click: function () { editItem(e.it); } } }), oh ? oh.n + ' on hand (' + dayLabel(oh.d) + ')' : 'never counted');
      }), b.invOnly.length ? 'warn' : 'done', true));
      out.appendChild(sec('Matched everywhere', all3.length + ' wine' + (all3.length === 1 ? ' is' : 's are') + ' in the inventory, on the list and in Square.', all3.map(function (e) {
        return row(e.names[0], 'Square: ' + e.sq.map(function (q) { return q.name; }).join(', ') + (e.sq.some(function (q) { return q.said === 'yes'; }) ? ' (you matched it)' : ''), [unmatch(e)]);
      }), 'done', false));
    }
    function answer(q, e) {
      memo[q.name.toLowerCase()] = e.key; remember();
      if (e.it) {   // tie the Square name to the inventory item for Product sales too
        var ups = q.vars.map(function (v) { return { key: (q.cat + '|' + q.name + '|' + (v.v || 'Regular')).toLowerCase(), kind: 'inv', ref: e.it.id, updated_at: new Date().toISOString() }; });
        sb().from('sales_item_links').upsert(ups, { onConflict: 'key' }).then(function () {}, function () {});
        S.links[q.name.toLowerCase()] = e.it.id;
      }
      paint();
    }
    function pick(q) {   // match a Square-only item by hand
      var sel = h('select', { cls: 'iv-sqpick', 'aria-label': 'Match ' + q.name + ' to a wine' }, [h('option', { value: '', text: 'Same as…' })].concat(R.ents.slice().sort(function (a, c) { return a.names[0].localeCompare(c.names[0]); }).map(function (e) { return h('option', { value: e.key, text: e.names[0] + (e.it ? '' : ' (list only)') }); })));
      sel.addEventListener('change', function () { var e = R.ents.filter(function (x) { return x.key === sel.value; })[0]; if (e) answer(q, e); });
      return sel;
    }
    function unmatch(e) {
      var mine = e.sq.filter(function (q) { return q.said === 'yes' || q.said === 'link'; });
      if (!mine.length) return null;
      return h('button', { type: 'button', cls: 'ed-btn small ghost', text: 'Not the same', on: { click: function () { mine.forEach(function (q) { memo[q.name.toLowerCase()] = 'none'; delete S.links[q.name.toLowerCase()]; }); remember(); paint(); } } });
    }
    function row(name, sub, acts) {
      return h('div', { cls: 'iv-needrow' }, [h('div', null, [typeof name === 'string' ? h('b', { cls: 'iv-sqname', text: name }) : name, sub ? h('small', { text: sub }) : null]), acts && acts.filter(Boolean).length ? h('div', { cls: 'iv-needact' }, acts) : null]);
    }
    function sec(title, sub, kids, cls, open) {
      var d = h('details', { cls: 'iv-sqsec ' + (cls || '') }, [h('summary', null, [h('b', { text: title }), h('span', { cls: 'iv-sqn', text: String(kids.length) }), h('small', { text: sub })]), h('div', { cls: 'iv-needrows' }, kids)]);
      if (open && kids.length) d.open = true;
      return d;
    }
    function printTodo() {
      if (!R) return; var b = R.b, esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
      var arch = b.sqOnly.filter(function (q) { return S.ticks[q.name]; });
      var part = function (t, rows) { return rows.length ? '<h2>' + esc(t) + ' <span>(' + rows.length + ')</span></h2><ul>' + rows.map(function (r) { return '<li><i></i>' + r + '</li>'; }).join('') + '</ul>' : ''; };
      var html = '<!doctype html><html><head><meta charset="utf-8"><title>Square wine to-do</title><style>body{font:13px/1.4 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;margin:28px;color:#222}h1{font-size:20px;margin:0 0 4px}p{color:#666;margin:0 0 14px}h2{font-size:15px;margin:18px 0 6px;border-bottom:1px solid #ccc;padding-bottom:3px}h2 span{color:#888;font-weight:400}ul{list-style:none;padding:0;margin:0}li{padding:4px 0 4px 24px;position:relative;border-bottom:1px solid #eee;break-inside:avoid}li i{position:absolute;left:2px;top:6px;width:12px;height:12px;border:1.5px solid #555;border-radius:2px}small{color:#777}</style></head><body>' +
        '<h1>Square wine to-do</h1><p>Eden · ' + esc(dayLabel(iso(new Date()))) + ' · archive old wines (don’t delete them, so their sales history stays)</p>' +
        part('Archive in Square', arch.map(function (q) { var d = lastSold(q); return esc(q.name) + ' <small>' + esc([q.cat, S.soldOk ? (d ? 'last sold ' + dayLabel(d) : 'no sales in a year') : ''].filter(Boolean).join(' · ')) + '</small>'; })) +
        part('Add to Square', b.noSq.map(function (e) { return esc(e.names[0]) + ' <small>' + esc(fmtP(prices(e))) + '</small>'; })) +
        part('Fix the price in Square', b.price.map(function (e) { return esc(e.sq.map(function (q) { return q.name; }).join(', ')) + ' <small>list: ' + esc(fmtP(prices(e))) + ' · Square now: ' + esc(fmtP(sqPrices(e))) + '</small>'; })) +
        part('Decide: back on the list, or sell through', b.noMenu.map(function (e) { var oh = onHandNow(e.it); return esc(showName(e.it)) + ' <small>' + esc(oh ? oh.n + ' on hand' : 'never counted') + '</small>'; })) +
        part('Add to the inventory', b.noInv.map(function (e) { return esc(e.names[0]); })) +
        part('In the inventory only: count, then keep or remove', b.invOnly.map(function (e) { return esc(showName(e.it)); })) +
        '<script>window.onload=function(){setTimeout(function(){window.print()},250)}<\/script></body></html>';
      var w = window.open('', '_blank'); if (!w) { status('Allow pop-ups to print the to-do list.', 'err'); return; }
      w.document.open(); w.document.write(html); w.document.close();
    }
  }
  function wineCheck() {
    flush();
    var rows = I.counts.filter(function (c) { return c.category === 'bev' && c.counts && Object.keys(c.counts).length; })
      .sort(function (a, b) { return a.count_date < b.count_date ? 1 : -1; });
    if (!rows.length) { status('There’s no saved beverage inventory to check against.', 'err'); return; }
    var pickRow = rows.filter(isDone)[0] || rows[0];
    var sel = h('select', { 'aria-label': 'Inventory to check against' }, rows.slice(0, 24).map(function (r) { return h('option', { value: r.id, text: dayLabel(r.count_date) + ' · ' + Object.keys(r.counts).length + ' counted' + (isDone(r) ? '' : ' (in progress)') }); }));
    sel.value = pickRow.id;
    var info = h('p', { cls: 'sc-sub' }), delBox = h('div', { cls: 'iv-cleanlist' }), resBox = h('div', { cls: 'iv-restore' }), msg = h('p', { cls: 'sc-msg', role: 'status' });
    var go = h('button', { type: 'button', cls: 'ed-btn', text: 'Apply' });
    var extra = { sales: [], builds: [] };
    Promise.all([
      sb().from('sales_item_links').select('key,kind,ref').eq('kind', 'inv').then(function (r) { return r.error ? [] : r.data || []; }, function () { return []; }),
      sb().from('cocktail_builds').select('name,ingredients').then(function (r) { return r.error ? [] : r.data || []; }, function () { return []; })
    ]).then(function (res) { extra.sales = res[0]; extra.builds = res[1]; paint(); });
    var WSEC = ['Sparkling wine', 'White wine', 'Rosé', 'Red wine', 'Dessert wine'];
    function clues(id) {
      var c = { names: [], vendor: '', cost: null, ml: null, per: null };
      (I.invoices || []).slice().sort(function (a, b) { return a.invoice_date < b.invoice_date ? 1 : -1; }).forEach(function (v) {
        (v.lines || []).forEach(function (L) { if (L && L.item_id === id) { if (L.description) c.names.push(L.description); if (!c.vendor && v.vendor) c.vendor = v.vendor; if (c.cost == null && L.new_cost != null) c.cost = +L.new_cost; if (!c.ml && L.bottle_ml) c.ml = L.bottle_ml; } });
      });
      extra.sales.forEach(function (l) { if (l.ref === id) { var parts = String(l.key || '').split('|'); if (parts[1]) c.names.push(parts[1].replace(/\b\w/g, function (x) { return x.toUpperCase(); }) + (parts[2] && parts[2] !== 'regular' ? ' (' + parts[2] + ')' : '')); } });
      extra.builds.forEach(function (b) { (b.ingredients || []).forEach(function (g) { if (g && g.inv_id === id && g.item) c.names.push(g.item); }); });
      c.names = uniq(c.names);
      return c;
    }
    function guessSec(t) { t = String(t || '').toLowerCase(); return /spark|brut|cava|prosecco|champagne|cr[eé]mant|p[eé]t|fizz/.test(t) ? 'Sparkling wine' : /ros[eé]/.test(t) ? 'Rosé' : /port|sauternes|ice ?wine|late harvest|dessert/.test(t) ? 'Dessert wine' : /riesling|chardonnay|sauvignon blanc|pinot (gris|grigio|blanc)|gr[uü]ner|albari|chenin|white|blanc\b|viognier|gew[uü]rz|muscadet|vermentino|sancerre|chablis/.test(t) ? 'White wine' : 'Red wine'; }
    function paint() {
      var row = rows.filter(function (r) { return r.id === sel.value; })[0]; if (!row) return;
      var counted = row.counts, d = row.count_date;
      var wines = I.items.filter(function (it) { return it.category === 'bev' && subOf(it) === 'wine'; });
      // every wine without a count in that inventory is listed; all are ticked except a new vintage still waiting to take over
      var gone = wines.filter(function (it) { return !(counted[it.id] != null && counted[it.id] !== ''); }), kept = gone.filter(function (it) { return it.replaces; });
      gone.sort(function (a, b) { return showName(a).localeCompare(showName(b), undefined, { sensitivity: 'base' }); });
      var have = {}; I.items.forEach(function (it) { have[it.id] = 1; });
      var orphans = Object.keys(counted).filter(function (id) { return !have[id] && counted[id] != null && counted[id] !== ''; });
      info.textContent = 'Checking against the ' + dayLabel(d) + ' beverage inventory: ' + wines.length + ' wines in the inventory now. ' +
        (gone.length ? gone.length + (gone.length === 1 ? ' wine has' : ' wines have') + ' no count in it' + (kept.length ? '; ' + (gone.length - kept.length) + ' are ticked to delete, and ' + kept.length + (kept.length === 1 ? ' new vintage waiting to take over is' : ' new vintages waiting to take over are') + ' unticked' : ', all ticked to delete') + '.' : 'Every wine had a count.') +
        (orphans.length ? ' ' + orphans.length + ' counted item' + (orphans.length === 1 ? ' was' : 's were') + ' deleted since, and can be put back.' : ' Nothing counted in it has been deleted.');
      delBox.innerHTML = '';
      gone.forEach(function (it) {
        var waiting = !!it.replaces, added = it.created_at && String(it.created_at).slice(0, 10) > d ? String(it.created_at).slice(0, 10) : '';
        var cb = h('input', { type: 'checkbox', 'data-id': it.id }); cb.checked = !waiting; cb.addEventListener('change', btn);
        delBox.appendChild(h('label', { cls: 'iv-cleanrow' }, [cb, h('span', null, [h('b', { text: showName(it) }), h('small', { text: [it.section, it.vendor, hasCost(it) ? money(+it.cost) : '',
          waiting ? 'new vintage waiting to take over' : '', added ? 'added ' + shortDay(added) + ', after the count' : ''].filter(Boolean).join(' · ') })])]));
      });
      delBox.hidden = !gone.length;
      resBox.innerHTML = '';
      orphans.forEach(function (id) {
        var c = clues(id), nm = c.names[0] || '';
        var cb = h('input', { type: 'checkbox', 'data-oid': id }); cb.checked = true; cb.addEventListener('change', btn);
        var name = h('input', { type: 'text', value: nm, placeholder: 'Name this wine (we couldn’t find its name)', 'aria-label': 'Name' });
        var sec = h('select', { 'aria-label': 'Section' }, WSEC.concat(['Not a wine (other beverage)']).map(function (x) { return h('option', { value: x, text: x }); })); sec.value = guessSec(nm);
        var vend = vendSuggest(h('input', { type: 'text', value: c.vendor, placeholder: 'Vendor', 'aria-label': 'Vendor' }));
        name.addEventListener('input', btn);
        var r = h('div', { cls: 'iv-resrow' }, [h('label', { cls: 'iv-rescheck' }, [cb, h('span', { text: 'Put back · counted ' + qty(+counted[id]) + ' on ' + shortDay(d) })]),
          h('div', { cls: 'sc-row2' }, [lbl('Name', name), lbl('Section', sec)]), h('div', { cls: 'sc-row2' }, [lbl('Vendor', vend), h('p', { cls: 'sc-sub', text: (c.names.length > 1 ? 'Also called: ' + c.names.slice(1, 4).join(' · ') + '. ' : '') + (c.cost != null ? 'Last invoice cost ' + money(c.cost) + '.' : 'No invoice cost found.') })])]);
        r._get = function () { return { on: cb.checked, id: id, name: name.value.trim(), sec: sec.value, vendor: vend.value.trim(), cost: c.cost, ml: c.ml }; };
        resBox.appendChild(r);
      });
      resBox.hidden = !orphans.length;
      btn();
    }
    function picks() { return { del: [].slice.call(delBox.querySelectorAll('input:checked')).map(function (x) { return x.getAttribute('data-id'); }), res: [].slice.call(resBox.children).map(function (r) { return r._get(); }).filter(function (x) { return x.on; }) }; }
    function btn() {
      var p = picks(), parts = [];
      if (p.del.length) parts.push('delete ' + p.del.length); if (p.res.length) parts.push('put back ' + p.res.length);
      go.disabled = !parts.length || p.res.some(function (x) { return !x.name; });
      go.textContent = parts.length ? parts.join(', ').replace(/^./, function (x) { return x.toUpperCase(); }) : 'Nothing to change';
      msg.textContent = p.res.some(function (x) { return !x.name; }) ? 'Give each wine you’re putting back a name (or untick it).' : '';
    }
    go.addEventListener('click', function () {
      var p = picks(); if (!p.del.length && !p.res.length) return;
      if (p.del.length && !confirm('Delete ' + p.del.length + ' wine' + (p.del.length === 1 ? '' : 's') + ' that weren’t counted? This can’t be undone.')) return;
      go.disabled = true; msg.textContent = 'Saving…';
      var back = p.res.map(function (x) {
        var wine = x.sec !== 'Not a wine (other beverage)';
        return { id: x.id, category: 'bev', section: wine ? x.sec : 'Specialty', name: x.name, unit: 'bottle', pack: x.ml ? x.ml + 'ml' : '750ml', vendor: x.vendor, par: null, cost: x.cost, sort: 0, active: true };
      });
      var jobs = [];
      if (back.length) jobs.push(saveItems(back));
      for (var i = 0; i < p.del.length; i += 100) jobs.push(sb().from('inventory_items').delete().in('id', p.del.slice(i, i + 100)).then(function (r) { if (r.error) throw r.error; }));
      Promise.all(jobs).then(function () {
        var del = {}; p.del.forEach(function (x) { del[x] = 1; });
        I.items = I.items.filter(function (x) { return !del[x.id]; }).concat(back);
        m.close(); render();
        status([p.del.length ? 'Deleted ' + p.del.length + ' uncounted wine' + (p.del.length === 1 ? '' : 's') : '', back.length ? 'put back ' + back.length + ' (their counts are reconnected)' : ''].filter(Boolean).join(' and ') + '.', 'ok');
      }, function (e) { go.disabled = false; msg.textContent = isPerm(e) ? 'Your role can’t change the inventory.' : 'Couldn’t save: ' + ((e && e.message) || 'check your connection') + '.'; });
    });
    sel.addEventListener('change', paint);
    var m = modal('Check wines against the last inventory', [lbl('Check against the inventory of', sel), info,
      h('div', { cls: 'iv-vendtools' }, [h('button', { type: 'button', cls: 'ed-btn small', text: 'Tick all', on: { click: function () { [].forEach.call(delBox.querySelectorAll('input'), function (x) { x.checked = true; }); btn(); } } }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Untick all', on: { click: function () { [].forEach.call(delBox.querySelectorAll('input'), function (x) { x.checked = false; }); btn(); } } })]),
      h('h3', { cls: 'iv-vendgh', text: 'No count: delete' }), delBox,
      h('h3', { cls: 'iv-vendgh', text: 'Counted, then deleted: put back' }), resBox, msg],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), go]);
    paint();
  }
  function cleanupWines() {
    flush();
    var mon = h('input', { type: 'month', value: '2026-11', 'aria-label': 'Month' }), info = h('p', { cls: 'sc-sub' }), list = h('div', { cls: 'iv-cleanlist' });
    var go = h('button', { type: 'button', cls: 'ed-btn danger', text: 'Delete' });
    var wines = I.items.filter(function (it) { return it.category === 'bev' && subOf(it) === 'wine'; });
    function paint() {
      list.innerHTML = ''; var m0 = mon.value;
      var rows = I.counts.filter(function (c) { return c.category === 'bev' && String(c.count_date).slice(0, 7) === m0 && c.counts && Object.keys(c.counts).length; });
      if (!rows.length) { info.textContent = 'There’s no beverage count in that month, so every wine would look uncounted. Pick a month with a beverage count.'; go.disabled = true; go.textContent = 'Delete'; return; }
      var counted = {}; rows.forEach(function (r) { Object.keys(r.counts).forEach(function (k) { if (r.counts[k] != null && r.counts[k] !== '') counted[k] = 1; }); });
      var gone = wines.filter(function (it) { return !counted[it.id]; }).sort(function (a, b) { return String(a.section).localeCompare(b.section) || String(a.name).localeCompare(b.name); });
      info.textContent = wines.length + ' wines in the inventory; ' + (wines.length - gone.length) + ' were counted in ' + rows.map(function (r) { return dayLabel(r.count_date); }).join(' and ') + '. ' +
        (gone.length ? 'These ' + gone.length + ' weren’t. Untick any you want to keep.' : 'Every wine was counted, so there’s nothing to delete.');
      gone.forEach(function (it) {
        var cb = h('input', { type: 'checkbox', 'data-id': it.id }); cb.checked = true; cb.addEventListener('change', count);
        list.appendChild(h('label', { cls: 'iv-cleanrow' }, [cb, h('span', null, [h('b', { text: showName(it) }), h('small', { text: [it.section, it.vendor].filter(Boolean).join(' · ') })])]));
      });
      count();
    }
    function picked() { return [].slice.call(list.querySelectorAll('input:checked')).map(function (x) { return x.getAttribute('data-id'); }); }
    function count() { var n = picked().length; go.disabled = !n; go.textContent = n ? 'Delete ' + n + ' wine' + (n === 1 ? '' : 's') : 'Delete'; }
    go.addEventListener('click', function () {
      var ids = picked(); if (!ids.length) return;
      if (!confirm('Delete ' + ids.length + ' wine' + (ids.length === 1 ? '' : 's') + ' from the beverage inventory? This can’t be undone. Their past counts are kept but won’t show.')) return;
      go.disabled = true; go.textContent = 'Deleting…';
      var chunks = []; for (var i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
      Promise.all(chunks.map(function (c) { return sb().from('inventory_items').delete().in('id', c); })).then(function (res) {
        var err = res.filter(function (r) { return r.error; })[0];
        if (err) { go.disabled = false; count(); info.textContent = isPerm(err.error) ? 'Your role can’t change the inventory.' : 'Couldn’t delete them: ' + err.error.message; return; }
        var del = {}; ids.forEach(function (x) { del[x] = 1; });
        I.items = I.items.filter(function (x) { return !del[x.id]; });
        m.close(); render(); status('Deleted ' + ids.length + ' wine' + (ids.length === 1 ? '' : 's') + ' that weren’t counted.', 'ok');
      }, function () { go.disabled = false; count(); info.textContent = 'Couldn’t delete them. Check your connection and try again.'; });
    });
    mon.addEventListener('change', paint);
    var m = modal('Remove wines that weren’t counted', [lbl('Not counted in', mon), info, list],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), go]);
    paint();
  }
  function removeItem(it) {
    if (!confirm('Remove “' + showName(it) + '” from the ' + catOf(it.category).label.toLowerCase() + ' inventory? Past counts for it are kept but won’t show.')) return;
    sb().from('inventory_items').delete().eq('id', it.id).then(function (r) {
      if (r.error) { status(isPerm(r.error) ? 'Your role can’t change the inventory.' : 'Couldn’t remove it. Try again.', 'err'); return; }
      I.items = I.items.filter(function (x) { return x.id !== it.id; }); status('Removed ' + showName(it) + '.', 'ok'); render();
    });
  }

  window.EdenInventory = {
    saveNow: function () { return I.pending || I.saving ? saveNow() : Promise.resolve(); },
    show: function (ctx) {
      I.ctx = ctx; I.el = ctx.el;
      var pc = FROM_SLUG[ctx.sub || ''];
      if (pc && pc !== I.cat) { flush(); I.filter = ''; }
      I.page = pc ? 'cat' : (ctx.sub === 'wine-match' || ctx.arg === 'wine-match') ? 'winematch' : 'overview'; if (pc) I.cat = pc;
      if (ctx.arg && /^drive/.test(ctx.arg) && window.EdenInvoiceScan) { var arg = ctx.arg; setTimeout(function () { window.EdenInvoiceScan.handleArg(scanApi(), arg); }, 0); }
      var openIt = function () {
        if (I.page !== 'cat') return Promise.resolve();
        return mergeOpen(I.cat).then(function () { if (I.wantDate) { I.date = I.wantDate; I.wantDate = null; I.lastOpenCat = pc; return; } var o = openRows(I.cat)[0]; if (o && (pc !== I.lastOpenCat || !countRow() || !Object.keys(countRow().counts || {}).length)) I.date = o.count_date; I.lastOpenCat = pc; });
      };
      // asked to open one item (from Menu costs): its editor, on its own category's page
      var editWanted = function () {
        var id = null; try { id = sessionStorage.getItem('eden-inv-open'); sessionStorage.removeItem('eden-inv-open'); } catch (e) {}
        var it = id && (I.items || []).filter(function (x) { return x.id === id; })[0];
        if (it) setTimeout(function () { editItem(it); }, 0);
      };
      if (!I.loaded && !I.loading) { render(); load().then(openIt).then(render).then(editWanted); } else openIt().then(render).then(editWanted);
    },
    openItem: function (id, category) {   // go to an inventory item's editor
      try { sessionStorage.setItem('eden-inv-open', id); } catch (e) {}
      var to = '#inventory/' + (SLUG[category] || 'beverages');
      if (location.hash === to && I.el && !I.el.hidden) { var it = (I.items || []).filter(function (x) { return x.id === id; })[0]; try { sessionStorage.removeItem('eden-inv-open'); } catch (e) {} if (it) editItem(it); }
      else location.hash = to;
    },
    refresh: function () { if (I.el && !I.el.hidden) render(); },
    // from Financials → Product sales: open the monthly count (loading the inventory first if this page hasn't been opened)
    enterCount: function () { (I.loaded ? Promise.resolve() : load()).then(function () { monthlyStart(); }); },
    orderQty: function (it, need) { return orderQty(it, need); },
    // from Financials → Invoices: the scanner's hand-off (loading the inventory first), with done() calling back there
    scanApi: function (onDone, ctx) {
      if (!I.ctx && ctx) I.ctx = ctx;
      return (I.loaded ? Promise.resolve() : load()).then(function () {
        var api = scanApi(), d0 = api.done;
        api.done = function () { if (I.el && !I.el.hidden) d0(); if (onDone) onDone(); };
        return api;
      });
    },
    _test: { I: I, catItems: catItems, scanInvoice: function () { scanInvoice(); } }
  };
})();

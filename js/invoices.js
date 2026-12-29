/* Eden staff site: Financials → Invoices.
 * Every bill in one list to check off when it's paid:
 *  - inventory invoices (scanned here or in Inventory: lines go into the inventory's prices and cost of goods),
 *  - bills that aren't for the inventory (utilities, repairs, linen…), scanned or typed in,
 *  - purchases with no invoice (Amazon, a store run),
 *  - automatic payments from the bank account (rent, insurance…), which come on their own day and count as paid.
 * Each is put in the chart of accounts (EdenAcct, js/fin-accounts.js): cost of goods (food, beverage, paper) or an
 * expense. Overview and Profit and loss add them up from there.
 * Data: inventory_invoices (+ account, due/paid columns), fin_bills, fin_autopay, fin_accounts (supabase/invoices-page.sql).
 */
(function () {
  'use strict';
  var V = { el: null, ctx: null, inv: [], itemCat: {}, itemName: {}, loading: false, loaded: false, err: '',
    show: 'unpaid', month: '', acct: '', kind: '', q: '', paidCols: true };
  var METHODS = ['Check', 'Bank account (ACH)', 'Credit card', 'Debit card', 'Cash', 'Amazon account', 'Vendor portal', 'Other'];
  var KIND = { inv: 'Inventory', bill: 'Bill', purchase: 'Purchase', auto: 'Automatic' };
  var SETUP = 'One-time setup: run supabase/invoices-page.sql in Supabase (SQL Editor → New query → paste → Run).';
  try { var sv = JSON.parse(localStorage.getItem('eden-invoices') || '{}'); if (sv.show) V.show = sv.show; } catch (e) {}
  function remember() { try { localStorage.setItem('eden-invoices', JSON.stringify({ show: V.show })); } catch (e) {} }

  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { e.addEventListener(ev, v[ev]); });
      else if (k === 'value') e.value = v; else if (k === 'checked') e.checked = !!v;
      else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function A() { return window.EdenAcct; }
  function sb() { return V.ctx.sb; }
  function status(m, k) { if (V.ctx && V.ctx.status) V.ctx.status(m, k); }
  function r2(n) { return Math.round((+n || 0) * 100) / 100; }
  function money(n) { n = r2(n); return (n < 0 ? '−$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function num(v) { if (v === '' || v == null) return null; var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isFinite(n) ? n : null; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function today() { return iso(new Date()); }
  function addDays(s, n) { var d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return iso(d); }
  function dl(s) { return s ? new Date(s + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: s.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' }) : ''; }
  function isMissing(e) { return e && (e.code === 'PGRST205' || e.code === '42P01' || e.code === 'PGRST204' || e.code === '42703' || /schema cache|does not exist|could not find/i.test(e.message || '')); }
  function errText(e) { return isMissing(e) ? SETUP : (e && e.message) || String(e); }
  function modal(title, body, foot, wide) {
    var back = h('div', { cls: 'sc-modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true' });
    var card = h('div', { cls: 'sc-card iv-card' }, [h('div', { cls: 'sc-card-h' }, [h('h2', { text: title }), h('button', { type: 'button', cls: 'sc-x', 'aria-label': 'Close', text: '✕', on: { click: close } })]), h('div', { cls: 'sc-card-b' }, body), foot ? h('div', { cls: 'sc-card-f' }, foot) : null]);
    back.appendChild(card);
    function close() { back.remove(); document.removeEventListener('keydown', esc); }
    function esc(ev) { if (ev.key === 'Escape') close(); }
    back.addEventListener('mousedown', function (ev) { if (ev.target === back) close(); });
    document.addEventListener('keydown', esc); document.body.appendChild(back);
    return { el: back, close: close };
  }
  function field(label, input, cls) { return h('label', { cls: 'iv-f' + (cls ? ' ' + cls : '') }, [h('span', { text: label }), input]); }
  function acctSelect(cur, first) {
    var groups = {}; A().C.list.forEach(function (a) { if (a.active === false && a.id !== cur) return; (groups[a.grp] = groups[a.grp] || []).push(a); });
    var sel = h('select', null, (first ? [h('option', { value: '', text: first })] : []).concat(['food', 'bev', 'paper', 'expense'].filter(function (g) { return groups[g]; }).map(function (g) {
      return h('optgroup', { label: g === 'expense' ? 'Expenses' : 'Cost of goods' }, groups[g].map(function (a) { return h('option', { value: a.id, text: a.name }); }));
    })));
    sel.value = cur || ''; return sel;
  }
  function methodSelect(cur) {
    var sel = h('select', null, [h('option', { value: '', text: '—' })].concat(METHODS.map(function (m) { return h('option', { value: m, text: m }); })));
    if (cur && METHODS.indexOf(cur) < 0) sel.appendChild(h('option', { value: cur, text: cur }));
    sel.value = cur || ''; return sel;
  }
  function lastMethod(vendor) {   // how this vendor was paid last time
    var v = String(vendor || '').toLowerCase(), best = null;
    entries().forEach(function (x) { if (x.paid && x.method && x.kind !== 'auto' && String(x.vendor).toLowerCase() === v && (!best || x.paid > best.paid)) best = x; });
    return best ? best.method : '';
  }

  /* ---------- data ---------- */
  function load() {
    V.loading = true; paint();
    var since = addDays(today(), -760);
    return Promise.all([
      sb().from('inventory_invoices').select('*').gte('invoice_date', since).order('invoice_date', { ascending: false }).limit(5000),
      sb().from('inventory_items').select('id,name,category'),
      A().load(sb(), since)
    ]).then(function (r) {
      V.loading = false; V.loaded = true; V.err = r[0].error ? errText(r[0].error) : (A().C.err || '');
      V.inv = r[0].error ? [] : (r[0].data || []);
      V.itemCat = {}; V.itemName = {}; (r[1].data || []).forEach(function (x) { V.itemCat[x.id] = x.category; V.itemName[x.id] = x.name; });
      V.paidCols = !V.inv.length || 'paid_at' in V.inv[0];
      paint();
    }, function (e) { V.loading = false; V.err = errText(e); paint(); });
  }
  // everything, as one kind of row: {kind, id, vendor, no, date, due, total, by, paid, method, ref, note, row}
  function entries() {
    var out = [], Ac = A();
    V.inv.forEach(function (v) {
      var s = Ac.splitInvoice(v, V.itemCat);
      out.push({ kind: 'inv', id: v.id, vendor: v.vendor || 'Unknown vendor', no: v.invoice_no || '', date: v.invoice_date || (v.created_at || '').slice(0, 10), due: v.due_date || '', total: s.total, by: s.by,
        paid: v.paid_at || '', method: v.paid_method || '', ref: v.paid_ref || '', note: v.note || '', row: v });
    });
    Ac.C.bills.forEach(function (b) {
      var s = Ac.splitBill(b);
      out.push({ kind: b.kind === 'purchase' ? 'purchase' : 'bill', id: b.id, vendor: b.vendor || '', no: b.invoice_no || '', date: b.bill_date, due: b.due_date || '', total: s.total, by: s.by,
        paid: b.paid_at || '', method: b.paid_method || '', ref: b.paid_ref || '', note: b.note || '', row: b });
    });
    var t = today();
    Ac.occurrences(addDays(t, -400), addDays(t, 35)).forEach(function (o) {
      var g = {}; g[Ac.C.byId[o.ap.account] ? o.ap.account : 'other'] = o.amount;
      out.push({ kind: 'auto', id: (o.ap.id || 'ap') + '|' + o.date, vendor: o.ap.vendor, no: '', date: o.date, due: o.date, total: o.amount, by: g,
        paid: o.date <= t ? o.date : '', method: o.ap.method || 'Bank account', ref: '', note: o.ap.note || '', ap: o.ap, set: o.set });
    });
    return out;
  }
  function accText(by) {
    var ks = Object.keys(by).filter(function (k) { return by[k]; }).sort(function (a, b) { return by[b] - by[a]; });
    if (!ks.length) return '—';
    return A().acct(ks[0]).name + (ks.length > 1 ? ' + ' + (ks.length - 1) + ' more' : '');
  }

  /* ---------- the page ---------- */
  function paint() {
    var el = V.el; if (!el) return; el.innerHTML = '';
    V.mode = (/^#financials\/invoices\/(reconcile|accounts)/.exec(location.hash) || [])[1] || '';
    if (V.mode === 'reconcile' && window.EdenBankRec) { if (V.loading && !V.loaded) { el.appendChild(h('p', { cls: 'an-sub', text: 'Loading…' })); return; } window.EdenBankRec.paint(el, API); return; }
    if (V.mode === 'accounts') { if (V.loading && !V.loaded) { el.appendChild(h('p', { cls: 'an-sub', text: 'Loading…' })); return; } chartPage(el); return; }
    var tools = h('div', { cls: 'iv-tools' }, [
      h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Scan invoice', on: { click: scan } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: '+ Bill', title: 'A bill that isn’t for the inventory: utilities, repairs, linen…', on: { click: function () { editBill(null, 'bill'); } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: '+ Purchase (no invoice)', title: 'Amazon, a store run, anything paid without an invoice', on: { click: function () { editBill(null, 'purchase'); } } }),
      h('span', { cls: 'iv-sp' }),
      h('a', { cls: 'ed-btn small', href: '#financials/invoices/reconcile', text: 'Reconcile bank account' }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Automatic payments', on: { click: autopayList } }),
      h('a', { cls: 'ed-btn small', href: '#financials/invoices/accounts', text: 'Chart of accounts' })
    ]);
    el.appendChild(h('p', { cls: 'an-sub', text: 'Every invoice, bill and purchase, to check off when it’s paid. Each goes to an account: cost of goods (food, beverage, paper) or an expense. Overview and Profit and loss add them up from here.' }));
    el.appendChild(tools);
    if (V.err) el.appendChild(h('p', { cls: 'pr-err', role: 'alert', text: V.err }));
    if (A() && (!A().C.billsOn || !A().C.autoOn || !V.paidCols) && V.loaded && V.err !== SETUP) el.appendChild(h('p', { cls: 'pr-err', text: SETUP + ' Until then the list shows inventory invoices, and paid check-offs, bills, purchases and automatic payments can’t be saved.' }));
    if (V.loading && !V.loaded) { el.appendChild(h('p', { cls: 'an-sub', text: 'Loading…' })); return; }
    var all = entries(), t = today(), mon = t.slice(0, 7);
    // tiles
    var unpaid = all.filter(function (x) { return !x.paid && x.kind !== 'auto'; }), over = unpaid.filter(function (x) { return x.due && x.due < t; });
    var paidMon = all.filter(function (x) { return x.paid && x.paid.slice(0, 7) === mon; });
    var spentMon = all.filter(function (x) { return x.date.slice(0, 7) === mon && (x.kind !== 'auto' || x.date <= t); });
    var cogsMon = 0, expMon = 0; spentMon.forEach(function (x) { Object.keys(x.by).forEach(function (k) { if (A().isCogs(k)) cogsMon += x.by[k]; else expMon += x.by[k]; }); });
    var sum = function (l) { return l.reduce(function (a, x) { return a + x.total; }, 0); };
    var tile = function (t1, v, s, cls) { return h('div', { cls: 'ps-kpi' + (cls ? ' ' + cls : '') }, [h('small', { text: t1 }), h('b', { text: v }), h('span', { text: s })]); };
    el.appendChild(h('div', { cls: 'ps-kpis iv-kpis' }, [
      tile('Unpaid', money(sum(unpaid)), unpaid.length + (unpaid.length === 1 ? ' invoice' : ' invoices')),
      tile('Past due', money(sum(over)), over.length ? over.length + ' past their due date' : 'nothing past due', over.length ? 'pl-neg' : ''),
      tile('Paid this month', money(sum(paidMon)), paidMon.length + ' payments, automatic ones included'),
      tile('Bought this month', money(cogsMon + expMon), money(cogsMon) + ' cost of goods · ' + money(expMon) + ' expenses')
    ]));
    // filters
    var seg = h('div', { cls: 'fn-range', role: 'group', 'aria-label': 'Show' }, [['unpaid', 'Unpaid'], ['paid', 'Paid'], ['all', 'All']].map(function (o) {
      return h('button', { type: 'button', cls: 'fn-rbtn', 'aria-pressed': V.show === o[0] ? 'true' : 'false', text: o[1], on: { click: function () { V.show = o[0]; remember(); paint(); } } });
    }));
    var months = []; for (var i = 0; i < 24; i++) { var d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); months.push(iso(d).slice(0, 7)); }
    var mSel = h('select', { 'aria-label': 'Month' }, [h('option', { value: '', text: 'Any month' })].concat(months.map(function (m) { return h('option', { value: m, text: new Date(m + '-15T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) }); })));
    mSel.value = V.month; mSel.addEventListener('change', function () { V.month = mSel.value; paint(); });
    var aSel = acctSelect(V.acct, 'Any account'); aSel.addEventListener('change', function () { V.acct = aSel.value; paint(); });
    var kSel = h('select', { 'aria-label': 'Kind' }, [['', 'Every kind'], ['inv', 'Inventory invoices'], ['bill', 'Bills'], ['purchase', 'Purchases (no invoice)'], ['auto', 'Automatic payments']].map(function (o) { return h('option', { value: o[0], text: o[1] }); }));
    kSel.value = V.kind; kSel.addEventListener('change', function () { V.kind = kSel.value; paint(); });
    var q = h('input', { type: 'search', placeholder: 'Find a vendor or invoice #', value: V.q, 'aria-label': 'Find' });
    var body = h('div', { cls: 'iv-list' });
    q.addEventListener('input', function () { V.q = q.value; drawList(body, all); });
    el.appendChild(h('div', { cls: 'iv-filters' }, [seg, mSel, aSel, kSel, q]));
    el.appendChild(body);
    drawList(body, all);
  }
  function drawList(body, all) {
    body.innerHTML = '';
    var t = today(), w = String(V.q || '').toLowerCase().trim();
    var rows = all.filter(function (x) {
      if (V.show === 'unpaid' && (x.paid || x.kind === 'auto' && x.date <= t)) return false;
      if (V.show === 'paid' && !x.paid) return false;
      if (V.show !== 'unpaid' && x.kind === 'auto' && x.date > t && V.show === 'paid') return false;
      if (V.month && x.date.slice(0, 7) !== V.month) return false;
      if (V.acct && !x.by[V.acct]) return false;
      if (V.kind && x.kind !== V.kind) return false;
      if (w && (x.vendor + ' ' + x.no + ' ' + x.note).toLowerCase().indexOf(w) < 0) return false;
      return true;
    });
    if (V.show === 'unpaid') rows.sort(function (a, b) { var A1 = a.due || a.date, B1 = b.due || b.date; return A1 < B1 ? -1 : A1 > B1 ? 1 : 0; });
    else rows.sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });
    if (!rows.length) { body.appendChild(h('p', { cls: 'an-sub iv-none', text: V.show === 'unpaid' ? 'Nothing unpaid' + (V.month || V.acct || V.kind || w ? ' that matches.' : '. Everything’s checked off.') : 'Nothing matches.' })); return; }
    var total = rows.reduce(function (a, x) { return a + x.total; }, 0);
    var tb = h('tbody', null, rows.map(function (x) {
      var overdue = !x.paid && x.due && x.due < t, auto = x.kind === 'auto';
      var cb = h('input', { type: 'checkbox', checked: !!x.paid, disabled: auto ? true : null, 'aria-label': (x.paid ? 'Paid: ' : 'Mark paid: ') + x.vendor + ' ' + money(x.total), title: auto ? 'Automatic payments count as paid on their day' : '' });
      cb.addEventListener('click', function (ev) { ev.stopPropagation(); });
      cb.addEventListener('change', function () { setPaid(x, cb.checked ? today() : null, cb.checked ? (x.method || lastMethod(x.vendor) || 'Check') : x.method); });
      var tr = h('tr', { cls: (x.paid ? 'iv-paid' : '') + (overdue ? ' iv-over' : ''), tabindex: '0' }, [
        h('td', { cls: 'iv-cb' }, cb),
        h('td', { text: dl(x.date) }),
        h('td', null, [h('b', { text: x.vendor || '—' }), h('span', { cls: 'iv-tag iv-' + x.kind, text: KIND[x.kind] })]),
        h('td', { cls: 'iv-no', text: x.no }),
        h('td', { cls: 'iv-acc', text: accText(x.by) }),
        h('td', { cls: overdue ? 'iv-due over' : 'iv-due', text: x.paid ? '' : x.due ? (overdue ? 'Past due ' : 'Due ') + dl(x.due) : '' }),
        h('td', { cls: 'r', text: money(x.total) }),
        h('td', { cls: 'iv-pd', text: x.paid ? (auto && x.date === x.paid ? 'Auto · ' : 'Paid ' + dl(x.paid) + ' · ') + (x.method || '') + (x.ref ? ' #' + x.ref : '') : '' })
      ]);
      var go = function () { if (x.kind === 'inv') editInv(x); else if (auto) editOcc(x); else editBill(x.row, x.kind); };
      tr.addEventListener('click', go); tr.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') go(); });
      return tr;
    }));
    body.appendChild(h('div', { cls: 'fn-tblw' }, h('table', { cls: 'fn-tbl iv-tbl' }, [
      h('thead', null, h('tr', null, ['Paid', 'Date', 'Vendor', 'Invoice #', 'Account', 'Due', 'Amount', ''].map(function (c, i) { return h('th', { cls: i === 6 ? 'r' : '', text: c }); }))),
      tb,
      h('tfoot', null, h('tr', null, [h('td', { colspan: '6', text: rows.length + (rows.length === 1 ? ' item' : ' items') }), h('td', { cls: 'r', text: money(total) }), h('td')]))
    ])));
  }

  /* ---------- paid ---------- */
  function setPaid(x, date, method) {
    var row = { paid_at: date, paid_method: date ? method || '' : '' };
    var tbl = x.kind === 'inv' ? 'inventory_invoices' : 'fin_bills';
    sb().from(tbl).update(row).eq('id', x.id).then(function (r) {
      if (r.error) { status(errText(r.error), 'err'); paint(); return; }
      Object.assign(x.row, row);
      status(date ? 'Marked paid: ' + x.vendor + ' ' + money(x.total) + '.' : 'Marked unpaid: ' + x.vendor + '.', 'ok');
      paint();
    }, function (e) { status(errText(e), 'err'); paint(); });
  }
  function paidBlock(x) {   // a "Paid" checkbox with its date, how and a reference
    var on = h('input', { type: 'checkbox', checked: !!(x && x.paid_at) });
    var date = h('input', { type: 'date', value: (x && x.paid_at) || today() });
    var how = methodSelect((x && x.paid_method) || (x && lastMethod(x.vendor)) || '');
    var ref = h('input', { type: 'text', value: (x && x.paid_ref) || '', placeholder: 'Check # or last 4' });
    var rest = h('div', { cls: 'iv-row' }, [field('Paid on', date), field('How', how), field('Reference', ref)]);
    var sync = function () { rest.hidden = !on.checked; }; on.addEventListener('change', sync); sync();
    return { el: h('div', { cls: 'iv-paidbox' }, [h('label', { cls: 'iv-chk' }, [on, ' Paid']), rest]),
      val: function () { return on.checked ? { paid_at: date.value || today(), paid_method: how.value, paid_ref: ref.value.trim() } : { paid_at: null, paid_method: '', paid_ref: '' }; } };
  }

  /* ---------- an inventory invoice: accounts for its lines, due date, paid ---------- */
  function editInv(x) {
    var v = x.row, Ac = A(), lines = (Array.isArray(v.lines) ? v.lines : []).map(function (L) { return Object.assign({}, L); });
    var no = h('input', { type: 'text', value: v.invoice_no || '' }), date = h('input', { type: 'date', value: v.invoice_date || '' }), due = h('input', { type: 'date', value: v.due_date || '' });
    var invAcct = acctSelect(v.account || '', 'With the rest of the invoice');
    var note = h('textarea', { rows: '2', placeholder: 'Optional' }); note.value = v.note || '';
    var pb = paidBlock(Object.assign({ vendor: v.vendor }, v));
    var breakdown = h('div', { cls: 'iv-break' }), linesBox = h('div');
    var cur = function () { return Object.assign({}, v, { lines: lines, account: invAcct.value }); };
    function drawBreak() {
      var s = Ac.splitInvoice(cur(), V.itemCat), ks = Object.keys(s.by).sort(function (a, b) { return s.by[b] - s.by[a]; });
      breakdown.innerHTML = '';
      breakdown.appendChild(h('b', { text: 'By account' }));
      breakdown.appendChild(h('ul', null, ks.map(function (k) { return h('li', null, [h('span', { text: Ac.acct(k).name + (Ac.isCogs(k) ? ' · cost of goods' : '') }), h('span', { text: money(s.by[k]) })]); }).concat([h('li', { cls: 'iv-btot' }, [h('span', { text: 'Invoice total' }), h('span', { text: money(s.total) })])])));
    }
    function drawLines() {
      linesBox.innerHTML = '';
      if (!lines.length && !(+v.fees_total)) { linesBox.appendChild(h('p', { cls: 'an-sub', text: 'No lines on this invoice: the whole total goes to the invoice’s account.' })); return; }
      var rows = lines.map(function (L) {
        var amt = +L.extended || (+L.unit_price || 0) * (+L.qty || 0);
        var la = Ac.lineAccount(cur(), Object.assign({}, L, { account: '' }), V.itemCat);
        var sel = acctSelect(L.account || '', (la.how === 'item' ? 'Inventory: ' : 'Auto: ') + Ac.acct(la.id).name);
        sel.addEventListener('change', function () { L.account = sel.value; drawBreak(); });
        return h('tr', null, [h('td', { text: L.description || L.code || '—' }), h('td', { cls: 'iv-it', text: L.item_id ? (V.itemName[L.item_id] || 'Inventory item') : '—' }), h('td', { cls: 'r', text: money(amt) }), h('td', null, sel)]);
      });
      if (+v.fees_total) rows.push(h('tr', { cls: 'iv-fee' }, [h('td', { text: 'Delivery & fuel charges' }), h('td', { text: '—' }), h('td', { cls: 'r', text: money(+v.fees_total) }), h('td', { text: Ac.acct('delivery').name })]));
      linesBox.appendChild(h('div', { cls: 'fn-tblw iv-lw' }, h('table', { cls: 'fn-tbl iv-lines' }, [h('thead', null, h('tr', null, ['Line', 'Inventory item', 'Amount', 'Account'].map(function (c, i) { return h('th', { cls: i === 2 ? 'r' : '', text: c }); }))), h('tbody', null, rows)])));
    }
    invAcct.addEventListener('change', function () { drawLines(); drawBreak(); });
    drawLines(); drawBreak();
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var save = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Save', on: { click: function () {
      var row = Object.assign({ invoice_no: no.value.trim(), invoice_date: date.value || v.invoice_date, due_date: due.value || null, account: invAcct.value, lines: lines, note: note.value.trim() }, pb.val());
      save.disabled = true;
      sb().from('inventory_invoices').update(row).eq('id', v.id).then(function (r) {
        save.disabled = false;
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        Object.assign(v, row); m.close(); status('Saved ' + (v.vendor || 'the invoice') + '.', 'ok'); paint();
      }, function (e) { save.disabled = false; msg.className = 'sc-msg err'; msg.textContent = errText(e); });
    } } });
    var m = modal((v.vendor || 'Invoice') + (v.invoice_no ? ' · #' + v.invoice_no : ''), [
      h('p', { cls: 'an-sub', text: 'From the inventory: lines tied to an inventory item go to its cost of goods. Change any line’s account here (supplies on a food order, say); prices in the inventory don’t change.' }),
      h('div', { cls: 'iv-row' }, [field('Invoice #', no), field('Invoice date', date), field('Due date', due)]),
      field('Account for lines not tied to an inventory item', invAcct),
      linesBox, breakdown, pb.el, field('Note', note), msg
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), save], true);
  }

  /* ---------- a bill or a purchase ---------- */
  function editBill(b, kind, pre) {
    var Ac = A(); b = b || null; pre = pre || {};
    var x = b || { kind: kind, vendor: pre.vendor != null ? pre.vendor : (kind === 'purchase' ? 'Amazon' : ''), invoice_no: pre.invoice_no || '', bill_date: pre.date || today(), due_date: null, total: pre.total == null ? '' : pre.total, account: pre.account || '', splits: [],
      paid_at: pre.paid_at !== undefined ? pre.paid_at : kind === 'purchase' ? today() : null, paid_method: pre.method != null ? pre.method : kind === 'purchase' ? 'Amazon account' : '', paid_ref: pre.ref || '', note: pre.note || '', lines: pre.lines || [], source: pre.source || 'typed' };
    var vendor = h('input', { type: 'text', value: x.vendor, placeholder: kind === 'purchase' ? 'Amazon, Target, the hardware store…' : 'Who is the bill from?' });
    if (window.EdenVendSuggest) vendor = window.EdenVendSuggest(vendor);
    var kSel = h('select', null, [h('option', { value: 'bill', text: 'Bill (has an invoice)' }), h('option', { value: 'purchase', text: 'Purchase (no invoice)' })]); kSel.value = x.kind === 'purchase' ? 'purchase' : 'bill';
    var no = h('input', { type: 'text', value: x.invoice_no || '', placeholder: kind === 'purchase' ? 'Order # (optional)' : 'Optional' });
    var date = h('input', { type: 'date', value: x.bill_date || today() }), due = h('input', { type: 'date', value: x.due_date || '' });
    var total = h('input', { type: 'text', inputmode: 'decimal', value: x.total === '' ? '' : r2(x.total).toFixed(2), placeholder: '0.00' });
    var acc = acctSelect(x.account || (kind === 'purchase' && !pre.from ? 'smallwares' : ''), '— Pick an account —');
    var splits = (Array.isArray(x.splits) ? x.splits : []).map(function (s) { return { account: s.account, amount: s.amount }; });
    var spBox = h('div', { cls: 'iv-splits' }), spOn = h('input', { type: 'checkbox', checked: splits.length > 0 });
    var note = h('textarea', { rows: '2', placeholder: 'What it was for (optional)' }); note.value = x.note || '';
    var pb = paidBlock(x);
    function drawSplits() {
      spBox.innerHTML = ''; spBox.hidden = !spOn.checked; acc.disabled = spOn.checked;
      if (!spOn.checked) return;
      if (!splits.length) splits = [{ account: acc.value || 'other', amount: num(total.value) || 0 }, { account: '', amount: '' }];
      var left = h('p', { cls: 'an-sub' });
      var calc = function () { var s = splits.reduce(function (a, x1) { return a + (num(x1.amount) || 0); }, 0), d = r2((num(total.value) || 0) - s); left.textContent = d ? (d > 0 ? money(d) + ' not given an account yet' : money(-d) + ' more than the total') : 'Adds up to the total.'; left.className = 'an-sub' + (d ? ' iv-warn' : ''); };
      splits.forEach(function (s, i) {
        var a = acctSelect(s.account, '— Account —'), amt = h('input', { type: 'text', inputmode: 'decimal', value: s.amount === '' ? '' : String(s.amount), placeholder: '0.00' });
        a.addEventListener('change', function () { s.account = a.value; });
        amt.addEventListener('input', function () { s.amount = amt.value; calc(); });
        spBox.appendChild(h('div', { cls: 'iv-sp-row' }, [a, amt, h('button', { type: 'button', cls: 'ed-btn small', text: '✕', 'aria-label': 'Remove', on: { click: function () { splits.splice(i, 1); drawSplits(); } } })]));
      });
      spBox.appendChild(h('button', { type: 'button', cls: 'ed-btn small', text: '+ Another account', on: { click: function () { splits.push({ account: '', amount: '' }); drawSplits(); } } }));
      spBox.appendChild(left); calc();
    }
    spOn.addEventListener('change', drawSplits); total.addEventListener('input', function () { if (spOn.checked) drawSplits(); });
    drawSplits();
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var save = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: b ? 'Save' : 'Add', on: { click: function () {
      var amt = num(total.value), sp = spOn.checked ? splits.filter(function (s) { return s.account && num(s.amount); }).map(function (s) { return { account: s.account, amount: r2(num(s.amount)) }; }) : [];
      var err = !vendor.value.trim() ? 'Who is it from?' : amt == null ? 'What did it come to?' : !sp.length && !acc.value ? 'Pick an account.' : sp.length && Math.abs(sp.reduce(function (a, s) { return a + s.amount; }, 0) - amt) > 0.01 ? 'The accounts don’t add up to the total.' : '';
      if (err) { msg.className = 'sc-msg err'; msg.textContent = err; return; }
      var row = Object.assign({ kind: kSel.value, vendor: vendor.value.trim(), invoice_no: no.value.trim(), bill_date: date.value || today(), due_date: due.value || null, total: r2(amt),
        account: sp.length ? sp.slice().sort(function (p, q) { return q.amount - p.amount; })[0].account : acc.value, splits: sp, note: note.value.trim() }, pb.val());
      save.disabled = true;
      var go = function () {
        if (b) return sb().from('fin_bills').update(row).eq('id', b.id).select('*').single();
        return sb().auth.getSession().then(function (s) {
          row.created_by = (s && s.data && s.data.session && s.data.session.user && s.data.session.user.email) || ''; row.lines = x.lines || []; row.source = x.source || 'typed';
          return sb().from('fin_bills').insert(row).select('*').single();
        });
      };
      go().then(function (r) {
        save.disabled = false;
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        var bills = A().C.bills;
        if (b) Object.assign(b, r.data || row); else bills.unshift(r.data || row);
        m.close(); status((b ? 'Saved ' : 'Added ') + row.vendor + ' ' + money(row.total) + '.', 'ok');
        if (pre.onSaved) pre.onSaved(r.data || row, !!b); else paint();
      }, function (e) { save.disabled = false; msg.className = 'sc-msg err'; msg.textContent = errText(e); });
    } } });
    var del = b ? h('button', { type: 'button', cls: 'ed-btn small iv-del', text: 'Delete', on: { click: function () {
      if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'Delete it?'; return; }
      sb().from('fin_bills').delete().eq('id', b.id).then(function (r) {
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        A().C.bills = A().C.bills.filter(function (z) { return z.id !== b.id; }); m.close(); status('Deleted ' + b.vendor + '.', 'ok'); paint();
      });
    } } }) : null;
    var m = modal(b ? (b.vendor || 'Bill') : kind === 'purchase' ? 'Add a purchase (no invoice)' : 'Add a bill', [
      h('div', { cls: 'iv-row' }, [field('From', vendor, 'grow'), field('Kind', kSel)]),
      h('div', { cls: 'iv-row' }, [field(kind === 'purchase' ? 'Order #' : 'Invoice #', no), field('Date', date), field('Due date', due), field('Total', total)]),
      field('Account', acc),
      h('label', { cls: 'iv-chk' }, [spOn, ' Split across accounts']), spBox,
      pb.el, field('Note', note),
      x.lines && x.lines.length ? h('details', { cls: 'iv-read' }, [h('summary', { text: 'What the scan read (' + x.lines.length + ' lines)' }), h('ul', null, x.lines.slice(0, 60).map(function (L) { return h('li', { text: (L.description || L.code || '') + (L.extended != null ? ' · ' + money(L.extended) : '') }); }))]) : null,
      msg
    ], [del, h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), save]);
  }

  /* ---------- automatic payments ---------- */
  function schedText(ap) {
    var D = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var o = function (n) { n = +n; return n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'); };
    if (ap.freq === 'weekly') return 'Every ' + D[+ap.day || 0];
    if (ap.freq === 'yearly') return 'Every year on ' + new Date(ap.start_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
    return 'Monthly on the ' + o(ap.day || 1);
  }
  function autopayList() {
    var Ac = A(), box = h('div', { cls: 'iv-aplist' });
    function draw() {
      box.innerHTML = '';
      if (!Ac.C.autoOn) box.appendChild(h('p', { cls: 'pr-err', text: SETUP + ' (Until then Rent counts on the 1st: $6,000 through November 2026, $4,000 from December.)' }));
      var list = Ac.C.autopay.slice().sort(function (a, b) { return (b.active !== false) - (a.active !== false) || String(a.vendor).localeCompare(b.vendor); });
      if (!list.length) box.appendChild(h('p', { cls: 'an-sub', text: 'None yet.' }));
      list.forEach(function (ap) {
        box.appendChild(h('button', { type: 'button', cls: 'iv-ap' + (ap.active === false ? ' off' : ''), disabled: ap.builtin ? true : null, on: { click: function () { m.close(); editAuto(ap); } } }, [
          h('b', { text: ap.vendor || '—' }), h('span', { text: money(ap.amount) + ' · ' + schedText(ap) + ' · ' + Ac.acct(ap.account).name + (ap.active === false ? ' · stopped' : ap.end_date ? ' · until ' + dl(ap.end_date) : '') })
        ]));
      });
    }
    draw();
    var m = modal('Automatic payments', [h('p', { cls: 'an-sub', text: 'Payments that come out of the bank account by themselves. Each shows in the list on its day, already paid, and counts in Financials under its account. If one varies (a utility), set what it actually came to on that payment.' }), box],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Close', on: { click: function () { m.close(); } } }), h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: '+ Add automatic payment', disabled: Ac.C.autoOn ? null : true, on: { click: function () { m.close(); editAuto(null); } } })]);
  }
  function editAuto(ap) {
    var Ac = A(), x = ap || { vendor: '', amount: '', account: '', freq: 'monthly', day: 1, start_date: today(), end_date: null, method: 'Bank account (ACH)', note: '', active: true, amounts: {} };
    var vendor = h('input', { type: 'text', value: x.vendor, placeholder: 'National Grid, the insurance company…' });
    var amount = h('input', { type: 'text', inputmode: 'decimal', value: x.amount === '' ? '' : r2(x.amount).toFixed(2) });
    var acc = acctSelect(x.account, '— Pick an account —');
    var freq = h('select', null, [['monthly', 'Monthly'], ['weekly', 'Weekly'], ['yearly', 'Yearly']].map(function (o) { return h('option', { value: o[0], text: o[1] }); })); freq.value = x.freq || 'monthly';
    var dom = h('input', { type: 'number', min: '1', max: '31', value: String(x.freq === 'monthly' ? x.day || 1 : 1) });
    var dow = h('select', null, ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(function (d, i) { return h('option', { value: String(i), text: d }); })); dow.value = String(x.freq === 'weekly' ? x.day || 0 : 1);
    var start = h('input', { type: 'date', value: x.start_date || today() }), end = h('input', { type: 'date', value: x.end_date || '' });
    var how = methodSelect(x.method || 'Bank account (ACH)'), on = h('input', { type: 'checkbox', checked: x.active !== false });
    var note = h('input', { type: 'text', value: x.note || '', placeholder: 'Optional' });
    var fDom = field('Day of the month', dom), fDow = field('Day of the week', dow), startL = field('Starts', start);
    var sync = function () { fDom.hidden = freq.value !== 'monthly'; fDow.hidden = freq.value !== 'weekly'; startL.querySelector('span').textContent = freq.value === 'yearly' ? 'First payment (and the day each year)' : 'Starts'; };
    freq.addEventListener('change', sync); sync();
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var save = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: ap ? 'Save' : 'Add', on: { click: function () {
      var amt = num(amount.value);
      var err = !vendor.value.trim() ? 'Who is it paid to?' : amt == null ? 'How much is it?' : !acc.value ? 'Pick an account.' : '';
      if (err) { msg.className = 'sc-msg err'; msg.textContent = err; return; }
      var row = { vendor: vendor.value.trim(), amount: r2(amt), account: acc.value, freq: freq.value, day: freq.value === 'weekly' ? +dow.value : freq.value === 'monthly' ? Math.min(31, Math.max(1, +dom.value || 1)) : new Date(start.value + 'T12:00:00').getDate(),
        start_date: start.value || today(), end_date: end.value || null, method: how.value, note: note.value.trim(), active: on.checked };
      save.disabled = true;
      (ap ? sb().from('fin_autopay').update(row).eq('id', ap.id).select('*').single() : sb().from('fin_autopay').insert(row).select('*').single()).then(function (r) {
        save.disabled = false;
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        if (ap) Object.assign(ap, r.data || row); else Ac.C.autopay.push(r.data || row);
        m.close(); status('Saved the automatic payment to ' + row.vendor + '.', 'ok'); paint(); autopayList();
      }, function (e) { save.disabled = false; msg.className = 'sc-msg err'; msg.textContent = errText(e); });
    } } });
    var del = ap ? h('button', { type: 'button', cls: 'ed-btn small iv-del', text: 'Delete', title: 'Gone from the past too. To stop it from now on, set an end date or untick Active.', on: { click: function () {
      if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'Delete it, past payments too?'; return; }
      sb().from('fin_autopay').delete().eq('id', ap.id).then(function (r) {
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        Ac.C.autopay = Ac.C.autopay.filter(function (z) { return z.id !== ap.id; }); m.close(); paint(); autopayList();
      });
    } } }) : null;
    var m = modal(ap ? ap.vendor : 'Add an automatic payment', [
      h('div', { cls: 'iv-row' }, [field('Paid to', vendor, 'grow'), field('Amount', amount)]),
      field('Account', acc),
      h('div', { cls: 'iv-row' }, [field('How often', freq), fDom, fDow]),
      h('div', { cls: 'iv-row' }, [startL, field('Ends (optional)', end)]),
      h('div', { cls: 'iv-row' }, [field('Comes out of', how), field('Note', note, 'grow')]),
      h('label', { cls: 'iv-chk' }, [on, ' Active']), msg
    ], [del, h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), save]);
  }
  function editOcc(x) {   // one automatic payment: what it actually came to
    var ap = x.ap, cur = ap.amounts && ap.amounts[x.date];
    var amt = h('input', { type: 'text', inputmode: 'decimal', value: cur != null && cur !== '' ? r2(cur).toFixed(2) : '', placeholder: r2(ap.amount).toFixed(2) });
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var save = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Save', disabled: ap.builtin ? true : null, on: { click: function () {
      var a = Object.assign({}, ap.amounts || {}), n = num(amt.value);
      if (n == null || r2(n) === r2(ap.amount)) delete a[x.date]; else a[x.date] = r2(n);
      sb().from('fin_autopay').update({ amounts: a }).eq('id', ap.id).then(function (r) {
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        ap.amounts = a; m.close(); paint();
      });
    } } });
    var m = modal(ap.vendor + ' · ' + dl(x.date), [
      h('p', { cls: 'an-sub', text: schedText(ap) + ', ' + money(ap.amount) + ', from ' + (ap.method || 'the bank account') + ', to ' + A().acct(ap.account).name + '.' + (x.date > today() ? ' This one hasn’t come out yet.' : '') }),
      field('What this payment came to', amt), msg
    ], [h('button', { type: 'button', cls: 'ed-btn small', text: 'Edit the automatic payment', disabled: ap.builtin ? true : null, on: { click: function () { m.close(); editAuto(ap); } } }), h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } }), save]);
  }

  /* ---------- chart of accounts ---------- */
  function chartPage(el) {
    V.acctUsed = (function () { var since = addDays(today(), -365), u = {}; entries().forEach(function (x) { if (x.date < since || (x.kind === 'auto' && x.date > today())) return; Object.keys(x.by).forEach(function (k) { u[k] = (u[k] || 0) + x.by[k]; }); }); return u; })();
    var Ac = A(), list = Ac.C.list.map(function (a) { return Object.assign({}, a); }), box = h('div', { cls: 'iv-coa' });
    var COGS = { food: 1, bev: 1, paper: 1 };
    function draw() {
      box.innerHTML = '';
      ['food', 'bev', 'paper', 'expense'].forEach(function (g) {
        var rows = list.filter(function (a) { return g === 'expense' ? !COGS[a.id] : a.id === g; });
        if (g !== 'expense' && !rows.length) return;
        if (g === 'food') box.appendChild(h('h3', { text: 'Cost of goods' }));
        if (g === 'expense') box.appendChild(h('h3', { text: 'Expenses' }));
        rows.forEach(function (a) {
          var name = h('input', { type: 'text', value: a.name, 'aria-label': 'Account name' }); name.addEventListener('input', function () { a.name = name.value; });
          var act = h('input', { type: 'checkbox', checked: a.active !== false, disabled: COGS[a.id] || a.id === 'other' ? true : null }); act.addEventListener('change', function () { a.active = act.checked; });
          box.appendChild(h('div', { cls: 'iv-acrow' + (a.active === false ? ' off' : '') }, [name, h('span', { cls: 'iv-acamt', text: (V.acctUsed || {})[a.id] ? money(V.acctUsed[a.id]) + ' in the last 12 months' : 'nothing in the last 12 months' }), h('label', { cls: 'iv-chk' }, [act, ' In use']), COGS[a.id] ? h('small', { text: { food: 'Food lines from the inventory', bev: 'Beverage lines from the inventory', paper: 'Dry goods lines from the inventory' }[a.id] }) : null]));
        });
      });
      var nn = h('input', { type: 'text', placeholder: 'New expense account' });
      box.appendChild(h('div', { cls: 'iv-acrow iv-acnew' }, [nn, h('button', { type: 'button', cls: 'ed-btn small', text: 'Add', on: { click: function () {
        var n = nn.value.trim(); if (!n) return;
        var id = n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'acct'; while (list.some(function (a) { return a.id === id; })) id += '-2';
        list.push({ id: id, name: n, grp: 'expense', sort: 98, active: true }); draw();
      } } })]));
    }
    draw();
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var save = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Save', disabled: Ac.C.on ? null : true, on: { click: function () {
      var rows = list.map(function (a) { return { id: a.id, name: String(a.name || '').trim() || a.id, grp: a.grp, sort: a.sort || 50, active: a.active !== false }; });
      sb().from('fin_accounts').upsert(rows, { onConflict: 'id' }).then(function (r) {
        if (r.error) { msg.className = 'sc-msg err'; msg.textContent = errText(r.error); return; }
        Ac.C.list = rows; Ac.index(); status('Saved the chart of accounts.', 'ok'); paint();
      });
    } } });
    el.appendChild(h('div', { cls: 'br-top' }, [h('button', { type: 'button', cls: 'ed-btn small', text: '← Invoices', on: { click: function () { location.hash = '#financials/invoices'; } } }), h('h2', { cls: 'an-h2', text: 'Chart of accounts' }), h('span', { cls: 'iv-sp' }), save]));
    el.appendChild(h('p', { cls: 'an-sub', text: 'Cost of goods comes from the inventory: lines tied to a food, beverage or dry goods item go there by themselves. Expenses show on Profit and loss, one line each. An account you stop using stays on past bills.' }));
    if (!Ac.C.on) el.appendChild(h('p', { cls: 'pr-err', text: SETUP }));
    el.appendChild(h('div', { cls: 'pl-card iv-chartcard' }, box)); el.appendChild(msg);
  }

  /* ---------- scan ---------- */
  function scan() {
    var S = window.EdenInvoiceScan, Inv = window.EdenInventory;
    if (!S || !S.readFiles || !Inv || !Inv.scanApi) { status('The scanner isn’t loaded. Reload the page.', 'err'); return; }
    var input = h('input', { type: 'file', accept: 'image/*,.heic,.heif,.pdf,application/pdf,.csv,.xlsx,.xls', multiple: true });
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var pick = h('label', { cls: 'ed-btn sc-file' }, ['Take a photo or choose a file', input]);
    var m = modal('Scan an invoice', [h('p', { cls: 'sc-sub', text: 'A photo (several for a long invoice, in page order), a PDF, or a CSV/Excel download from the vendor. Then say whether it’s for the inventory (food and beverage: you’ll check each line and its price) or a bill for an expense account.' }), pick, msg],
      [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); } } })]);
    input.addEventListener('change', function () {
      var files = [].slice.call(input.files || []); input.value = ''; if (!files.length) return;
      msg.className = 'sc-msg is-info'; msg.textContent = 'Reading the invoice… this takes about 20–40 seconds.'; pick.classList.add('is-busy');
      Inv.scanApi(function () { load(); }, V.ctx).then(function (api) {
        return S.readFiles(api, files).then(function (res) { m.close(); var list = [].concat(res || []); var i = 0; (function next() { if (i < list.length) choose(list[i++], api, next); })(); });
      }).catch(function (e) { pick.classList.remove('is-busy'); msg.className = 'sc-msg err'; msg.textContent = (e && e.message) || 'Something went wrong. Try again.'; });
    });
  }
  function choose(inv, api, next) {   // what a read invoice is: for the inventory, or a bill
    var lines = inv.lines || [], tot = inv.total != null ? +inv.total : lines.reduce(function (a, L) { return a + (+L.extended || 0); }, 0);
    var vk = String(inv.vendor || '').toLowerCase(), known = V.inv.some(function (v) { return String(v.vendor || '').toLowerCase() === vk; });
    var asInv = h('button', { type: 'button', cls: 'iv-choice' + (known || lines.length > 2 ? ' on' : ''), on: { click: function () { m.close(); window.EdenInvoiceScan.reviewRead(api, inv, function () { load(); setTimeout(next, 300); }); } } },
      [h('b', { text: 'Food & beverage (inventory)' }), h('span', { text: 'Check each line against the inventory and update prices. Lines go to cost of goods; you can give other lines an account after.' })]);
    var asBill = h('button', { type: 'button', cls: 'iv-choice' + (known || lines.length > 2 ? '' : ' on'), on: { click: function () { m.close(); editBill(null, 'bill', { vendor: inv.vendor || '', invoice_no: inv.invoice_no || '', date: /^\d{4}-\d\d-\d\d$/.test(inv.date || '') ? inv.date : today(), total: tot ? r2(tot) : '', lines: lines, source: inv.source || 'scan' }); setTimeout(next, 300); } } },
      [h('b', { text: 'Bill for an expense' }), h('span', { text: 'Utilities, repairs, linen, smallwares… Pick its account; nothing in the inventory changes.' })]);
    var m = modal('What is this invoice?', [
      h('p', { cls: 'iv-readsum', text: (inv.vendor || 'Unknown vendor') + (inv.invoice_no ? ' · #' + inv.invoice_no : '') + (inv.date ? ' · ' + dl(inv.date) : '') + (tot ? ' · ' + money(tot) : '') + ' · ' + lines.length + (lines.length === 1 ? ' line' : ' lines') }),
      h('div', { cls: 'iv-choices' }, [asInv, asBill])
    ], [h('span', { cls: 'sc-sp' }), h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel', on: { click: function () { m.close(); setTimeout(next, 300); } } })]);
  }

  var API = { h: h, modal: modal, field: field, acctSelect: acctSelect, methodSelect: methodSelect, money: money, dl: dl, r2: r2, today: today, addDays: addDays, sb: sb, status: status, errText: errText, SETUP: SETUP,
    entries: entries, editBill: editBill, editInv: function (x) { editInv(x); }, reload: function () { return load(); }, back: function () { location.hash = '#financials/invoices'; }, repaint: function () { paint(); }, V: V };
  window.EdenInvoices = {
    show: function (el, ctx) { V.el = el; V.ctx = ctx; if (!window.EdenAcct) { el.textContent = 'Reload the page.'; return; } if (!V.loaded) load(); else { paint(); load(); } },
    _test: { V: V, entries: entries }
  };
})();

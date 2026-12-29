/* Eden staff site: the chart of accounts, and how every purchase is split into it.
 * Used by Financials → Invoices (to show and change accounts) and by Overview / Profit and loss (to add them up).
 *
 *  - Inventory invoices (scanned in Inventory): a line tied to an inventory item goes to that item's cost of goods
 *    (food, beverage or paper). A line set to an account by hand goes there. Any other line goes to the invoice's
 *    account if it has one, or else with the rest of its invoice (the biggest cost of goods on it), as before.
 *    Delivery and fuel charges go to "Delivery & fuel charges". Anything else on the total (tax, deposits) is spread
 *    over the invoice's accounts.
 *  - Bills and purchases (fin_bills): their account, or their splits.
 *  - Automatic payments (fin_autopay): each payment on its day, at its amount (or what it actually came to).
 * Data: fin_accounts, fin_bills, fin_autopay (supabase/invoices-page.sql).
 */
(function () {
  'use strict';
  var DEFAULTS = [
    ['food', 'Food cost', 'food'], ['bev', 'Beverage cost', 'bev'], ['paper', 'Paper & packaging', 'paper'],
    ['rent', 'Rent', 'expense'], ['utilities', 'Utilities (gas, electric, water)', 'expense'], ['phone', 'Phone & internet', 'expense'],
    ['repairs', 'Repairs & maintenance', 'expense'], ['smallwares', 'Smallwares & kitchen supplies', 'expense'], ['cleaning', 'Cleaning supplies', 'expense'],
    ['linen', 'Linen & laundry', 'expense'], ['trash', 'Trash & recycling', 'expense'], ['delivery', 'Delivery & fuel charges', 'expense'],
    ['marketing', 'Marketing & advertising', 'expense'], ['software', 'Software & subscriptions', 'expense'], ['insurance', 'Insurance', 'expense'],
    ['professional', 'Accounting & legal', 'expense'], ['licenses', 'Licenses & permits', 'expense'], ['bankfees', 'Bank fees', 'expense'],
    ['office', 'Office supplies', 'expense'], ['equipment', 'Equipment', 'expense'], ['decor', 'Flowers & decor', 'expense'], ['other', 'Other', 'expense']
  ].map(function (a, i) { return { id: a[0], name: a[1], grp: a[2], sort: a[2] === 'expense' ? (a[0] === 'other' ? 99 : 10 + i) : i + 1, active: true }; });
  var GRP = { food: 'Cost of goods: food', bev: 'Cost of goods: beverage', paper: 'Cost of goods: paper', expense: 'Expenses' };
  var CAT_ACCT = { food: 'food', bev: 'bev', paper: 'paper' };   // an inventory item's category → its cost of goods account
  // without the table (supabase/invoices-page.sql not run yet): rent on the 1st, $6,000 through November 2026, then $4,000
  var RENT = [{ id: 'rent-fixed', vendor: 'Rent', amount: 6000, account: 'rent', freq: 'monthly', day: 1, start_date: '2019-01-01', end_date: '2026-11-30', method: 'Bank account (ACH)', amounts: {}, active: true, builtin: true },
    { id: 'rent-fixed2', vendor: 'Rent', amount: 4000, account: 'rent', freq: 'monthly', day: 1, start_date: '2026-12-01', end_date: null, method: 'Bank account (ACH)', amounts: {}, active: true, builtin: true }];

  var C = { list: DEFAULTS.slice(), byId: {}, on: false, bills: [], autopay: RENT.slice(), billsOn: false, autoOn: false };
  index();
  function index() { C.byId = {}; C.list.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0) || a.name.localeCompare(b.name); }); C.list.forEach(function (a) { C.byId[a.id] = a; }); }
  function r2(n) { return Math.round((+n || 0) * 100) / 100; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function day(s) { return new Date(s + 'T12:00:00'); }

  // load the chart of accounts, the bills and the automatic payments (since a date); missing tables fall back quietly
  function load(sb, since) {
    return Promise.all([
      sb.from('fin_accounts').select('*'),
      sb.from('fin_bills').select('*').gte('bill_date', since || '2000-01-01').order('bill_date', { ascending: false }).limit(5000),
      sb.from('fin_autopay').select('*')
    ]).then(function (r) {
      C.on = !r[0].error; C.billsOn = !r[1].error; C.autoOn = !r[2].error;
      if (C.on && (r[0].data || []).length) {
        var have = {}; C.list = (r[0].data || []).map(function (a) { have[a.id] = 1; return a; });
        DEFAULTS.forEach(function (a) { if (!have[a.id] && a.grp !== 'expense') C.list.push(a); });   // the three cost of goods accounts are always there
        index();
      }
      C.bills = C.billsOn ? (r[1].data || []) : [];
      C.autopay = C.autoOn ? (r[2].data || []) : RENT.slice();
      C.err = [r[0], r[1], r[2]].filter(function (x) { return x.error && !/does not exist|schema cache|PGRST205|42P01/.test((x.error.message || '') + x.error.code); }).map(function (x) { return x.error.message; })[0] || '';
      return C;
    }, function () { return C; });
  }
  function acct(id) { return C.byId[id] || C.byId.other || { id: 'other', name: 'Other', grp: 'expense' }; }
  function isCogs(id) { var a = acct(id); return a.grp === 'food' || a.grp === 'bev' || a.grp === 'paper'; }
  function grpOf(id) { return acct(id).grp; }

  /* An inventory invoice → { account id: amount }. itemCat: inventory item id → category. */
  function splitInvoice(v, itemCat) {
    var lines = Array.isArray(v.lines) ? v.lines : [], g = {}, loose = 0, cogs = { food: 0, bev: 0, paper: 0 };
    lines.forEach(function (L) {
      var amt = +L.extended; if (!isFinite(amt) || !amt) amt = (+L.unit_price || 0) * (+L.qty || 0); if (!amt) return;
      var a = L.account && C.byId[L.account] ? L.account : (L.item_id && CAT_ACCT[itemCat[L.item_id]]) || '';
      if (a) { g[a] = (g[a] || 0) + amt; if (cogs[a] != null) cogs[a] += amt; } else loose += amt;
    });
    if (loose) {
      var to = v.account && C.byId[v.account] ? v.account : Object.keys(cogs).sort(function (a, b) { return cogs[b] - cogs[a]; })[0];
      if (!v.account && !cogs[to]) to = 'other';
      g[to] = (g[to] || 0) + loose;
    }
    var fees = +v.fees_total || 0, lsum = Object.keys(g).reduce(function (s, k) { return s + g[k]; }, 0);
    var total = v.total != null && isFinite(+v.total) && +v.total > 0 ? +v.total : lsum + fees, rest = total - fees;
    if (lsum > 0 && rest > 0) Object.keys(g).forEach(function (k) { g[k] = g[k] * rest / lsum; });
    else if (rest > 0) { var k0 = v.account && C.byId[v.account] ? v.account : 'other'; g = {}; g[k0] = rest; }
    if (fees > 0) g.delivery = (g.delivery || 0) + fees;
    Object.keys(g).forEach(function (k) { g[k] = r2(g[k]); });
    return { by: g, total: r2(total) };
  }
  // a line's account as it stands (what the invoice page shows next to each line)
  function lineAccount(v, L, itemCat) {
    if (L.account && C.byId[L.account]) return { id: L.account, how: 'set' };
    if (L.item_id && CAT_ACCT[itemCat[L.item_id]]) return { id: CAT_ACCT[itemCat[L.item_id]], how: 'item' };
    var by = splitInvoice(v, itemCat).by, top = Object.keys(by).filter(isCogs).sort(function (a, b) { return by[b] - by[a]; })[0];
    return { id: v.account && C.byId[v.account] ? v.account : top || 'other', how: 'invoice' };
  }
  function splitBill(b) {
    var g = {}, sp = Array.isArray(b.splits) ? b.splits.filter(function (x) { return x && +x.amount; }) : [];
    if (sp.length) sp.forEach(function (x) { var k = C.byId[x.account] ? x.account : 'other'; g[k] = r2((g[k] || 0) + +x.amount); });
    else g[C.byId[b.account] ? b.account : 'other'] = r2(+b.total || 0);
    return { by: g, total: r2(+b.total || 0) };
  }

  /* Automatic payments between two dates (inclusive): [{ap, date, amount, key}] */
  function occurrences(from, to, list) {
    var out = [];
    (list || C.autopay).forEach(function (ap) {
      if (ap.active === false) return;
      var st = ap.start_date || '2000-01-01', en = ap.end_date || '9999-12-31';
      var a = from > st ? from : st, z = to < en ? to : en; if (a > z) return;
      var push = function (d) { var k = iso(d); if (k < a || k > z) return; var ov = ap.amounts && ap.amounts[k]; out.push({ ap: ap, date: k, amount: r2(ov != null && ov !== '' ? +ov : +ap.amount || 0), set: ov != null && ov !== '' }); };
      var d = day(a);
      if (ap.freq === 'weekly') { d.setDate(d.getDate() + ((+ap.day - d.getDay()) % 7 + 7) % 7); for (; iso(d) <= z; d.setDate(d.getDate() + 7)) push(new Date(d)); return; }
      if (ap.freq === 'yearly') { var s = day(st); for (var y = d.getFullYear(); y <= day(z).getFullYear(); y++) { var x = new Date(y, s.getMonth(), Math.min(s.getDate(), new Date(y, s.getMonth() + 1, 0).getDate()), 12); push(x); } return; }
      d.setDate(1);
      for (; iso(d) <= z; d.setMonth(d.getMonth() + 1)) { var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); push(new Date(d.getFullYear(), d.getMonth(), Math.min(+ap.day || 1, last), 12)); }
    });
    return out.sort(function (p, q) { return p.date < q.date ? -1 : p.date > q.date ? 1 : 0; });
  }

  /* Everything bought between two dates, by account: inventory invoices, bills and purchases, automatic payments.
     opt.months: ['2026-12', …] counts automatic payments by those calendar months instead of the dates. */
  function spend(from, to, invoices, itemCat, opt) {
    opt = opt || {};
    var by = {}, src = { inv: 0, bill: 0, auto: 0 }, list = [];
    var add = function (g, kind) { Object.keys(g).forEach(function (k) { by[k] = r2((by[k] || 0) + g[k]); src[kind] = r2(src[kind] + g[k]); }); };
    (invoices || []).forEach(function (v) { var d = v.invoice_date; if (!d || d < from || d > to) return; var s = splitInvoice(v, itemCat || {}); add(s.by, 'inv'); list.push({ kind: 'inv', vendor: v.vendor || 'Unknown vendor', date: d, no: v.invoice_no || '', total: s.total, by: s.by }); });
    C.bills.forEach(function (b) { var d = b.bill_date; if (!d || d < from || d > to) return; var s = splitBill(b); add(s.by, 'bill'); list.push({ kind: b.kind === 'purchase' ? 'purchase' : 'bill', vendor: b.vendor || '', date: d, no: b.invoice_no || '', total: s.total, by: s.by }); });
    var occ = [];
    if (opt.months) opt.months.forEach(function (m) { var a = m + '-01', z = iso(new Date(+m.slice(0, 4), +m.slice(5, 7), 0, 12)); occ = occ.concat(occurrences(a, z)); });
    else occ = occurrences(from, to);
    occ.forEach(function (o) { var g = {}; g[C.byId[o.ap.account] ? o.ap.account : 'other'] = o.amount; add(g, 'auto'); list.push({ kind: 'auto', vendor: o.ap.vendor, date: o.date, no: '', total: o.amount, by: g }); });
    var t = { food: 0, bev: 0, paper: 0, expense: 0 };
    Object.keys(by).forEach(function (k) { t[grpOf(k)] = r2(t[grpOf(k)] + by[k]); });
    return { by: by, grp: t, src: src, list: list, total: r2(t.food + t.bev + t.paper + t.expense) };
  }

  window.EdenAcct = { C: C, DEFAULTS: DEFAULTS, GRP: GRP, load: load, acct: acct, isCogs: isCogs, grpOf: grpOf, index: index,
    splitInvoice: splitInvoice, lineAccount: lineAccount, splitBill: splitBill, occurrences: occurrences, spend: spend, iso: iso };
})();

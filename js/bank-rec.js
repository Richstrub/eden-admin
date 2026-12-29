/* Eden staff site: Financials → Invoices → Reconcile bank account.
 * Drop the month's bank statement (KeyBank PDF, or a CSV). Every line on it gets accounted for:
 *  - matched to something already here: a check by its number, an automatic payment, or an invoice / bill / purchase
 *    of the same amount near the same date (one still unpaid is marked paid on the bank's date),
 *  - added as a purchase (repeat charges like Uber can go in as one purchase for the month),
 *  - or set aside as not an expense: Square deposits, cash deposits, transfers between accounts, refunds…
 * "Always" remembers a description for next month. What's left: checks you've written that haven't cleared, so the
 * statement balance less those is what's really in the account.
 * Data: fin_bank_recs, fin_bank_rules (supabase/invoices-page.sql). Reading: js/bank-statement.js.
 */
(function () {
  'use strict';
  var R = { st: null, matches: {}, rec: null, recs: null, rules: [], view: 'todo', loading: false, err: '', saving: null, tableOn: true };
  var SKIPS = ['Square deposit (sales)', 'Cash or check deposit', 'Transfer to another account', 'Transfer from another account', 'Refund or credit', 'Payroll', 'Loan payment', 'Owner draw', 'Owner contribution', 'Square (fees or adjustment)', 'Other (not an expense)'];
  // what a line is without asking, until a remembered rule says otherwise
  function builtin(l) {
    var d = l.desc.toLowerCase();
    if (l.amount > 0 && /^square inc/.test(d)) return 'Square deposit (sales)';
    if (l.amount > 0 && /deposit branch|branch deposit|mobile deposit|atm deposit/.test(d)) return 'Cash or check deposit';
    if (/internet trf to|transfer to|xfer to|online transfer to/.test(d)) return 'Transfer to another account';
    if (/internet trf from|transfer from|xfer from/.test(d)) return 'Transfer from another account';
    if (l.amount > 0 && /amazon|refund|credit|return/.test(d)) return 'Refund or credit';
    return '';
  }
  function U() { return R.api; }
  function h() { return U().h.apply(null, arguments); }
  function money(n) { return U().money(n); }
  function r2(n) { return U().r2(n); }
  function sb() { return U().sb(); }
  function days(a, b) { return Math.abs((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 864e5); }
  function methodOf(l) { var d = l.desc.toLowerCase(); return l.kind === 'chk' ? 'Check' : /bill pay|ach|pmt|monthly|trf|transfer/.test(d) ? 'Bank account (ACH)' : 'Debit card'; }

  /* ---------- load: past reconciliations and remembered rules ---------- */
  function loadRecs() {
    R.loading = true;
    return Promise.all([
      sb().from('fin_bank_recs').select('id,account,period_start,period_end,status,done_at,matches,statement').order('period_end', { ascending: false }).limit(36),
      sb().from('fin_bank_rules').select('*')
    ]).then(function (r) {
      R.loading = false; R.tableOn = !r[0].error;
      R.recs = r[0].error ? [] : (r[0].data || []); R.rules = r[1].error ? [] : (r[1].data || []);
      U().repaint();
    }, function () { R.loading = false; R.recs = []; U().repaint(); });
  }
  function ruleFor(l) { var p = window.EdenBank.pattern(l.desc); for (var i = 0; i < R.rules.length; i++) if (R.rules[i].pattern === p) return R.rules[i]; return null; }
  // what other months' reconciliations already used (so a payment isn't matched twice)
  function usedElsewhere() {
    var u = {}; (R.recs || []).forEach(function (rc) { if (R.rec && rc.id === R.rec.id) return; var m = rc.matches || {}; Object.keys(m).forEach(function (k) { if (m[k] && m[k].id) u[m[k].t + ':' + m[k].id] = rc.period_end; }); });
    return u;
  }

  /* ---------- a statement in: match what can be matched ---------- */
  function open(st) {
    var prev = (R.recs || []).filter(function (rc) { return rc.account === (st.account || '') && rc.period_end === st.stop; })[0];
    R.st = st; R.rec = prev || null; R.matches = prev ? JSON.parse(JSON.stringify(prev.matches || {})) : {}; R.view = 'todo';
    autoMatch(); save(); U().repaint();
  }
  function candidates(l, used) {   // what in Invoices this bank line could be
    var amt = r2(-l.amount), out = [];
    if (l.amount >= 0) return out;
    U().entries().forEach(function (x) {
      if (Math.abs(r2(x.total) - amt) > 0.005) return;
      var k = (x.kind === 'auto' ? 'auto' : x.kind === 'inv' ? 'inv' : 'bill') + ':' + x.id; if (used[k]) return;
      var when = x.paid || x.date, win = l.kind === 'chk' ? 75 : x.kind === 'auto' ? 7 : 20;
      if (days(when, l.date) > win && days(x.date, l.date) > win) return;
      out.push(x);
    });
    return out.sort(function (a, b) { return days(a.paid || a.date, l.date) - days(b.paid || b.date, l.date); });
  }
  function takenNow() { var t = {}; Object.keys(R.matches).forEach(function (k) { var m = R.matches[k]; if (m && m.id) t[m.t + ':' + m.id] = 1; }); return t; }
  function autoMatch() {
    var used = Object.assign(usedElsewhere(), takenNow()), all = U().entries(), toPay = [];
    R.st.lines.forEach(function (l) {
      if (R.matches[l.key]) return;
      var rule = ruleFor(l);
      if (rule && rule.action === 'skip') { R.matches[l.key] = { t: 'skip', label: rule.label, how: 'always' }; return; }
      var b = builtin(l); if (b && !(rule && rule.action === 'account')) { R.matches[l.key] = { t: 'skip', label: b, how: 'auto' }; return; }
      if (l.kind === 'chk') {   // a check: by its number first
        var byNo = all.filter(function (x) { return x.kind !== 'auto' && String(x.ref || '').replace(/^#/, '') === l.check && /check/i.test(x.method || ''); })[0];
        if (byNo && !used[(byNo.kind === 'inv' ? 'inv' : 'bill') + ':' + byNo.id]) { link(l, byNo, 'check #', used, toPay); return; }
      }
      var c = candidates(l, used);
      if (c.length === 1 || (c.length > 1 && days(c[0].paid || c[0].date, l.date) < days(c[1].paid || c[1].date, l.date) - 3)) link(l, c[0], 'amount', used, toPay);
    });
    markPaid(toPay);
  }
  function link(l, x, how, used, toPay) {
    var t = x.kind === 'auto' ? 'auto' : x.kind === 'inv' ? 'inv' : 'bill';
    R.matches[l.key] = { t: t, id: x.id, label: x.vendor + (x.no ? ' #' + x.no : '') + ' · ' + money(x.total), how: how };
    if (used) used[t + ':' + x.id] = 1;
    if (!x.paid && t !== 'auto' && toPay) toPay.push({ x: x, l: l });
  }
  function markPaid(list) {   // the bank says it's paid: mark it paid on that day
    list.forEach(function (p) {
      var row = { paid_at: p.l.date, paid_method: p.x.method || methodOf(p.l), paid_ref: p.l.check || p.x.ref || '' };
      sb().from(p.x.kind === 'inv' ? 'inventory_invoices' : 'fin_bills').update(row).eq('id', p.x.id).then(function (r) { if (!r.error && p.x.row) Object.assign(p.x.row, row); });
      R.matches[p.l.key].paidNow = true;
    });
  }
  function save() {
    if (!R.st || !R.tableOn) return;
    clearTimeout(R.saving);
    R.saving = setTimeout(function () {
      var st = R.st, row = { account: st.account || '', period_start: st.start || null, period_end: st.stop, statement: st, matches: R.matches, updated_at: new Date().toISOString() };
      if (R.rec && R.rec.status) row.status = R.rec.status;
      sb().from('fin_bank_recs').upsert(row, { onConflict: 'account,period_end' }).select('*').single().then(function (r) {
        if (r.error) { if (/does not exist|schema cache|PGRST205|42P01/.test((r.error.message || '') + r.error.code)) R.tableOn = false; return; }
        R.rec = r.data || Object.assign(R.rec || {}, row);
        var i = (R.recs || []).findIndex(function (x) { return x.id === R.rec.id; }); if (i >= 0) R.recs[i] = R.rec; else (R.recs = R.recs || []).unshift(R.rec);
      });
    }, 500);
  }
  function remember(l, action, label, account, vendor) {
    var row = { pattern: window.EdenBank.pattern(l.desc), action: action, label: label || '', account: account || '', vendor: vendor || '' };
    R.rules = R.rules.filter(function (x) { return x.pattern !== row.pattern; }).concat([row]);
    sb().from('fin_bank_rules').upsert(row, { onConflict: 'pattern' }).then(function () {});
  }

  /* ---------- the page ---------- */
  function paint(el, api) {
    R.api = api;
    el.appendChild(h('div', { cls: 'br-top' }, [h('button', { type: 'button', cls: 'ed-btn small', text: '← Invoices', on: { click: function () { R.st = null; api.back(); } } }), h('h2', { cls: 'an-h2', text: 'Reconcile bank account' })]));
    if (!R.recs && !R.loading) { loadRecs(); }
    if (!R.tableOn) el.appendChild(h('p', { cls: 'pr-err', text: api.SETUP + ' Until then a reconciliation isn’t kept: you can work through a statement, but it starts over next time.' }));
    if (!R.st) { paintStart(el); return; }
    paintRec(el);
  }
  function paintStart(el) {
    var input = h('input', { type: 'file', accept: '.pdf,application/pdf,.csv,text/csv', hidden: true });
    var msg = h('p', { cls: 'sc-msg', role: 'status' });
    var go = function (f) {
      if (!f) return; msg.className = 'sc-msg is-info'; msg.textContent = 'Reading ' + f.name + '…';
      window.EdenBank.read(f).then(function (st) { if (!st.lines.length) throw new Error('No transactions found in ' + f.name + '.'); st.file = f.name; open(st); }).catch(function (e) { msg.className = 'sc-msg err'; msg.textContent = (e && e.message) || 'Couldn’t read that file.'; });
    };
    input.addEventListener('change', function () { go(input.files[0]); input.value = ''; });
    var drop = h('div', { cls: 'ps-drop br-drop' }, [
      h('div', null, [h('b', { text: 'Drop the month’s bank statement' }), h('span', { text: 'The PDF statement from KeyBank (or a CSV download). It’s read right here in the browser and checked against the statement’s own totals.' })]),
      h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: 'Choose statement', on: { click: function () { input.click(); } } }), input
    ]);
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('on'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('on'); });
    drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('on'); go(e.dataTransfer.files[0]); });
    el.appendChild(drop); el.appendChild(msg);
    if (R.loading) { el.appendChild(h('p', { cls: 'an-sub', text: 'Loading past reconciliations…' })); return; }
    var recs = R.recs || [];
    if (recs.length) {
      el.appendChild(h('h3', { cls: 'br-h3', text: 'Past reconciliations' }));
      el.appendChild(h('div', { cls: 'br-past' }, recs.map(function (rc) {
        var st = rc.statement || {}, n = (st.lines || []).length, done = (st.lines || []).filter(function (l) { return (rc.matches || {})[l.key]; }).length;
        return h('button', { type: 'button', cls: 'br-pastrow', on: { click: function () { R.st = st; R.rec = rc; R.matches = JSON.parse(JSON.stringify(rc.matches || {})); autoMatch(); U().repaint(); } } }, [
          h('b', { text: new Date(rc.period_end + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) + (rc.account ? ' · ···' + rc.account : '') }),
          h('span', { text: rc.status === 'done' ? 'Reconciled ' + U().dl(String(rc.done_at || '').slice(0, 10)) : done + ' of ' + n + ' lines accounted for' }),
          h('span', { cls: 'br-tag ' + (rc.status === 'done' ? 'ok' : ''), text: rc.status === 'done' ? 'Reconciled' : 'In progress' })
        ]);
      })));
    }
  }
  // checks only count as not cleared from the first statement reconciled here on (older ones cleared before this started)
  function firstStart(st) {
    var mine = (R.recs || []).filter(function (rc) { return rc.account === (st.account || '') && rc.period_start; }).map(function (rc) { return rc.period_start; });
    if (st.start) mine.push(st.start);
    return mine.length ? mine.sort()[0] : U().addDays(st.stop, -31);
  }
  function paintRec(el) {
    var st = R.st, lines = st.lines, t0 = 0;
    var open_ = lines.filter(function (l) { return !R.matches[l.key]; });
    var prog = lines.length - open_.length;
    // header and the balance check
    var per = st.start && st.stop ? U().dl(st.start) + ' – ' + U().dl(st.stop) : '';
    el.appendChild(h('div', { cls: 'br-head' }, [
      h('div', null, [h('b', { text: (st.bank || 'Bank') + (st.account ? ' ···' + st.account : '') + (per ? ' · ' + per : '') }), h('span', { text: st.file || '' })]),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Another statement', on: { click: function () { R.st = null; U().repaint(); } } })
    ]));
    var dep = st.read.additions, out = st.read.subtractions;
    el.appendChild(h('div', { cls: 'br-tie' + (st.ok ? ' ok' : ' bad') }, st.begin != null ? [
      h('span', { text: 'Beginning ' + money(st.begin) }), h('span', { text: '+ deposits ' + money(dep) }), h('span', { text: '− withdrawals & checks ' + money(out) }), h('span', { text: '= ending ' + money(r2(st.begin + dep - out)) }),
      h('b', { text: st.ok ? '✓ Every line read; it matches the bank’s totals.' : '⚠ ' + st.problems.join(' ') })
    ] : [h('b', { text: st.ok ? lines.length + ' lines read from the CSV.' : '⚠ ' + st.problems.join(' ') })]));
    // outstanding checks: paid by check here, not cleared on this or an earlier statement
    var used = Object.assign(usedElsewhere(), takenNow());
    var outs = U().entries().filter(function (x) { return x.kind !== 'auto' && x.paid && /check/i.test(x.method || '') && x.paid <= st.stop && x.paid >= firstStart(st) && !used[(x.kind === 'inv' ? 'inv' : 'bill') + ':' + x.id]; });
    var outT = r2(outs.reduce(function (a, x) { return a + x.total; }, 0));
    var tile = function (t, v, s, cls) { return h('div', { cls: 'ps-kpi' + (cls ? ' ' + cls : '') }, [h('small', { text: t }), h('b', { text: v }), h('span', { text: s })]); };
    el.appendChild(h('div', { cls: 'ps-kpis' }, [
      tile('Accounted for', prog + ' of ' + lines.length, open_.length ? open_.length + ' left to go' : 'every line', open_.length ? '' : 'pl-pos'),
      tile('Statement ending balance', st.end != null ? money(st.end) : '—', st.stop ? 'on ' + U().dl(st.stop) : ''),
      tile('Checks not cleared yet', money(outT), outs.length + (outs.length === 1 ? ' check' : ' checks') + ' paid here, not on the statement'),
      tile('Balance after those checks', st.end != null ? money(r2(st.end - outT)) : '—', 'what’s really in the account', st.end != null && st.end - outT < 0 ? 'pl-neg' : '')
    ]));
    if (outs.length) el.appendChild(h('details', { cls: 'br-outs' }, [h('summary', { text: 'Checks not cleared yet (' + outs.length + ')' }), h('ul', null, outs.map(function (x) { return h('li', null, [h('span', { text: U().dl(x.paid) + ' · ' + x.vendor + (x.ref ? ' · check #' + x.ref : '') }), h('span', { text: money(x.total) })]); }))]));
    // repeat charges not accounted for: add them as one purchase each
    var groups = {}; open_.forEach(function (l) { if (l.amount >= 0 || l.kind === 'chk') return; var v = window.EdenBank.vendorOf(l.desc); (groups[v] = groups[v] || []).push(l); });
    var rep = Object.keys(groups).filter(function (v) { return groups[v].length >= 3; }).sort(function (a, b) { return groups[b].length - groups[a].length; });
    if (rep.length) el.appendChild(h('div', { cls: 'br-rep' }, [h('b', { text: 'Repeat charges' }), h('span', { cls: 'an-sub', text: 'Put each in as one purchase for the month, with its account.' })].concat(rep.map(function (v) {
      var ls = groups[v], tot = r2(-ls.reduce(function (a, l) { return a + l.amount; }, 0));
      return h('button', { type: 'button', cls: 'ed-btn small', text: v + ' · ' + ls.length + ' charges · ' + money(tot), on: { click: function () { addGroup(v, ls); } } });
    }))));
    // list
    var seg = h('div', { cls: 'fn-range', role: 'group', 'aria-label': 'Show' }, [['todo', 'Left to do (' + open_.length + ')'], ['out', 'Money out'], ['in', 'Money in'], ['all', 'All']].map(function (o) {
      return h('button', { type: 'button', cls: 'fn-rbtn', 'aria-pressed': R.view === o[0] ? 'true' : 'false', text: o[1], on: { click: function () { R.view = o[0]; U().repaint(); } } });
    }));
    var doneBtn = h('button', { type: 'button', cls: 'ed-btn small pr-accent', text: R.rec && R.rec.status === 'done' ? 'Reconciled ✓' : 'Mark reconciled', disabled: open_.length || !R.tableOn ? true : null, title: open_.length ? 'Account for every line first' : '', on: { click: function () {
      R.rec = Object.assign(R.rec || {}, { status: 'done' });
      sb().from('fin_bank_recs').update({ status: 'done', done_at: new Date().toISOString() }).eq('account', st.account || '').eq('period_end', st.stop).then(function (r) { if (r.error) U().status(U().errText(r.error), 'err'); else { R.rec.done_at = new Date().toISOString(); U().status('Reconciled ' + U().dl(st.stop) + '.', 'ok'); } U().repaint(); });
    } } });
    el.appendChild(h('div', { cls: 'br-bar' }, [seg, h('span', { cls: 'iv-sp' }), doneBtn]));
    var rows = lines.filter(function (l) { return R.view === 'all' || (R.view === 'todo' ? !R.matches[l.key] : R.view === 'out' ? l.amount < 0 : l.amount > 0); });
    if (!rows.length) { el.appendChild(h('p', { cls: 'an-sub iv-none', text: R.view === 'todo' ? 'Every line is accounted for. Mark it reconciled.' : 'Nothing here.' })); return; }
    el.appendChild(h('div', { cls: 'fn-tblw' }, h('table', { cls: 'fn-tbl br-tbl' }, [
      h('thead', null, h('tr', null, ['Date', 'On the statement', 'Amount', ''].map(function (c, i) { return h('th', { cls: i === 2 ? 'r' : '', text: c }); }))),
      h('tbody', null, rows.map(rowOf))
    ])));
  }
  function rowOf(l) {
    var m = R.matches[l.key];
    var cell = m ? h('div', { cls: 'br-m' }, [
      h('span', { cls: 'br-ok ' + (m.t === 'skip' ? 'skip' : ''), text: '✓ ' + (m.t === 'skip' ? m.label : m.label) + (m.paidNow ? ' · marked paid' : '') + (m.how === 'amount' ? ' (same amount)' : m.how === 'always' ? ' (always)' : '') }),
      h('button', { type: 'button', cls: 'br-undo', text: 'Undo', on: { click: function () { delete R.matches[l.key]; save(); U().repaint(); } } })
    ]) : actions(l);
    return h('tr', { cls: m ? 'br-done' : '' }, [h('td', { text: U().dl(l.date) }), h('td', null, [h('span', { text: l.desc }), l.gap ? h('small', { cls: 'br-gap', text: ' · a check before it is missing from the sequence' }) : null]), h('td', { cls: 'r ' + (l.amount > 0 ? 'br-in' : ''), text: (l.amount > 0 ? '+' : '') + money(l.amount) }), h('td', null, cell)]);
  }
  function actions(l) {
    var used = Object.assign(usedElsewhere(), takenNow()), c = candidates(l, used), rule = ruleFor(l);
    var kids = [];
    if (c.length) {
      var sel = h('select', { 'aria-label': 'Match to' }, [h('option', { value: '', text: 'Match to… (' + c.length + ')' })].concat(c.map(function (x, i) { return h('option', { value: String(i), text: x.vendor + (x.no ? ' #' + x.no : '') + ' · ' + U().dl(x.paid || x.date) + (x.paid ? '' : ' · unpaid') }); })));
      sel.addEventListener('change', function () { if (sel.value === '') return; var toPay = []; link(l, c[+sel.value], 'you', null, toPay); markPaid(toPay); save(); U().repaint(); });
      kids.push(sel);
    }
    if (l.amount < 0) {
      var acct = rule && rule.action === 'account' ? rule.account : '';
      kids.push(h('button', { type: 'button', cls: 'ed-btn small', text: acct ? '+ ' + window.EdenAcct.acct(acct).name : '+ Add as purchase', on: { click: function () { addOne(l, acct, rule); } } }));
    }
    var skip = h('select', { 'aria-label': 'Not an expense' }, [h('option', { value: '', text: l.amount < 0 ? 'Not an expense…' : 'What is it…' })].concat(SKIPS.map(function (s) { return h('option', { value: s, text: s }); })));
    var always = h('input', { type: 'checkbox', title: 'Always, for this description' });
    skip.addEventListener('change', function () { if (!skip.value) return; R.matches[l.key] = { t: 'skip', label: skip.value, how: always.checked ? 'always' : 'you' }; if (always.checked) remember(l, 'skip', skip.value); save(); U().repaint(); });
    kids.push(skip, h('label', { cls: 'br-always', title: 'Remember this for ' + window.EdenBank.vendorOf(l.desc) }, [always, ' always']));
    return h('div', { cls: 'br-act' }, kids);
  }
  function addOne(l, acct, rule) {
    var vendor = (rule && rule.vendor) || window.EdenBank.vendorOf(l.desc);
    U().editBill(null, 'purchase', { from: 'bank', vendor: vendor, date: l.date, total: r2(-l.amount), account: acct, paid_at: l.date, method: methodOf(l), ref: l.check || '', note: 'Bank: ' + l.desc, source: 'bank statement',
      onSaved: function (row) {
        R.matches[l.key] = { t: 'bill', id: row.id, label: row.vendor + ' · ' + money(row.total), how: 'added' };
        if (row.account && !rule && l.kind !== 'chk') remember(l, 'account', '', row.account, row.vendor);
        save(); U().repaint();
      } });
  }
  function addGroup(v, ls) {
    var tot = r2(-ls.reduce(function (a, l) { return a + l.amount; }, 0)), last = ls.reduce(function (a, l) { return l.date > a ? l.date : a; }, '');
    var rule = ruleFor(ls[0]);
    U().editBill(null, 'purchase', { from: 'bank', vendor: v, date: last, total: tot, account: rule && rule.action === 'account' ? rule.account : '', paid_at: last, method: methodOf(ls[0]),
      note: ls.length + ' charges on the bank statement, ' + U().dl(ls[0].date) + ' – ' + U().dl(last) + '.', source: 'bank statement',
      onSaved: function (row) {
        ls.forEach(function (l) { R.matches[l.key] = { t: 'bill', id: row.id, label: row.vendor + ' (' + ls.length + ' charges) · ' + money(row.total), how: 'added' }; });
        if (row.account) remember(ls[0], 'account', '', row.account, row.vendor);
        save(); U().repaint();
      } });
  }

  window.EdenBankRec = { paint: paint, _test: { R: R } };
})();

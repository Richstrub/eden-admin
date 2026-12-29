/* Eden staff site, Calendar section:
 *   Schedule (view only): the published schedule, week by week, for everyone (read through team_schedule,
 *     the same as the staff page). Managers change it under Office → Team → Edit the schedule.
 *   Time off requests: managers see, approve and deny everyone's requests (the schedule's own Time off tab);
 *     everyone else sees their own requests and asks for time off (time_off, as on the staff page).
 */
(function () {
  'use strict';
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var ENDS = { cut1: { label: '1st cut', at: '20:00' }, cut2: { label: '2nd cut', at: '21:00' }, close: { label: 'close', at: '22:00' } };
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k]; if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k === 'cls') e.className = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { e.addEventListener(ev, v[ev]); });
      else e.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c != null && c !== false) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function sunday(d) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function md(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
  function weekLabel(d) { var e = addDays(d, 6), same = d.getMonth() === e.getMonth(); return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' – ' + (same ? e.getDate() : e.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })) + ', ' + e.getFullYear(); }
  function fmtT(t) { if (ENDS[t]) return ENDS[t].label; var p = String(t || '').split(':'), H = +p[0], M = +p[1] || 0; if (isNaN(H)) return ''; return (H % 12 || 12) + (M ? ':' + String(M).padStart(2, '0') : '') + (H >= 12 ? 'p' : 'a'); }
  function mins(t) { var p = String(t || '').split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
  function hours(s) { if (!s.start || !s.end) return null; var end = ENDS[s.end] ? ENDS[s.end].at : s.end, d = mins(end) - mins(s.start); if (d <= 0) { if (ENDS[s.end]) return null; d += 1440; } return d / 60; }
  function fmtH(n) { return (Math.round(n * 4) / 4).toString(); }
  function dayLabel(s) { var d = new Date(s + 'T12:00:00'); return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); }
  function titleBar(eyebrow, title, note, right) {
    return h('div', { cls: 'sc-titlebar' }, [h('div', null, [h('p', { cls: 'sc-eyebrow', text: eyebrow }), h('h1', { cls: 'sc-week', text: title }), note ? h('p', { cls: 'sc-barnote', text: note }) : null]), right || null]);
  }

  /* ---------------- Schedule, view only ---------------- */
  var V = { week: sunday(new Date()), ctx: null };
  function showSchedule(ctx) {
    V.ctx = ctx; var el = ctx.el; el.innerHTML = ''; el.classList.add('cv-own');
    var nav = h('div', { cls: 'sc-nav' }, [
      h('button', { type: 'button', cls: 'ed-btn small', 'aria-label': 'Previous week', text: '←', on: { click: function () { V.week = addDays(V.week, -7); showSchedule(ctx); } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'This week', disabled: iso(V.week) === iso(sunday(new Date())), on: { click: function () { V.week = sunday(new Date()); showSchedule(ctx); } } }),
      h('button', { type: 'button', cls: 'ed-btn small', 'aria-label': 'Next week', text: '→', on: { click: function () { V.week = addDays(V.week, 7); showSchedule(ctx); } } }),
      h('button', { type: 'button', cls: 'ed-btn small', text: 'Print', on: { click: function () { window.print(); } } })
    ]);
    el.appendChild(titleBar('Calendar', 'Week of ' + weekLabel(V.week), 'The posted schedule. ', nav));
    if (ctx.isMgr) el.lastChild.querySelector('.sc-barnote').appendChild(h('a', { href: '#schedule', text: 'Edit the schedule' }));
    var body = h('div', { cls: 'cv-body' }, [h('p', { cls: 'sc-empty', text: 'Loading the schedule…' })]); el.appendChild(body);
    var asked = iso(V.week);
    ctx.sb.rpc('team_schedule', { p_week: asked }).then(function (r) {
      if (asked !== iso(V.week)) return;
      body.innerHTML = '';
      if (r.error) { body.appendChild(h('p', { cls: 'sc-empty', text: /section_off/.test(r.error.message || '') ? 'The schedule is switched off for this login.' : /not on the staff list/.test(r.error.message || '') ? 'This login isn’t on the staff list, so it can’t see the schedule.' : 'Couldn’t load the schedule. Check your connection and reload.' })); return; }
      var w = r.data || {};
      if (!w.published) { body.appendChild(h('p', { cls: 'sc-empty', text: 'This week’s schedule hasn’t been posted yet.' + (ctx.isMgr ? ' Publish it from Edit the schedule.' : '') })); return; }
      paintWeek(body, w.shifts || []);
    }, function () { body.innerHTML = ''; body.appendChild(h('p', { cls: 'sc-empty', text: 'Couldn’t load the schedule. Check your connection and reload.' })); });
  }
  function paintWeek(body, shifts) {
    if (!shifts.length) { body.appendChild(h('p', { cls: 'sc-empty', text: 'Nobody is scheduled this week.' })); return; }
    // one row per person, in the order they first work in the week; their shifts under each day
    var people = [], by = {};
    shifts.slice().sort(function (a, b) { return a.day - b.day || mins(a.start) - mins(b.start); }).forEach(function (s) {
      var k = s.name; if (!by[k]) { by[k] = { name: s.name, position: s.position, mine: false, days: [[], [], [], [], [], [], []], hrs: 0, approx: false }; people.push(by[k]); }
      var p = by[k]; if (s.mine) p.mine = true; p.days[s.day].push(s); var x = hours(s); if (x != null) p.hrs += x; if (ENDS[s.end]) p.approx = true;
    });
    people.sort(function (a, b) { return (b.mine - a.mine) || String(a.position || '').localeCompare(String(b.position || '')) || a.name.localeCompare(b.name); });
    var today = iso(new Date()), count = [0, 0, 0, 0, 0, 0, 0];
    people.forEach(function (p) { p.days.forEach(function (d, i) { if (d.length) count[i]++; }); });
    var head = h('tr', null, [h('th', { scope: 'col', cls: 'cv-name', text: 'Team' })].concat(DAYS.map(function (d, i) { var dt = addDays(V.week, i); return h('th', { scope: 'col', cls: iso(dt) === today ? 'today' : '' }, [h('span', { text: d }), h('b', { text: md(dt) }), h('small', { text: count[i] ? count[i] + ' on' : 'closed' })]); })).concat([h('th', { scope: 'col', cls: 'cv-h', text: 'Hours' })]));
    var tb = h('tbody');
    people.forEach(function (p) {
      tb.appendChild(h('tr', { cls: p.mine ? 'mine' : '' }, [h('th', { scope: 'row', cls: 'cv-name' }, [h('b', { text: p.name }), p.position ? h('small', { text: p.position }) : null])]
        .concat(p.days.map(function (d, i) { return h('td', { cls: iso(addDays(V.week, i)) === today ? 'today' : '' }, d.map(function (s) { return h('div', { cls: 'cv-shift' }, [h('b', { text: fmtT(s.start) + '–' + fmtT(s.end) }), s.role ? h('span', { text: s.role }) : null, s.note ? h('em', { text: s.note }) : null]); })); }))
        .concat([h('td', { cls: 'cv-h', text: (p.approx ? '~' : '') + fmtH(p.hrs) }) ])));
    });
    body.appendChild(h('div', { cls: 'cv-scroll' }, h('table', { cls: 'cv-tbl' }, [h('thead', null, head), tb])));
    body.appendChild(h('p', { cls: 'sc-help', text: 'Shifts ending at 1st cut, 2nd cut or close count as 8, 9 and 10 pm in the hours (~).' }));
  }

  /* ---------------- Time off requests ---------------- */
  var T = { me: null };
  function showTimeOff(ctx) {
    ctx.el.classList.toggle('cv-own', !(ctx.isMgr && window.EdenSchedule));
    if (ctx.isMgr && window.EdenSchedule) { window.EdenSchedule.show({ sb: ctx.sb, el: ctx.el, status: ctx.status, role: ctx.role, user: ctx.user, mode: 'timeoff' }); return; }
    var el = ctx.el; el.innerHTML = '';
    el.appendChild(titleBar('Calendar', 'Time off requests', 'Ask for days off here. A manager approves a request before it goes on the schedule.'));
    var body = h('div', { cls: 'cv-body cv-to' }, [h('p', { cls: 'sc-empty', text: 'Loading…' })]); el.appendChild(body);
    (T.me ? Promise.resolve({ data: T.me }) : ctx.sb.rpc('team_me')).then(function (r) {
      T.me = r && r.data || {};
      if (!T.me.employee) { body.innerHTML = ''; body.appendChild(h('p', { cls: 'sc-empty', text: 'This login isn’t linked to an employee, so it can’t request time off. Ask a manager to add your email on Employees.' })); return; }
      paintMine(ctx, body);
    }, function () { body.innerHTML = ''; body.appendChild(h('p', { cls: 'sc-empty', text: 'Couldn’t load. Check your connection and reload.' })); });
  }
  function offText(t) { return t.all_day === false && t.start_time ? fmtT(t.start_time) + '–' + fmtT(t.end_time || 'close') : 'All day'; }
  function paintMine(ctx, body) {
    body.innerHTML = '';
    var form = h('form', { cls: 'cv-form', novalidate: true });
    var from = h('input', { type: 'date', required: true }), to = h('input', { type: 'date', required: true }), all = h('input', { type: 'checkbox', checked: true });
    var st = h('input', { type: 'time', step: '900' }), et = h('input', { type: 'time', step: '900' }), reason = h('input', { type: 'text', maxlength: '500', placeholder: 'Optional: only managers see it' });
    var times = h('div', { cls: 'cv-row', hidden: true }, [h('label', null, ['Off from', st]), h('label', null, ['Until', et])]);
    var msg = h('p', { cls: 'cv-msg', role: 'status' });
    all.addEventListener('change', function () { times.hidden = all.checked; });
    from.addEventListener('change', function () { if (!to.value || to.value < from.value) to.value = from.value; });
    form.appendChild(h('h2', { cls: 'cv-h2', text: 'Request time off' }));
    form.appendChild(h('div', { cls: 'cv-row' }, [h('label', null, ['From', from]), h('label', null, ['Through', to])]));
    form.appendChild(h('label', { cls: 'cv-check' }, [all, ' All day']));
    form.appendChild(times);
    form.appendChild(h('label', null, ['Reason', reason]));
    form.appendChild(msg);
    form.appendChild(h('button', { type: 'submit', cls: 'ed-btn', text: 'Send request' }));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!from.value || !to.value) { msg.textContent = 'Choose the dates.'; return; }
      if (to.value < from.value) { msg.textContent = 'The “Through” date is before the “From” date.'; return; }
      if (to.value < iso(new Date())) { msg.textContent = 'Those dates have already passed.'; return; }
      if (!all.checked && !st.value) { msg.textContent = 'Choose a start time, or tick All day.'; return; }
      msg.textContent = 'Sending…';
      ctx.sb.from('time_off').insert({ emp: T.me.employee.id, start_date: from.value, end_date: to.value, all_day: all.checked, start_time: all.checked ? '' : st.value, end_time: all.checked ? '' : (et.value || ''), reason: reason.value.trim() }).then(function (r) {
        if (r.error) { msg.textContent = 'Couldn’t send the request. Check your connection and try again.'; return; }
        msg.textContent = ''; ctx.status('Request sent. You’ll see here when a manager approves it.', 'ok'); paintMine(ctx, body);
      }, function () { msg.textContent = 'Couldn’t send the request. Check your connection and try again.'; });
    });
    var list = h('ul', { cls: 'cv-reqs' }, [h('li', { cls: 'sc-empty', text: 'Loading your requests…' })]);
    body.appendChild(h('div', { cls: 'cv-cols' }, [h('section', null, [h('h2', { cls: 'cv-h2', text: 'Your requests' }), list]), form]));
    ctx.sb.from('time_off').select('*').eq('emp', T.me.employee.id).order('start_date', { ascending: false }).limit(60).then(function (r) {
      list.innerHTML = '';
      var rows = r.error ? [] : r.data || [];
      if (!rows.length) { list.appendChild(h('li', { cls: 'sc-empty', text: r.error ? 'Couldn’t load your requests.' : 'No requests yet.' })); return; }
      rows.forEach(function (t) {
        var cancel = t.status === 'pending' ? h('button', { type: 'button', cls: 'ed-btn small', text: 'Cancel request' }) : null;
        if (cancel) cancel.addEventListener('click', function () {
          if (!cancel.dataset.armed) { cancel.dataset.armed = '1'; cancel.textContent = 'Click again to cancel'; setTimeout(function () { if (cancel.isConnected) { delete cancel.dataset.armed; cancel.textContent = 'Cancel request'; } }, 3000); return; }
          ctx.sb.from('time_off').delete().eq('id', t.id).then(function (x) { if (x.error) { ctx.status('Couldn’t cancel. Try again.', 'err'); return; } paintMine(ctx, body); });
        });
        list.appendChild(h('li', { cls: 'cv-req ' + t.status }, [
          h('div', { cls: 'cv-req-h' }, [h('b', { text: t.start_date === t.end_date ? dayLabel(t.start_date) : dayLabel(t.start_date) + ' – ' + dayLabel(t.end_date) }),
            h('span', { cls: 'sc-pill ' + (t.status === 'approved' ? 'ok' : t.status === 'pending' ? 'warn' : ''), text: t.status === 'pending' ? 'Waiting for approval' : t.status === 'approved' ? 'Approved' : 'Not approved' }), cancel]),
          h('p', { text: offText(t) + (t.reason ? ' · ' + t.reason : '') }),
          t.decision_note ? h('p', { cls: 'cv-note', text: 'Manager note: ' + t.decision_note }) : null
        ]));
      });
    });
  }

  window.EdenCalView = { schedule: showSchedule, timeoff: showTimeOff };
})();

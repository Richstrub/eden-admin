/* Eden staff site.
 *
 * Sign-in is Supabase email + password. What each person may do is enforced by the
 * database (see supabase/schema.sql), using their role in the staff table:
 *   owner, manager, kitchen  can edit the menu and Supper Club page
 *   foh                      can view
 * The page only mirrors those rules so people see "view only" instead of errors.
 *
 * Website content lives in the site_docs table, one row per document:
 *   site/menu               { version, allergy, updatedAt, tabs:[{ id, label, gids }] }
 *   site/menu/groups/{gid}  { title, note, noteAfter, items:[...] }   one per menu section
 *   site/supper             the Supper Club page
 * The public website reads the same rows and updates live.
 */
(function () {
  'use strict';
  var CFG = window.EDEN_STAFF_CONFIG || {};
  var EDIT_ROLES = ['owner', 'manager', 'kitchen'];
  var ROLE_NAMES = { owner: 'Owner', manager: 'Manager', kitchen: 'Kitchen', foh: 'Front of House', scheduler: 'Manager' };
  var $ = function (id) { return document.getElementById(id); };
  var screens = ['loading', 'signin', 'newpw', 'noaccess', 'app'];
  function show(id) { screens.forEach(function (s) { $(s).hidden = s !== id; }); }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

  if (!window.supabase || !CFG.supabase || !CFG.supabase.url) {
    $('loadingMsg').textContent = 'Could not load the sign-in service. Check your internet connection and reload.';
    return;
  }
  var sb = window.supabase.createClient(CFG.supabase.url, CFG.supabase.key);
  if (CFG.publicSite) $('viewSite').href = CFG.publicSite; else $('viewSite').hidden = true;

  /* ---------------- sign-in ---------------- */
  var session = null, role = null, started = false, recovering = /type=recovery/.test(location.hash);

  var signinForm = $('signin').querySelector('form'), signinMsg = signinForm.querySelector('.msg');
  signinForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = signinForm.email.value.trim(), pw = signinForm.password.value;
    if (!email || !pw) { signinMsg.textContent = 'Enter your email and password.'; return; }
    signinMsg.textContent = 'Signing in…';
    window.EdenAccount.markSignIn();
    sb.auth.signInWithPassword({ email: email, password: pw }).then(function (r) {
      if (r.error) {
        signinMsg.textContent = /rate|too many/i.test(r.error.message || '') ? 'Too many attempts. Try again in a few minutes.' : /not confirmed/i.test(r.error.message || '') ? 'This account still needs its confirmation email. Ask a manager to switch it on (Schedule › Employees).' : 'That email and password did not work. New to the team? Use the link below to create your account.';
        return;
      }
      signinForm.password.value = ''; signinMsg.textContent = '';
    });
  });
  signinForm.querySelector('[data-act="reset"]').addEventListener('click', function () {
    var email = signinForm.email.value.trim();
    if (!email) { signinMsg.textContent = 'Enter your email above first.'; return; }
    signinMsg.textContent = 'Sending…';
    sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }).then(function (r) {
      signinMsg.textContent = r.error ? 'Could not send the email. Try again in a minute.' : 'If that address has a staff account, a reset link is on its way.';
    });
  });

  // choosing a new password: after a "Forgot password?" email link, or a temporary password a manager set
  var pwForm = $('newpw').querySelector('form'), mustChange = false;
  window.EdenAccount.choose(sb, pwForm, function () {
    recovering = false; mustChange = false; history.replaceState(null, '', location.pathname); enter();
  });
  document.querySelectorAll('[data-act="chpw"]').forEach(function (b) { b.addEventListener('click', function () { window.EdenAccount.change(sb); }); });

  document.querySelectorAll('[data-act="signout"]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (ed.dirty) { save(); }
      sb.auth.signOut().then(function () { location.replace(location.pathname); });
    });
  });

  sb.auth.onAuthStateChange(function (event, s) {
    session = s;
    if (event === 'PASSWORD_RECOVERY') { recovering = true; $('newpwMsg').textContent = 'Choose a new password (at least 10 characters).'; show('newpw'); return; }
    if (event === 'SIGNED_OUT' || !s) { role = null; entered = null; show('signin'); return; }
    if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
      if (recovering) { show('newpw'); return; }
      if (entered && s.user && entered === s.user.id && !$('app').hidden) return;   // same person (e.g. checking their password): stay put
      enter();
    }
  });

  var entered = null;
  function enter() {
    if (!session) { show('signin'); return; }
    show('loading'); $('loadingMsg').textContent = 'Checking your access…';
    window.EdenAccount.mustChange(sb).then(function (must) {
      if (must) { mustChange = true; $('newpwMsg').textContent = 'A manager set a temporary password for you. Choose your own password to continue (at least 10 characters).'; show('newpw'); return; }
      enterApp();
    });
  }
  function enterApp() {
    sb.rpc('staff_role').then(function (r) {
      if (r.error) { $('loadingMsg').textContent = 'Could not reach the database. Check your connection and reload.'; return; }
      role = r.data || null;
      if (role === 'hub') { location.replace('hub/'); return; }   // the Hub's own login only opens the Hub
      var email = session.user && session.user.email;
      // no staff role: an employee whose access level is Manager can still use the Schedule
      var tier = role ? Promise.resolve(null) : sb.rpc('team_me').then(function (t) { return t && !t.error ? t.data : null; }, function () { return null; });
      return tier.then(function (me) {
      if (!role && me && me.access === 'manager') role = 'scheduler';
      if (!role) {
        $('noaccessMsg').textContent = 'You are signed in as ' + email + '. This is the managers\u2019 site. Your schedule and the team message board are on the staff schedule page.';
        show('noaccess'); return;
      }
      var nameP = role === 'scheduler' ? Promise.resolve({ data: { name: me.employee && me.employee.name } })
        : sb.from('staff').select('name').eq('user_id', session.user.id).maybeSingle();
      return nameP.then(function (n) {
        var name = (n && n.data && n.data.name) || email;
        $('who').innerHTML = '';
        var b = document.createElement('b'); b.textContent = name; $('who').appendChild(b);
        $('who').appendChild(document.createTextNode(ROLE_NAMES[role] || role));
        $('whoAv').textContent = String(name).split(/[\s@]+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0]; }).join('').toUpperCase();
        ed.canWrite = EDIT_ROLES.indexOf(role) !== -1;
        staffName = name;
        document.querySelectorAll('[data-mgr]').forEach(function (el) { el.hidden = !isMgr(); });
        document.querySelectorAll('[data-menu]').forEach(function (el) { el.hidden = role === 'scheduler'; });
        document.querySelectorAll('[data-prep]').forEach(function (el) { el.hidden = !canPrep(); });
        document.querySelectorAll('[data-owner]').forEach(function (el) { el.hidden = role !== 'owner'; });
        document.querySelectorAll('[data-mailer]').forEach(function (el) { el.hidden = !canMail(); });
        fixNav();
        // a menu group with nothing this person can open is left out
        document.querySelectorAll('.sb-group').forEach(function (g) { if (!g.hasAttribute('data-owner')) g.hidden = ![].some.call(g.querySelectorAll('a'), function (a) { return !a.hidden; }); });
        show('app'); entered = session.user.id;
        window.EdenAccount.visit(sb, 'admin');
        if (window.EdenNotes) window.EdenNotes.init({ sb: sb, status: status, name: name, canCal: isMgr(), canShare: isMgr(), canMail: canMail(), canRecipes: isMgr(), isOwner: role === 'owner' });
        if (!started) { started = true; if (role !== 'scheduler') startData(); }
        loadSections().then(route);
        refreshToday();
        tempCount();
        mailCounts();
      });
      });
    });
  }

  /* ---------------- pages: Home, Menu, Schedule ---------------- */
  var VIEWS = { schedview: 'viewSchedView', timeoff: 'viewTimeoff', soon: 'viewSoon', home: 'viewHome', menu: 'viewMenu', schedule: 'viewSchedule', prep: 'viewPrep', inventory: 'viewInventory', todo: 'viewTodo', recipes: 'viewRecipes', menucosts: 'viewMenuCosts', calendar: 'viewCalendar', analytics: 'viewAnalytics', catering: 'viewCatering', payroll: 'viewPayroll', preshift: 'viewPreshift', resources: 'viewResources', orders: 'viewOrders', checklists: 'viewChecklists', eod: 'viewEod', email: 'viewEmail', promo: 'viewPromo', employees: 'viewEmployees', partners: 'viewPartners', temps: 'viewTemps', reviews: 'viewReviews' };
  // where each page sits in the menu (shown at the top of the page) and its browser-tab title
  var PAGES = { soon: ['', ''], home: ['', 'Today'], menu: ['Service', 'Menu'], prep: ['Service', 'Prep List'], recipes: ['Service', 'Recipes'], menucosts: ['Service', 'Menu costs'],
    orders: ['Service', 'Ordering'], inventory: ['Office', 'Inventory'], preshift: ['Service', 'Pre-Shift'], checklists: ['Service', 'Checklists'], todo: ['Service', 'To-Do List'],
    eod: ['Service', 'End of day report'], temps: ['Service', 'Temperatures'], resources: ['Service', 'Resources'],
    calendar: ['Calendar', 'Calendar'], schedview: ['Calendar', 'Schedule'], timeoff: ['Calendar', 'Time off requests'], catering: ['Catering & events', 'Events & BEOs'],
    payroll: ['Team', 'Payroll'], employees: ['Team', 'Employees'], reviews: ['Team', 'Employee Reviews'], schedule: ['Team', 'Edit the schedule'],
    email: ['Communications', 'Business email'], promo: ['Communications', 'Promotional email'],
    analytics: ['Website', 'Analytics & History'], partners: ['Website', 'Partner stories'] };
  var view = null, menuOpened = false, staffName = '';
  var SOON_PAGE = { schedule: ['Calendar', 'Schedule', 'The published schedule, to look at (not change). Managers edit it under Office → Team → Edit the schedule.'],
    timeoff: ['Calendar', 'Time off requests', 'Staff ask for days off here, and managers approve or decline them.'],
    invoices: ['Financials', 'Invoices', 'Every supplier and payroll invoice in one place, by week and vendor.'],
    pnl: ['Financials', 'Profit and Loss', 'Sales, cost of goods, labor and other costs by week and month, with the profit left over.'] };
  function paintSoon(k) {
    var el = $('viewSoon'), p = SOON_PAGE[k] || ['', 'Coming soon', ''];
    el.innerHTML = '';
    var h1 = document.createElement('h1'); h1.className = 'sc-week'; h1.textContent = p[1];
    var d = document.createElement('p'); d.className = 'an-sub'; d.textContent = p[2];
    var n = document.createElement('p'); n.className = 'soon-note'; n.textContent = 'This page is being built next.';
    var kick = document.createElement('p'); kick.className = 'sc-eyebrow'; kick.textContent = p[0];
    el.appendChild(kick); el.appendChild(h1); el.appendChild(d); el.appendChild(n);
  }
  function isMgr() { return role === 'owner' || role === 'manager' || role === 'scheduler'; }
  // Team > Employees > Permissions: sections switched off for this login (Kitchen and Front-of-house logins)
  var SECT = null, SECT_OF = { preshift: 'preshift', resources: 'resources', recipes: 'recipes', calendar: 'calendar', prep: 'prep' };
  function loadSections() {
    if (isMgr()) { SECT = null; return Promise.resolve(); }
    return sb.rpc('my_sections').then(function (r) {
      SECT = r && !r.error && r.data ? r.data : null;
      document.querySelectorAll('#app [data-view]').forEach(function (a) { var k = SECT_OF[a.getAttribute('data-view')]; if (k && SECT && SECT[k] === false) a.hidden = true; });
      fixNav();
    }, function () { SECT = null; });
  }
  // hide a heading with nothing under it, and a main section (Calendar, Office, Website) with nothing in it, for this login
  function fixNav() {
    document.querySelectorAll('.sb-nav .sb-group').forEach(function (g) { if (!g.hasAttribute('data-owner') || role === 'owner') g.hidden = ![].some.call(g.querySelectorAll('a'), function (a) { return !a.hidden; }); });
    document.querySelectorAll('.sb-nav .sb-sec').forEach(function (sec) {
      if (sec.hasAttribute('data-owner') && role !== 'owner') { sec.hidden = true; return; }
      var any = false, n = sec.nextElementSibling;
      while (n && !n.classList.contains('sb-sec')) { if (n.classList.contains('sb-group') && !n.hidden) any = true; n = n.nextElementSibling; }
      sec.hidden = !any;
    });
  }
  function canPrep() { return isMgr() || role === 'kitchen'; }
  function canMail() { return role === 'owner' || role === 'manager'; }
  function mailCtx() { return { sb: sb, el: $('viewEmail'), status: status, role: role, uid: session && session.user && session.user.id, name: staffName }; }
  function mailCounts() { if (canMail() && window.EdenMail) window.EdenMail.counts(mailCtx()); }
  setInterval(function () { if (!$('app').hidden && view !== 'email') mailCounts(); }, 180000);
  function route() {
    if (window.EdenChecklists && window.EdenChecklists.dirty() && location.hash !== '#checklists/edit' && !confirm('Leave without saving your checklist changes?')) { history.replaceState(null, '', '#checklists/edit'); return; }
    if ($('app').hidden) return;
    var v = (location.hash || '').replace(/^#/, ''), sub = '';
    if (v === 'history') v = 'analytics/history';   // History now lives under Analytics
    // pages in the new menu that are still being built
    var SOON_OF = {};
    if (v === 'calendar/schedule') v = 'schedview'; else if (v === 'calendar/timeoff') v = 'timeoff';
    if (SOON_OF[v]) { sub = SOON_OF[v]; v = 'soon'; }
    var invSub = '';   // #financials/invoices/reconcile and /accounts: pages of Invoices
    var menuTab = null;   // #menu/supper and #menu/library open the menu editor on that tab
    if (v === 'menu/supper' || v === 'menu/library') { menuTab = v.slice(5); v = 'menu'; }
    if (v.indexOf('analytics/') === 0) { sub = { history: 'history', logins: 'logins' }[v.slice(10)] || ''; v = 'analytics'; }
    if (v === 'financials/products') { v = 'payroll'; sub = 'products'; }
    else if (v === 'financials/pnl') { v = 'payroll'; sub = 'pnl'; }
    else if (v.indexOf('financials/invoices') === 0) { invSub = (/^financials\/invoices\/(reconcile|accounts)$/.exec(v) || [])[1] || ''; v = 'payroll'; sub = 'invoices'; }
    else if (v === 'financials') { v = 'payroll'; sub = 'overview'; }   // Financials: the overview, Payroll and Pay rates
    else if (v.indexOf('payroll/') === 0) { sub = { rates: 'rates', overview: 'overview', past: 'past' }[v.slice(8)] || 'week'; v = 'payroll'; }
    else if (v === 'payroll') sub = 'week';
    if (v.indexOf('eod/') === 0) { sub = v.slice(4); v = 'eod'; if (!/^(past|download|r\/[0-9a-f-]{36})$/.test(sub) || (sub === 'download' && role !== 'owner')) sub = sub === 'download' ? 'past' : ''; }
    if (v.indexOf('employees/') === 0) { sub = v.slice(10) === 'permissions' && role === 'owner' ? 'permissions' : ''; v = 'employees'; }
    if (v.indexOf('checklists/') === 0) { sub = v.slice(11) === 'edit' && isMgr() ? 'edit' : ''; v = 'checklists'; }
    if (v.indexOf('temps/') === 0) { sub = v.slice(6); v = 'temps'; if (sub !== 'log' && !(sub === 'setup' && isMgr())) sub = ''; }
    if (v.indexOf('promo/') === 0) { sub = v.slice(6); v = 'promo'; if (!/^(list|e\/[0-9a-f-]{36})$/.test(sub)) sub = ''; }
    var calFocus = null;   // #calendar/e/<date>/<event id>: open the calendar on that day with the event showing (from Today)
    if (v.indexOf('calendar/e/') === 0) { var cm = /^calendar\/e\/(\d{4}-\d{2}-\d{2})\/(.*)$/.exec(v); if (cm) calFocus = { date: cm[1], id: decodeURIComponent(cm[2]) }; v = 'calendar'; }
    var invArg = '';
    if (v.indexOf('inventory/') === 0) { invArg = v.slice(10); if (/^(food|beverages|dry|wine-match)$/.test(invArg)) { sub = invArg; invArg = ''; } v = 'inventory'; }   // back from connecting the scanner's Google Drive folder
    var mailArg = '';
    if (v.indexOf('email/') === 0) { mailArg = v.slice(6); v = 'email'; }   // back from connecting a mailbox with Google
    if (!VIEWS[v] || ((v === 'schedule' || v === 'catering') && !isMgr()) || (v === 'menu' && role === 'scheduler') || ((v === 'prep' || v === 'inventory' || v === 'temps') && !canPrep()) || ((v === 'analytics' || v === 'payroll' || v === 'partners') && role !== 'owner') || (v === 'email' && !canMail()) || (v === 'eod' && !isMgr()) || (v === 'promo' && !isMgr()) || (v === 'employees' && !isMgr()) || (v === 'reviews' && !isMgr()) || (v === 'menucosts' && !isMgr()) || (SECT && SECT_OF[v] && SECT[SECT_OF[v]] === false)) { v = 'home'; sub = ''; }
    var want = v === 'schedview' ? '#calendar/schedule' : v === 'timeoff' ? '#calendar/timeoff' : v === 'soon' ? '#' + Object.keys(SOON_OF).filter(function (k) { return SOON_OF[k] === sub; })[0] : v === 'menu' && menuTab ? '#menu/' + menuTab : v === 'payroll' ? (sub === 'overview' ? '#financials' : sub === 'products' ? '#financials/products' : sub === 'pnl' ? '#financials/pnl' : sub === 'invoices' ? '#financials/invoices' + (invSub ? '/' + invSub : '') : sub === 'rates' ? '#payroll/rates' : sub === 'past' ? '#payroll/past' : '#payroll') : '#' + v + (sub ? '/' + sub : '');
    if (want !== location.hash) history.replaceState(null, '', want);
    if (view === 'analytics' && v !== 'analytics' && window.EdenAnalytics) window.EdenAnalytics.hide();
    if (view === 'payroll' && v !== 'payroll' && window.EdenPayroll) window.EdenPayroll.hide();
    if (view === 'email' && v !== 'email' && window.EdenMail) window.EdenMail.hide();
    if (view === 'eod' && window.EdenEOD) window.EdenEOD.hide();
    if (view === 'promo' && window.EdenPromo) window.EdenPromo.hide();
    if (view === 'menu' && v !== 'menu' && ed.dirty) save();
    view = v;
    Object.keys(VIEWS).forEach(function (k) { $(VIEWS[k]).hidden = k !== v; });
    var full = v === 'menu' && menuTab ? 'menu/' + menuTab : v + (sub ? '/' + sub : ''), exact = !!document.querySelector('#app [data-view="' + full + '"]');
    document.querySelectorAll('#app [data-view]').forEach(function (a) { var dv = a.getAttribute('data-view'); a.setAttribute('aria-current', (exact ? dv === full : dv === v) ? 'true' : 'false'); });
    $('edSave').hidden = v !== 'menu';
    $('printMenusBtn').hidden = v !== 'menu' || !window.EdenMenuPrint;
    var pg = PAGES[v] || ['', ''];
    if (v === 'soon') pg = SOON_PAGE[sub] ? [SOON_PAGE[sub][0], SOON_PAGE[sub][1]] : pg;
    else if (v === 'menu' && menuTab === 'supper') pg = ['Catering & events', 'Supper Club'];
    else if (v === 'payroll') pg = sub === 'week' || sub === 'past' ? ['Team', sub === 'past' ? 'Past Payroll' : 'Payroll'] : ['Financials', sub === 'products' ? 'Product Sales' : sub === 'pnl' ? 'Profit and Loss' : sub === 'invoices' ? 'Invoices' : 'Overview'];
    var subName = v === 'payroll' ? (sub === 'invoices' && invSub ? { reconcile: 'Reconcile bank account', accounts: 'Chart of accounts' }[invSub] : '') : v === 'payroll' ? ({ rates: 'Pay rates', week: 'Payroll', past: 'Past payroll', products: 'Product sales' }[sub] || '') : v === 'analytics' && sub === 'history' ? 'History' : v === 'analytics' && sub === 'logins' ? 'Staff logins' : v === 'eod' ? ({ past: 'Past reports', download: 'Download reports' }[sub] || (sub ? 'Report' : '')) : v === 'promo' ? (sub === 'list' ? 'Guest list' : sub ? 'Email' : '') : v === 'employees' && sub === 'permissions' ? 'Permissions' : v === 'inventory' ? ({ food: 'Food', beverages: 'Beverages', dry: 'Dry goods', 'wine-match': 'Wine list ↔ Square' }[sub] || '') : '';
    document.title = v === 'home' ? 'Today · Eden Staff' : (subName ? subName + ' · ' : '') + pg[1] + ' · Eden Staff';
    var crumb = $('sbCrumb'); crumb.innerHTML = '';
    if (pg[0]) { var g = document.createElement('span'); g.className = 'sb-crumb-g'; g.textContent = pg[0] + ' /'; crumb.appendChild(g); crumb.appendChild(document.createTextNode(' ')); }
    crumb.appendChild(document.createTextNode(pg[1] + (subName ? ' · ' + subName : '')));
    closeDrawer();
    paintBack();
    if (v === 'soon') { status(''); paintSoon(sub); }
    if (v === 'schedview') { status(''); if (window.EdenCalView) window.EdenCalView.schedule({ sb: sb, el: $('viewSchedView'), status: status, isMgr: isMgr() }); }
    if (v === 'timeoff') { status(''); if (window.EdenCalView) window.EdenCalView.timeoff({ sb: sb, el: $('viewTimeoff'), status: status, isMgr: isMgr(), role: role, user: session && session.user }); }
    if (v === 'menu') {
      if (menuTab) { ed.tab = menuTab; if (menuOpened) edRender(); }
      else if (ed.tab === 'supper' && location.hash === '#menu') { ed.tab = 0; if (menuOpened) edRender(); }
      INV.items = null; // pick up inventory changes made since
      if (!menuOpened && store.loaded) { menuOpened = true; openEditor(); }
      else if (!store.loaded) status('Loading the menu…');
      else status(ed.dirty ? 'Unsaved changes. Publishing automatically…' : (ed.canWrite ? 'Ready. Changes publish to the website automatically.' : 'View only. Your role can see the menu but not change it.'), ed.dirty ? 'dirty' : (ed.canWrite ? '' : 'err'));
    } else if (v === 'schedule') {
      status('');
      if (window.EdenSchedule) window.EdenSchedule.show({ sb: sb, el: $('viewSchedule'), status: status, role: role, user: session && session.user });
    } else if (v === 'catering') {
      status('');
      if (window.EdenInquiries) window.EdenInquiries.show({ sb: sb, el: $('viewCatering'), status: status, name: staffName, uid: session && session.user && session.user.id, canDelete: role === 'owner' });
    } else if (v === 'analytics') {
      status('');
      if (window.EdenAnalytics) window.EdenAnalytics.show({ sb: sb, el: $('viewAnalytics'), status: status, sub: sub });
    } else if (v === 'payroll') {
      status('');
      if (window.EdenPayroll) window.EdenPayroll.show({ sb: sb, el: $('viewPayroll'), status: status, sub: sub, name: staffName });
    } else if (v === 'calendar') {
      status('');
      if (window.EdenCal) window.EdenCal.show({ sb: sb, el: $('viewCalendar'), status: status, name: staffName, canEdit: isMgr(), focus: calFocus });
    } else if (v === 'recipes') {
      status('');
      if (window.EdenRecipes) window.EdenRecipes.show({ sb: sb, el: $('viewRecipes'), status: status, name: staffName, canEdit: isMgr(), costs: isMgr(), addMenuItem: ed.canWrite ? addMenuItem : null, getMenu: function () { return menuData || assembleMenu() || null; } });
    } else if (v === 'menucosts') {
      status('');
      if (window.EdenMenuCost) window.EdenMenuCost.show({ sb: sb, el: $('viewMenuCosts'), status: status, getMenu: function () { return menuData || assembleMenu() || null; } });
    } else if (v === 'todo') {
      status('');
      if (window.EdenNotes) window.EdenNotes.showTodo({ sb: sb, el: $('viewTodo'), status: status, name: staffName });
    } else if (v === 'reviews') {
      if (window.EdenReviews) window.EdenReviews.show({ sb: sb, el: $('viewReviews'), status: status, role: role, name: staffName });
    } else if (v === 'temps') {
      status('');
      if (window.EdenTemps) window.EdenTemps.show({ sb: sb, el: $('viewTemps'), status: status, role: role, name: staffName, sub: sub });
    } else if (v === 'inventory') {
      status('');
      if (!store.loaded) loadAll().catch(function () {}); // menu, for "add from the menu" 
      if (window.EdenInventory) window.EdenInventory.show({ sb: sb, el: $('viewInventory'), status: status, role: role, name: staffName, arg: invArg, sub: sub, addMenuItem: function (o) { return ed.canWrite ? addMenuItem(o) : Promise.resolve(false); }, canAddMenu: function () { return !!ed.canWrite; }, renameMenuItem: function (o) { return renameMenuItem(o); }, updateMenuItem: function (o) { return updateMenuItem(o); },
        getMenu: function () { return menuData || assembleMenu() || null; } });
    } else if (v === 'prep') {
      status('');
      showPrep();
      if (!store.loaded) loadAll().then(showPrep, function () { status('Couldn’t load the menu. Check your connection and reload.', 'err'); });
    } else if (v === 'email') {
      status('');
      if (window.EdenMail) window.EdenMail.show(Object.assign(mailCtx(), { sub: mailArg }));
    } else if (v === 'eod') {
      status('');
      if (window.EdenEOD) window.EdenEOD.show({ sb: sb, el: $('viewEod'), status: status, role: role, name: staffName, uid: session && session.user && session.user.id, sub: sub });
    } else if (v === 'preshift') {
      status('');
      if (window.EdenPreshift) window.EdenPreshift.show({ sb: sb, el: $('viewPreshift'), status: status, role: role, name: staffName, sec: SECT });
    } else if (v === 'employees') {
      status('');
      $('empPeople').hidden = sub === 'permissions'; $('empPerms').hidden = sub !== 'permissions';
      if (sub === 'permissions') { if (window.EdenPerms) window.EdenPerms.show({ sb: sb, el: $('empPerms') }); }
      else if (window.EdenSchedule) window.EdenSchedule.show({ sb: sb, el: $('empPeople'), status: status, role: role, user: session && session.user, mode: 'people' });
    } else if (v === 'promo') {
      status('');
      if (window.EdenPromo) window.EdenPromo.show({ sb: sb, el: $('viewPromo'), status: status, role: role, name: staffName, sub: sub });
    } else if (v === 'orders') {
      status('');
      if (window.EdenOrders) window.EdenOrders.show({ sb: sb, el: $('viewOrders'), mode: 'admin' });
    } else if (v === 'checklists') {
      status('');
      if (window.EdenChecklists) { if (sub === 'edit') window.EdenChecklists.edit({ sb: sb, el: $('viewChecklists'), status: status }); else window.EdenChecklists.show({ sb: sb, el: $('viewChecklists'), mode: 'admin' }); }
    } else if (v === 'partners') {
      status('');
      if (window.EdenPartners) window.EdenPartners.show({ sb: sb, el: $('viewPartners'), status: status });
    } else if (v === 'resources') {
      status('');
      if (window.EdenResources) window.EdenResources.show({ sb: sb, el: $('viewResources'), status: status, role: role, name: staffName });
    } else {
      status(''); renderHome();
    }
  }
  /* ---------------- side menu (a drawer on phones and small tablets) ---------------- */
  function openDrawer() { $('app').classList.add('sb-open'); $('sbScrim').hidden = false; $('sbOpen').setAttribute('aria-expanded', 'true'); var f = $('sideNav').querySelector('[aria-current="true"]') || $('sbClose'); setTimeout(function () { f.focus(); }, 50); }
  function closeDrawer() { if (!$('app').classList.contains('sb-open')) return; $('app').classList.remove('sb-open'); $('sbScrim').hidden = true; $('sbOpen').setAttribute('aria-expanded', 'false'); }
  $('sbOpen').addEventListener('click', openDrawer);
  // hold the EDEN logo (top left) to refresh the page — handy on the iPad and phone, where there's no refresh button
  (function () {
    var HOLD = 650, t = null, fired = false, el = null, sx = 0, sy = 0;
    function cancel() { clearTimeout(t); t = null; if (el) el.classList.remove('holding'); }
    function fire() {
      fired = true; if (el) { el.classList.remove('holding'); el.classList.add('refreshing'); }
      if (navigator.vibrate) try { navigator.vibrate(15); } catch (x) {}
      status('Refreshing…', 'dirty');
      var waits = [];
      try { if (window.EdenInventory && window.EdenInventory.saveNow) waits.push(window.EdenInventory.saveNow()); } catch (x) {}
      Promise.race([Promise.all(waits), new Promise(function (r) { setTimeout(r, 2500); })]).then(function () { setTimeout(function () { location.reload(); }, 150); });
    }
    [].forEach.call(document.querySelectorAll('[data-holdrefresh]'), function (b) {
      b.addEventListener('pointerdown', function (e) { if (e.button) return; fired = false; el = b; sx = e.clientX; sy = e.clientY; b.classList.add('holding'); t = setTimeout(fire, HOLD); });
      b.addEventListener('pointermove', function (e) { if (t && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) cancel(); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { b.addEventListener(ev, function () { if (!fired) cancel(); }); });
      b.addEventListener('click', function (e) { if (fired) { e.preventDefault(); e.stopPropagation(); } }, true);
      b.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    });
  })();
  // on a wide screen the menu can be tucked away: then it works like the phone drawer (☰, or swipe right from the left)
  function setCollapsed(on) {
    var app = $('app'); app.classList.toggle('sb-collapsed', on);
    try { localStorage.setItem('eden-sb-collapsed', on ? '1' : ''); } catch (x) {}
    var b = $('sbPin'); b.innerHTML = on ? 'Show menu &raquo;' : '&laquo; Hide menu'; b.setAttribute('aria-label', on ? 'Show the menu' : 'Hide the menu'); b.title = on ? 'Keep the menu showing' : 'Hide the menu (swipe right from the left edge, or tap ☰, to bring it back)';
    if (!on) { app.classList.remove('sb-open'); $('sbScrim').hidden = true; }
  }
  try { if (localStorage.getItem('eden-sb-collapsed')) setCollapsed(true); } catch (x) {}
  $('sbPin').addEventListener('click', function () { var on = !$('app').classList.contains('sb-collapsed'); if (on) { setCollapsed(true); closeDrawer(); } else setCollapsed(false); });
  $('sbClose').addEventListener('click', function () { closeDrawer(); $('sbOpen').focus(); });
  $('sbScrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('app').classList.contains('sb-open')) { closeDrawer(); $('sbOpen').focus(); } });
  /* swipe right anywhere to pull the menu open (it follows your finger); swipe left to push it closed */
  (function swipe() {
    var app = $('app'), sb = app.querySelector('.sb'), scrim = $('sbScrim');
    var g = null;   // the gesture in progress
    function drawerMode() { return window.matchMedia('(max-width:1023px)').matches || app.classList.contains('sb-collapsed'); }
    function blocked(t) {   // a touch that belongs to something else: typing, sliders, pop-ups, or a box that scrolls sideways
      if (document.querySelector('dialog[open], .sc-modal, .mp-back, .acct-back')) return true;
      for (var el = t; el && el !== document.body; el = el.parentElement) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return true;
        if (el.scrollWidth > el.clientWidth + 2) {
          var ox = getComputedStyle(el).overflowX;
          if ((ox === 'auto' || ox === 'scroll') && el.scrollLeft > 0) return true;   // let it scroll back left first
        }
      }
      return false;
    }
    function place(x) { sb.style.transform = 'translateX(' + Math.min(0, x) + 'px)'; }
    document.addEventListener('touchstart', function (e) {
      g = null;
      if (!drawerMode() || e.touches.length !== 1) return;
      var open = app.classList.contains('sb-open');
      if (!open && blocked(e.target)) return;
      var p = e.touches[0];
      g = { x: p.clientX, y: p.clientY, t: Date.now(), open: open, w: sb.offsetWidth, on: false, dx: 0 };
      // a swipe that starts at the very left edge would also trigger Safari's own "swipe back" (which slides in a
      // snapshot of the previous page, menu and all, underneath this one). Claim it for the menu instead.
      if (!open && p.clientX <= 24 && e.cancelable && !(e.target.closest && e.target.closest('a,button,input,select,textarea,label,[role="button"]'))) e.preventDefault();
    }, { passive: false });
    document.addEventListener('touchmove', function (e) {
      if (!g) return;
      var p = e.touches[0], dx = p.clientX - g.x, dy = p.clientY - g.y;
      if (!g.on) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        if (Math.abs(dy) > Math.abs(dx) * 0.7 || (g.open ? dx > 0 : dx < 0)) { g = null; return; }   // scrolling, or the wrong way
        g.on = true; sb.style.transition = 'none';
        if (!g.open) { scrim.hidden = false; scrim.style.opacity = '0'; }
      }
      g.dx = dx;
      var x = g.open ? dx : dx - g.w;
      place(x);
      scrim.style.opacity = String(Math.max(0, Math.min(1, 1 + Math.min(0, x) / g.w)));
      if (e.cancelable) e.preventDefault();
    }, { passive: false });
    function end() {
      if (!g || !g.on) { g = null; return; }
      var fast = Math.abs(g.dx) / Math.max(1, Date.now() - g.t) > 0.45, far = Math.abs(g.dx) > g.w * 0.35;
      var wasOpen = g.open; g = null;
      sb.style.transition = ''; sb.style.transform = ''; scrim.style.opacity = '';
      if (!wasOpen) { if (fast || far) openDrawer(); else scrim.hidden = true; }
      else if (fast || far) closeDrawer();
    }
    document.addEventListener('touchend', end);
    document.addEventListener('touchcancel', end);
  })();
  $('sideNav').addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]'); if (!a) return;
    try { sessionStorage.removeItem('eden-from-today'); } catch (x) {}   // chose a page from the menu, not from Today
    var acct = $('sideNav').querySelector('.sb-acct'); if (acct) acct.open = false;
    if (a.getAttribute('href') === location.hash) closeDrawer();
  });
  // "← Today · 3 left" when a page was opened from the Today list
  var todayLeft = 0;
  function paintBack() {
    var from = false; try { from = sessionStorage.getItem('eden-from-today') === '1'; } catch (x) {}
    var b = $('sbBack');
    b.hidden = !(from && view !== 'home');
    b.textContent = '\u2190 Today' + (todayLeft ? ' \u00b7 ' + todayLeft + ' left' : '');
  }
  function todayCtx() { return { sb: sb, el: $('viewHome'), status: status, role: role, name: staffName, isMgr: isMgr(), isOwner: role === 'owner', canPrep: canPrep(), site: CFG.publicSite || '', onCounts: paintCounts }; }
  function paintCounts(c) {
    todayLeft = c.total || 0;
    var set = function (k, v, on) { document.querySelectorAll('[data-badge="' + k + '"]').forEach(function (el) { el.textContent = v || ''; el.hidden = !v; el.classList.toggle('on', !!on); }); };
    set('today', c.total ? String(c.total) : '', true);
    set('catering', c.catering ? String(c.catering) : '');
    set('inventory', c.inventory ? c.inventory + ' low' : '');
    set('schedule', c.schedule ? String(c.schedule) : '');
    set('payroll', c.payroll || '');
    set('reviews', c.reviews ? c.reviews + ' due' : '');
    paintBack();
  }
  // Temperatures: how many coolers or freezers are out of range now (menu badge)
  function tempCount() {
    if (!window.EdenTemps || !role || !canPrep()) return;
    // units out of their limits (the notification at the top of every page, and the menu badge), and the ROP plan
    // thermometer's weekly calibration
    Promise.all([window.EdenTemps.alerts({ sb: sb }), window.EdenTemps.calDue ? window.EdenTemps.calDue({ sb: sb }) : null]).then(function (res) {
      var a = res[0] || [], c = res[1], n = a.filter(function (x) { return x.cls === 'bad'; }).length, due = c && (c.cls === 'due' || c.cls === 'off');
      var t = n ? n + ' out' + (due ? ' · calibrate' : '') : a.length ? a.length + ' warm' : due ? 'Calibrate' : '';
      document.querySelectorAll('[data-badge="temps"]').forEach(function (el) { el.textContent = t; el.hidden = !t; el.classList.toggle('on', !!t); if (due) el.title = c.label; });
      tempNotice(a);
    }, function () {});
  }
  // a notification across the top of every page once a cooler or freezer has been out of its limits for over an hour (was: amber as soon as a
  // reading is out, red once it has stayed out past its allowance (corrective action needed). Closing one hides it
  // until that unit's state changes. With desktop alerts allowed, the computer shows one too, even in another tab.
  var TN_SEEN = {};
  function tnKey(x) { return x.id + ':' + x.cls; }
  function tnHidden() { try { return JSON.parse(sessionStorage.getItem('eden-tn-hide') || '{}'); } catch (e) { return {}; } }
  function tempNotice(list) {
    var box = document.getElementById('tpNotice');
    if (!box) { box = document.createElement('div'); box.id = 'tpNotice'; box.className = 'tn-box'; box.setAttribute('role', 'alert'); document.body.appendChild(box); }
    var hide = tnHidden(), show = list.filter(function (x) { return !hide[tnKey(x)]; });
    box.innerHTML = ''; box.hidden = !show.length;
    show.forEach(function (x) {
      var row = document.createElement('div'); row.className = 'tn ' + x.cls;
      var msg = document.createElement('a'); msg.href = '#temps'; msg.className = 'tn-msg';
      var b = document.createElement('b'); b.textContent = x.cls === 'bad' ? 'Out of range: ' : 'Temperature warning: ';
      msg.appendChild(b); msg.appendChild(document.createTextNode(x.label + (x.cls === 'bad' ? '. Check it and write the corrective action.' : '. Check the door and the unit.')));
      var close = document.createElement('button'); close.type = 'button'; close.className = 'tn-x'; close.setAttribute('aria-label', 'Hide this notice'); close.textContent = '×';
      close.addEventListener('click', function () { var hd = tnHidden(); hd[tnKey(x)] = 1; try { sessionStorage.setItem('eden-tn-hide', JSON.stringify(hd)); } catch (e) {} row.remove(); if (!box.querySelector('.tn')) box.hidden = true; });
      row.appendChild(msg); row.appendChild(close); box.appendChild(row);
    });
    if (show.length && window.Notification && Notification.permission === 'default' && !box.querySelector('.tn-ask')) {
      var ask = document.createElement('button'); ask.type = 'button'; ask.className = 'tn-ask'; ask.textContent = 'Also alert me on this computer';
      ask.addEventListener('click', function () { Notification.requestPermission().then(function () { ask.remove(); tempNotice(list); }); });
      box.appendChild(ask);
    }
    // desktop notification once per unit and state
    if (window.Notification && Notification.permission === 'granted') list.forEach(function (x) {
      var k = tnKey(x); if (TN_SEEN[k]) return; TN_SEEN[k] = 1;
      try { var nt = new Notification(x.cls === 'bad' ? 'Eden: ' + x.name + ' out of range' : 'Eden: ' + x.name + ' warm', { body: x.label, tag: 'eden-temp-' + x.id }); nt.onclick = function () { window.focus(); location.hash = '#temps'; nt.close(); }; } catch (e) {}
    });
    Object.keys(TN_SEEN).forEach(function (k) { if (!list.some(function (x) { return tnKey(x) === k; })) delete TN_SEEN[k]; });   // back in range: alert again next time
  }
  setInterval(function () { if (!$('app').hidden) tempCount(); }, 120000);
  function refreshToday() { if (window.EdenToday && role) window.EdenToday.counts(todayCtx()); }
  setInterval(function () { if (!$('app').hidden && view !== 'home') refreshToday(); }, 120000);
  /* ---------------- pages that are coming next ---------------- */
  var SOON = {
    preshift: ['Service', 'Pre-shift meeting', 'Tonight’s line-up for the whole team: specials, 86’d items, VIPs and allergies, the private events, wine pours and who’s working. The Owner and managers write it; every employee can read it here and on the staff page.', 'Everyone can see this page. The Owner and managers will be able to edit it.'],
    eod: ['Service', 'End of day report', 'A short report at close: covers and sales, comps and voids, staffing notes, incidents, maintenance, guest feedback and anything the next shift should know. Filled in by the Owner or the closing manager, with past reports kept and searchable.', 'Only the Owner and managers can see this page.']
  };
  function comingSoon(v) {
    var el = $(VIEWS[v]), t = SOON[v];
    if (el.firstChild) return;
    var wrap = document.createElement('div'); wrap.className = 'soon-in';
    var k = document.createElement('p'); k.className = 'home-eyebrow'; k.textContent = t[0] + ' \u00b7 Coming next';
    var h1 = document.createElement('h1'); h1.className = 'soon-title'; h1.textContent = t[1];
    var card = document.createElement('div'); card.className = 'soon-card';
    var d = document.createElement('p'); d.textContent = t[2];
    var who = document.createElement('p'); who.className = 'soon-who'; who.textContent = t[3];
    card.appendChild(d); card.appendChild(who);
    wrap.appendChild(k); wrap.appendChild(h1); wrap.appendChild(card); el.appendChild(wrap);
  }
  function showPrep() {
    if (!window.EdenPrep) return;
    // managers set up as employees don't load the website data here, so the prep list reads the menu itself
    if (role === 'scheduler') { window.EdenPrep.show({ el: $('viewPrep'), status: status, sb: sb, role: role, name: staffName }); return; }
    window.EdenPrep.show({ el: $('viewPrep'), status: status, sb: sb, role: role, name: staffName, viewOnly: !!SECT && SECT['prep.edit'] === false, getMenu: function () {
      if (!store.loaded) return null;
      return menuData || assembleMenu() || window.EDEN_MENU_SEED || { tabs: [] };
    } });
  }
  window.addEventListener('hashchange', route);
  $('notesBtn').addEventListener('click', function () { if (window.EdenNotes) window.EdenNotes.open(); });
  // the published menu, for Print menus on the Menu & Supper Club page (loads it first if the menu hasn't been read yet)
  function currentMenu() {
    if (store.loaded) return assembleMenu() || menuData || window.EDEN_MENU_SEED || { tabs: [] };
    return loadAll().then(function () { return assembleMenu() || menuData || window.EDEN_MENU_SEED || { tabs: [] }; });
  }
  function renderHome() { if (window.EdenToday) window.EdenToday.show(todayCtx()); }

  /* ---------------- data: read all website rows, keep them live ---------------- */
  var store = { rows: {}, loaded: false, saved: {} };
  var menuData = null;

  function loadAll() {
    return sb.from('site_docs').select('path,data').like('path', 'site/%').then(function (r) {
      if (r.error) throw r.error;
      var rows = {};
      (r.data || []).forEach(function (row) { rows[row.path] = row.data; });
      store.rows = rows; store.loaded = true;
      if (!ed.dirty && !ed.saving) menuData = assembleMenu();
      applyStore();
    });
  }
  function startData() {
    loadAll().then(function () {
      if (view === 'menu') { menuOpened = true; openEditor(); }
    }, function () { if (view === 'menu') status('Couldn’t load the menu. Check your connection and reload.', 'err'); });
    var first = true;
    sb.channel('staff-site-docs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'site_docs' }, function (ch) {
        if (ch.eventType === 'DELETE') { if (ch.old && ch.old.path) delete store.rows[ch.old.path]; }
        else if (ch.new && ch.new.path) store.rows[ch.new.path] = ch.new.data;
        applyStore();
      })
      .subscribe(function (s) { if (s === 'SUBSCRIBED') { if (!first) loadAll().catch(function () {}); first = false; } });
  }
  function assembleMenu() {
    var m = store.rows['site/menu']; if (!m || !m.tabs) return null;
    var g = {};
    Object.keys(store.rows).forEach(function (k) { if (k.indexOf('site/menu/groups/') === 0) g[k.slice(17)] = store.rows[k]; });
    return {
      allergy: m.allergy || '', updatedAt: m.updatedAt, supper: store.rows['site/supper'] || m.supper || null,
      tabs: m.tabs.map(function (t) {
        return { id: t.id, label: t.label, groups: (t.gids || []).filter(function (id) { return g[id]; }).map(function (id) { var x = g[id]; return { id: id, title: x.title, note: x.note, noteAfter: x.noteAfter, items: x.items || [] }; }) };
      })
    };
  }
  var applyT = null;
  function applyStore() {
    clearTimeout(applyT);
    applyT = setTimeout(function () {
      var d = assembleMenu();
      if (d) menuData = ed.dirty || ed.saving ? menuData : d;
      if (window.EdenPrep) window.EdenPrep.refresh();
      if (!d) { if (!ed.el.hidden && !$('app').hidden) edRender(); return; }
      menuData = d;
      if (!ed.dirty && !ed.saving) {
        baseline(menuData);
        var a = document.activeElement;
        if (!(a && ed.el.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'))) { ed.draft = clone(menuData); edRender(); }
      }
    }, 40);
  }

  /* ---------------- saving: only send the sections that changed ---------------- */
  function newGid() { return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function splitMenu(d) {
    var out = { meta: { version: 2, allergy: d.allergy || '', tabs: [] }, groups: {}, supper: d.supper || null };
    (d.tabs || []).forEach(function (t) {
      var gids = [];
      (t.groups || []).forEach(function (g) {
        if (!g.id) g.id = newGid(); gids.push(g.id);
        out.groups[g.id] = { title: g.title || '', note: g.note || '', noteAfter: g.noteAfter || '', items: g.items || [] };
      });
      out.meta.tabs.push({ id: t.id, label: t.label, gids: gids });
    });
    return out;
  }
  function baseline(d) {
    var p = splitMenu(clone(d)); store.saved = { meta: JSON.stringify(p.meta), supper: JSON.stringify(p.supper) };
    Object.keys(p.groups).forEach(function (id) { store.saved['g:' + id] = JSON.stringify(p.groups[id]); });
  }
  function check(r) { if (r.error) throw r.error; return r; }
  function upsert(rows) { return sb.from('site_docs').upsert(rows, { onConflict: 'path' }).then(check); }
  function isPermission(e) { return e && (e.code === '42501' || /row-level security|permission/i.test(e.message || '')); }

  /* ---------------- editor (same layout as the original website editor) ---------------- */
  var ed = { el: $('app'), tab: 0, draft: null, dirty: false, saving: false, canWrite: false, timer: null };
  function status(text, cls) { var s = $('edStatus'); s.textContent = text; s.className = 'ed-status' + (cls ? ' ' + cls : ''); }
  function markDirty() { ed.dirty = true; status('Unsaved changes. Publishing automatically…', 'dirty'); clearTimeout(ed.timer); ed.timer = setTimeout(save, 600); }
  function isWine(it) { return it.appellation !== undefined || it.grape !== undefined || it.country !== undefined; }
  // Starting suggestions, all poured by the glass (from Eden's wine list). Used once by the Kitchen tab's
  // "Add suggested wine pairings" button; after that, pairings are edited like any other field.
  var SUGGESTED_PAIRINGS = {
      "Mushroom Toast": [
          "2023 Wölffer Estate Cabernet Franc, Long Island",
          "16"
      ],
      "Beef Tartare": [
          "Hermann J. Wiemer Extra Brut Méthode Champenoise, Seneca Lake",
          "18"
      ],
      "Green Lentil Salad": [
          "2023 Lieb Cellars Sauvignon Blanc, North Fork",
          "17"
      ],
      "Braised Short Rib": [
          "2023 Red Tail Ridge Blaufränkisch, Finger Lakes",
          "16"
      ],
      "Beet and Carrot Salad": [
          "2024 Apollo's Praise Lahoma Vineyard Scheurebe, Seneca Lake",
          "17"
      ],
      "Pan Seared Salmon": [
          "2024 Living Roots Ramato Pinot Gris, Finger Lakes",
          "16"
      ],
      "Goat Cheese Cappelletti": [
          "2024 Giovanni Battista Mesina 'Vermentuzzo' Vermentino, Umbria",
          "20"
      ],
      "Tandoori Chicken": [
          "2024 Hermann J. Wiemer Flower Day Riesling, Seneca Lake",
          "18"
      ],
      "Ember Roasted NY Strip": [
          "2018 Luke Reserve Syrah, Wahluke Slope",
          "30"
      ],
      "Specialty Cuts": [
          "2021 Living Roots Cabernet – Tannat, Adelaide Hills",
          "20"
      ]
  };
  function isKitchen(t) { return t && (t.id === 'm-food' || /kitchen/i.test(t.label || '')); }
  /* ---------- steak cuts: tick the cuts on tonight, from either beef source; each tick is a menu item (item.cut, item.beef)
     that the website and iPad menu link to "About tonight's cuts of beef" (eden-website js/beef-cuts.js) ---------- */
  var CUTS = [['tenderloin', 'Tenderloin'], ['chateaubriand', 'Chateaubriand'], ['ribeye-da', 'Dry-Aged Ribeye'], ['ribeye', 'Bone-In Ribeye'], ['spinalis', 'Spinalis Dorsi'], ['strip-da', 'Dry-Aged Strip Loin'],
    ['picanha', 'Picanha'], ['tri-tip', 'Tri-Tip'], ['skirt', 'Skirt Steak'], ['flank', 'Flank Steak']];
  var CUT_PRICE = { ribeye: '3.75', spinalis: '6.50' };   // per ounce, filled in the first time the cut is ticked
  var BEEF = [['cab', 'Certified Angus Beef', 'Certified Angus Beef'], ['hillside', 'Hillside Farm (Grass fed)', 'Hillside Farm · Truxton, NY · Grass fed']];
  function isCutsAnchor(it) { return it && !it.cut && /specialty cuts|steak cuts|tonight.s cuts/i.test(it.name || ''); }
  function isCutsGroup(g) { return /steak|cuts?\b/i.test(g.title || '') || (g.items || []).some(isCutsAnchor); }
  function cutsPanel(t, g) {
    var box = document.createElement('div'); box.className = 'ed-cuts';
    var hd = document.createElement('div'); hd.className = 'ed-cuts-h';
    var h = document.createElement('h4'); h.textContent = 'Tonight’s cuts'; hd.appendChild(h);
    var p = document.createElement('p'); p.textContent = 'Tick each cut you’re serving tonight and where the beef is from. Each tick adds it to this section' + (g.items.some(isCutsAnchor) ? ', under Specialty Cuts,' : '') + ' below, where you can set its price per ounce and an optional note (weight, days aged). Untick it to take it off; its price is kept for next time. Guests get an “About tonight’s cuts of beef” link on the website and iPad menu.'; hd.appendChild(p);
    box.appendChild(hd);
    var tb = document.createElement('table'); tb.className = 'ed-cuts-t';
    var th = document.createElement('tr'); th.innerHTML = '<th scope="col">Cut</th>' + BEEF.map(function (b) { return '<th scope="col">' + b[1] + '</th>'; }).join('');
    var thead = document.createElement('thead'); thead.appendChild(th); tb.appendChild(thead);
    var body = document.createElement('tbody');
    CUTS.forEach(function (c) {
      var tr = document.createElement('tr');
      var nm = document.createElement('th'); nm.scope = 'row'; nm.textContent = c[1]; tr.appendChild(nm);
      BEEF.forEach(function (b) {
        var td = document.createElement('td');
        var lab = document.createElement('label'); lab.className = 'ed-cut-tick';
        var cb = document.createElement('input'); cb.type = 'checkbox'; cb.disabled = !ed.canWrite;
        var idx = function () { for (var i = 0; i < g.items.length; i++) if (g.items[i].cut === c[0] && g.items[i].beef === b[0]) return i; return -1; };
        cb.checked = idx() >= 0 && !g.items[idx()].hidden;
        cb.setAttribute('aria-label', c[1] + ', ' + b[1]);
        cb.onchange = function () {
          var i = idx();
          if (cb.checked) {
            if (i >= 0) delete g.items[i].hidden;
            else {
              // replace the empty starter line a new section comes with
              if (g.items.length === 1 && !g.items[0].name && !g.items[0].price && !g.items[0].cut) g.items = [];
              // keep cuts together in the grid's order, right after the "Specialty Cuts" line when the section has one
              var order = CUTS.map(function (x) { return x[0]; }), me = order.indexOf(c[0]) * 2 + (b[0] === 'cab' ? 0 : 1);
              var anchor = -1, at = -1, lastCut = -1;
              g.items.forEach(function (x, k) { if (isCutsAnchor(x) && anchor < 0) anchor = k; if (x.cut) { lastCut = k; var o = order.indexOf(x.cut) * 2 + (x.beef === 'cab' ? 0 : 1); if (at < 0 && o > me) at = k; } });
              if (at < 0) at = lastCut >= 0 ? lastCut + 1 : anchor >= 0 ? anchor + 1 : g.items.length;
              g.items.splice(at, 0, { name: c[1], src: b[2], desc: '', price: CUT_PRICE[c[0]] || '', cut: c[0], beef: b[0] });
            }
          } else if (i >= 0) g.items[i].hidden = true;   // kept (hidden) so its price and note are there the next time it's on
          markDirty(); edRender();
        };
        lab.appendChild(cb); var sp = document.createElement('span'); sp.textContent = 'On tonight'; lab.appendChild(sp);
        td.appendChild(lab); tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    tb.appendChild(body); box.appendChild(tb);
    return box;
  }
  function hasWine(t) { return (t.groups || []).some(function (g) { return (g.items || []).some(isWine); }); }

  function openEditor() {
    if (!store.loaded) return;
    ed.draft = clone(menuData); ed.tab = /^#menu\/(supper|library)$/.test(location.hash) ? location.hash.slice(6) : 0; edRender();
    if (!menuData) status(ed.canWrite ? 'The database is empty. Copy the menu in to start.' : 'The menu hasn’t been set up yet.', 'err');
    else status(ed.canWrite ? 'Ready. Changes publish to the website automatically.' : 'View only. Your role can see the menu but not change it.', ed.canWrite ? '' : 'err');
    $('edSave').disabled = !ed.canWrite || !menuData;
  }

  function importBanner(main) {
    var b = document.createElement('div'); b.className = 'ed-banner';
    var p = document.createElement('p');
    p.textContent = ed.canWrite
      ? 'The database doesn’t have the menu yet. Copy the menu that is on the website today into the database. You only need to do this once; after that, the website and iPads read the menu from here.'
      : 'The menu hasn’t been copied into the database yet. Ask the owner or a manager to sign in and do it.';
    b.appendChild(p);
    if (ed.canWrite) {
      var go = document.createElement('button'); go.type = 'button'; go.className = 'ed-btn'; go.textContent = 'Copy the current menu into the database';
      go.onclick = function () {
        if (!window.EDEN_MENU_SEED) { status('The starting menu file is missing.', 'err'); return; }
        go.disabled = true; status('Copying the menu…');
        var p2 = splitMenu(clone(window.EDEN_MENU_SEED)), rows = [];
        Object.keys(p2.groups).forEach(function (id) { rows.push({ path: 'site/menu/groups/' + id, data: p2.groups[id] }); });
        if (p2.supper) rows.push({ path: 'site/supper', data: p2.supper });
        p2.meta.updatedAt = Date.now();
        upsert(rows).then(function () { return upsert([{ path: 'site/menu', data: p2.meta }]); }).then(function () {
          return loadAll();
        }).then(function () { openEditor(); status('Menu copied. The website now reads it from the database.', 'ok'); }, function (e) {
          go.disabled = false;
          status(isPermission(e) ? 'Your account isn’t allowed to change the menu.' : 'Couldn’t copy the menu. Check your connection and try again.', 'err');
        });
      };
      b.appendChild(go);
    }
    main.appendChild(b);
  }

  /* ---------- search: find a dish, drink or wine across every tab and jump to it ---------- */
  function edNorm(x) { return String(x == null ? '' : x).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function edSearchFind(q) {
    var words = edNorm(q).split(/\s+/).filter(Boolean), out = [];
    if (!words.length || !ed.draft) return out;
    ed.draft.tabs.forEach(function (t, ti) {
      (t.groups || []).forEach(function (g, gi) {
        (g.items || []).forEach(function (it, ii) {
          var hay = edNorm([it.name, it.src, it.desc, it.grape, it.appellation, it.country, it.pair, it.price, it.bottle, it.glass, g.title, t.label].join(' '));
          if (words.every(function (w) { return hay.indexOf(w) !== -1; })) out.push({ ti: ti, gi: gi, ii: ii, it: it, t: t, g: g, nameHit: words.every(function (w) { return edNorm(it.name).indexOf(w) !== -1; }) });
        });
      });
    });
    return out.sort(function (a, b) { return (b.nameHit ? 1 : 0) - (a.nameHit ? 1 : 0); });   // name matches first, otherwise menu order
  }
  function edJump(r) {
    ed.tab = r.ti; edRender();
    var row = $('edMain').querySelector('.ed-item[data-gi="' + r.gi + '"][data-ii="' + r.ii + '"]');
    if (!row) return;
    // jump straight there (a long smooth scroll overshoots while the page is still laying out), then settle it once more
    row.scrollIntoView({ block: 'center' });
    row.classList.remove('ed-flash'); void row.offsetWidth; row.classList.add('ed-flash');
    setTimeout(function () { if (document.body.contains(row)) { row.scrollIntoView({ block: 'center' }); var f = row.querySelector('input,textarea'); if (f) f.focus({ preventScroll: true }); } }, 300);
  }
  function edSearch() {
    var wrap = document.createElement('div'); wrap.className = 'ed-search'; wrap.setAttribute('role', 'search');
    var inp = document.createElement('input'); inp.type = 'search'; inp.className = 'ed-sin'; inp.value = ed.q || ''; inp.autocomplete = 'off';
    inp.placeholder = 'Search the menu: dish, drink, wine, grape, farm…'; inp.setAttribute('aria-label', 'Search the menu');
    var res = document.createElement('div'); res.className = 'ed-sres'; res.setAttribute('role', 'listbox');
    wrap.appendChild(inp); wrap.appendChild(res);
    var hits = [];
    function paint() {
      res.innerHTML = ''; var q = (ed.q || '').trim();
      wrap.classList.toggle('open', q.length >= 2);
      if (q.length < 2) return;
      hits = edSearchFind(q);
      var head = document.createElement('p'); head.className = 'ed-scount'; head.textContent = hits.length ? hits.length + (hits.length === 1 ? ' match' : ' matches') + (hits.length > 40 ? ' · showing the first 40' : '') : 'Nothing on the menu matches “' + q + '”.'; res.appendChild(head);
      hits.slice(0, 40).forEach(function (r, n) {
        var it = r.it, b = document.createElement('button'); b.type = 'button'; b.className = 'ed-shit'; b.setAttribute('role', 'option');
        var nm = document.createElement('b'); nm.textContent = it.name || 'Untitled item';
        var where = document.createElement('span'); where.textContent = [r.t.label, r.g.title].filter(Boolean).join(' › ');
        var extra = document.createElement('small');
        extra.textContent = [isWine(it) ? [it.grape, it.appellation].filter(Boolean).join(', ') : it.src, it.price || it.bottle, it.hidden ? 'Hidden from the website' : ''].filter(Boolean).join(' · ');
        b.appendChild(nm); b.appendChild(where); if (extra.textContent) b.appendChild(extra);
        if (it.hidden) b.classList.add('is-hidden');
        b.onclick = function () { edJump(r); };
        res.appendChild(b);
      });
    }
    inp.addEventListener('input', function () { ed.q = inp.value; paint(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && hits.length) { e.preventDefault(); edJump(hits[0]); }
      else if (e.key === 'Escape') { ed.q = ''; inp.value = ''; paint(); }
      else if (e.key === 'ArrowDown') { var f = res.querySelector('.ed-shit'); if (f) { e.preventDefault(); f.focus(); } }
    });
    res.addEventListener('keydown', function (e) {
      var a = document.activeElement; if (!a || !a.classList.contains('ed-shit')) return;
      if (e.key === 'ArrowDown' && a.nextElementSibling) { e.preventDefault(); a.nextElementSibling.focus(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); var pv = a.previousElementSibling; if (pv && pv.classList.contains('ed-shit')) pv.focus(); else inp.focus(); }
      if (e.key === 'Escape') { ed.q = ''; inp.value = ''; paint(); inp.focus(); }
    });
    // close the list when you click elsewhere (the words stay, so you can reopen it)
    document.addEventListener('mousedown', function off(e) { if (!document.body.contains(wrap)) { document.removeEventListener('mousedown', off); return; } if (!wrap.contains(e.target)) wrap.classList.remove('open'); });
    inp.addEventListener('focus', function () { if ((ed.q || '').trim().length >= 2) wrap.classList.add('open'); });
    paint(); wrap.classList.remove('open');
    return wrap;
  }

  /* wine countries: a fixed list in the editor, and the same country typed different ways counts as one */
  var COUNTRIES = ['United States', 'France', 'Italy', 'Spain', 'Portugal', 'Germany', 'Austria', 'Switzerland', 'Greece', 'Hungary', 'Slovenia', 'Croatia', 'Georgia', 'Lebanon', 'Israel', 'England', 'Canada', 'Mexico', 'Argentina', 'Chile', 'Uruguay', 'South Africa', 'Australia', 'New Zealand', 'Japan'];
  function normCountry(c) {
    var v = String(c || '').trim();
    if (/^(u\.?s\.?a?\.?|united states( of america)?|america|american|new york|california|oregon|washington state)$/i.test(v)) return 'United States';
    var hit = COUNTRIES.filter(function (x) { return x.toLowerCase() === v.toLowerCase(); })[0];
    return hit || (v ? v.charAt(0).toUpperCase() + v.slice(1) : '');
  }
  // fix wines already on the list ("america", "America ") so they sort under United States; saved with the next publish
  // tasting notes written for wines that were on the list without one (filled in only while the note is empty)
  var WINE_NOTES = {
    'los bermejos diego seco': { desc: 'Diego, a rare white grape of the Canary Islands, from vines set in hollows dug into Lanzarote’s black volcanic ash and sheltered by low stone walls, fermented in steel: lime, tart orange and lemongrass over a smoky, sea-breeze minerality, crisp and focused, with a long, saline finish.' },
    'terroir silex sancerre gerard fiou artisan vigneron': { desc: 'Sancerre rouge: Pinot Noir from southwest-facing slopes of clay and flint, fermented in steel and rested six months in oak barrels: red cherry and wild raspberry with a cool, flinty edge, light-bodied and bright, finishing fresh and savory. Lovely lightly chilled.', appellation: 'Loire, France' },
    'cantina ortaccio vecchi filari': { desc: 'Sangiovese and Grechetto Rosso with a little Ciliegiolo from old vines on the volcanic tufa around Lake Bolsena, one parcel planted in 1948, aged in oak and bottled unfined with no added sulfur: dark cherry and plum, wild herbs and a savory, mineral streak, deep and long.' }
  };
  // also: stray spaces ("Gamay " is a different grape to "Gamay" when the list is browsed by grape), and a bare
  // appellation like "Finger Lakes" filed with its full name ("Finger Lakes, New York") when the list already has it
  function tidyCountries(d) {
    var changed = false, wines = [];
    (d.tabs || []).forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (it && isWine(it)) wines.push(it); }); }); });
    wines.forEach(function (it) {
      ['name', 'grape', 'appellation'].forEach(function (k) { if (typeof it[k] === 'string' && it[k] !== it[k].trim().replace(/\s+/g, ' ')) { it[k] = it[k].trim().replace(/\s+/g, ' '); changed = true; } });
      if (typeof it.country === 'string') { var n = normCountry(it.country); if (n !== it.country) { it.country = n; changed = true; } }
    });
    wines.forEach(function (it) {
      var n = WINE_NOTES[String(it.name || '').toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ').trim()]; if (!n) return;
      if (!String(it.desc || '').trim()) { it.desc = n.desc; changed = true; }
      if (n.appellation && !String(it.appellation || '').trim()) { it.appellation = n.appellation; changed = true; }
    });
    wines.forEach(function (it) {
      var a = it.appellation; if (!a || a.indexOf(',') >= 0) return;
      var full = wines.filter(function (w) { return w.appellation && w.country === it.country && w.appellation.toLowerCase().indexOf(a.toLowerCase() + ',') === 0; }).map(function (w) { return w.appellation; })[0]
        || (APPS[it.country] || []).filter(function (x) { return x.toLowerCase().indexOf(a.toLowerCase() + ',') === 0; })[0];
      if (full) { it.appellation = full; changed = true; }
    });
    return changed;
  }
  // appellations and grapes: everything already on the wine list, plus the usual ones, so the choices grow with the list
  var APPS = {
    'United States': ['Finger Lakes, New York', 'Seneca Lake, New York', 'Cayuga Lake, New York', 'Keuka Lake, New York', 'Hudson River Region, New York', 'North Fork of Long Island, New York', 'The Hamptons, New York', 'Niagara Escarpment, New York', 'Lake Erie, New York', 'New York',
      'Napa Valley, California', 'Sonoma County, California', 'Russian River Valley, California', 'Alexander Valley, California', 'Santa Cruz Mountains, California', 'Paso Robles, California', 'Santa Barbara County, California', 'Central Coast, California', 'California',
      'Willamette Valley, Oregon', 'Dundee Hills, Oregon', 'Oregon', 'Columbia Valley, Washington', 'Walla Walla Valley, Washington', 'Washington'],
    'France': ['Alsace, France', 'Beaujolais, France', 'Bordeaux, France', 'Burgundy, France', 'Champagne, France', 'Jura, France', 'Languedoc-Roussillon, France', 'Loire, France', 'Provence, France', 'Rhône, France', 'Savoie, France', 'Sud-Ouest, France'],
    'Italy': ['Abruzzo, Italy', 'Campania, Italy', 'Emilia-Romagna, Italy', 'Friuli-Venezia Giulia, Italy', 'Lazio, Italy', 'Lombardy, Italy', 'Marche, Italy', 'Piedmont, Italy', 'Puglia, Italy', 'Sardinia, Italy', 'Sicily, Italy', 'Trentino-Alto Adige, Italy', 'Tuscany, Italy', 'Umbria, Italy', 'Veneto, Italy'],
    'Spain': ['Catalonia, Spain', 'DOCA Rioja, Spain', 'Do Navarra, Spain', 'Galicia, Spain', 'Jerez, Spain', 'País Vasco, Spain', 'Priorat, Spain', 'Ribera del Duero, Spain', 'Rías Baixas, Spain', 'Vc Islas Canarias, Spain'],
    'Portugal': ['Alentejo, Portugal', 'Dão, Portugal', 'Porto and Douro, Portugal', 'Vinho Verde, Portugal', 'Madeira, Portugal'],
    'Germany': ['Mosel-Saar-Ruwer, Germany', 'Nahe, Germany', 'Pfalz, Germany', 'Rheingau, Germany', 'Rheinhessen, Germany'],
    'Austria': ['Burgenland, Austria', 'Kamptal, Austria', 'Kremstal, Austria', 'Wachau, Austria'],
    'Argentina': ['Cuyo, Argentina', 'Mendoza, Argentina', 'Patagonia, Argentina', 'Salta, Argentina'],
    'Chile': ['Casablanca Valley, Chile', 'Colchagua Valley, Chile', 'Maipo Valley, Chile'],
    'Australia': ['Barossa Valley, Australia', 'McLaren Vale, Australia', 'South Australia, Australia', 'Yarra Valley, Australia'],
    'New Zealand': ['Central Otago, New Zealand', 'Marlborough, New Zealand', 'North Island, New Zealand', 'South Island, New Zealand'],
    'South Africa': ['Stellenbosch, South Africa', 'Swartland, South Africa', 'Western Cape, South Africa']
  };
  var GRAPES = ['Albariño', 'Aligoté', 'Barbera', 'Blaufränkisch', 'Bordeaux Blend', 'Cabernet Franc', 'Cabernet Sauvignon', 'Carménère', 'Chardonnay', 'Chenin Blanc', 'Dolcetto', 'Gamay', 'Garnacha', 'Gewürztraminer', 'Grenache', 'Grüner Veltliner',
    'Lagrein', 'Malbec', 'Merlot', 'Mourvèdre', 'Muscadet', 'Nebbiolo', 'Petit Verdot', 'Pinot Blanc', 'Pinot Gris', 'Pinot Grigio', 'Pinot Noir', 'Port', 'Red Blend', 'Rhône Blend', 'Riesling', 'Rosé Blend', 'Sangiovese', 'Saperavi',
    'Sauvignon Blanc', 'Sémillon', 'Sparkling Blend', 'Syrah', 'Tempranillo', 'Touriga Nacional', 'Vermentino', 'Vidal Blanc', 'Viognier', 'White Blend', 'Zinfandel'];
  function usedWine(key, country) {   // values already on the wine list
    var out = [];
    ((ed.draft && ed.draft.tabs) || []).forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) {
      var v = it && String(it[key] || '').trim();
      if (v && isWine(it) && (!country || normCountry(it.country) === country) && out.indexOf(v) < 0) out.push(v);
    }); }); });
    return out;
  }
  function uniqSort(a) { var seen = {}, out = []; a.forEach(function (v) { var k = v.toLowerCase(); if (v && !seen[k]) { seen[k] = 1; out.push(v); } }); return out.sort(function (x, y) { return x.localeCompare(y); }); }
  function appOptions(country) { return uniqSort((country ? (APPS[country] || []) : []).concat(usedWine('appellation', country || null))); }
  function grapeOptions() { return uniqSort(GRAPES.concat(usedWine('grape'))); }
  // a dropdown with the choices, the current value kept even if it isn't one of them, and "Another…" to type a new one
  function pickField(label, val, options, onchange, quick, other) {
    var w = document.createElement('label'); w.className = 'ed-field' + (quick ? ' ed-qa-f' : '');
    var s = document.createElement('span'); s.textContent = label; w.appendChild(s);
    var sel = document.createElement('select'); sel.disabled = !ed.canWrite; sel.className = 'ed-country';
    var last = String(val || '').trim();
    function fill(list) {
      sel.innerHTML = '';
      if (last && list.indexOf(last) < 0) list = list.concat([last]);
      sel.appendChild(new Option('Choose…', ''));
      list.forEach(function (c) { sel.appendChild(new Option(c, c)); });
      sel.appendChild(new Option(other || 'Another…', '__other'));
      sel.value = last;
    }
    fill(options());
    sel.addEventListener('change', function () {
      var v = sel.value;
      if (v === '__other') {
        var typed = String(prompt(label) || '').trim();
        if (!typed) { sel.value = last; return; }
        last = typed; fill(options()); v = typed;
      }
      last = v; onchange(v); if (!quick) markDirty();
    });
    w.refill = function () { fill(options()); };
    w.appendChild(sel); return w;
  }
  function countryField(val, onchange, quick) {
    var w = document.createElement('label'); w.className = 'ed-field' + (quick ? ' ed-qa-f' : '');
    var s = document.createElement('span'); s.textContent = 'Country'; w.appendChild(s);
    var sel = document.createElement('select'); sel.disabled = !ed.canWrite; sel.className = 'ed-country';
    var cur = normCountry(val), list = COUNTRIES.slice();
    if (cur && list.indexOf(cur) < 0) list.push(cur);
    sel.appendChild(new Option('Choose…', ''));
    list.forEach(function (c) { sel.appendChild(new Option(c, c)); });
    sel.appendChild(new Option('Another country…', '__other'));
    sel.value = cur;
    var last = cur;
    sel.addEventListener('change', function () {
      var v = sel.value;
      if (v === '__other') {
        var typed = normCountry(prompt('Country name') || '');
        if (!typed) { sel.value = last; return; }
        if (![].some.call(sel.options, function (o) { return o.value === typed; })) sel.insertBefore(new Option(typed, typed), sel.lastChild);
        sel.value = v = typed;
      }
      last = v; onchange(v); if (!quick) markDirty();
    });
    w.appendChild(sel); return w;
  }
  function edRender() {
    var side = $('edTabs'), main = $('edMain');
    side.innerHTML = ''; main.innerHTML = '';
    var d = ed.draft;
    if (!d) { importBanner(main); return; }
    if (ed.canWrite && tidyCountries(d)) setTimeout(markDirty, 0);
    if (ed.tab !== 'supper' && ed.tab !== 'library' && ed.tab >= d.tabs.length) ed.tab = 0;
    // keep the address and the sidebar in step with the editor's tab (Supper Club has its own menu link)
    if (view === 'menu') { var wantH = ed.tab === 'supper' ? '#menu/supper' : '#menu'; if (location.hash !== wantH && (ed.tab === 'supper' || location.hash === '#menu/supper')) { history.replaceState(null, '', wantH); document.querySelectorAll('#app [data-view]').forEach(function (x) { var dv = x.getAttribute('data-view'); x.setAttribute('aria-current', dv === (ed.tab === 'supper' ? 'menu/supper' : 'menu') ? 'true' : 'false'); }); } }
    d.tabs.forEach(function (t, i) { var b = document.createElement('button'); b.type = 'button'; b.textContent = t.label || 'Untitled'; b.setAttribute('aria-current', i === ed.tab); b.onclick = function () { ed.tab = i; edRender(); }; side.appendChild(b); });
    var lb = document.createElement('button'); lb.type = 'button'; lb.className = 'ed-side-sup ed-side-lib'; lb.textContent = 'Item library'; lb.setAttribute('aria-current', ed.tab === 'library'); lb.onclick = function () { ed.tab = 'library'; edRender(); }; side.appendChild(lb);
    var sb2 = document.createElement('button'); sb2.type = 'button'; sb2.className = 'ed-side-sup'; sb2.textContent = 'Supper Club'; sb2.setAttribute('aria-current', ed.tab === 'supper'); sb2.onclick = function () { ed.tab = 'supper'; edRender(); }; side.appendChild(sb2);
    if (ed.tab !== 'library') main.appendChild(edSearch());
    if (!ed.canWrite) { var ro = document.createElement('p'); ro.className = 'ed-readonly'; ro.textContent = 'View only. Your role (' + (ROLE_NAMES[role] || role) + ') can see the menu but not change it.'; main.appendChild(ro); }
    if (ed.tab === 'supper') { edSupper(main); return; }
    if (ed.tab === 'library') { edLibrary(main); return; }
    var t = d.tabs[ed.tab];
    var h = document.createElement('h2'); h.textContent = t.label || 'Untitled'; main.appendChild(h);
    if (isKitchen(t) && ed.canWrite && !t.groups.some(function (g) { return (g.items || []).some(function (it) { return it.pair; }); })) {
      var matches = 0; t.groups.forEach(function (g) { (g.items || []).forEach(function (it) { if (SUGGESTED_PAIRINGS[it.name]) matches++; }); });
      if (matches) {
        var pb = document.createElement('div'); pb.className = 'ed-banner';
        var pp = document.createElement('p'); pp.textContent = 'Suggested by-the-glass wine pairings are ready for ' + matches + ' Small and Large Plates. Add them, then change any you like. Each pairing shows under its dish on the website and iPad menu.';
        pb.appendChild(pp);
        var pgo = document.createElement('button'); pgo.type = 'button'; pgo.className = 'ed-btn'; pgo.textContent = 'Add suggested wine pairings';
        pgo.onclick = function () {
          t.groups.forEach(function (g) { (g.items || []).forEach(function (it) { var sp = SUGGESTED_PAIRINGS[it.name]; if (sp && !it.pair) { it.pair = sp[0]; it.pairPrice = sp[1]; } }); });
          markDirty(); edRender();
        };
        pb.appendChild(pgo); main.appendChild(pb);
      }
    }
    if (isKitchen(t) && ed.canWrite && !t.groups.some(isCutsGroup)) {
      var cbn = document.createElement('div'); cbn.className = 'ed-banner';
      var cp = document.createElement('p'); cp.textContent = 'Add a Steak Cuts section to choose tonight’s cuts (tenderloin, chateaubriand, dry-aged ribeye and strip loin, bone-in ribeye, spinalis dorsi, picanha, tri-tip, skirt and flank) from Certified Angus Beef or Hillside Farm.'; cbn.appendChild(cp);
      var cgo = document.createElement('button'); cgo.type = 'button'; cgo.className = 'ed-btn'; cgo.textContent = 'Add a Steak Cuts section';
      cgo.onclick = function () {
        var at = t.groups.length; t.groups.forEach(function (g, i) { if (/large/i.test(g.title || '')) at = i + 1; });
        t.groups.splice(at, 0, { id: newGid(), title: 'Steak Cuts', note: 'Cooked over the wood fire.', noteAfter: '', items: [] });
        markDirty(); edRender();
      };
      cbn.appendChild(cgo); main.appendChild(cbn);
    }
    var tn = document.createElement('div'); tn.className = 'ed-tabname'; tn.appendChild(field('Tab name', t.label, function (v) { t.label = v; h.textContent = v || 'Untitled'; side.children[ed.tab].textContent = v || 'Untitled'; })); main.appendChild(tn);
    var kind = ed.canWrite ? invKind(t) : null;
    if (kind) loadInv();
    if (ed.canWrite && t.groups.length) main.appendChild(quickAdd(t, kind));
    t.groups.forEach(function (g, gi) {
      var box = document.createElement('section'); box.className = 'ed-group';
      var head = document.createElement('div'); head.className = 'ed-ghead';
      head.appendChild(field('Section', g.title, function (v) { g.title = v; }));
      var nh = g.items.filter(function (x) { return x.hidden && !(x.cut && isKitchen(t)); }).length;   // unticked steak cuts aren't counted: they're off tonight
      var gb = document.createElement('div'); gb.className = 'ed-gbtns';
      gb.appendChild(btn('↑', 'Move section up', function () { if (gi > 0) { t.groups.splice(gi - 1, 0, t.groups.splice(gi, 1)[0]); markDirty(); edRender(); } }));
      gb.appendChild(btn('↓', 'Move section down', function () { if (gi < t.groups.length - 1) { t.groups.splice(gi + 1, 0, t.groups.splice(gi, 1)[0]); markDirty(); edRender(); } }));
      gb.appendChild(confirmBtn('Delete section', function () { t.groups.splice(gi, 1); markDirty(); edRender(); }));
      head.appendChild(gb); box.appendChild(head);
      if (nh) { var hn = document.createElement('p'); hn.className = 'ed-hnote'; hn.textContent = nh + (nh === 1 ? ' item is' : ' items are') + ' hidden from the website in this section.'; box.appendChild(hn); }
      var notes = document.createElement('div'); notes.className = 'ed-notes';
      notes.appendChild(field('Note above items (optional)', g.note, function (v) { g.note = v; }));
      notes.appendChild(field('Note below items (optional)', g.noteAfter, function (v) { g.noteAfter = v; }));
      box.appendChild(notes);
      if (isKitchen(t) && isCutsGroup(g)) box.appendChild(cutsPanel(t, g));
      var list = document.createElement('div');
      g.items.forEach(function (it, ii) {
        if (it.archived) return;   // archived in the Item library: kept for history, out of the way here
        if (it.cut && it.hidden && isKitchen(t)) return;   // a cut that isn't ticked in Tonight's cuts stays out of the editor (its price is kept for next time)
        var row = document.createElement('div'); row.className = 'ed-item' + (it.hidden ? ' is-hidden' : ''); row.setAttribute('data-gi', gi); row.setAttribute('data-ii', ii);
        if (isWine(it)) {
          row.classList.add('ed-wine');
          var nm = field('Wine', it.name, function (v) { it.name = v; }); nm.classList.add('wide'); row.appendChild(nm);
          if (kind) invCombo(nm, it, t, g, row, kind);
          var appF = pickField('Appellation', it.appellation, function () { return appOptions(normCountry(it.country)); }, function (v) { it.appellation = v; }, false, 'Another appellation…');
          row.appendChild(countryField(it.country, function (v) { it.country = v; appF.refill(); }));
          row.appendChild(appF);
          row.appendChild(pickField('Grape', it.grape, grapeOptions, function (v) { it.grape = v; }, false, 'Another grape…'));
          row.appendChild(field('Bottle price', it.bottle, function (v) { it.bottle = v; it.price = v || (it.glass ? it.glass + ' glass' : ''); }));
          row.appendChild(field('Glass price', it.glass, function (v) { if (v) it.glass = v; else delete it.glass; if (!it.bottle) it.price = v ? v + ' glass' : ''; }));
          var wd = field('Tasting note', it.desc, function (v) { it.desc = v; }); wd.classList.add('desc'); row.appendChild(wd);
        } else {
          var dn = field(kind ? 'Drink' : (it.cut ? 'Cut (name on the menu)' : 'Dish / drink'), it.name, function (v) { it.name = v; }); row.appendChild(dn);
          if (it.cut) row.classList.add('ed-cutrow');
          if (kind) invCombo(dn, it, t, g, row, kind);
          var sf = field('Farm or producer', it.src, function (v) { it.src = v; }); row.appendChild(sf); srcCombo(sf, isKitchen(t));
          var dsc = field('Description', it.desc, function (v) { it.desc = v; }); dsc.classList.add('desc'); row.appendChild(dsc);
          if (it.cut) {   // steak cuts are priced by the ounce: the number only, the website and menus add "/oz"
            var pf = field('Price per oz', String(it.price || '').replace(/\s*\/\s*oz$/i, ''), function (v) { it.price = String(v || '').replace(/\s*(\/|per)\s*oz\.?$/i, '').trim(); });
            var pin = pf.querySelector('input'); if (pin) { pin.setAttribute('inputmode', 'decimal'); pin.placeholder = 'e.g. 4'; }
            pf.classList.add('ed-peroz'); row.appendChild(pf);
          } else row.appendChild(field('Price', it.price, function (v) { it.price = v; }));
        }
        var ib = document.createElement('div'); ib.className = 'ed-ibtns';
        var hb = btn(it.hidden ? 'Show' : 'Hide', it.hidden ? 'Show on website' : 'Hide from website', function () { it.hidden = !it.hidden; if (!it.hidden) delete it.hidden; markDirty(); edRender(); }); hb.classList.add('ed-hide'); if (it.hidden) hb.classList.add('on'); ib.appendChild(hb);
        ib.appendChild(btn('↑', 'Move up', function () { if (ii > 0) { g.items.splice(ii - 1, 0, g.items.splice(ii, 1)[0]); markDirty(); edRender(); } }));
        ib.appendChild(btn('↓', 'Move down', function () { if (ii < g.items.length - 1) { g.items.splice(ii + 1, 0, g.items.splice(ii, 1)[0]); markDirty(); edRender(); } }));
        ib.appendChild(confirmBtn('✕', function () { g.items.splice(ii, 1); markDirty(); edRender(); }, 'Remove item'));
        row.appendChild(ib);
        if (!isWine(it) && isKitchen(t)) {
          row.appendChild(dietRow(it));
          row.appendChild(pairRow(it));
        }
        list.appendChild(row);
      });
      box.appendChild(list);
      var foot = document.createElement('div'); foot.className = 'ed-gfoot';
      foot.appendChild(btn('+ Add item', 'Add item', function () {
        g.items.push(hasWine(t) ? { name: '', country: '', appellation: '', grape: '', bottle: '', desc: '', price: '' } : { name: '', src: '', desc: '', price: '' });
        markDirty(); edRender();
        var rows = main.querySelectorAll('.ed-group')[gi].querySelectorAll('.ed-item'); var last = rows[rows.length - 1]; if (last) last.querySelector('input').focus();
      }));
      if (kind) {
        var ib2 = btn(ed.invOpen === g.id ? 'Close inventory' : '+ From inventory', 'Add items from the inventory', function () { ed.invOpen = ed.invOpen === g.id ? null : g.id; ed.invQ = ''; edRender(); });
        ib2.classList.add('ed-invbtn'); foot.appendChild(ib2);
      }
      box.appendChild(foot);
      if (kind && ed.invOpen === g.id) box.appendChild(invPicker(t, g, kind));
      main.appendChild(box);
    });
    var ag = btn('+ Add section', 'Add section', function () { t.groups.push({ id: newGid(), title: 'New section', note: '', noteAfter: '', items: [{ name: '', src: '', desc: '', price: '' }] }); markDirty(); edRender(); main.scrollTop = main.scrollHeight; });
    ag.classList.add('ed-addgroup'); main.appendChild(ag);
    var al = document.createElement('div'); al.className = 'ed-allergy'; al.appendChild(field('Allergy notice (shown under every tab)', d.allergy, function (v) { d.allergy = v; })); main.appendChild(al);
  }

  /* ---------- Item library: one card per menu item, with what it still needs before it's ready ----------
     A card joins the menu item (name, price, description) with its About page on the website, its inventory item
     (cost) and that item's link to Square. Steps: Add (from inventory, as a hidden draft) → Fill in → Check →
     Publish → 86 or archive. Drafts and archived items are hidden on the website; archived ones also leave the editor. */
  var LIB = { filter: 'need', tab: 'all', pour: '', q: '', about: null, aboutTried: false, sq: null, open: {} };
  function libAbout() {   // the website's index of About pages (js/wine-details.js on edencny.com)
    if (LIB.about || LIB.aboutTried) return Promise.resolve(LIB.about);
    LIB.aboutTried = true;
    return new Promise(function (res) {
      var s = document.createElement('script'); s.src = 'https://edencny.com/js/wine-details.js?t=' + Date.now();
      s.onload = function () { LIB.about = window.EDEN_WINE_DETAILS || null; res(LIB.about); };
      s.onerror = function () { res(null); };
      document.head.appendChild(s);
    });
  }
  /* ---------- the item editor (Item library → Edit), laid out like Rich's sketch:
     names, section and Square on the left, vendor / counted in / par on the right; then pricing; then About and Description ---------- */
  function libSquare() {   // Square names tied to inventory items: { refs: {invId: [keys]}, keys: {key: invId} }
    if (LIB.sq) return Promise.resolve(LIB.sq);
    return sb.from('sales_item_links').select('key,ref').eq('kind', 'inv').then(function (r) {
      if (r.error) return null; var s = {}; LIB.sqKeys = {};
      (r.data || []).forEach(function (l) { if (l.ref) { (s[l.ref] = s[l.ref] || []).push(l.key); LIB.sqKeys[l.key] = l.ref; } });
      LIB.sq = s; return s;
    }, function () { return null; });
  }
  function libSales() {   // what Square has sold in the last 400 days: one entry per item, with its variations' keys
    if (LIB.sales) return LIB.sales;
    var since = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
    LIB.sales = sb.from('sales_items').select('category,item,variation').gte('day', since).limit(20000).then(function (r) {
      if (r.error) return null;
      var by = {};
      (r.data || []).forEach(function (x) {
        var nm = String(x.item || '').trim(); if (!nm) return;
        var k = (String(x.category || '') + '|' + nm).toLowerCase();
        var o = by[k] || (by[k] = { name: nm, cat: x.category || '', keys: {} });
        o.keys[(String(x.category || '') + '|' + nm + '|' + (x.variation || '')).toLowerCase()] = 1;
      });
      return Object.keys(by).map(function (k) { var o = by[k]; o.keys = Object.keys(o.keys); return o; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    }, function () { return null; });
    return LIB.sales;
  }
  function invSave(inv, patch, ok, body) {   // change one inventory item everywhere (the inventory page reads the same row)
    var old = {}; Object.keys(patch).forEach(function (k) { old[k] = inv[k]; inv[k] = patch[k]; });
    return sb.from('inventory_items').update(patch).eq('id', inv.id).then(function (res) {
      if (res.error) { Object.keys(old).forEach(function (k) { inv[k] = old[k]; }); status(/menu_refs|column/i.test(res.error.message || '') ? 'That needs supabase/inventory-costing.sql run first.' : isPermission(res.error) ? 'Your role can’t change the inventory.' : 'Couldn’t save that. Try again.', 'err'); return false; }
      if (ok) status(ok, 'ok'); return true;
    }, function () { Object.keys(old).forEach(function (k) { inv[k] = old[k]; }); status('Couldn’t save that. Check your connection.', 'err'); return false; });
  }
  function libLine(label, ctl, cls) { var w = libEl('label', 'lib-line' + (cls ? ' ' + cls : '')); w.appendChild(libEl('span', 'lib-k', label)); w.appendChild(ctl); return w; }
  function libInput(val, onchange, opts) {
    var i = libEl('input', 'lib-in'); i.value = val == null ? '' : String(val); i.disabled = !ed.canWrite || !!(opts && opts.off);
    if (opts && opts.num) i.inputMode = 'decimal'; if (opts && opts.ph) i.placeholder = opts.ph;
    if (opts && opts.live) i.addEventListener('input', function () { opts.live(i.value); });
    i.addEventListener('change', function () { onchange(i.value, i); });
    return i;
  }
  function aboutKey(it, e) { return e ? e.id : 'n-' + fold(it.name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60); }
  function aboutDocFor(it, e) { return store.rows['site/about/' + aboutKey(it, e)] || null; }
  function aboutFileText(id) {   // the About file's paragraphs, from the website
    LIB.aboutText = LIB.aboutText || {};
    if (!LIB.aboutText[id]) LIB.aboutText[id] = fetch('https://edencny.com/assets/wines/' + encodeURIComponent(id) + '.json').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (d) { return d; }, function () { delete LIB.aboutText[id]; return null; });
    return LIB.aboutText[id];
  }
  function libEditor(r, body, upd) {
    var it = r.it, t = r.t, kind = libKind(t, r.g), inv = kind && !INV.missing ? libInv(it, t) : null, wrap = libEl('div', 'lib-ed');
    var invLink = null;
    var todo = r.checks.filter(function (c) { return c[1] === false; });
    if (todo.length) { var tl = libEl('ul', 'lib-todo lib-todo-top'); todo.forEach(function (c) { tl.appendChild(libEl('li', null, c[0] + ': ' + c[2])); }); wrap.appendChild(tl); }
    // ---- names, section, Square | vendor, counted in, par
    var top = libEl('div', 'lib-ed-top'), L = libEl('div', 'lib-ed-col'), R = libEl('div', 'lib-ed-col');
    L.appendChild(libLine('Item name', libInput(it.name, function (v, el) {
      v = String(v || '').trim(); if (!v || v === it.name) { el.value = it.name; return; }
      var old = it.name, oldKey = r.ti + ':' + r.gi + ':' + old;
      if (inv) {   // keep the inventory item tied to the renamed menu item
        var refs = (Array.isArray(inv.menu_refs) ? inv.menu_refs : []).filter(function (x) { return !(x && x.name === old && (!x.tab || x.tab === t.id)); }).concat([{ tab: t.id, name: v, desc: '' }]);
        invSave(inv, { menu_refs: refs });
      }
      it.name = v; markDirty(); if (LIB.open[oldKey]) { delete LIB.open[oldKey]; LIB.open[r.ti + ':' + r.gi + ':' + v] = 1; }
      libPaint(body);
    })));
    if (!kind) L.appendChild(libRecipeBox(r));
    else if (INV.missing) L.appendChild(libEl('p', 'iv-hint lib-note', 'The inventory couldn’t be read.'));
    else if (inv) {
      L.appendChild(libLine('Inventory name', libInput(inv.name, function (v, el) { v = String(v || '').trim(); if (!v) { el.value = inv.name; return; } invSave(inv, { name: v }, 'Renamed it in the inventory.'); })));
      var secs = {}; (INV.items || []).forEach(function (x) { if (x.category === inv.category && x.section) secs[x.section] = 1; }); if (inv.section) secs[inv.section] = 1;
      var ss = libEl('select', 'lib-in'); Object.keys(secs).sort().forEach(function (k) { ss.appendChild(new Option(k, k)); }); ss.value = inv.section || ''; ss.disabled = !ed.canWrite;
      ss.onchange = function () { invSave(inv, { section: ss.value }, 'Moved to ' + ss.value + ' in the inventory.'); };
      L.appendChild(libLine('Section', ss));
      var sq = libEl('select', 'lib-in'); sq.disabled = true; sq.appendChild(new Option('Loading Square items…', ''));
      L.appendChild(libLine('Square', sq));
      libSales().then(function (list) {
        sq.innerHTML = '';
        var mine = (LIB.sq && LIB.sq[inv.id]) || [];
        if (!list) { sq.appendChild(new Option(mine.length ? 'Matched (' + mine.length + ')' : 'Couldn’t read Square sales', '')); return; }
        var cur = list.filter(function (o) { return o.keys.some(function (k) { return mine.indexOf(k) !== -1; }); })[0];
        sq.appendChild(new Option(cur ? cur.name : 'Not matched: pick its Square item…', cur ? 'cur' : ''));
        if (cur) sq.appendChild(new Option('Unmatch', '__none'));
        var words = fold(it.name).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2; });
        list.map(function (o) { var n = ' ' + fold(o.name) + ' '; return { o: o, sc: words.filter(function (w) { return n.indexOf(w) !== -1; }).length }; })
          .sort(function (a, b) { return b.sc - a.sc || a.o.name.localeCompare(b.o.name); })
          .forEach(function (x, i) { if (x.o !== cur) sq.appendChild(new Option(x.o.name + (x.o.cat ? ' · ' + x.o.cat : ''), 'i' + list.indexOf(x.o))); });
        sq.disabled = !ed.canWrite;
        sq.onchange = function () {
          var v = sq.value; if (!v || v === 'cur') return;
          var drop = mine.slice(), now = new Date().toISOString();
          var p1 = drop.length ? sb.from('sales_item_links').delete().in('key', drop) : Promise.resolve({});
          p1.then(function () {
            if (v === '__none') return { error: null };
            var o = list[+v.slice(1)];
            return sb.from('sales_item_links').upsert(o.keys.map(function (k) { return { key: k, kind: 'inv', ref: inv.id, updated_at: now }; }), { onConflict: 'key' });
          }).then(function (res) {
            if (res && res.error) { status('Couldn’t save the Square match. Try again.', 'err'); return; }
            LIB.sq = null; libSquare().then(function () { status(v === '__none' ? 'Unmatched from Square.' : 'Matched to Square.', 'ok'); libPaint(body); });
          }, function () { status('Couldn’t save the Square match. Check your connection.', 'err'); });
        };
      });
      var vend = libInput(inv.vendor, function (v) { invSave(inv, { vendor: String(v || '').trim() }, 'Saved the vendor.'); });
      var vl = libEl('datalist'); vl.id = 'libVend'; var vs = {}; (INV.items || []).forEach(function (x) { if (x.vendor) vs[x.vendor] = 1; }); Object.keys(vs).sort().forEach(function (v) { vl.appendChild(new Option(v, v)); }); vend.setAttribute('list', 'libVend');
      R.appendChild(libLine('Vendor', vend)); R.appendChild(vl);
      R.appendChild(libLine('Counted in', libEl('span', 'lib-val', [inv.unit, inv.pack].filter(Boolean).join(' · ') || '—')));
      R.appendChild(libLine('Par', libInput(inv.par, function (v, el) { var n = String(v).trim() === '' ? null : +v; if (n != null && (isNaN(n) || n < 0)) { el.value = inv.par == null ? '' : inv.par; status('Type the par as a number.', 'err'); return; } invSave(inv, { par: n }, 'Saved the par.'); }, { num: true })));
      R.appendChild(libLine('Square status', libEl('span', 'lib-val', LIB.sq == null ? 'Couldn’t check' : (LIB.sq[inv.id] || []).length ? 'Matched to a Square item' : 'Not matched yet')));
      invLink = document.createElement('a'); invLink.className = 'ed-btn small lib-invlink'; invLink.href = '#inventory/beverages'; invLink.textContent = 'Open the beverage inventory';
    } else {
      L.appendChild(libInvLink(r, body, kind));
    }
    if (isWine(it)) {
      var ds = libEl('select', 'lib-in'); ['', 'Zero dosage', 'Extra brut', 'Brut', 'Dry', 'Off-dry', 'Semi-dry', 'Sweet'].forEach(function (v) { ds.appendChild(new Option(v || (/sparkling/i.test(r.g.title) ? 'From the name' : 'Not shown'), v)); });
      ds.value = it.dry || ''; ds.disabled = !ed.canWrite; ds.onchange = function () { if (ds.value) it.dry = ds.value; else delete it.dry; markDirty(); };
      R.appendChild(libLine('Dryness', ds));
    }
    if (invLink) R.appendChild(invLink);
    var mj = libEl('button', 'lib-tbtn lib-menujump', 'Open in the menu editor'); mj.type = 'button'; mj.onclick = function () { edJump({ ti: r.ti, gi: r.gi, ii: r.ii }); }; L.appendChild(mj);
    top.appendChild(L); top.appendChild(R); wrap.appendChild(top);
    // ---- pricing
    wrap.appendChild(libPricing(r, inv, kind, upd, body));
    // ---- About and Description
    var low = libEl('div', 'lib-ed-low');
    var e = LIB.about ? (function () { var i = aboutFor(it, r.g.title); return i >= 0 && !/^doc-/.test(LIB.about[i].id) ? LIB.about[i] : null; })() : null;
    var doc = aboutDocFor(it, e);
    var ab = libEl('textarea', 'lib-in lib-ta'); ab.rows = 6; ab.disabled = !ed.canWrite;
    var abNote = libEl('p', 'iv-hint');
    var abW = libEl('label', 'lib-block'); abW.appendChild(libEl('span', 'lib-k', 'About')); abW.appendChild(ab); abW.appendChild(abNote);
    if (doc && doc.about) { ab.value = doc.about.join('\n\n'); abNote.textContent = 'Edited here. Guests see this in “About this ' + (doc.kind || 'wine') + '”.'; }
    else if (e) { ab.placeholder = 'Loading the About page…'; aboutFileText(e.id).then(function (d) { ab.placeholder = ''; if (d && d.about && !ab.value) ab.value = d.about.join('\n\n'); abNote.textContent = d ? 'From the website’s About page. Changes you make here replace its text.' : 'Couldn’t load the About page text. Anything you write here replaces it.'; }); }
    else { ab.placeholder = 'No About page yet. What you write here becomes one: who makes it, where, how it’s made, what it tastes like.'; }
    ab.addEventListener('change', function () {
      var paras = ab.value.split(/\n\s*\n/).map(function (x) { return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean), key = aboutKey(it, e), path = 'site/about/' + key;
      var mw = wN(it.name).split(/\s+/).filter(Boolean), neg = {};   // a new page matches this item's name, and not a longer name that contains it ("Coke", not "Diet Coke")
      (r.g.items || []).forEach(function (o) { if (o === it || !o.name) return; var ow = wN(o.name).split(/\s+/).filter(Boolean); if (mw.every(function (w) { return ow.indexOf(w) !== -1; })) ow.forEach(function (w) { if (mw.indexOf(w) === -1) neg['-' + w] = 1; }); });
      var data = { id: e ? e.id : '', match: e ? '' : mw.concat(Object.keys(neg)).join(' '), kind: e ? (e.kind || 'wine') : (kind === 'spirits' ? 'spirit' : kind === 'beer' ? 'beer' : 'wine'), title: it.name, about: paras, updatedAt: Date.now(), by: staffName || '' };
      var job = paras.length ? upsert([{ path: path, data: data }]) : sb.from('site_docs').delete().eq('path', path).then(check);
      job.then(function () { if (paras.length) store.rows[path] = data; else delete store.rows[path]; status(paras.length ? 'Saved the About page. It’s live on the website.' : 'Removed the About text written here.', 'ok'); upd(); },
        function (er) { status(isPermission(er) ? 'Your role can’t change the website.' : 'Couldn’t save the About page. Try again.', 'err'); });
    });
    low.appendChild(abW);
    var de = libEl('textarea', 'lib-in lib-ta'); de.rows = 3; de.value = it.desc || ''; de.disabled = !ed.canWrite; de.placeholder = 'One or two sentences guests see on the menu';
    de.addEventListener('input', function () { it.desc = de.value; markDirty(); upd(); });
    var deW = libEl('label', 'lib-block'); deW.appendChild(libEl('span', 'lib-k', 'Description')); deW.appendChild(de);
    var bl = !String(it.desc || '').trim() && e && e.blurb ? e.blurb : '';
    if (bl) { de.value = bl; deW.appendChild(libEl('p', 'iv-hint', 'The website shows this description from the About file. Edit it here to save your own version on the menu.')); }
    low.appendChild(deW);
    wrap.appendChild(low);
    return wrap;
  }
  function libRecipeBox(r) {   // the recipes that make up this plate (or its cocktail build), with their costs
    var rec = libRecipe(r.it, r.t), box = libEl('div', 'lib-recs'), MC = window.EdenMenuCost;
    box.appendChild(libEl('span', 'lib-k', isKitchen(r.t) ? 'Recipes' : 'Cocktail build'));
    if (rec === undefined) box.appendChild(libEl('p', 'iv-hint', 'Couldn’t read the recipes.'));
    else if (!rec) box.appendChild(libEl('p', 'lib-miss', isKitchen(r.t) ? 'No recipe is linked to this dish yet. On Recipes, open a recipe and link it to this menu item with how much goes on one plate.' : 'No cocktail build yet. Add one on Recipes → Cocktail builds.'));
    else {
      var dl = libEl('dl', 'lib-facts');
      (rec.parts || []).forEach(function (x) { dl.appendChild(libEl('dt', null, x.label + (x.amt ? ' · ' + x.amt : ''))); dl.appendChild(libEl('dd', null, x.cost != null ? MC.money(x.cost) : 'not priced')); });
      box.appendChild(dl);
      if (rec.issues && rec.issues.length) { var ul = libEl('ul', 'lib-todo'); rec.issues.forEach(function (x) { ul.appendChild(libEl('li', null, x)); }); box.appendChild(ul); }
    }
    var a = document.createElement('a'); a.className = 'ed-btn small lib-invlink'; a.href = '#recipes'; a.textContent = 'Open Recipes'; box.appendChild(a);
    return box;
  }
  /* archiving a menu item files its inventory item under "Archived · <its section>" (so it still counts as wine,
     spirits or beer, and sits after the regular sections); restoring puts it back in its section */
  var ARCH = 'Archived · ';
  function libArchiveInv(r, on) {
    var kind = libKind(r.t, r.g); if (!kind || INV.missing) return;
    var inv = libInv(r.it, r.t); if (!inv) return;
    var sec = String(inv.section || '');
    if (on && sec.indexOf(ARCH) !== 0) invSave(inv, { section: ARCH + (sec || 'Other') }, 'Archived. ' + inv.name + ' moved to “' + ARCH + (sec || 'Other') + '” in the inventory.');
    if (!on && sec.indexOf(ARCH) === 0) invSave(inv, { section: sec.slice(ARCH.length) || 'Other' }, 'Restored. ' + inv.name + ' is back in “' + (sec.slice(ARCH.length) || 'Other') + '” in the inventory.');
  }
  function libInvLink(r, body, kind) {   // no inventory item yet: link one, or add it
    var it = r.it, t = r.t, box = libEl('div', 'lib-link');
    box.appendChild(libEl('p', 'lib-miss', 'No inventory item is linked, so it has no cost, section, vendor or Square match yet.'));
    var words = fold(it.name).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2 && !/^(the|and|nv|\d{4})$/.test(w); });
    var cands = invFor(kind).map(function (x) { var n = ' ' + fold(x.name) + ' '; return { x: x, sc: words.filter(function (w) { return n.indexOf(w) !== -1; }).length }; }).sort(function (a, b) { return b.sc - a.sc || a.x.name.localeCompare(b.x.name); });
    var sel = libEl('select', 'lib-in'); sel.appendChild(new Option('Pick its inventory item…', '')); cands.forEach(function (c) { sel.appendChild(new Option(c.x.name + (c.x.section ? ' (' + c.x.section + ')' : ''), c.x.id)); }); sel.disabled = !ed.canWrite;
    box.appendChild(libLine('Inventory name', sel));
    var row = libEl('div', 'lib-acts');
    row.appendChild(btn('Link', 'Link the inventory item', function () {
      var x = (INV.items || []).filter(function (y) { return y.id === sel.value; })[0]; if (!x) { status('Pick an inventory item first.', 'err'); return; }
      invSave(x, { menu_refs: (Array.isArray(x.menu_refs) ? x.menu_refs : []).concat([{ tab: t.id, name: it.name, desc: '' }]) }, 'Linked ' + it.name + ' to ' + x.name + '.').then(function (ok) { if (ok) libPaint(body); });
    }));
    row.appendChild(btn('Add it to the inventory', 'Add ' + it.name + ' to the inventory', function () { addToInventory(kind, r.g, it.name).then(function (ok) { if (ok) libPaint(body); }); }));
    box.appendChild(row);
    return box;
  }
  function libPricing(r, inv, kind, upd, body) {
    var it = r.it, C = window.EdenCosting, S = (C && C.settings) || { glass_oz: 5, pour_oz: 1.5, draught_oz: 16 };
    var box = libEl('div', 'lib-ed-price');
    box.appendChild(libEl('h4', 'lib-invh', 'Pricing'));
    var g = libEl('div', 'lib-ed-pgrid'), A = libEl('div', 'lib-ed-col'), B = libEl('div', 'lib-ed-col lib-ed-mid'), Cc = libEl('div', 'lib-ed-col');
    var rec = !kind ? libRecipe(it, r.t) : null, MC = window.EdenMenuCost;
    var po = inv ? libPerOz(inv, kind) : [null, kind ? 'Link an inventory item to see costs' : 'Costed with recipes'];
    var one = inv && C ? C.oneCost(inv) : (rec && rec.cost != null ? rec.cost : null);
    // left: the cost, and what each serving on the menu costs
    if (inv) A.appendChild(libLine('Cost per ' + (inv.unit || 'unit'), libInput(inv.cost, function (v, el) {
      var n = String(v).replace(/[$,\s]/g, ''); var c = n === '' ? null : +n;
      if (n !== '' && (isNaN(c) || c < 0)) { el.value = inv.cost == null ? '' : inv.cost; status('Type the cost as a number, like 14.50.', 'err'); return; }
      invSave(inv, { cost: c }, 'Saved the cost for ' + inv.name + '.').then(function (ok) { if (ok) libPaint(body); });
    }, { num: true, ph: '$' })));
    else if (!kind) { A.appendChild(libLine(isKitchen(r.t) ? 'Cost per plate' : 'Cost per drink', libEl('span', 'lib-val', rec && rec.cost != null ? MC.money(rec.cost) : '—'))); A.appendChild(libEl('p', 'iv-hint', rec ? 'Added up from its recipes' + (rec.issues && rec.issues.length ? ', with some ingredients not priced yet' : '') + '.' : 'Link a recipe to see the cost.')); }
    else A.appendChild(libEl('p', 'iv-hint', 'No inventory item, so no cost yet.'));
    var serv = libEl('dl', 'lib-facts lib-serv');
    function paintServ() {
      serv.innerHTML = '';
      if (!inv || !C) return;
      C.servings(inv, C.menuList(ed.draft)).filter(function (x) { return x.menu && x.menu.name === it.name; }).forEach(function (x) {
        serv.appendChild(libEl('dt', null, x.label));
        serv.appendChild(libEl('dd', null, (x.cost != null ? '$' + x.cost.toFixed(2) + ' cost' : 'no cost') + ' · $' + x.price + ' price' + (x.pct != null ? ' · ' + Math.round(x.pct * 1000) / 10 + '%' : '')));
      });
    }
    paintServ(); A.appendChild(serv);
    // middle: cost per oz
    if (!kind) {   // food cost % against the target on Menu costs
      var pp = parseFloat(String(it.price || '').replace(/[^0-9.]/g, '')), fc = rec && rec.cost != null && pp > 0 ? rec.cost / pp : null, tgt = MC && MC.TARGET ? MC.TARGET[isKitchen(r.t) ? 'food' : 'bar'] : null;
      B.appendChild(libEl('b', 'lib-peroz-b', fc != null ? (Math.round(fc * 1000) / 10) + '% ' + (isKitchen(r.t) ? 'food cost' : 'cost') : (isKitchen(r.t) ? 'Food cost: —' : 'Cost: —')));
      B.appendChild(libEl('span', 'iv-hint', tgt ? 'Target ' + Math.round(tgt * 100) + '% (Menu costs)' : ''));
    } else {
      B.appendChild(libEl('b', 'lib-peroz-b', po[0] != null ? '$' + po[0].toFixed(2) + ' per oz' : 'Cost per oz: —'));
      B.appendChild(libEl('span', 'iv-hint', po[1]));
    }
    // right: the menu prices, and the COGS calculator for one serving
    var opts;
    if (isWine(it)) { var bo = (inv && C ? C.bottleMl(inv) : 750) / 29.5735; opts = [['Glass', 'glass', S.glass_oz], ['Bottle', 'bottle', bo]]; }
    else if (kind === 'spirits') opts = [['Pour', 'price', S.pour_oz]];
    else if (kind === 'beer' && po[0] != null) { var dz = (String(it.desc || '').match(/(\d+)\s*oz/) || [])[1]; opts = [['Pour', 'price', dz ? +dz : S.draught_oz]]; }
    else opts = [['Each', 'price', null]];
    var cur = isWine(it) && !it.glass && it.bottle ? 1 : 0, prices = {};
    function priceBox(label, f) {
      var i = libInput(String(it[f] || '').replace(/[^0-9.]/g, ''), function () {}, { num: true, ph: '$' });
      i.addEventListener('input', function () { var v = String(i.value).replace(/[^0-9.]/g, ''); it[f] = v; if (f === 'bottle') it.price = v; markDirty(); upd(); paintServ(); calc(); });
      prices[f] = i; Cc.appendChild(libLine(label, i));
    }
    if (isWine(it)) { priceBox('Glass price', 'glass'); priceBox('Bottle price', 'bottle'); } else priceBox('Menu price', 'price');
    var seg = libEl('div', 'iv-seg lib-seg'), oz = libInput('', function () {}, { num: true }), out = libEl('div', 'lib-out');
    function calc() {
      out.innerHTML = '';
      var f = opts[cur][1], p = parseFloat(String(it[f] || '').replace(/[^0-9.]/g, '')), byUnit = opts[cur][2] == null, z = byUnit ? 1 : parseFloat(oz.value);
      if (!byUnit && oz.dataset.exact && Math.abs(z - +oz.dataset.exact) < 0.051) z = +oz.dataset.exact;
      var cost = byUnit ? one : (po[0] != null && z > 0 ? po[0] * z : null);
      var row = function (k, v, cls) { var d = libEl('div', 'lib-o' + (cls ? ' ' + cls : '')); d.appendChild(libEl('span', null, k)); d.appendChild(libEl('b', null, v)); out.appendChild(d); };
      if (cost == null) { row('COGS', inv ? 'Add a cost' : '—'); return; }
      row(byUnit ? (!kind ? (isKitchen(r.t) ? 'Cost of the plate' : 'Cost of the drink') : 'Cost of one') : 'Cost of ' + (Math.round(z * 10) / 10) + ' oz', '$' + cost.toFixed(2));
      if (p > 0) {
        var pct = cost / p;
        row('COGS', (Math.round(pct * 1000) / 10) + '%', pct > 0.35 ? 'hi' : 'ok');
        row('Profit per serving', '$' + (p - cost).toFixed(2));
      } else row('COGS', 'Add a price');
      [0.2, 0.25, 0.3].forEach(function (x) { row('Price for ' + Math.round(x * 100) + '%', '$' + Math.ceil(cost / x), 'tgt'); });
    }
    function pick(i) {
      cur = i; [].forEach.call(seg.children, function (b, j) { b.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
      var z = opts[i][2]; ozL.hidden = z == null; if (z != null) { oz.value = Math.round(z * 10) / 10; oz.dataset.exact = z; }
      calc();
    }
    if (opts.length > 1) opts.forEach(function (o, i) { var b = libEl('button', null, o[0]); b.type = 'button'; b.onclick = function () { pick(i); }; seg.appendChild(b); });
    oz.addEventListener('input', calc);
    var calcH = libEl('div', 'lib-calch'); calcH.appendChild(libEl('span', 'lib-k', 'COGS calculator')); if (opts.length > 1) calcH.appendChild(seg); Cc.appendChild(calcH);
    var ozL = libLine('Pour (oz)', oz); Cc.appendChild(ozL);
    Cc.appendChild(out);
    g.appendChild(A); g.appendChild(B); g.appendChild(Cc); box.appendChild(g);
    pick(cur);
    return box;
  }

  function wN(t) { return fold(t).replace(/[^a-z0-9 ]+/g, ' '); }
  function aboutFor(it, sec) {   // same matching as the website: every word of an entry's "match" must appear
    var L = LIB.about || []; if (!L.length) return -1;
    var n = ' ' + wN([sec || '', it.name, it.desc || ''].join(' ')).replace(/\s+/g, ' ') + ' ', best = -1, bw = 0;
    L.forEach(function (e, i) {
      var ws = [], no = [];
      String(e.match || '').split(/\s+/).forEach(function (w) { if (!w) return; if (w.charAt(0) === '-') no.push(wN(w.slice(1)).trim()); else wN(w).split(/\s+/).forEach(function (x) { if (x) ws.push(x); }); });
      if (ws.length > bw && ws.every(function (w) { return n.indexOf(' ' + w + ' ') !== -1; }) && !no.some(function (w) { return w && n.indexOf(' ' + w + ' ') !== -1; })) { best = i; bw = ws.length; }
    });
    return best;
  }
  function libInv(it, t) {   // its inventory item: one linked to it on the inventory page, or else the same name
    var k = fold(it.name).trim(); if (!k) return null;
    var items = INV.items || [], tid = t && t.id;
    var linked = items.filter(function (x) { return Array.isArray(x.menu_refs) && x.menu_refs.some(function (r) { return r && r.name === it.name && (!tid || !r.tab || r.tab === tid); }); })[0];
    return linked || items.filter(function (x) { return x.category !== 'food' && fold(x.name).trim() === k; })[0] || null;
  }
  /* cost per oz, and a COGS calculator: type a price (and a pour), see what the pour costs and its cost % */
  function libPerOz(inv, kind) {   // [cost per oz, how it was worked out] or [null, why not]
    var C = window.EdenCosting; if (!C) return [null, 'Costing isn’t loaded'];
    var one = C.oneCost(inv); if (one == null) return [null, 'Add a cost to work this out'];
    var u = String(inv.unit || '').toLowerCase();
    if (/keg/.test(u) || /keg/.test(String(inv.pack || '').toLowerCase())) { var ko = C.kegOz(inv); return [one / ko, '$' + one.toFixed(2) + ' a keg ÷ ' + Math.round(ko) + ' oz']; }
    var t = String((inv.pack || '') + ' ' + (inv.name || '')).toLowerCase(), m = t.match(/(\d+(?:\.\d+)?)\s*(?:fl\.?\s*)?oz\b/);
    if (m && kind !== 'wine' && kind !== 'spirits') return [one / +m[1], '$' + one.toFixed(2) + ' each ÷ ' + m[1] + ' oz'];
    if (kind === 'wine' || kind === 'spirits' || /ml\b|\d\s*l\b/.test(t)) { var ml = C.bottleMl(inv), oz = ml / 29.5735; return [one / oz, '$' + one.toFixed(2) + ' a bottle ÷ ' + (Math.round(oz * 10) / 10) + ' oz (' + ml + ' ml)']; }
    return [null, 'Counted by the ' + (inv.unit || 'unit') + ', so there’s no per-oz cost'];
  }
  function libCalc(it, inv, kind, g) {
    var C = window.EdenCosting, S = (C && C.settings) || { glass_oz: 5, pour_oz: 1.5, draught_oz: 16 };
    var box = libEl('div', 'lib-calc'), po = libPerOz(inv, kind), per = po[0];
    var top = libEl('p', 'lib-peroz');
    top.appendChild(libEl('b', null, per != null ? '$' + per.toFixed(2) + ' per oz' : 'Cost per oz: —'));
    top.appendChild(libEl('span', null, po[1])); box.appendChild(top);
    var one = C ? C.oneCost(inv) : null;
    // pour choices that fit the item
    var opts = [];
    if (kind === 'wine') { opts.push(['Glass', S.glass_oz, it.glass]); var bo = (C ? C.bottleMl(inv) : 750) / 29.5735; opts.push(['Bottle', bo, it.bottle || (!it.glass ? it.price : '')]); }
    else if (kind === 'spirits') opts.push(['Pour', S.pour_oz, it.price]);
    else if (per != null) { var dz = (String(it.desc || '').match(/(\d+)\s*oz/) || [])[1]; opts.push(['Pour', dz ? +dz : S.draught_oz, it.price]); }
    var byUnit = per == null && one != null;   // cans, soda: one of them is the serving
    if (byUnit) opts = [['Each', 1, it.price]];
    if (!opts.length) { box.appendChild(libEl('p', 'iv-hint', 'Add a cost above to use the calculator.')); return box; }
    var seg = libEl('div', 'iv-seg lib-seg'), cur = 0;
    var pr = libEl('input'), oz = libEl('input'), out = libEl('div', 'lib-out');
    pr.inputMode = 'decimal'; oz.inputMode = 'decimal'; pr.setAttribute('aria-label', 'Price'); oz.setAttribute('aria-label', 'Pour size in ounces');
    function pick(i) { cur = i; [].forEach.call(seg.children, function (b, j) { b.setAttribute('aria-selected', j === i ? 'true' : 'false'); }); oz.value = Math.round(opts[i][1] * 10) / 10; oz.dataset.exact = opts[i][1]; pr.value = String(opts[i][2] || '').replace(/[^0-9.]/g, ''); ozw.hidden = byUnit; calc(); }
    if (opts.length > 1) opts.forEach(function (o, i) { var b = libEl('button', null, o[0]); b.type = 'button'; b.onclick = function () { pick(i); }; seg.appendChild(b); });
    function calc() {
      out.innerHTML = '';
      var p = parseFloat(pr.value), z = byUnit ? 1 : parseFloat(oz.value);
      if (!byUnit && oz.dataset.exact && Math.abs(z - +oz.dataset.exact) < 0.051) z = +oz.dataset.exact;   // the bottle's exact size, not its rounded oz
      var cost = byUnit ? one : (per != null && z > 0 ? per * z : null);
      if (cost == null) { out.appendChild(libEl('p', 'iv-hint', 'Add a cost above to see the COGS.')); return; }
      var row = function (k, v, cls) { var d = libEl('div', 'lib-o' + (cls ? ' ' + cls : '')); d.appendChild(libEl('span', null, k)); d.appendChild(libEl('b', null, v)); out.appendChild(d); };
      row(byUnit ? 'Cost of one' : 'Cost of ' + (Math.round(z * 10) / 10) + ' oz', '$' + cost.toFixed(2));
      if (p > 0) {
        var pct = cost / p;
        row('COGS', (Math.round(pct * 1000) / 10) + '%', pct > 0.35 ? 'hi' : pct < 0.2 ? 'lo' : 'ok');
        row('Profit per serving', '$' + (p - cost).toFixed(2));
      } else row('COGS', 'Type a price');
      [0.2, 0.25, 0.3].forEach(function (t) { row('Price for ' + Math.round(t * 100) + '%', '$' + (Math.ceil(cost / t)).toFixed(0), 'tgt'); });
    }
    var prw = libEl('label', 'ed-field'); prw.appendChild(libEl('span', null, 'Price ($)')); prw.appendChild(pr);
    var ozw = libEl('label', 'ed-field'); ozw.appendChild(libEl('span', null, 'Pour (oz)')); ozw.appendChild(oz);
    pr.oninput = calc; oz.oninput = calc;
    var ins = libEl('div', 'lib-calcin'); ins.appendChild(prw); ins.appendChild(ozw);
    box.appendChild(libEl('h4', 'lib-invh', 'COGS calculator'));
    if (opts.length > 1) box.appendChild(seg);
    box.appendChild(ins); box.appendChild(out);
    pick(0);
    return box;
  }
  function libInvPanel(r, body) {   // the inventory side of the item, shown under Fill in
    var it = r.it, t = r.t, kind = libKind(t, r.g), box = libEl('div', 'lib-inv');
    box.appendChild(libEl('h4', 'lib-invh', 'Inventory'));
    if (!kind) { box.appendChild(libEl('p', 'iv-hint', 'Kitchen dishes and cocktails are costed with recipes, not one inventory item.')); return box; }
    if (INV.missing) { box.appendChild(libEl('p', 'iv-hint', 'The inventory couldn’t be read.')); return box; }
    var inv = libInv(it, t);
    if (inv) {
      var dl = libEl('dl', 'lib-facts');
      function fact(k, v) { if (v == null || v === '') return; dl.appendChild(libEl('dt', null, k)); dl.appendChild(libEl('dd', null, v)); }
      fact('Inventory name', inv.name);
      fact('Section', inv.section);
      fact('Vendor', inv.vendor || 'Not set');
      fact('Counted in', [inv.unit, inv.pack].filter(Boolean).join(' · '));
      fact('Par', inv.par != null && inv.par !== '' ? String(inv.par) : 'Not set');
      fact('Square', LIB.sq == null ? 'Couldn’t check' : LIB.sq[inv.id] ? 'Matched to a Square item' : 'Not matched yet (Inventory → Check wines against Square)');
      if (window.EdenCosting) {
        var sv = window.EdenCosting.servings(inv, window.EdenCosting.menuList(ed.draft)).filter(function (x) { return x.menu && x.menu.name === it.name; });
        sv.forEach(function (x) { fact(x.label, (x.cost != null ? '$' + x.cost.toFixed(2) + ' cost' : 'no cost') + ' · $' + x.price + ' price' + (x.pct != null ? ' · ' + Math.round(x.pct * 1000) / 10 + '% cost' : '')); });
      }
      box.appendChild(dl);
      box.appendChild(libCalc(it, inv, kind, r.g));
      var cw = libEl('label', 'ed-field lib-cost'); cw.appendChild(libEl('span', null, 'Cost per ' + (inv.unit || 'unit') + ' ($)'));
      var ci = libEl('input'); ci.inputMode = 'decimal'; ci.value = inv.cost != null && inv.cost !== '' ? String(inv.cost) : ''; ci.disabled = !ed.canWrite;
      ci.addEventListener('change', function () {
        var v = ci.value.replace(/[$,\s]/g, ''), n = v === '' ? null : +v;
        if (v !== '' && (isNaN(n) || n < 0)) { status('Type the cost as a number, like 14.50.', 'err'); return; }
        var old = inv.cost; inv.cost = n;
        sb.from('inventory_items').update({ cost: n }).eq('id', inv.id).then(function (res) {
          if (res.error) { inv.cost = old; status(isPermission(res.error) ? 'Your role can’t change inventory costs.' : 'Couldn’t save the cost. Try again.', 'err'); return; }
          status('Saved the cost for ' + inv.name + '.', 'ok'); libPaint(body);
        }, function () { inv.cost = old; status('Couldn’t save the cost. Check your connection.', 'err'); });
      });
      cw.appendChild(ci); box.appendChild(cw);
      var a = document.createElement('a'); a.className = 'ed-btn small'; a.href = '#inventory/beverages'; a.textContent = 'Open the beverage inventory'; box.appendChild(a);
      return box;
    }
    box.appendChild(libEl('p', 'lib-miss', 'No inventory item is linked to this, so it has no cost and can’t be matched to Square.'));
    // link one that's already in the inventory (best guesses first), or add it
    var words = fold(it.name).split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2 && !/^(the|and|nv|\d{4})$/.test(w); });
    var cands = invFor(kind).map(function (x) { var n = ' ' + fold(x.name) + ' ', sc = words.filter(function (w) { return n.indexOf(w) !== -1; }).length; return { x: x, sc: sc }; })
      .sort(function (a2, b2) { return b2.sc - a2.sc || a2.x.name.localeCompare(b2.x.name); });
    var row = libEl('div', 'lib-link');
    var sel = libEl('select', 'iv-vsel'); sel.setAttribute('aria-label', 'Inventory item for ' + it.name);
    sel.appendChild(new Option('Pick its inventory item…', ''));
    cands.forEach(function (c) { sel.appendChild(new Option(c.x.name + (c.x.section ? ' (' + c.x.section + ')' : ''), c.x.id)); });
    sel.disabled = !ed.canWrite;
    row.appendChild(sel);
    row.appendChild(btn('Link', 'Link the inventory item', function () {
      var x = (INV.items || []).filter(function (y) { return y.id === sel.value; })[0]; if (!x) { status('Pick an inventory item first.', 'err'); return; }
      var refs = (Array.isArray(x.menu_refs) ? x.menu_refs : []).concat([{ tab: t.id, name: it.name, desc: it.desc && !isWine(it) ? it.desc : '' }]);
      sb.from('inventory_items').update({ menu_refs: refs }).eq('id', x.id).then(function (res) {
        if (res.error) { status(/menu_refs|column/i.test(res.error.message || '') ? 'Linking needs supabase/inventory-costing.sql run first.' : isPermission(res.error) ? 'Your role can’t change the inventory.' : 'Couldn’t link it. Try again.', 'err'); return; }
        x.menu_refs = refs; status('Linked ' + it.name + ' to ' + x.name + ' in the inventory.', 'ok'); libPaint(body);
      }, function () { status('Couldn’t link it. Check your connection.', 'err'); });
    }));
    row.appendChild(btn('Add it to the inventory', 'Add ' + it.name + ' to the inventory', function () { addToInventory(kind, r.g, it.name).then(function (ok) { if (ok) libPaint(body); }); }));
    box.appendChild(row);
    return box;
  }
  function libStatus(it) { return it.archived ? 'archived' : it.draft && it.hidden ? 'draft' : it.hidden ? '86' : 'on'; }
  var LIB_ST = { on: 'On the menu', '86': '86’d', draft: 'Draft', archived: 'Archived' };
  /* food (and cocktails with a build) is costed through Recipes: js/menu-costs.js works out each plate's cost */
  function libRecipesLoad() { var MC = window.EdenMenuCost; if (!MC) return Promise.resolve(null); return MC.load(sb).then(function () { LIB.mcOk = true; }, function () { LIB.mcOk = false; }); }
  function libRecipe(it, t) {   // undefined: can't tell; null: no recipe; else { cost, parts, issues, from }
    var MC = window.EdenMenuCost; if (!MC || !LIB.mcOk) return undefined;
    if (!LIB.mcRows || LIB.mcStamp !== ed.draft) { LIB.mcRows = {}; MC.rows(ed.draft).forEach(function (x) { if (!LIB.mcRows[x.key]) LIB.mcRows[x.key] = x; }); LIB.mcStamp = ed.draft; }
    var hit = LIB.mcRows[MC.key({ tab: t.id, name: it.name, desc: it.desc || '' })];
    return hit && (hit.from === 'recipe' || hit.from === 'build') ? hit : null;
  }
  function libKind(t, g) {
    var k = invKind(t); if (k) return k;
    if (t && !isKitchen(t) && g && /aperiti|vermouth|amar|digestiv|liqueur|bitter/i.test(g.title || '')) return 'spirits';
    return null;
  }
  function libChecks(it, t, g) {   // [label, ok (true/false/null = can't tell), hint]
    var kind = libKind(t, g), wine = isWine(it), bev = !!kind, story = kind === 'wine' || kind === 'spirits';
    var c = [];
    c.push(['Price', wine ? !!(it.bottle || it.glass || it.price) : !!it.price, 'Add a price']);
    var ab = LIB.about ? aboutFor(it, g.title) : -1;   // a description can come from the About file's blurb for any item
    var blurb = ab >= 0 && LIB.about[ab].blurb;
    c.push(['Description', !!(String(it.desc || '').trim() || blurb), 'Write a short description']);
    if (story) c.push(['About page', LIB.about ? (ab >= 0 || !!aboutDocFor(it, null)) : (aboutDocFor(it, null) ? true : null), LIB.about ? 'No About page on the website yet (ask Claude to write one)' : 'Couldn’t check the website']);
    if (!bev) {   // a dish or cocktail: its cost comes from its recipes
      var rec = libRecipe(it, t);
      c.push(['Cost', rec === undefined ? null : !!(rec && rec.cost != null), rec === undefined ? 'Couldn’t read the recipes' : rec ? (rec.issues && rec.issues.length ? rec.issues.join('; ') : 'Its recipes aren’t priced yet') : isKitchen(t) ? 'No recipe is linked to this dish yet (Recipes → link a recipe to this menu item)' : 'No cocktail build for this yet (Recipes → Cocktail builds)']);
    }
    if (bev) {
      var inv = INV.missing ? undefined : libInv(it, t);
      c.push(['Cost', inv === undefined ? null : !!(inv && inv.cost != null && inv.cost !== ''), inv ? 'Add a cost to its inventory item' : 'Not in the inventory (same name)']);
      c.push(['Square', LIB.sq == null || inv === undefined ? null : !!(inv && LIB.sq[inv.id]), inv ? 'Not matched to a Square item yet (Inventory → Check wines against Square)' : 'Needs an inventory item first']);
    }
    return c;
  }
  function libReady(c) { return c.every(function (x) { return x[1] !== false; }); }
  function libRows() {
    var out = [], d = ed.draft; LIB.mcRows = null;
    d.tabs.forEach(function (t, ti) { (t.groups || []).forEach(function (g, gi) { (g.items || []).forEach(function (it, ii) {
      if (!it.name || (it.cut && isKitchen(t))) return;
      if (it.draft && !it.hidden) delete it.draft;   // shown from the editor: it's on the menu now
      out.push({ it: it, t: t, g: g, ti: ti, gi: gi, ii: ii, st: libStatus(it), checks: libChecks(it, t, g) });
    }); }); });
    return out;
  }
  function libEl(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function edLibrary(main) {
    main.appendChild(libEl('h2', null, 'Item library'));
    main.appendChild(libEl('p', 'lib-lead', 'Everything on the menu, and what each item still needs. ✕ marks what’s missing; hover it to see what to do.'));
    var body = libEl('div', 'lib-body iv-wrap'); main.appendChild(body);
    body.appendChild(libEl('p', 'lib-loading', 'Checking the website, inventory and Square…'));
    Promise.all([loadInv(), libAbout(), libSquare(), libRecipesLoad()]).then(function () {
      if (!(ed.tab === 'library' && document.body.contains(body))) return;
      // asked to open one item (from Menu costs)
      var want = null; try { want = JSON.parse(sessionStorage.getItem('eden-lib-open') || 'null'); sessionStorage.removeItem('eden-lib-open'); } catch (e) {}
      if (want) ed.draft.tabs.forEach(function (t, ti) { if (t.id !== want.tab) return; (t.groups || []).forEach(function (g, gi) { (g.items || []).forEach(function (it) { if (it.name === want.name) { LIB.open[ti + ':' + gi + ':' + it.name] = 1; LIB.filter = 'all'; LIB.tab = 'all'; LIB.q = it.name; } }); }); });
      libPaint(body);
      if (want) { var o = body.querySelector('.lib-row.is-open'); if (o) o.scrollIntoView({ block: 'center' }); }
    });
  }
  function libPaint(body) {
    body.innerHTML = '';
    var rows = libRows(), d = ed.draft;
    var counts = { need: 0, ready: 0, draft: 0, '86': 0, archived: 0, all: 0 };
    rows.forEach(function (r) { counts.all++; if (r.st === 'archived') counts.archived++; else if (r.st === 'draft') counts.draft++; else if (r.st === '86') counts['86']++; if (r.st === 'on' || r.st === 'draft') { if (libReady(r.checks)) counts.ready++; else counts.need++; } });
    // the inventory's drinks that aren't on the menu: the place new items come from
    var onAll = {}; d.tabs.forEach(function (t) { var s = onMenuSet(t); Object.keys(s).forEach(function (k) { onAll[k] = 1; }); });
    var fresh = INV.missing ? [] : (INV.items || []).filter(function (x) { return x.name && x.active !== false && !x.archived && String(x.section || '').indexOf(ARCH) !== 0 && !onAll[fold(x.name).trim()] && ['wine', 'spirits', 'beer', 'coffee'].some(function (k) { return KIND_RE[k].test(fold(x.section)); }); });
    counts.add = fresh.length;
    // the bar, like the inventory's: search, then the filters as drop-downs
    var find = libEl('input', 'iv-find'); find.type = 'search'; find.placeholder = 'Find an item…'; find.value = LIB.q; find.setAttribute('aria-label', 'Find an item');
    find.oninput = function () { LIB.q = find.value; clearTimeout(find._t); find._t = setTimeout(function () { var at = find.selectionStart; libPaint(body); var nf = body.querySelector('.iv-find'); if (nf) { nf.focus(); nf.setSelectionRange(at, at); } }, 200); };
    var show = libEl('select', 'iv-vsel'); show.setAttribute('aria-label', 'Show');
    [['need', 'Needs work'], ['ready', 'Ready'], ['draft', 'Drafts'], ['86', '86’d'], ['archived', 'Archived'], ['add', 'In inventory, not on the menu'], ['all', 'Everything']].forEach(function (f) { show.appendChild(new Option(f[1] + ' (' + counts[f[0]] + ')', f[0])); });
    show.value = LIB.filter; show.onchange = function () { LIB.filter = show.value; libPaint(body); };
    var sel = libEl('select', 'iv-vsel'); sel.setAttribute('aria-label', 'Menu tab');
    sel.appendChild(new Option('All tabs', 'all')); d.tabs.forEach(function (t, i) { sel.appendChild(new Option(t.label || 'Untitled', String(i))); }); sel.value = LIB.tab;
    sel.onchange = function () { LIB.tab = sel.value; libPaint(body); };
    // wine: glass pours apart from the bottle list
    var pour = libEl('select', 'iv-vsel'); pour.setAttribute('aria-label', 'Glass or bottle');
    [['', 'Glass and bottle'], ['glass', 'Glass pours'], ['bottle', 'Bottles only (no glass pour)']].forEach(function (o) { pour.appendChild(new Option(o[1], o[0])); });
    pour.value = LIB.pour; pour.onchange = function () { LIB.pour = pour.value; if (LIB.pour && LIB.tab !== 'all' && !hasWine(d.tabs[+LIB.tab])) LIB.tab = 'all'; libPaint(body); };
    var bar = libEl('div', 'iv-bar'); var fw = libEl('div', 'iv-findwrap'); fw.appendChild(find); bar.appendChild(fw); bar.appendChild(show); bar.appendChild(sel); bar.appendChild(pour);
        body.appendChild(bar);
    var words = edNorm(LIB.q).split(/\s+/).filter(Boolean);
    var hit = function (name) { var n = edNorm(name); return words.every(function (w) { return n.indexOf(w) !== -1; }); };
    var table = libEl('table', 'iv-table lib-table'), scroll = libEl('div', 'sc-scroll iv-scroll lib-scroll');
    scroll.appendChild(table); body.appendChild(scroll);
    function headRow(cols) { var th = document.createElement('thead'), tr = document.createElement('tr'); cols.forEach(function (c) { var x = libEl('th', c[1] || '', c[0]); tr.appendChild(x); }); th.appendChild(tr); table.appendChild(th); }
    function secRow(title, n, ncol) { var tb = libEl('tbody', 'iv-group'), tr = libEl('tr', 'iv-sec'), td = document.createElement('td'); td.colSpan = ncol; var inn = libEl('div', 'iv-secin'); inn.appendChild(libEl('b', null, title)); inn.appendChild(libEl('span', null, n + ' item' + (n === 1 ? '' : 's'))); td.appendChild(inn); tr.appendChild(td); tb.appendChild(tr); table.appendChild(tb); return tb; }
    function empty(msg, ncol) { var tb = document.createElement('tbody'), tr = document.createElement('tr'), td = libEl('td', 'lib-none', msg); td.colSpan = ncol; tr.appendChild(td); tb.appendChild(tr); table.appendChild(tb); }
    if (LIB.filter === 'add') {
      headRow([['Item', 'iv-name'], ['Inventory section'], ['Vendor'], ['Cost', 'r'], ['Goes in'], ['']]);
      var f2 = fresh.filter(function (x) { return hit(x.name); });
      if (INV.missing) return empty('The inventory couldn’t be read, so this list is empty.', 6);
      if (!f2.length) return empty('Every drink in the inventory is on the menu.', 6);
      var bySec = {}, order = [];
      f2.forEach(function (x) { var k = x.section || 'Other'; if (!bySec[k]) { bySec[k] = []; order.push(k); } bySec[k].push(x); });
      order.sort().forEach(function (k) { var tb = secRow(k, bySec[k].length, 6); bySec[k].sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (x) { tb.appendChild(libFresh(x, body)); }); });
      return;
    }
    headRow([['Item', 'iv-name'], ['Status', 'lib-stc'], ['Price', 'r'], ['Desc.', 'lib-ck'], ['About', 'lib-ck'], ['Cost', 'lib-ck'], ['Square', 'lib-ck'], ['', 'lib-actc']]);
    var shown = rows.filter(function (r) {
      if (LIB.tab !== 'all' && String(r.ti) !== LIB.tab) return false;
      if (LIB.pour === 'glass' && !(isWine(r.it) && String(r.it.glass || '').trim())) return false;
      if (LIB.pour === 'bottle' && !(isWine(r.it) && !String(r.it.glass || '').trim())) return false;
      if (!hit(r.it.name)) return false;
      var ok = libReady(r.checks);
      if (LIB.filter === 'need') return (r.st === 'on' || r.st === 'draft') && !ok;
      if (LIB.filter === 'ready') return (r.st === 'on' || r.st === 'draft') && ok;
      if (LIB.filter === 'all') return true;
      return r.st === LIB.filter;
    });
    if (!shown.length) return empty(LIB.filter === 'need' ? 'Nothing needs work here.' : 'Nothing here.', 8);
    var last = null, tb = null;
    shown.forEach(function (r) {
      var k = r.ti + ':' + r.gi;
      if (k !== last) { last = k; tb = secRow((r.t.label || 'Untitled') + ' · ' + (r.g.title || 'Untitled'), shown.filter(function (x) { return x.ti === r.ti && x.gi === r.gi; }).length, 8); }
      libRow(r, body, tb);
    });
  }
  function libPriceText(it) { return isWine(it) ? [it.glass ? '$' + it.glass + ' gl' : '', it.bottle ? '$' + it.bottle : ''].filter(Boolean).join(' · ') : (it.price ? (/^\d/.test(it.price) ? '$' : '') + it.price : ''); }
  function libMark(td, c, n) {   // one ✓ / ✕ cell
    td.className = 'lib-ck ' + (!c ? 'lib-na' : c[1] === true ? 'lib-ok' : c[1] === false ? 'lib-no' : 'lib-na');
    td.textContent = !c ? '' : c[1] === true ? '✓' : c[1] === false ? '✕' : '?';
    td.title = !c ? 'Not needed for this item' : c[1] === true ? n + ': done' : c[2];
  }
  function libRow(r, body, tb) {
    var it = r.it, key = r.ti + ':' + r.gi + ':' + it.name, tr = libEl('tr', 'iv-row lib-row st-' + r.st), open = !!LIB.open[key];
    if (open) tr.classList.add('is-open');
    // click anywhere on the row (or its name) to open or close its editor
    function toggle() { if (LIB.open[key]) delete LIB.open[key]; else LIB.open[key] = 1; libPaint(body); }
    var nm = libEl('td', 'iv-name'); var nb = libEl('button', 'iv-namebtn', it.name); nb.type = 'button'; nb.setAttribute('aria-expanded', open ? 'true' : 'false'); nb.title = open ? 'Close the editor' : 'Edit this item';
    nb.onclick = function (ev) { ev.stopPropagation(); toggle(); }; nm.appendChild(nb); tr.appendChild(nm);
    tr.classList.add('lib-click'); tr.addEventListener('click', function (ev) { if (ev.target.closest('button,a,input,select,textarea')) return; toggle(); });
    var st = libEl('td', 'lib-stc'); var sp = libEl('span', 'lib-st', LIB_ST[r.st]); st.appendChild(sp); tr.appendChild(st);
    var ptd = libEl('td', 'r lib-price'); tr.appendChild(ptd);
    var cells = {};
    ['Description', 'About page', 'Cost', 'Square'].forEach(function (n) { cells[n] = libEl('td'); tr.appendChild(cells[n]); });
    var ac = libEl('td', 'lib-actc'), acts = libEl('div', 'lib-acts');
    function tbtn(text, label, fn) { var b = btn(text, label, fn); b.className = 'lib-tbtn'; return b; }
    var pub = null;
    if (r.st === 'draft') { pub = tbtn('Put on the menu', 'Put ' + it.name + ' on the menu', function () { delete it.draft; delete it.hidden; markDirty(); libPaint(body); }); acts.appendChild(pub); }
    else if (r.st === 'on') acts.appendChild(tbtn('86', '86 ' + it.name + ' (hide it on the website)', function () { it.hidden = true; markDirty(); libPaint(body); }));
    else if (r.st === '86') acts.appendChild(tbtn('Back on', 'Put ' + it.name + ' back on the menu', function () { delete it.hidden; markDirty(); libPaint(body); }));
    if (r.st === 'archived') acts.appendChild(tbtn('Restore', 'Restore ' + it.name + ' as a draft', function () { delete it.archived; it.hidden = true; it.draft = true; markDirty(); libArchiveInv(r, false); libPaint(body); }));
    else acts.appendChild(tbtn('Archive', 'Archive ' + it.name + ' (gone for good, kept for history)', function () { it.archived = true; it.hidden = true; delete it.draft; markDirty(); libArchiveInv(r, true); libPaint(body); }));
    ac.appendChild(acts); tr.appendChild(ac);
    // fill the marks now, and again whenever a field below changes, so a ✕ turns to ✓ as you type
    function upd() {
      r.checks = libChecks(it, r.t, r.g);
      var by = {}; r.checks.forEach(function (c) { by[c[0]] = c; });
      var p = libPriceText(it); ptd.textContent = p || '✕'; ptd.className = 'r lib-price' + (p ? '' : ' lib-no'); ptd.title = p ? '' : 'Add a price';
      Object.keys(cells).forEach(function (n) { libMark(cells[n], by[n], n); });
      if (pub) { var ok = libReady(r.checks); pub.disabled = !ok || !ed.canWrite; pub.title = ok ? '' : 'Fill in what’s missing first'; }
    }
    upd();
    tb.appendChild(tr);
    if (open) {   // the edit strip under the item (laid out like Rich's sketch)
      var fr = libEl('tr', 'lib-fillrow'), fd = document.createElement('td'); fd.colSpan = 8;
      fd.appendChild(libEditor(r, body, upd)); fr.appendChild(fd); tb.appendChild(fr);
    }
  }
  function libFresh(x, body) {   // a drink in the inventory that isn't on the menu: add it as a hidden draft
    var d = ed.draft, tr = libEl('tr', 'iv-row lib-row');
    var kind = ['wine', 'spirits', 'beer', 'coffee'].filter(function (k) { return KIND_RE[k].test(fold(x.section)); })[0];
    var ti = -1; d.tabs.forEach(function (t, i) { if (ti < 0 && invKind(t) === kind) ti = i; });
    var t = d.tabs[ti], g = t ? ((t.groups || []).filter(function (gg) { return groupFit(x, gg); })[0] || null) : null;
    tr.appendChild(libEl('td', 'iv-name', x.name));
    tr.appendChild(libEl('td', null, x.section || ''));
    tr.appendChild(libEl('td', null, x.vendor || ''));
    tr.appendChild(libEl('td', 'r', x.cost != null && x.cost !== '' ? '$' + Number(x.cost).toFixed(2) : '—'));
    var gtd = libEl('td'), atd = libEl('td', 'lib-actc');
    if (!t) gtd.appendChild(libEl('span', 'iv-hint', 'No menu tab for this kind of drink'));
    else {
      var gs = libEl('select', 'iv-vsel'); gs.setAttribute('aria-label', 'Menu section for ' + x.name);
      (t.groups || []).forEach(function (gg, i) { gs.appendChild(new Option(t.label + ' · ' + (gg.title || 'Untitled'), String(i))); });
      if (g) gs.value = String(t.groups.indexOf(g)); gs.disabled = !ed.canWrite; gtd.appendChild(gs);
      atd.appendChild(btn('Add as a draft', 'Add ' + x.name + ' to the menu as a hidden draft', function () {
        var gg = t.groups[+gs.value]; if (!gg) return;
        var it = newMenuItem(t, x); it.hidden = true; it.draft = true;
        gg.items.push(it); markDirty(); LIB.filter = 'draft'; libPaint(body); say2('Added as a hidden draft. Fill in what it needs, then put it on the menu.');
      }));
    }
    tr.appendChild(gtd); tr.appendChild(atd);
    return tr;
  }
  function say2(msg) { status(msg, 'ok'); }
  function edSupper(main) {
    var d = ed.draft;
    if (!d.supper) d.supper = { eyebrow: 'Eden Supper Club', title: '', date: '', intro: '', menuHeading: '', tier1: 'Pairing I', tier2: 'Pairing II', courses: [], resText: '', notes: [], ctaLabel: '', ctaUrl: '' };
    var sp = d.supper; sp.courses = sp.courses || [];
    var h = document.createElement('h2'); h.textContent = 'Supper Club page'; main.appendChild(h);
    var intro = document.createElement('p'); intro.className = 'ed-help'; intro.textContent = 'Everything on the Supper Club page. Changes publish to the website automatically.'; main.appendChild(intro);
    function box(title) { var b = document.createElement('section'); b.className = 'ed-group'; var hd = document.createElement('div'); hd.className = 'ed-ghead'; var t = document.createElement('h3'); t.className = 'ed-boxtitle'; t.textContent = title; hd.appendChild(t); b.appendChild(hd); var body = document.createElement('div'); body.className = 'ed-boxbody'; b.appendChild(body); main.appendChild(b); return body; }
    var top = box('Top of page');
    top.appendChild(field('Small heading', sp.eyebrow, function (v) { sp.eyebrow = v; }));
    top.appendChild(field('Event title', sp.title, function (v) { sp.title = v; }));
    top.appendChild(field('Dates and times', sp.date, function (v) { sp.date = v; }));
    top.appendChild(area('Introduction', sp.intro, function (v) { sp.intro = v; }));
    var mb = box('Courses');
    var row1 = document.createElement('div'); row1.className = 'ed-notes';
    row1.appendChild(field('Menu heading', sp.menuHeading, function (v) { sp.menuHeading = v; }));
    var tiers = document.createElement('div'); tiers.className = 'ed-notes'; tiers.style.padding = '0'; tiers.style.border = '0';
    tiers.appendChild(field('First pairing label', sp.tier1, function (v) { sp.tier1 = v; }));
    tiers.appendChild(field('Second pairing label', sp.tier2, function (v) { sp.tier2 = v; }));
    row1.appendChild(tiers); mb.parentNode.insertBefore(row1, mb);
    sp.courses.forEach(function (c, ci) {
      var row = document.createElement('div'); row.className = 'ed-item ed-course' + (c.hidden ? ' is-hidden' : '');
      row.appendChild(field('Course', c.name, function (v) { c.name = v; }));
      row.appendChild(field('Description', c.desc, function (v) { c.desc = v; }));
      row.appendChild(field(sp.tier1 || 'First pairing', c.w1, function (v) { c.w1 = v; }));
      row.appendChild(field(sp.tier2 || 'Second pairing', c.w2, function (v) { c.w2 = v; }));
      var ib = document.createElement('div'); ib.className = 'ed-ibtns';
      var hb = btn(c.hidden ? 'Show' : 'Hide', c.hidden ? 'Show on website' : 'Hide from website', function () { c.hidden = !c.hidden; if (!c.hidden) delete c.hidden; markDirty(); edRender(); }); hb.classList.add('ed-hide'); if (c.hidden) hb.classList.add('on'); ib.appendChild(hb);
      ib.appendChild(btn('↑', 'Move up', function () { if (ci > 0) { sp.courses.splice(ci - 1, 0, sp.courses.splice(ci, 1)[0]); markDirty(); edRender(); } }));
      ib.appendChild(btn('↓', 'Move down', function () { if (ci < sp.courses.length - 1) { sp.courses.splice(ci + 1, 0, sp.courses.splice(ci, 1)[0]); markDirty(); edRender(); } }));
      ib.appendChild(confirmBtn('✕', function () { sp.courses.splice(ci, 1); markDirty(); edRender(); }, 'Remove course'));
      row.appendChild(ib); mb.appendChild(row);
    });
    var addc = document.createElement('div'); addc.className = 'ed-gfoot';
    addc.appendChild(btn('+ Add course', 'Add course', function () { sp.courses.push({ name: '', desc: '', w1: '', w2: '' }); markDirty(); edRender(); }));
    mb.appendChild(addc);
    var rb = box('Reservations');
    rb.appendChild(area('Message', sp.resText, function (v) { sp.resText = v; }));
    (sp.notes = sp.notes || []).forEach(function (n, ni) {
      var r = document.createElement('div'); r.className = 'ed-noterow';
      r.appendChild(field('Detail ' + (ni + 1), n, function (v) { sp.notes[ni] = v; }));
      r.appendChild(confirmBtn('✕', function () { sp.notes.splice(ni, 1); markDirty(); edRender(); }, 'Remove detail'));
      rb.appendChild(r);
    });
    rb.appendChild(btn('+ Add detail', 'Add detail', function () { sp.notes.push(''); markDirty(); edRender(); }));
    var cta = document.createElement('div'); cta.className = 'ed-notes'; cta.style.padding = '12px 0 0'; cta.style.border = '0';
    cta.appendChild(field('Button text', sp.ctaLabel, function (v) { sp.ctaLabel = v; }));
    cta.appendChild(field('Button link (e.g. an OpenTable booking page)', sp.ctaUrl, function (v) { sp.ctaUrl = v; }));
    rb.appendChild(cta);
  }

  /* ---------- wine pairing field with by-the-glass suggestions ---------- */
  function fold(x) { return String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function glassWines() { // every wine on the current wine list that has a glass price
    var out = [];
    ((ed.draft && ed.draft.tabs) || []).forEach(function (t) {
      (t.groups || []).forEach(function (g) {
        (g.items || []).forEach(function (w) {
          if (isWine(w) && w.glass && w.name && !w.hidden) out.push({ name: w.name, glass: String(w.glass).trim(), style: g.title || '', where: w.appellation || w.country || '', kind: 'wine' });
        });
      });
    });
    return out;
  }
  // spirits on the spirits list, with their pour price: for pairing a dish with a pour (a digestif with dessert, a mezcal with the steak)
  function spiritPours() {
    var out = [];
    ((ed.draft && ed.draft.tabs) || []).forEach(function (t) {
      if (invKind(t) !== 'spirits') return;
      (t.groups || []).forEach(function (g) {
        (g.items || []).forEach(function (w) {
          if (w.name && !w.hidden && !w.head) out.push({ name: w.name, glass: String(w.price || '').trim(), style: g.title || 'Spirits', where: w.src || w.desc || '', kind: 'spirit' });
        });
      });
    });
    return out;
  }
  /* dietary marks: tick Gluten free / Vegetarian / Dairy free on a dish; the website and iPad menu show GF · V · DF beside its name */
  var DIETS = [['gf', 'GF', 'Gluten free'], ['veg', 'V', 'Vegetarian'], ['df', 'DF', 'Dairy free']];
  function dietRow(it) {
    var r = document.createElement('div'); r.className = 'ed-diet'; r.setAttribute('role', 'group'); r.setAttribute('aria-label', 'Dietary marks for ' + (it.name || 'this item'));
    DIETS.forEach(function (d) {
      var lab = document.createElement('label'); lab.className = 'ed-diet-t' + (it[d[0]] ? ' on' : '');
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!it[d[0]]; cb.disabled = !ed.canWrite;
      cb.onchange = function () { if (cb.checked) it[d[0]] = true; else delete it[d[0]]; lab.classList.toggle('on', cb.checked); markDirty(); };
      var b = document.createElement('b'); b.textContent = d[1];
      var sp = document.createElement('span'); sp.textContent = d[2];
      lab.appendChild(cb); lab.appendChild(b); lab.appendChild(sp); r.appendChild(lab);
    });
    return r;
  }
  function pairRow(it) {
    var pr = document.createElement('div'); pr.className = 'ed-pairrow';
    var wf = field('Pairing: wine or spirit (optional)', it.pair, function (v) {
      if (v) it.pair = v; else delete it.pair;
      if (v && spiritPours().some(function (x) { return x.name === v; })) it.pairKind = 'spirit'; else delete it.pairKind;   // the website says "pour", not "glass"
    }, true);
    var pf = field('Glass / pour price', it.pairPrice, function (v) { if (v) it.pairPrice = v; else delete it.pairPrice; });
    pr.appendChild(wf); pr.appendChild(pf);
    if (!ed.canWrite) return pr;
    var input = wf.querySelector('input'), priceInput = pf.querySelector('input');
    input.setAttribute('autocomplete', 'off'); input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
    input.placeholder = 'Start typing a wine, grape, region or spirit';
    wf.classList.add('ed-ac');
    var box = document.createElement('div'); box.className = 'ed-ac-list'; box.setAttribute('role', 'listbox'); box.hidden = true;
    wf.appendChild(box);
    var matches = [], active = -1;
    function close() { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
    function choose(w) {
      input.value = w.name; priceInput.value = w.glass;
      it.pair = w.name; it.pairPrice = w.glass;
      if (w.kind === 'spirit') it.pairKind = 'spirit'; else delete it.pairKind;
      close(); markDirty();
    }
    function paint() {
      box.querySelectorAll('.ed-ac-opt').forEach(function (o, i) { o.classList.toggle('on', i === active); o.setAttribute('aria-selected', i === active); });
      var on = box.querySelector('.ed-ac-opt.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    }
    function open() {
      var words = fold(input.value).split(/\s+/).filter(Boolean), all = glassWines().concat(spiritPours());
      matches = all.filter(function (w) { var hay = fold(w.name + ' ' + w.style + ' ' + w.where); return words.every(function (q) { return hay.indexOf(q) !== -1; }); });
      if (matches.length === 1 && matches[0].name === input.value) matches = [];
      box.innerHTML = '';
      if (!all.length) { close(); return; }
      var head = document.createElement('div'); head.className = 'ed-ac-head';
      if (!matches.length) { head.textContent = 'No wines by the glass or spirits match “' + input.value + '”. You can still type anything.'; box.appendChild(head); }
      var lastKind = null;
      matches.forEach(function (w, i) {
        if (w.kind !== lastKind) {   // "Wine by the glass", then "Spirits"
          lastKind = w.kind;
          var hd = document.createElement('div'); hd.className = 'ed-ac-head';
          var nk = matches.filter(function (x) { return x.kind === w.kind; }).length;
          hd.textContent = (w.kind === 'spirit' ? 'Spirits' : 'Wine by the glass') + (words.length ? ' · ' + nk + ' match' + (nk === 1 ? '' : 'es') : '');
          box.appendChild(hd);
        }
        var o = document.createElement('div'); o.className = 'ed-ac-opt'; o.setAttribute('role', 'option');
        var n = document.createElement('span'); n.className = 'ed-ac-name'; n.textContent = w.name;
        var m = document.createElement('span'); m.className = 'ed-ac-meta'; m.textContent = w.style + (w.where ? ' · ' + w.where : '');
        var pz = document.createElement('span'); pz.className = 'ed-ac-price'; pz.textContent = w.glass;
        o.appendChild(n); o.appendChild(pz); o.appendChild(m);
        o.addEventListener('mousedown', function (e) { e.preventDefault(); choose(w); }); // before the input loses focus
        o.addEventListener('mousemove', function () { if (active !== i) { active = i; paint(); } });
        box.appendChild(o);
      });
      active = matches.length && words.length ? 0 : -1;
      box.hidden = false; input.setAttribute('aria-expanded', 'true'); paint();
    }
    input.addEventListener('focus', open);
    input.addEventListener('input', open);
    input.addEventListener('blur', function () { setTimeout(close, 120); });
    input.addEventListener('keydown', function (e) {
      if (box.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(); e.preventDefault(); return; }
      if (box.hidden) return;
      if (e.key === 'ArrowDown') { active = Math.min(matches.length - 1, active + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (active >= 0 && matches[active]) { choose(matches[active]); e.preventDefault(); } }
      else if (e.key === 'Escape') { close(); e.preventDefault(); }
    });
    return pr;
  }

  /* ---------- Farm or producer: a drop-down of our partners (the website's Partners section), every producer already on
   * the menu, and any new one typed in (remembered in site_docs "site/producers", so it's offered from then on). ---------- */
  // every partner in the website's Partners section (keep in step with eden-website index.html #partners);
  // on the website's menu, a dish whose producer is one of these links to that partner's story and map
  // written the way the menu shows a producer: "Farm · Town, ST"
  var PARTNERS = ['Grindstone Farm · Pulaski, NY', 'Fresh Herbs of Fabius · Fabius, NY', 'Fruit of the Fungi · Lebanon, NY', 'Dutch Hill Maple · Tully, NY',
    'Hillside Farm · Truxton, NY', 'Sorrell Hill Milk Co. · Baldwinsville, NY', 'Certified Angus Beef · Wooster, OH', 'Browne Trading Co. · Portland, ME', 'Wester Ross · Scotland',
    'James Beard Foundation · New York, NY', 'Kitchen Literacy Project · Syracuse, NY', 'Grills by Demant · Atlanta, GA', 'Eat Local New York · Syracuse, NY'];
  // wine and spirit makers on the website's partner wall (Vine and Still): offered on the drink tabs
  var DRINK_PARTNERS = ['Dr. Konstantin Frank Winery · Hammondsport, NY', 'Hermann J. Wiemer Vineyard · Dundee, NY', 'Heart & Hands Wine Company · Union Springs, NY',
    'Living Roots Wine & Co. · Hammondsport, NY', 'Grace Tyler Estate Winery · Constantia, NY', 'Lock 1 Distilling Company · Phoenix, NY', 'Old Home Distillers · Lebanon, NY',
    'Hollerhorn Distilling · Naples, NY', 'Fort Hamilton Distillery · Brooklyn, NY', 'Albany Distilling Company · Albany, NY'];
  function prodKey(n) { return fold(String(n || '').split('·')[0]).replace(/\bfarms\b/g, 'farm').replace(/[^a-z0-9]+/g, ' ').trim(); }
  // kitchen tabs: farms and food producers; drink tabs (cocktails, beer, spirits…): their own list of makers
  function savedProducers(kit) { var d = store.rows['site/producers'], a = d && (kit ? d.names : d.drinks); return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string' && x.trim(); }) : []; }
  function producerList(kit) {
    var seen = {}, out = [], uses = {}, tabs = (ed.draft && ed.draft.tabs || []).filter(function (t) { return !!isKitchen(t) === !!kit; });
    tabs.forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) {
      var v = String(it.src || '').trim(); if (v) uses[prodKey(v)] = (uses[prodKey(v)] || 0) + 1; }); }); });
    function add(n, kind) { var k = prodKey(n); if (!k || seen[k]) return; seen[k] = 1; out.push({ name: n.trim(), kind: kind, uses: uses[k] || 0 }); }
    (kit ? PARTNERS : DRINK_PARTNERS).forEach(function (n) { add(n, 'partner'); });
    savedProducers(kit).forEach(function (n) { add(n, 'saved'); });
    tabs.forEach(function (t) { (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (it.src) add(String(it.src), 'menu'); }); }); });
    var rank = { partner: 0, saved: 1, menu: 1 };
    return out.sort(function (a, b) { return rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name); });
  }
  // a producer typed in that we don't know yet: remember it for next time
  var prodTimer = null;
  function putProducers(kit, names) {
    var d = Object.assign({ names: [], drinks: [] }, store.rows['site/producers'] || {});
    d[kit ? 'names' : 'drinks'] = names; store.rows['site/producers'] = d;
    clearTimeout(prodTimer);
    prodTimer = setTimeout(function () { sb.from('site_docs').upsert([{ path: 'site/producers', data: store.rows['site/producers'] }], { onConflict: 'path' }).then(function () {}, function () {}); }, 300);
  }
  function rememberProducer(v, kit) {
    v = String(v || '').trim(); if (!v || v.length > 120 || !ed.canWrite) return;
    if (producerList(kit).some(function (p) { return prodKey(p.name) === prodKey(v) && p.kind !== 'menu'; })) return;
    putProducers(kit, savedProducers(kit).concat([v]).filter(function (x, i, a) { return a.map(fold).indexOf(fold(x)) === i; }).sort(function (a, b) { return a.localeCompare(b); }));
  }
  function forgetProducer(v, kit) { putProducers(kit, savedProducers(kit).filter(function (x) { return fold(x) !== fold(v); })); }
  function srcCombo(wf, kit) {
    var input = wf.querySelector('input'); if (!input || !ed.canWrite) return;
    input.setAttribute('autocomplete', 'off'); input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
    if (!input.placeholder) input.placeholder = 'Choose…';
    wf.classList.add('ed-ac', 'ed-src');
    var caret = document.createElement('button'); caret.type = 'button'; caret.className = 'ed-src-caret'; caret.tabIndex = -1;
    caret.setAttribute('aria-label', 'Show all farms and producers'); caret.textContent = '▾';
    caret.addEventListener('mousedown', function (e) { e.preventDefault(); if (box.hidden) { input.focus(); open(true); } else close(); });
    wf.appendChild(caret);
    var box = document.createElement('div'); box.className = 'ed-ac-list ed-src-list'; box.setAttribute('role', 'listbox'); box.hidden = true;
    wf.appendChild(box);
    var matches = [], active = -1;
    function close() { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
    function set(v) { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }
    function choose(p) { set(p.name); if (p.kind === 'new') rememberProducer(p.name, kit); close(); }
    function paint() {
      box.querySelectorAll('.ed-ac-opt').forEach(function (o, i) { o.classList.toggle('on', i === active); o.setAttribute('aria-selected', i === active); });
      var on = box.querySelector('.ed-ac-opt.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    }
    function open(all) {
      var words = all ? [] : fold(input.value).split(/[\s,&+\/]+/).filter(Boolean), cur = prodKey(input.value);
      // the name in this very cell counts as "on the menu" while it's typed: leave it out unless something else uses it
      var list = producerList(kit).filter(function (p) { return !(p.kind === 'menu' && p.uses <= 1 && prodKey(p.name) === cur); });
      matches = list.filter(function (p) { var hay = fold(p.name); return words.every(function (q) { return hay.indexOf(q) !== -1; }); });
      if (!all && matches.length === 1 && fold(matches[0].name) === fold(input.value)) matches = [];
      box.innerHTML = '';
      var head = document.createElement('div'); head.className = 'ed-ac-head';
      head.textContent = matches.length ? (words.length ? matches.length + ' match' + (matches.length === 1 ? '' : 'es') : 'Farms & producers') : (input.value.trim() ? 'New producer “' + input.value.trim() + '”: it will be added to this list' : 'No producers yet. Type one in.');
      box.appendChild(head);
      var lastKind = '';
      matches.forEach(function (p, i) {
        var grp = p.kind === 'partner' ? 'Our partners on the website' : kit ? 'Other farms & producers' : 'Producers';
        if (!words.length && grp !== lastKind) { var gh = document.createElement('div'); gh.className = 'ed-src-grp'; gh.textContent = grp; box.appendChild(gh); lastKind = grp; }
        var o = document.createElement('div'); o.className = 'ed-ac-opt'; o.setAttribute('role', 'option');
        var n = document.createElement('span'); n.className = 'ed-ac-name'; n.textContent = p.name;
        var tg = document.createElement('span'); tg.className = 'ed-ac-tag'; tg.textContent = p.kind === 'partner' ? 'Partner' : '';
        o.appendChild(n); o.appendChild(tg);
        var m = document.createElement('span'); m.className = 'ed-ac-meta'; m.textContent = p.uses ? 'On ' + p.uses + ' menu item' + (p.uses === 1 ? '' : 's') : 'Not on the menu right now';
        o.appendChild(m);
        if (p.kind === 'saved' && !p.uses) {   // a remembered name nobody uses: can be taken off the list
          var x = document.createElement('button'); x.type = 'button'; x.className = 'ed-src-x'; x.textContent = 'Remove'; x.setAttribute('aria-label', 'Remove ' + p.name + ' from the list');
          x.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); forgetProducer(p.name, kit); open(all); });
          m.appendChild(x);
        }
        o.addEventListener('mousedown', function (e) { if (e.target.closest('.ed-src-x')) return; e.preventDefault(); choose(p); });
        o.addEventListener('mousemove', function () { if (active !== i) { active = i; paint(); } });
        box.appendChild(o);
      });
      // a farm or producer that isn't one of our listed partners: add it to the list
      var typed = input.value.trim();
      if (!all && typed && !list.some(function (p) { return prodKey(p.name) === prodKey(typed); })) {
        var addP = { name: typed, kind: 'new' };
        var ao = document.createElement('div'); ao.className = 'ed-ac-opt ed-ac-add'; ao.setAttribute('role', 'option');
        var an = document.createElement('span'); an.className = 'ed-ac-name'; an.textContent = '+ Add “' + typed + '”';
        var am = document.createElement('span'); am.className = 'ed-ac-meta'; am.textContent = 'A new farm or producer (not one of the website’s partners). It will be offered in this list from now on.';
        ao.appendChild(an); ao.appendChild(am);
        ao.addEventListener('mousedown', function (e) { e.preventDefault(); rememberProducer(typed, kit); choose(addP); });
        var idx = matches.length; ao.addEventListener('mousemove', function () { if (active !== idx) { active = idx; paint(); } });
        box.appendChild(ao); matches.push(addP);
        head.textContent = matches.length > 1 ? (matches.length - 1) + ' match' + (matches.length === 2 ? '' : 'es') + ', or add a new one' : 'Not on the list yet';
      }
      active = matches.length && words.length ? 0 : -1;
      box.hidden = false; input.setAttribute('aria-expanded', 'true'); paint();
    }
    input.addEventListener('focus', function () { open(!input.value.trim()); });
    input.addEventListener('input', function () { open(false); });
    function growing() { var a = document.activeElement; return a && a.classList && a.classList.contains('ed-grow') && wf.contains(a); }
    input.addEventListener('blur', function () { setTimeout(function () { if (!growing()) { close(); rememberProducer(input.value, kit); } }, 120); });
    document.addEventListener('focusout', function (e) { if (e.target.classList && e.target.classList.contains('ed-grow') && wf.contains(e.target)) setTimeout(function () { if (!growing() && document.activeElement !== input) { close(); rememberProducer(input.value, kit); } }, 120); });
    input.addEventListener('keydown', function (e) {
      if (box.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(!input.value.trim()); e.preventDefault(); return; }
      if (box.hidden) return;
      if (e.key === 'ArrowDown') { active = Math.min(matches.length - 1, active + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (active >= 0 && matches[active]) { choose(matches[active]); e.preventDefault(); } else close(); }
      else if (e.key === 'Escape') { close(); e.preventDefault(); }
    });
  }

  /* ---------- Quick add: one row at the top of each tab; pick which section the item goes in ---------- */
  function quickAdd(t, kind) {
    var wine = hasWine(t), q = ed.qa && ed.qa.tab === t.id ? ed.qa : (ed.qa = { tab: t.id, gid: null });
    if (!t.groups.some(function (g) { return g.id === q.gid; })) q.gid = t.groups[0].id;
    var draft = wine ? { name: '', country: '', appellation: '', grape: '', bottle: '', desc: '', price: '' } : { name: '', src: '', desc: '', price: '' };
    var box = document.createElement('section'); box.className = 'ed-qa';
    var hd = document.createElement('div'); hd.className = 'ed-qa-h';
    var ht = document.createElement('h3'); ht.textContent = 'Quick add'; hd.appendChild(ht);
    var hs = document.createElement('span'); hs.textContent = kind ? 'Start typing to pick from the inventory; the section fills in for you.' : 'Add an item straight into any section of ' + (t.label || 'this tab') + '.'; hd.appendChild(hs);
    box.appendChild(hd);
    var row = document.createElement('div'); row.className = 'ed-qa-row' + (wine ? ' is-wine' : '');
    // section (sub-category) picker
    var sw = document.createElement('label'); sw.className = 'ed-field ed-qa-sec';
    var sl = document.createElement('span'); sl.textContent = 'Section'; sw.appendChild(sl);
    var sel = document.createElement('select');
    t.groups.forEach(function (g) { var o = document.createElement('option'); o.value = g.id; o.textContent = g.title || 'Untitled section'; sel.appendChild(o); });
    sel.value = q.gid; sel.addEventListener('change', function () { q.gid = sel.value; });
    sw.appendChild(sel);
    function selGroup() { return t.groups.filter(function (g) { return g.id === sel.value; })[0] || t.groups[0]; }
    function input(label, key, cls) {
      var f = field(label, '', function (v) { draft[key] = v; });
      f.classList.add('ed-qa-f'); if (cls) f.classList.add(cls);
      f.querySelector('input').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.defaultPrevented) { e.preventDefault(); add(); } });
      // quick add fields aren't on the menu yet: don't publish while typing
      var i = f.querySelector('input'), clone = i.cloneNode(true); i.replaceWith(clone);
      clone.addEventListener('input', function () { draft[key] = clone.value; });
      clone.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.defaultPrevented && (!clone.closest('.ed-ac') || clone.getAttribute('aria-expanded') !== 'true')) { e.preventDefault(); add(); } });
      return f;
    }
    var nameF = input(wine ? 'Wine' : (kind ? 'Drink' : 'Dish / drink'), 'name', 'ed-qa-name');
    row.appendChild(nameF); row.appendChild(sw);
    if (wine) {
      var qApp = pickField('Appellation', '', function () { return appOptions(normCountry(draft.country)); }, function (v) { draft.appellation = v; }, true, 'Another appellation…');
      row.appendChild(countryField('', function (v) { draft.country = v; qApp.refill(); }, true));
      row.appendChild(qApp);
      row.appendChild(pickField('Grape', '', grapeOptions, function (v) { draft.grape = v; }, true, 'Another grape…'));
      row.appendChild(input('Bottle price', 'bottle', 'ed-qa-num'));
      row.appendChild(input('Glass price', 'glass', 'ed-qa-num'));
    } else {
      var qsf = input(isKitchen(t) ? 'Farm or producer' : 'Producer', 'src'); row.appendChild(qsf); srcCombo(qsf, isKitchen(t));
      row.appendChild(input('Description', 'desc', 'desc'));
      row.appendChild(input('Price', 'price', 'ed-qa-num'));
    }
    var go = document.createElement('button'); go.type = 'button'; go.className = 'ed-btn ed-qa-go'; go.textContent = 'Add'; go.onclick = add;
    row.appendChild(go);
    box.appendChild(row);
    var msg = document.createElement('p'); msg.className = 'ed-qa-msg'; msg.setAttribute('role', 'status'); msg.textContent = q.last || ''; box.appendChild(msg);
    if (kind) {
      var gp = { get title() { return selGroup().title; } };
      invCombo(nameF, draft, t, gp, row, kind, function (x) {
        // pick the menu section that matches the inventory section, e.g. "Red wine" -> Red
        var hit = t.groups.filter(function (g) { return groupFit(x, g); })[0];
        if (hit) { sel.value = hit.id; q.gid = hit.id; }
        if (!wine && !draft.desc && x.pack) { draft.desc = x.pack; var di = row.querySelector('.ed-field.desc input'); if (di) di.value = x.pack; }
        var next = row.querySelectorAll('.ed-qa-f input')[1]; if (next) next.focus();
      });
    }
    function add() {
      var nm = (draft.name || '').trim();
      if (!nm) { msg.textContent = 'Type a name first.'; msg.className = 'ed-qa-msg err'; nameF.querySelector('input').focus(); return; }
      var g = selGroup(), it = {};
      Object.keys(draft).forEach(function (k) { var v = String(draft[k] || '').trim(); if (v || k === 'name' || k === 'desc' || k === 'price' || (wine && k !== 'glass') || (!wine && k === 'src')) it[k] = v; });
      if (wine) { if (!it.glass) delete it.glass; it.price = it.bottle || (it.glass ? it.glass + ' glass' : ''); }
      g.items.push(it);
      q.gid = g.id; q.last = 'Added “' + nm + '” to ' + (g.title || 'the section') + '.';
      markDirty();
      var mainEl = $('edMain'), st = mainEl ? mainEl.scrollTop : 0;
      edRender();
      if (mainEl) mainEl.scrollTop = st;
      var fresh = document.querySelector('.ed-qa .ed-qa-name input'); if (fresh) fresh.focus();
      // flash the new row where it landed
      var gi = t.groups.indexOf(g), grp = document.querySelectorAll('.ed-group')[gi];
      if (grp) { var rows = grp.querySelectorAll('.ed-item'), last = rows[rows.length - 1]; if (last) { last.classList.add('ed-flash'); setTimeout(function () { last.classList.remove('ed-flash'); }, 2200); } }
    }
    return box;
  }

  /* ---------- menu <-> inventory: wine, beer & soft drinks, spirits, coffee & tea (not kitchen or cocktails) ---------- */
  var INV = { items: null, loading: null, missing: false };
  function loadInv(force) {
    if (INV.items && !force) return Promise.resolve(INV.items);
    if (INV.loading) return INV.loading;
    INV.loading = sb.from('inventory_items').select('*').then(function (r) {
      INV.loading = null;
      if (r.error) { INV.missing = true; INV.items = []; return INV.items; }
      INV.missing = false; INV.items = r.data || []; return INV.items;
    }, function () { INV.loading = null; INV.items = []; return INV.items; });
    return INV.loading;
  }
  function invKind(t) {
    if (!t || isKitchen(t)) return null;
    var s = ((t.id || '') + ' ' + (t.label || '')).toLowerCase();
    if (t.id === 'm-bar' || /cocktail/.test(s)) return null;
    if (t.id === 'm-wine' || /wine/.test(s) || hasWine(t)) return 'wine';
    if (t.id === 'm-spirits' || /spirit|liquor|whisk/.test(s)) return 'spirits';
    if (t.id === 'm-beer' || /beer|soft|soda/.test(s)) return 'beer';
    if (t.id === 'm-coffee' || /coffee|tea/.test(s)) return 'coffee';
    return null;
  }
  var KIND_RE = {
    wine: /wine|sparkling|ros[eé]|champagne|port\b|sherry|madeira/,
    beer: /beer|draught|draft|cider|seltzer|soft|soda|juice|mixer|water|non-?alc/,
    spirits: /bourbon|rye|whisk|malt|scotch|gin|vodka|agave|tequila|mezcal|rum|brandy|cognac|specialty|digestif|amaro|liqueur|aperitif|spirit|liquor|sake/,
    coffee: /coffee|tea|espresso/
  };
  var KIND_NAME = { wine: 'wine', beer: 'beer & soft drink', spirits: 'spirit', coffee: 'coffee & tea' };
  function invFor(kind) { return (INV.items || []).filter(function (x) { return KIND_RE[kind].test(fold(x.section)); }); }
  function groupFit(x, g) { // does this inventory item's section match the menu section? ("Red" ~ "Red wine", "Cans" ~ "Canned beer")
    var sec = fold(x.section), words = fold(g.title).split(/[^a-z]+/).filter(function (w) { return w.length >= 3; });
    return words.some(function (w) { return sec.indexOf(w.slice(0, Math.max(3, w.length - 1))) !== -1; });
  }
  function onMenuSet(t) { var s = {}; (t.groups || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (it.name) s[fold(it.name).trim()] = 1; }); }); return s; }
  function invTarget(kind, g) { // where a new menu item goes in the inventory
    var gt = String(g.title || '').trim(), gl = fold(gt);
    if (kind === 'wine') {
      var W = { sparkling: 'Sparkling wine', white: 'White wine', rose: 'Rosé', red: 'Red wine', dessert: 'Dessert wine', orange: 'Orange wine' };
      return { category: 'bev', section: W[gl] || (gt ? gt + (/wine/.test(gl) ? '' : ' wine') : 'Wine'), unit: 'bottle' };
    }
    if (kind === 'beer') {
      if (/draught|draft|tap/.test(gl)) return { category: 'bev', section: 'Draught beer', unit: 'keg' };
      if (/juice|soda|soft|water|mixer|non/.test(gl)) return { category: 'food', section: 'Soft drinks & juice', unit: 'case' };
      return { category: 'bev', section: 'Canned beer', unit: 'case' };
    }
    if (kind === 'spirits') return { category: 'bev', section: gt || 'Liquor', unit: 'bottle' };
    return { category: 'food', section: 'Coffee & tea', unit: 'bag' };
  }
  function newMenuItem(t, x) {
    return hasWine(t) ? { name: x.name, country: '', appellation: '', grape: '', bottle: '', desc: '', price: '' }
      : { name: x.name, src: '', desc: x.pack || '', price: '' };
  }
  function addToInventory(kind, g, name) {
    var tg = invTarget(kind, g);
    var row = { id: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      category: tg.category, section: tg.section, name: name, unit: tg.unit, pack: '', vendor: '', par: null, cost: null, sort: 0, active: true };
    return sb.from('inventory_items').upsert(row, { onConflict: 'id' }).then(function (r) {
      if (r.error) { status(isPermission(r.error) ? 'Your role can’t add to the inventory.' : INV.missing ? 'The inventory isn’t set up yet (run supabase/inventory.sql).' : 'Couldn’t add to the inventory. Try again.', 'err'); return false; }
      (INV.items = INV.items || []).push(row);
      status('Added “' + name + '” to the inventory (' + tg.section + ').', 'ok');
      return true;
    });
  }

  // The item-name field: suggestions from the inventory for this part of the menu, plus "add to inventory".
  function invCombo(wrap, it, t, g, row, kind, onPick) {
    var input = wrap.querySelector('input');
    input.setAttribute('autocomplete', 'off'); input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
    if (!input.placeholder) input.placeholder = 'Type to search the ' + KIND_NAME[kind] + ' inventory';
    wrap.classList.add('ed-ac');
    var box = document.createElement('div'); box.className = 'ed-ac-list ed-inv-list'; box.setAttribute('role', 'listbox'); box.hidden = true;
    wrap.appendChild(box);
    var opts = [], active = -1;
    function close() { box.hidden = true; active = -1; input.setAttribute('aria-expanded', 'false'); }
    function setField(cls, v) { var el = row.querySelector(cls); if (el) el.value = v; }
    function choose(o) {
      if (o.add) {
        var name = input.value.trim(); close();
        addToInventory(kind, g, name);
        return;
      }
      var x = o.x;
      it.name = x.name; input.value = x.name;
      if (!hasWine(t) && !it.desc && x.pack) { it.desc = x.pack; setField('.ed-field.desc input', x.pack); }
      close();
      if (onPick) { onPick(x); return; } // quick add: nothing is on the menu yet
      markDirty();
      var next = row.querySelectorAll('input')[1]; if (next) next.focus();
    }
    function paint() {
      box.querySelectorAll('.ed-ac-opt').forEach(function (o, i) { o.classList.toggle('on', i === active); o.setAttribute('aria-selected', i === active); });
      var on = box.querySelector('.ed-ac-opt.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    }
    function open() {
      if (!INV.items) { loadInv().then(function () { if (document.activeElement === input) open(); }); return; }
      var q = fold(input.value).trim(), words = q.split(/\s+/).filter(Boolean), menuHas = onMenuSet(t), mine = fold(it.name).trim();
      var all = invFor(kind);
      var list = all.filter(function (x) { var hay = fold(x.name + ' ' + x.section + ' ' + x.pack); return words.every(function (w) { return hay.indexOf(w) !== -1; }); })
        .map(function (x) { var k = fold(x.name).trim(); return { x: x, fit: groupFit(x, g), on: !!menuHas[k] && k !== mine, exact: k === q }; })
        .sort(function (a, b) { return (a.on - b.on) || (b.fit - a.fit) || String(a.x.name).localeCompare(b.x.name); })
        .slice(0, 60);
      opts = list.filter(function (o) { return !o.on; });
      var exact = all.some(function (x) { return fold(x.name).trim() === q; });
      if (q && !exact) opts.push({ add: true });
      box.innerHTML = '';
      var head = document.createElement('div'); head.className = 'ed-ac-head';
      head.textContent = INV.missing ? 'Inventory isn’t set up yet' : !all.length ? 'No ' + KIND_NAME[kind] + ' items in the inventory yet'
        : 'From the inventory' + (words.length ? ' · ' + list.length + ' match' + (list.length === 1 ? '' : 'es') : ' · ' + g.title);
      box.appendChild(head);
      list.forEach(function (o) {
        var el = document.createElement('div'); el.className = 'ed-ac-opt' + (o.on ? ' is-on' : ''); el.setAttribute('role', 'option');
        var n = document.createElement('span'); n.className = 'ed-ac-name'; n.textContent = o.x.name;
        var tag = document.createElement('span'); tag.className = 'ed-ac-tag'; tag.textContent = o.on ? 'On the menu' : o.fit ? g.title : '';
        var m = document.createElement('span'); m.className = 'ed-ac-meta'; m.textContent = [o.x.section, o.x.pack].filter(Boolean).join(' · ');
        el.appendChild(n); el.appendChild(tag); el.appendChild(m);
        if (!o.on) {
          var idx = opts.indexOf(o);
          el.addEventListener('mousedown', function (e) { e.preventDefault(); choose(o); });
          el.addEventListener('mousemove', function () { if (active !== idx) { active = idx; paint(); } });
        } else el.setAttribute('aria-disabled', 'true');
        box.appendChild(el);
      });
      if (q && !exact && !INV.missing) {
        var tg = invTarget(kind, g);
        var add = document.createElement('div'); add.className = 'ed-ac-opt ed-ac-add'; add.setAttribute('role', 'option');
        var an = document.createElement('span'); an.className = 'ed-ac-name'; an.textContent = '+ Add “' + input.value.trim() + '” to the inventory';
        var am = document.createElement('span'); am.className = 'ed-ac-meta'; am.textContent = (tg.category === 'bev' ? 'Beverages' : 'Food') + ' · ' + tg.section;
        add.appendChild(an); add.appendChild(am);
        var ai = opts.length - 1;
        add.addEventListener('mousedown', function (e) { e.preventDefault(); choose({ add: true }); });
        add.addEventListener('mousemove', function () { if (active !== ai) { active = ai; paint(); } });
        box.appendChild(add);
      }
      if (!list.length && !(q && !exact && !INV.missing)) {
        var none = document.createElement('div'); none.className = 'ed-ac-empty';
        none.textContent = INV.missing ? 'Run supabase/inventory.sql in Supabase to link the menu to the inventory.' : 'Add ' + KIND_NAME[kind] + ' items on the Inventory page and they’ll show up here.';
        box.appendChild(none);
      }
      active = words.length && opts.length ? 0 : -1;
      box.hidden = false; input.setAttribute('aria-expanded', 'true'); paint();
    }
    input.addEventListener('focus', open);
    input.addEventListener('input', open);
    input.addEventListener('blur', function () { setTimeout(close, 120); });
    input.addEventListener('keydown', function (e) {
      if (box.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { open(); e.preventDefault(); return; }
      if (box.hidden) return;
      if (e.key === 'ArrowDown') { active = Math.min(opts.length - 1, active + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { if (active >= 0 && opts[active]) { choose(opts[active]); e.preventDefault(); } }
      else if (e.key === 'Escape') { close(); e.preventDefault(); }
    });
  }

  // "+ From inventory": pick items from the inventory to add to this menu section, several in a row.
  function invPicker(t, g, kind) {
    var panel = document.createElement('div'); panel.className = 'ed-inv';
    var top = document.createElement('div'); top.className = 'ed-inv-top';
    var q = document.createElement('input'); q.type = 'search'; q.placeholder = 'Search the ' + KIND_NAME[kind] + ' inventory'; q.value = ed.invQ || '';
    var showAll = document.createElement('label'); showAll.className = 'ed-inv-all';
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!ed.invAll;
    showAll.appendChild(cb); showAll.appendChild(document.createTextNode(' All ' + KIND_NAME[kind] + ' sections'));
    top.appendChild(q); top.appendChild(showAll); panel.appendChild(top);
    var listEl = document.createElement('div'); listEl.className = 'ed-inv-list2'; panel.appendChild(listEl);
    function paint() {
      listEl.innerHTML = '';
      if (!INV.items) { listEl.textContent = 'Loading the inventory…'; loadInv().then(paint); return; }
      if (INV.missing) { listEl.innerHTML = '<p class="ed-inv-note">The inventory isn’t set up yet. Run <b>supabase/inventory.sql</b> in Supabase, then add items on the <a href="#inventory">Inventory</a> page.</p>'; return; }
      var words = fold(q.value).split(/\s+/).filter(Boolean), menuHas = onMenuSet(t);
      var all = invFor(kind), fits = all.filter(function (x) { return groupFit(x, g); });
      var pool = (ed.invAll || !fits.length) ? all : fits;
      var list = pool.filter(function (x) { var hay = fold(x.name + ' ' + x.section + ' ' + x.pack); return words.every(function (w) { return hay.indexOf(w) !== -1; }); })
        .sort(function (a, b) { var A = !!menuHas[fold(a.name).trim()], B = !!menuHas[fold(b.name).trim()]; return (A - B) || String(a.section).localeCompare(b.section) || String(a.name).localeCompare(b.name); });
      var avail = list.filter(function (x) { return !menuHas[fold(x.name).trim()]; }).length;
      var note = document.createElement('p'); note.className = 'ed-inv-note';
      note.textContent = !all.length ? 'No ' + KIND_NAME[kind] + ' items in the inventory yet. Add them on the Inventory page.'
        : avail + ' not on the menu yet' + (pool === fits && !ed.invAll ? ' in sections like “' + g.title + '”' : '') + '. Click Add to put one at the end of “' + g.title + '”.';
      listEl.appendChild(note);
      list.slice(0, 200).forEach(function (x) {
        var on = !!menuHas[fold(x.name).trim()];
        var r = document.createElement('div'); r.className = 'ed-inv-row' + (on ? ' is-on' : '');
        var n = document.createElement('div'); n.className = 'ed-inv-name';
        var b = document.createElement('b'); b.textContent = x.name; n.appendChild(b);
        var sm = document.createElement('small'); sm.textContent = [x.section, x.pack].filter(Boolean).join(' · '); n.appendChild(sm);
        r.appendChild(n);
        if (on) { var tg = document.createElement('span'); tg.className = 'ed-inv-tag'; tg.textContent = 'On the menu'; r.appendChild(tg); }
        else r.appendChild(btn('Add', 'Add ' + x.name + ' to ' + g.title, function () {
          var mainEl = $('edMain'), st = mainEl ? mainEl.scrollTop : 0;
          g.items.push(newMenuItem(t, x)); markDirty(); ed.invQ = q.value; edRender();
          if (mainEl) mainEl.scrollTop = st;
          var again = document.querySelector('.ed-inv input[type=search]'); if (again && q.value) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
          status('Added ' + x.name + ' to ' + g.title + '. Publishing…', 'dirty');
        }));
        listEl.appendChild(r);
      });
    }
    q.addEventListener('input', function () { ed.invQ = q.value; paint(); });
    cb.addEventListener('change', function () { ed.invAll = cb.checked; paint(); });
    paint();
    return panel;
  }

  function field(label, val, onchange, deferSave) {
    var w = document.createElement('label'); w.className = 'ed-field';
    var s = document.createElement('span'); s.textContent = label; w.appendChild(s);
    var i = document.createElement('input'); i.value = val || ''; i.disabled = !ed.canWrite;
    // deferSave: keep the change in the draft while typing, publish when the field is left
    i.addEventListener('input', function () { onchange(i.value); if (!deferSave) markDirty(); });
    if (deferSave) i.addEventListener('change', function () { onchange(i.value); markDirty(); });
    w.appendChild(i); return w;
  }
  function area(label, val, onchange) {
    var w = document.createElement('label'); w.className = 'ed-field';
    var s = document.createElement('span'); s.textContent = label; w.appendChild(s);
    var i = document.createElement('textarea'); i.rows = 3; i.value = val || ''; i.disabled = !ed.canWrite;
    i.addEventListener('input', function () { onchange(i.value); markDirty(); });
    w.appendChild(i); return w;
  }
  function btn(text, label, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'ed-btn small'; b.textContent = text; b.setAttribute('aria-label', label); b.disabled = !ed.canWrite; b.onclick = fn; return b; }
  function confirmBtn(text, fn, label) {
    var b = btn(text, label || text, function () {
      if (b.dataset.armed) { fn(); return; }
      b.dataset.armed = '1'; b.textContent = 'Confirm';
      setTimeout(function () { if (b.isConnected) { delete b.dataset.armed; b.textContent = text; } }, 3000);
    });
    b.classList.add('danger'); return b;
  }

  function save() {
    clearTimeout(ed.timer);
    if (!ed.dirty || !ed.canWrite || !ed.draft) return Promise.resolve();
    if (ed.saving) { ed.timer = setTimeout(save, 300); return Promise.resolve(); }
    ed.saving = true; ed.dirty = false; status('Publishing…');
    var p = splitMenu(ed.draft), rows = [], gone = [], done = {};
    Object.keys(p.groups).forEach(function (id) {
      var str = JSON.stringify(p.groups[id]);
      if (str !== store.saved['g:' + id]) { rows.push({ path: 'site/menu/groups/' + id, data: p.groups[id] }); done['g:' + id] = str; }
    });
    Object.keys(store.saved).forEach(function (k) { if (k.indexOf('g:') === 0 && !p.groups[k.slice(2)]) { gone.push('site/menu/groups/' + k.slice(2)); done[k] = null; } });
    var sup = JSON.stringify(p.supper);
    if (p.supper && sup !== store.saved.supper) { rows.push({ path: 'site/supper', data: p.supper }); done.supper = sup; }
    var metaStr = JSON.stringify(p.meta); p.meta.updatedAt = Date.now(); done.meta = metaStr;
    // sections first, then the table of contents that points at them, then remove dropped sections
    (rows.length ? upsert(rows) : Promise.resolve())
      .then(function () { return upsert([{ path: 'site/menu', data: p.meta }]); })
      .then(function () { return gone.length ? sb.from('site_docs').delete().in('path', gone).then(check) : null; })
      .then(function () {
        Object.keys(done).forEach(function (k) { if (done[k] === null) delete store.saved[k]; else store.saved[k] = done[k]; });
        ed.saving = false;
        if (!ed.dirty) status('Published. Live on the website.', 'ok');
      }, function (e) {
        ed.saving = false; ed.dirty = true;
        if (isPermission(e)) { status('Your account isn’t allowed to change the menu.', 'err'); return; }
        if (e && (e.code === 'PGRST301' || /jwt/i.test(e.message || ''))) { status('Your sign-in expired. Sign in again to publish.', 'err'); return; }
        status('Couldn’t publish. Check your connection; trying again shortly.', 'err');
        ed.timer = setTimeout(save, 5000);
      });
    return Promise.resolve();
  }
  $('edSave').onclick = function () { ed.dirty = true; save(); };
  // Recipes → "Make it a menu item": add a dish to the end of a heading and publish it
  function addMenuItem(o) {
    if (!ed.canWrite) return Promise.resolve(false);
    var d = ed.draft || (menuData ? clone(menuData) : null); if (!d) return Promise.resolve(false);
    var t = (d.tabs || []).filter(function (x) { return x.id === o.tab; })[0], g = t && (t.groups || []).filter(function (x) { return x.id === o.gid; })[0];
    if (!g) return Promise.resolve(false);
    g.items = (g.items || []).concat([o.item]);
    ed.draft = d; menuData = clone(d); ed.dirty = true; save();
    if (!ed.el.hidden && view === 'menu') edRender();
    return new Promise(function (res) {
      var n = 0; (function wait() { if (!ed.saving && !ed.dirty) return res(true); if (++n > 60) return res(!ed.dirty); setTimeout(wait, 250); })();
    });
  }
  // Inventory → Wine list ↔ Square: correct a wine's name on the menu ({ tab, name, desc, to }) and publish it
  function renameMenuItem(o) {
    if (!ed.canWrite) return Promise.resolve(false);
    var d = ed.draft || (menuData ? clone(menuData) : null); if (!d) return Promise.resolve(false);
    var t = (d.tabs || []).filter(function (x) { return x.id === o.tab; })[0], hit = null;
    ((t && t.groups) || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (!hit && it && it.name === o.name && (it.desc || '') === (o.desc || '')) hit = it; }); });
    if (!hit || !String(o.to || '').trim()) return Promise.resolve(false);
    hit.name = String(o.to).trim();
    ed.draft = d; menuData = clone(d); ed.dirty = true; save();
    if (!ed.el.hidden && view === 'menu') edRender();
    return new Promise(function (res) {
      var n = 0; (function wait() { if (!ed.saving && !ed.dirty) return res(true); if (++n > 60) return res(!ed.dirty); setTimeout(wait, 250); })();
    });
  }
  // Inventory → Wine reconciliation → Check wine details: change a wine's grape, appellation, country and section
  // ({ tab, name, desc, set: { grape, appellation, country }, toGid }) and publish it
  function updateMenuItem(o) {
    if (!ed.canWrite) return Promise.resolve(false);
    var d = ed.draft || (menuData ? clone(menuData) : null); if (!d) return Promise.resolve(false);
    var t = (d.tabs || []).filter(function (x) { return x.id === o.tab; })[0], hit = null, from = null;
    ((t && t.groups) || []).forEach(function (g) { (g.items || []).forEach(function (it) { if (!hit && it && it.name === o.name && (it.desc || '') === (o.desc || '')) { hit = it; from = g; } }); });
    if (!hit) return Promise.resolve(false);
    Object.keys(o.set || {}).forEach(function (k) { if (['grape', 'appellation', 'country'].indexOf(k) >= 0) hit[k] = String(o.set[k] || ''); });
    var to = o.toGid ? (t.groups || []).filter(function (g) { return g.id === o.toGid; })[0] : null;
    if (to && to !== from) { from.items = from.items.filter(function (x) { return x !== hit; }); to.items = (to.items || []).concat([hit]); }
    ed.draft = d; menuData = clone(d); ed.dirty = true; save();
    if (!ed.el.hidden && view === 'menu') edRender();
    return new Promise(function (res) {
      var n = 0; (function wait() { if (!ed.saving && !ed.dirty) return res(true); if (++n > 60) return res(!ed.dirty); setTimeout(wait, 250); })();
    });
  }
  // print the published menu (what the website shows), not unsaved edits
  $('printMenusBtn').onclick = function () { window.EdenMenuPrint.choose(currentMenu); };
  window.addEventListener('beforeunload', function (e) { if (ed.dirty || ed.saving) { save(); e.preventDefault(); e.returnValue = ''; } });
})();

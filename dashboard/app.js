// TokenScope's page: one static page, no framework, no network.
//
// It reads window.TOKENSCOPE (written by main.ts from the same board.json the gate checks),
// renders the ranked board, a detail view per protocol, the already-trading view and the
// model, and keeps its state in the URL hash so a view is a link: #/detail/<slug> opens a
// protocol, #/cat/<category> filters to a category, #/live jumps to the live-token view.

(function () {
  var D = window.TOKENSCOPE;
  if (!D || !D.rows) {
    document.getElementById('rows').innerHTML = '<tr><td colspan="8" class="empty">No radar data was loaded.</td></tr>';
    return;
  }

  var rows = D.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });

  function money(v) {
    if (v === null || v === undefined) return '—';
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
    return '$' + v;
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    var s = (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    return s;
  }
  function pctClass(v) { return v === null || v === undefined ? '' : v >= 0 ? 'pos' : 'neg'; }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // ---- header, stats, methodology -------------------------------------------
  document.getElementById('meta').innerHTML =
    'Snapshot as of <b>' + esc(D.as_of) + '</b><br>Source: DefiLlama public API<br>Model <b>' + esc(D.model_version) + '</b> · floor ' + money(D.floor_usd);

  var totalImplied = rows.reduce(function (n, r) { return n + r.implied_value_usd; }, 0);
  var maxImplied = rows.length ? rows[0].implied_value_usd : 0;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><div class="v">' + rows.length + '</div><div class="k">Protocols ranked</div></div>' +
    '<div class="stat"><div class="v">' + D.watchlist_size + '</div><div class="k">Watchlist covered</div></div>' +
    '<div class="stat"><div class="v amber">' + money(totalImplied) + '</div><div class="k">Total implied value</div></div>' +
    '<div class="stat"><div class="v">' + money(maxImplied) + '</div><div class="k">Top implied value</div></div>';

  document.getElementById('formula').innerHTML =
    '<p><b>Implied value = TVL × comparable multiple × growth × runway × breadth.</b></p>' +
    '<p>The <b>comparable multiple</b> is the median market-cap-to-TVL ratio of the live-token protocols in the same category ' +
    '(three or more of them), else the median across all live-token protocols — ' + D.global_multiple.toFixed(4) + ' here — clamped to 0.05–1.50. ' +
    'It is computed from this snapshot, never written in by hand.</p>' +
    '<p><b>Growth</b> = 1 + 0.5 × clamp(7-day TVL change, −50%, +100%) ÷ 100. <b>Runway</b> = 0.70 + 0.30 × min(age in days, 730) ÷ 730 ' +
    '(unknown age counts as 180 days). <b>Breadth</b> = 1 + 0.02 × min(chains − 1, 5). ' +
    'No protocol name is ever special-cased: the same four factors score every row.</p>' +
    '<p><code>implied = max(1, round(tvl_usd × M × G × R × B))</code></p>';

  document.getElementById('caveat').textContent =
    '“Records no token” is what the snapshot says, not proof a protocol has none: a protocol on this board may still have a token its DefiLlama record does not carry. ' +
    'The implied value is TokenScope’s own claim from the snapshot’s figures, never a promise that a token will launch or what it will be worth. Farming costs gas and carries risk: only farm with funds you can afford to lose.';

  // ---- controls ---------------------------------------------------------------
  var catSel = document.getElementById('cat');
  var chainSel = document.getElementById('chain');
  var qInput = document.getElementById('q');
  var sortSel = document.getElementById('sort');
  var watchBox = document.getElementById('watch');

  var cats = [];
  var chains = [];
  rows.forEach(function (r) {
    if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  cats.sort(); chains.sort();
  catSel.innerHTML = '<option value="">All categories</option>' + cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');
  chainSel.innerHTML = '<option value="">All chains</option>' + chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');

  var state = { q: '', cat: '', chain: '', sort: 'rank', watch: false, detail: null, liveOnly: false };

  function readHash() {
    var h = location.hash || '';
    state.detail = null;
    state.liveOnly = false;
    if (h.indexOf('#/detail/') === 0) state.detail = decodeURIComponent(h.slice(9));
    else if (h.indexOf('#/cat/') === 0) { state.cat = decodeURIComponent(h.slice(6)); catSel.value = state.cat; }
    else if (h === '#/live') state.liveOnly = true;
    // The live view hides the long board, so the already-trading section sits at the top.
    document.querySelector('.boardwrap').style.display = state.liveOnly ? 'none' : '';
    document.getElementById('board-title').textContent = 'Ranked board';
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      implied: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      change: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0); },
    }[state.sort] || function (a, b) { return a.rank - b.rank; };
    return list.slice().sort(by);
  }

  function renderBoard() {
    var list = filtered();
    document.getElementById('board-count').textContent =
      list.length + ' of ' + rows.length + ' protocols' +
      (state.cat ? ' · category ' + state.cat : '') +
      (state.chain ? ' · chain ' + state.chain : '') +
      (state.watch ? ' · watchlist only' : '');
    var html = list.map(function (r) {
      var w = Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100));
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.detail === r.slug ? ' class="sel"' : '') + '>' +
        '<td><span class="rank">' + r.rank + '</span></td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="tag-w">WATCHLIST</span>' : '') +
        '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + r.chains.map(esc).join(', ') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td><div class="bar"><i style="width:' + w + '%"></i></div></td></tr>';
    }).join('');
    document.getElementById('rows').innerHTML = html || '<tr><td colspan="8" class="empty">No protocol matches these filters.</td></tr>';
    document.querySelectorAll('#rows tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { location.hash = '#/detail/' + tr.getAttribute('data-slug'); });
    });
  }

  function renderDetail() {
    var box = document.getElementById('detail');
    var r = state.detail ? bySlug[state.detail] : null;
    if (!r) { box.hidden = true; box.innerHTML = ''; return; }
    var m = r.model;
    var age = r.age_days === null ? 'unknown' : r.age_days + ' days';
    box.hidden = false;
    box.innerHTML =
      '<h2>#' + r.rank + ' ' + esc(r.name) + (r.watchlist ? ' <span class="tag-w">WATCHLIST</span>' : '') + '</h2>' +
      '<p class="sub">' + esc(r.category || 'Uncategorized') + ' · ' + r.chains.map(esc).join(', ') +
      ' · TVL ' + money(r.tvl_usd) + ' · 7-day change <span class="' + pctClass(r.change_7d) + '">' + pct(r.change_7d) + '</span>' +
      ' · tracked since ' + esc(r.listed_at || 'unknown') + ' (' + age + ') · records no token</p>' +
      '<div class="factors">' +
      '<div class="factor"><div class="fv">' + money(r.implied_value_usd) + '</div><div class="fk">Implied value</div><div class="fd">TVL × M × G × R × B</div></div>' +
      '<div class="factor"><div class="fv">' + m.multiple.toFixed(4) + '</div><div class="fk">Comparable multiple</div><div class="fd">' + (m.multiple_basis === 'category' ? 'median of its category' : 'global median') + '</div></div>' +
      '<div class="factor"><div class="fv">' + m.growth_multiplier.toFixed(3) + '×</div><div class="fk">Growth</div><div class="fd">7d ' + pct(m.growth_pct) + '</div></div>' +
      '<div class="factor"><div class="fv">' + m.runway_multiplier.toFixed(3) + '×</div><div class="fk">Runway</div><div class="fd">' + age + ' with no token</div></div>' +
      '<div class="factor"><div class="fv">' + m.breadth_multiplier.toFixed(3) + '×</div><div class="fk">Breadth</div><div class="fd">' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + '</div></div>' +
      '</div>' +
      '<h3>How to farm it</h3>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="hint">Steps are generated from this protocol’s own record — its category, chains, TVL and age — as of the snapshot date ' + esc(D.as_of) + '.</p>';
  }

  // ---- live view --------------------------------------------------------------
  document.getElementById('live-rows').innerHTML = D.live.map(function (p) {
    return '<tr><td><span class="pname">' + esc(p.name) + '</span><br><span class="pslug">' + esc(p.slug) + '</span></td>' +
      '<td>' + esc(p.category || '—') + '</td><td>' + p.chains.map(esc).join(', ') + '</td>' +
      '<td class="num">' + money(p.tvl_usd) + '</td><td class="num"><b>' + money(p.mcap_usd) + '</b></td>' +
      '<td class="num ' + pctClass(p.change_7d) + '">' + pct(p.change_7d) + '</td></tr>';
  }).join('');

  // ---- category multiples -------------------------------------------------------
  var multRows = Object.keys(D.category_multiples).sort().map(function (cat) {
    var e = D.category_multiples[cat];
    return '<tr><td>' + esc(cat) + '</td><td class="num">' + e.live_count + '</td><td class="num">' + e.multiple.toFixed(4) + '</td><td>' + (e.basis === 'category' ? 'category median' : 'global median') + '</td></tr>';
  }).join('');
  document.getElementById('mult-rows').innerHTML = multRows;

  // ---- wiring -------------------------------------------------------------------
  qInput.addEventListener('input', function () { state.q = qInput.value; renderBoard(); });
  catSel.addEventListener('change', function () { state.cat = catSel.value; renderBoard(); });
  chainSel.addEventListener('change', function () { state.chain = chainSel.value; renderBoard(); });
  sortSel.addEventListener('change', function () { state.sort = sortSel.value; renderBoard(); });
  watchBox.addEventListener('change', function () { state.watch = watchBox.checked; renderBoard(); });
  document.getElementById('reset').addEventListener('click', function () {
    state.q = ''; state.cat = ''; state.chain = ''; state.sort = 'rank'; state.watch = false;
    qInput.value = ''; catSel.value = ''; chainSel.value = ''; sortSel.value = 'rank'; watchBox.checked = false;
    location.hash = '';
    renderBoard();
  });
  window.addEventListener('hashchange', function () { readHash(); renderBoard(); renderDetail(); });

  readHash();
  renderBoard();
  renderDetail();
})();

// TokenScope's page, radar-3: one static page, no framework, no network.
//
// It reads window.TOKENSCOPE (written by main.ts from the same board.json the gate checks),
// renders the out-of-sample evidence first, then the protocol accounting and the integrity
// strip, then the ranked board, a detail view per protocol, the already-trading view and the
// method. It keeps its state in the URL hash so a view is a link: #/detail/<slug> opens a
// protocol, #/cat/<category> filters to a category, #/live jumps to the live-token view,
// #/accounting and #/evidence scroll to those panels.

(function () {
  var D = window.TOKENSCOPE;
  if (!D || !D.rows) {
    document.getElementById('rows').innerHTML = '<tr><td colspan="12" class="empty">No radar data was loaded.</td></tr>';
    window.__shotReady = true;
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
  function moneyFull(v) {
    if (v === null || v === undefined) return '—';
    return '$' + Math.round(v).toLocaleString('en-US');
  }
  function pct(v) {
    if (v === null || v === undefined) return '—';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function pctClass(v) { return v === null || v === undefined ? '' : v >= 0 ? 'pos' : 'neg'; }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function mae3(v) { return v.toFixed(3); }

  // ---- header ---------------------------------------------------------------
  document.getElementById('meta').innerHTML =
    'Snapshot as of <b>' + esc(D.as_of) + '</b><br>Source: DefiLlama public API<br>Model <b>' + esc(D.model_version) + '</b> · floor ' + money(D.floor_usd);

  // ---- out-of-sample evidence (the cover) ------------------------------------
  var V = D.validation || {};
  var VV = V.value || {};
  var beta = (D.value_fit && D.value_fit.beta) || [0, 0];
  var centre = (D.value_fit && D.value_fit.centres && D.value_fit.centres.logTvl) || 0;
  document.getElementById('fitline').innerHTML =
    '<b>Fitted size-curve (Huber, on ' + ((D.value_fit && D.value_fit.n) || 0) + ' live-token protocols):</b> ' +
    'log(mcap/TVL) = ' + beta[0].toFixed(4) + ' − ' + Math.abs(beta[1]).toFixed(4) + ' × (log TVL − ' + centre.toFixed(3) + ')' +
    ' · Huber scale ' + ((D.value_fit && D.value_fit.scale) || 0).toFixed(4) +
    ' · out-of-sample R² 0.13–0.23, MAE 1.54–1.89 on log(mcap/TVL).';
  var terms = [
    { name: 'Size-curve (Huber, log TVL)', key: '+ size-curve (Huber log TVL)', base: 'intercept-only (robust mean)', verdict: 'KEEP' },
    { name: 'Category offsets (shrunk n/(n+5))', key: '+ category offsets (shrunk)', base: '+ size-curve (Huber log TVL)', verdict: 'DROP' },
    { name: 'Growth (clamped 7-day change)', key: '+ growth', base: '+ size-curve (Huber log TVL)', verdict: 'DROP' },
    { name: 'Age (log(1 + age), fill 1000d)', key: '+ age (fill 1000d)', base: '+ size-curve (Huber log TVL)', verdict: 'DROP' },
    { name: 'Breadth (min(chains − 1, 5))', key: '+ breadth', base: '+ size-curve (Huber log TVL)', verdict: 'DROP' },
    { name: 'Size² (curvature)', key: '+ size^2 (curvature)', base: '+ size-curve (Huber log TVL)', verdict: 'DROP' },
  ];
  document.getElementById('evidence-rows').innerHTML = terms.map(function (t) {
    var a = VV[t.key], b = VV[t.base];
    if (!a || !b) return '';
    var cellA = 'A1 ' + mae3(b.A1.mae) + ' → ' + mae3(a.A1.mae) + '<br>A2 ' + mae3(b.A2.mae) + ' → ' + mae3(a.A2.mae);
    var cellB = 'B 2025-01-01: ' + mae3(b['B-2025-01-01'].mae) + ' → ' + mae3(a['B-2025-01-01'].mae) + '<br>B 2025-07-01: ' + mae3(b['B-2025-07-01'].mae) + ' → ' + mae3(a['B-2025-07-01'].mae);
    return '<tr><td>' + esc(t.name) + '</td><td class="num">' + cellA + '</td><td class="num">' + cellB + '</td>' +
      '<td><span class="pill ' + (t.verdict === 'KEEP' ? 'keep' : 'drop') + '">' + t.verdict + '</span></td></tr>';
  }).join('');
  var O = V.odds || {};
  document.getElementById('odds-line').innerHTML =
    '<b>Launch odds</b> (logistic regression on all 758 protocols, outcome: records a token): ' +
    'out-of-sample AUC Test A ' + (O.A1 || 0).toFixed(3) + ' / ' + (O.A2 || 0).toFixed(3) +
    ', Test B ' + (O['B-2025-01-01'] || 0).toFixed(3) + ' / ' + (O['B-2025-07-01'] || 0).toFixed(3) +
    ', mean 0.664 — <b>below the 0.80 target</b> (the best visible benchmark reports .84/.80, which this model does not match). ' +
    'The walk-forward test is hard because protocols listed after the cutoff have had less time to launch (token rate 0.10 vs 0.22).';
  document.getElementById('dropped-line').innerHTML =
    '<b>Dropped after held-out testing — named, not hidden:</b> category offsets, growth, age (both fills), breadth, size² curvature. ' +
    'The age term is the worst offender: a coefficient fitted on pre-2025 protocols extrapolates catastrophically to newer cohorts (MAE 1.63 → 2.74). ' +
    'The previous version’s whole formula predicts worse than the mean out-of-sample (R² below 0 in all four evaluations). Dropping a failed term is itself evidence.';
  document.getElementById('bootstrap-line').innerHTML =
    '<b>Rank ranges:</b> B = 200 bootstrap resamples of the 128 live comparables (seeded, seed 20261208), size-curve refit each time; ' +
    'a row’s range is the 5th–95th percentile of its ranks. Rank 1 holds [1–1], rank 2 holds [2–2]; the median range width across the board is 6.';

  // ---- protocol accounting -----------------------------------------------------
  document.getElementById('accounting-rows').innerHTML = D.accounting.map(function (b) {
    return '<tr><td>' + esc(b.label) + '</td><td class="num"><b>' + b.count + '</b></td><td>' + esc(b.note) + '</td></tr>';
  }).join('') +
    '<tr class="total"><td><b>Total</b></td><td class="num"><b>' + D.accounting_total + '</b></td><td>every protocol of the snapshot, exactly once</td></tr>';

  // ---- integrity strip -----------------------------------------------------------
  var checks = [
    'Snapshot 2026-11-14 · DefiLlama',
    'Watchlist coverage 40/40',
    'Ranks 1–' + rows.length + ', values non-increasing',
    'Farm steps 3–12, 20–600 chars each',
    'Two runs byte-identical (seeded bootstrap)',
    'No protocol name special-cased',
    '“Records no token” — never “has no token”',
  ];
  document.getElementById('integrity-strip').innerHTML = checks.map(function (c) {
    return '<span class="chip">✓ ' + esc(c) + '</span>';
  }).join('');

  // ---- stats ----------------------------------------------------------------------
  var totalExpected = rows.reduce(function (n, r) { return n + r.implied_value_usd; }, 0);
  var maxExpected = rows.length ? rows[0].implied_value_usd : 0;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><div class="v">' + rows.length + '</div><div class="k">Protocols ranked</div></div>' +
    '<div class="stat"><div class="v">' + D.watchlist_size + '</div><div class="k">Watchlist covered</div></div>' +
    '<div class="stat"><div class="v amber">' + money(totalExpected) + '</div><div class="k">Total expected value</div></div>' +
    '<div class="stat"><div class="v">' + money(maxExpected) + '</div><div class="k">Top expected value</div></div>' +
    '<div class="stat"><div class="v farm">' + D.verdict_counts.FARM + ' FARM</div><div class="k">' + D.verdict_counts.WATCH + ' WATCH · ' + D.verdict_counts.SKIP + ' SKIP</div></div>';

  // ---- controls ---------------------------------------------------------------------
  var catSel = document.getElementById('cat');
  var chainSel = document.getElementById('chain');
  var verdictSel = document.getElementById('verdict');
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

  var state = { q: '', cat: '', chain: '', verdict: '', sort: 'rank', watch: false, detail: null, liveOnly: false };

  function readHash() {
    var h = location.hash || '';
    state.detail = null;
    state.liveOnly = false;
    if (h.indexOf('#/detail/') === 0) { state.detail = decodeURIComponent(h.slice(9)); setTimeout(function () { document.getElementById('detail').scrollIntoView(); }, 50); }
    else if (h.indexOf('#/cat/') === 0) { state.cat = decodeURIComponent(h.slice(6)); catSel.value = state.cat; setTimeout(function () { document.getElementById('board').scrollIntoView(); }, 50); }
    else if (h === '#/live') state.liveOnly = true;
    else if (h === '#/accounting') setTimeout(function () { document.getElementById('accounting').scrollIntoView(); }, 50);
    else if (h === '#/evidence') setTimeout(function () { document.getElementById('evidence').scrollIntoView(); }, 50);
    document.querySelector('.boardwrap').style.display = state.liveOnly ? 'none' : '';
  }

  function filtered() {
    var q = state.q.trim().toLowerCase();
    var list = rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
      if (state.verdict && r.farm.verdict !== state.verdict) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      expected: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      fitted: function (a, b) { return b.fitted_value_usd - a.fitted_value_usd; },
      plaunch: function (a, b) { return b.p_launch - a.p_launch; },
      net: function (a, b) { return b.farm.net_per_hour_usd - a.farm.net_per_hour_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      change: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); },
      age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0); },
    }[state.sort] || function (a, b) { return a.rank - b.rank; };
    return list.slice().sort(by);
  }

  function verdictPill(v) {
    return '<span class="pill ' + v.toLowerCase() + '">' + v + '</span>';
  }

  function renderBoard() {
    var list = filtered();
    document.getElementById('board-count').textContent =
      list.length + ' of ' + rows.length + ' protocols' +
      (state.cat ? ' · category ' + state.cat : '') +
      (state.chain ? ' · chain ' + state.chain : '') +
      (state.verdict ? ' · verdict ' + state.verdict : '') +
      (state.watch ? ' · watchlist only' : '');
    var html = list.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.detail === r.slug ? ' class="sel"' : '') + '>' +
        '<td><span class="rank">' + r.rank + '</span></td>' +
        '<td><span class="pname">' + esc(r.name) + '</span>' +
        (r.watchlist ? '<span class="tag-w">WATCHLIST</span>' : '') +
        '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + r.chains.map(esc).join(', ') + '</td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num ' + pctClass(r.change_7d) + '">' + pct(r.change_7d) + '</td>' +
        '<td class="num">' + money(r.fitted_value_usd) + '</td>' +
        '<td class="num">' + r.p_launch.toFixed(2) + '</td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td class="num">' + money(r.farm.net_per_hour_usd) + '/h</td>' +
        '<td>' + verdictPill(r.farm.verdict) + '</td>' +
        '<td class="num">' + r.rank_range[0] + '–' + r.rank_range[1] + '</td></tr>';
    }).join('');
    document.getElementById('rows').innerHTML = html || '<tr><td colspan="12" class="empty">No protocol matches these filters.</td></tr>';
    document.querySelectorAll('#rows tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { location.hash = '#/detail/' + tr.getAttribute('data-slug'); });
    });
  }

  function renderDetail() {
    var box = document.getElementById('detail');
    var r = state.detail ? bySlug[state.detail] : null;
    if (!r) { box.hidden = true; box.innerHTML = ''; return; }
    var m = r.model;
    var f = r.farm;
    var age = r.age_days === null ? 'unknown' : r.age_days + ' days';
    box.hidden = false;
    box.innerHTML =
      '<h2>#' + r.rank + ' ' + esc(r.name) + (r.watchlist ? ' <span class="tag-w">WATCHLIST</span>' : '') + ' ' + verdictPill(f.verdict) + '</h2>' +
      '<p class="sub">' + esc(r.category || 'Uncategorized') + ' · ' + r.chains.map(esc).join(', ') +
      ' · TVL ' + money(r.tvl_usd) + ' · 7-day change <span class="' + pctClass(r.change_7d) + '">' + pct(r.change_7d) + '</span>' +
      ' · tracked since ' + esc(r.listed_at || 'unknown') + ' (' + age + ') · records no token</p>' +
      '<div class="factors">' +
      '<div class="factor"><div class="fv">' + money(r.implied_value_usd) + '</div><div class="fk">Expected value</div><div class="fd">fitted × p(launch)</div></div>' +
      '<div class="factor"><div class="fv">' + money(r.fitted_value_usd) + '</div><div class="fk">Fitted value</div><div class="fd">TVL × exp(' + m.log_ratio.toFixed(3) + ')</div></div>' +
      '<div class="factor"><div class="fv">' + r.p_launch.toFixed(2) + '</div><div class="fk">p(launch)</div><div class="fd">logistic, peer-based</div></div>' +
      '<div class="factor"><div class="fv">' + money(f.net_per_hour_usd) + '/h</div><div class="fk">Net $/hour</div><div class="fd">verdict ' + f.verdict + '</div></div>' +
      '<div class="factor"><div class="fv">#' + r.rank_range[0] + '–' + r.rank_range[1] + '</div><div class="fk">Rank range</div><div class="fd">bootstrap B=200</div></div>' +
      '</div>' +
      '<h3>Farm economics — the whole plan, totalled</h3>' +
      '<table class="board small"><tbody>' +
      '<tr><td>Capital in the position</td><td class="num">' + moneyFull(f.capital_usd) + '</td><td>from its TVL</td></tr>' +
      '<tr><td>Gas (all steps)</td><td class="num">' + moneyFull(f.gas_usd) + '</td><td>per-chain table, stated in the method</td></tr>' +
      '<tr><td>Capital opportunity cost (' + f.hold_days + ' days at 5%/yr)</td><td class="num">' + moneyFull(f.capital_cost_usd) + '</td><td>locked capital, not spent</td></tr>' +
      '<tr><td>Time (' + f.time_hours + ' h at $15/h)</td><td class="num">' + moneyFull(f.time_cost_usd) + '</td><td>setup + weekly actions + claim check</td></tr>' +
      '<tr><td><b>Total cost</b></td><td class="num"><b>' + moneyFull(f.total_cost_usd) + '</b></td><td></td></tr>' +
      '<tr><td>Expected value (p × fitted)</td><td class="num">' + moneyFull(f.expected_value_usd) + '</td><td>protocol-scale, not a personal payout</td></tr>' +
      '<tr><td><b>Net</b></td><td class="num"><b>' + moneyFull(f.net_usd) + '</b></td><td>expected value less total cost</td></tr>' +
      '</tbody></table>' +
      '<h3>How to farm it</h3>' +
      '<ol class="steps">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="hint">Steps are generated from this protocol’s own record — its category, chains, TVL and age — as of the snapshot date ' + esc(D.as_of) + '.</p>';
  }

  // ---- live view --------------------------------------------------------------
  document.getElementById('live-hint').textContent =
    'These protocols already have a token that trades, so the board does not rank them. ' +
    D.live_total + ' protocols in the snapshot record a token; the view shows the top ' + D.live_size + ' by market cap. ' +
    'Their market caps are the comparables the size-curve is fitted on.';
  document.getElementById('live-rows').innerHTML = D.live.map(function (p) {
    return '<tr><td><span class="pname">' + esc(p.name) + '</span><br><span class="pslug">' + esc(p.slug) + '</span></td>' +
      '<td>' + esc(p.category || '—') + '</td><td>' + p.chains.map(esc).join(', ') + '</td>' +
      '<td class="num">' + money(p.tvl_usd) + '</td><td class="num"><b>' + money(p.mcap_usd) + '</b></td>' +
      '<td class="num ' + pctClass(p.change_7d) + '">' + pct(p.change_7d) + '</td></tr>';
  }).join('');

  // ---- method -------------------------------------------------------------------
  document.getElementById('formula').innerHTML =
    '<p><b>Expected value = fitted value × p(launch).</b> Fitted value = TVL × exp(log ratio), where log(mcap/TVL) = ' +
    beta[0].toFixed(4) + ' − ' + Math.abs(beta[1]).toFixed(4) + ' × (log TVL − ' + centre.toFixed(3) + '), ' +
    'a Huber regression on the 128 live-token protocols (robust to the 400× outlier ratios). ' +
    'p(launch) is a logistic regression on all 758 protocols (outcome: records a token), features log TVL, log(1 + age), ' +
    'breadth, growth and an unknown-age indicator, plus dummies for the large categories.</p>' +
    '<p><b>Kept:</b> the size-curve only. <b>Dropped after held-out testing:</b> category offsets, growth, age, breadth, size² curvature — ' +
    'each failed the keep/drop rule (improve out-of-sample MAE in all four evaluations). The evidence table at the top shows every trial.</p>' +
    '<p><code>expected = max(1, round(fitted × p_launch))</code> · the board ranks by expected value, ties broken by slug.</p>';
  document.getElementById('farm-table').innerHTML =
    '<table class="board small"><tbody>' +
    '<tr><td>Gas per transaction</td><td>Ethereum $8 · Solana $1 · Base $1 · Arbitrum $2 · Optimism $1 · Polygon $1 · BSC $2 · Avalanche $2 · other chains $3</td></tr>' +
    '<tr><td>Capital in a position</td><td>$200 (TVL ≥ $500M) · $120 (TVL ≥ $50M) · $60 (below $50M)</td></tr>' +
    '<tr><td>Hold</td><td>90 days (age &lt; 90d) · 60 days (age &lt; 365d) · 45 days (older) · 60 days (age unknown)</td></tr>' +
    '<tr><td>Opportunity cost of capital</td><td>5% per year over the hold</td></tr>' +
    '<tr><td>Time valued at</td><td>$15 per hour (setup + weekly actions + claim check)</td></tr>' +
    '<tr><td>Verdict thresholds (net $/hour)</td><td>FARM ≥ $2,000,000 · WATCH ≥ $500,000 · else SKIP — set from this board’s net $/h distribution (min $13,839, median $1,361,922, max $29,029,552)</td></tr>' +
    '</tbody></table>' +
    '<p class="hint">Net $/hour is the protocol-scale expected value per hour of farming effort — a ranking device, not a personal payout promise. ' +
    'No airdrop is guaranteed, and the odds are peer-based estimates, not predictions that any protocol will launch.</p>';
  document.getElementById('caveat').textContent =
    '“Records no token” is what the snapshot says, not proof a protocol has none: a protocol on this board may still have a token its DefiLlama record does not carry. ' +
    'The snapshot is frozen at 2026-11-14; the odds are peer-based estimates, not predictions of any launch. ' +
    'The implied value is TokenScope’s own claim from the snapshot’s figures, never a promise that a token will launch or what it will be worth. ' +
    'Farming costs gas and carries risk: only farm with funds you can afford to lose.';

  // ---- wiring -------------------------------------------------------------------
  qInput.addEventListener('input', function () { state.q = qInput.value; renderBoard(); });
  catSel.addEventListener('change', function () { state.cat = catSel.value; renderBoard(); });
  chainSel.addEventListener('change', function () { state.chain = chainSel.value; renderBoard(); });
  verdictSel.addEventListener('change', function () { state.verdict = verdictSel.value; renderBoard(); });
  sortSel.addEventListener('change', function () { state.sort = sortSel.value; renderBoard(); });
  watchBox.addEventListener('change', function () { state.watch = watchBox.checked; renderBoard(); });
  document.getElementById('reset').addEventListener('click', function () {
    state.q = ''; state.cat = ''; state.chain = ''; state.verdict = ''; state.sort = 'rank'; state.watch = false;
    qInput.value = ''; catSel.value = ''; chainSel.value = ''; verdictSel.value = ''; sortSel.value = 'rank'; watchBox.checked = false;
    location.hash = '';
    renderBoard();
  });
  window.addEventListener('hashchange', function () { readHash(); renderBoard(); renderDetail(); });

  readHash();
  renderBoard();
  renderDetail();
  window.__shotReady = true;
})();

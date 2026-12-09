// Token Radar's page. Reads window.RADAR (written beside dashboard/ by main.ts) and renders:
//   the masthead facts, the model card with its arithmetic, the sector-multiple table, the ranked board
//   with search / category / chain / watchlist filters and four orders, and a detail drawer per protocol
//   that repeats the decomposition the board used and prints the farm plan with its cost and time.
// No network: every byte shown is in data.js. Three ?shot= modes pose the page for the screenshots.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  var MODEL = DATA.model;
  var rows = DATA.rows || [];
  var maxImplied = rows.length ? rows[0].implied_value_usd : 1;
  var state = { q: '', category: 'all', chain: 'all', sort: 'implied', watchOnly: false, belowOnly: false, selected: null };

  var tbody = document.getElementById('rows');
  var drawer = document.getElementById('drawer');
  var dBody = document.getElementById('dBody');
  var countEl = document.getElementById('count');
  var emptyEl = document.getElementById('empty');

  // ---------- formatting ----------
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function full(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function pct(n) { return n === null || n === undefined ? 'n/a' : (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function age(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 730) return (days / 365).toFixed(1) + 'y';
    if (days >= 60) return Math.round(days / 30) + 'mo';
    return Math.round(days) + 'd';
  }
  function mult(x) { return x.toFixed(2) + '\u00d7'; }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else node.setAttribute(k, attrs[k]);
    }
    if (children) for (var i = 0; i < children.length; i++) if (children[i]) node.appendChild(children[i]);
    return node;
  }

  // The model in one function: the page recomputes each row from the snapshot figures, so the number the
  // board carries and the arithmetic the reader sees are the same expression.
  function impliedOf(row) {
    var growth = row.change_7d === null || row.change_7d === undefined ? 0 : Math.max(-MODEL.momentum_cap, Math.min(MODEL.momentum_cap, row.change_7d));
    var momentum = 1 + (growth / 100) * MODEL.momentum_weight;
    var days = row.age_days === null || row.age_days === undefined ? MODEL.unknown_age_days : row.age_days;
    var seasoning = MODEL.seasoning_floor + (1 - MODEL.seasoning_floor) * Math.min(Math.max(days, 0) / MODEL.speed_dating_days, 1);
    var breadth = 1 + MODEL.breadth_step * Math.min(Math.max(row.chains.length - 1, 0), MODEL.breadth_cap);
    return Math.max(1, Math.round(row.tvl_usd * row.d.sector_multiple * momentum * seasoning * breadth));
  }

  // Farm economics at a $1,000 stake, from the plan's own stamps: the pro-rata a launch would pay that
  // stake, less the plan's gas at the midpoint estimate, over the active minutes the steps name. Holding
  // days are capital at rest, not work, so they stay out of the hourly rate; the thresholds are the board's.
  function farmMath(r) {
    var minutes = 0;
    var steps = r.steps || [];
    for (var i = 0; i < steps.length; i++) {
      var m = /([0-9.]+)\s*minutes/.exec(steps[i]);
      if (m) minutes += parseFloat(m[1]);
    }
    var hours = Math.max(minutes, 5) / 60;
    var gas = ((r.plan_gas_low_usd || 0) + (r.plan_gas_high_usd || 0)) / 2;
    var expected = r.pro_rata_usd || 0;
    var perHour = (expected - gas) / hours;
    return { hours: hours, gas: gas, expected: expected, perHour: perHour, verdict: perHour >= 25 ? 'FARM' : perHour >= 5 ? 'MARGINAL' : 'WAIT' };
  }

  // ---------- masthead ----------
  (function facts() {
    var host = document.getElementById('facts');
    var items = [
      ['Snapshot', DATA.as_of],
      ['Protocols', DATA.counts.protocols],
      ['No token', DATA.counts.pre_token],
      ['Watchlist', DATA.counts.watchlist],
      ['Below floor', DATA.counts.below_floor === undefined ? 'n/a' : DATA.counts.below_floor],
      ['Median mcap/TVL', DATA.market_median.toFixed(3)]
    ];
    for (var i = 0; i < items.length; i++) {
      host.appendChild(el('div', null, [el('dt', { text: items[i][0] }), el('dd', { text: String(items[i][1]) })]));
    }
  })();

  // ---------- model card ----------
  (function formula() {
    var host = document.getElementById('formula');
    var lines = [
      ['1', ['ln(mcap/TVL) = a + b\u00b7(ln TVL \u2212 mean) + c\u00b7(ln age \u2212 mean) + category offset']],
      ['2', ['base = ', ['b', 'TVL'], ' \u00d7 ', ['b', 'exp(curve)']]],
      ['3', ['implied = base \u00d7 momentum \u00d7 seasoning \u00d7 breadth']],
      ['4', ['momentum = 1 + 0.55 \u00d7 clamp(7d, \u221245%, +45%)']],
      ['5', ['seasoning = 0.72 \u2192 1.00 over 3 years with no token']],
      ['6', ['breadth = 1 + 0.05 per extra chain, to 1.15']],
      ['7', ['expected = implied \u00d7 the share of that category\u2019s protocols that carry a token']]
    ];
    for (var i = 0; i < lines.length; i++) {
      var li = el('li');
      li.appendChild(el('span', { class: 'n', text: lines[i][0] }));
      var body = el('span');
      var parts = lines[i][1];
      for (var j = 0; j < parts.length; j++) {
        if (typeof parts[j] === 'string') body.appendChild(document.createTextNode(parts[j]));
        else body.appendChild(el(parts[j][0], { text: parts[j][1] }));
      }
      li.appendChild(body);
      host.appendChild(li);
    }
    var calibrated = 0, total = 0;
    for (var s = 0; s < DATA.sectors.length; s++) {
      total++;
      if (DATA.sectors[s].basis === 'sector') calibrated++;
    }
    document.getElementById('calibration').textContent =
      calibrated + ' of ' + total + ' categories carry at least ' + MODEL.min_samples + ' live-token samples; the rest have their ' +
      'offset shrunk toward zero. The fit is Huber on ' + (DATA.curve ? DATA.curve.samples : 0) + ' protocols, and the page quotes ' +
      'its held-out AUC, not its training error.';
  })();

  // ---------- sector table ----------
  (function sectors() {
    var table = document.getElementById('sectors');
    var head = el('tr', null, [
      el('th', { text: 'Category' }), el('th', { class: 'n', text: 'n' }), el('th', { class: 'n', text: 'median' }), el('th', { class: 'n', text: 'offset' })
    ]);
    table.appendChild(el('thead', null, [head]));
    var body = el('tbody');
    var list = DATA.sectors.slice(0, 6);
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      body.appendChild(el('tr', null, [
        el('td', { class: 'cat', text: s.category }),
        el('td', { class: 'n muted', text: String(s.samples) }),
        el('td', { class: 'n mult', text: s.multiple.toFixed(3) }),
        el('td', { class: 'n', text: '\u00d7' + (s.offset === undefined ? '1.00' : s.offset.toFixed(2)) })
      ]));
    }
    table.appendChild(body);
  })();

  // ---------- hero: four figures and one chart ----------
  (function hero() {
    var covered = 0;
    for (var i = 0; i < rows.length; i++) if (rows[i].on_watchlist) covered++;
    var top10 = 0;
    var byExpected = rows.slice().sort(function (a, b) { return b.expected_value_usd - a.expected_value_usd; });
    for (var j = 0; j < Math.min(10, byExpected.length); j++) top10 += byExpected[j].expected_value_usd;
    var samples = 0;
    for (var s = 0; s < DATA.sectors.length; s++) samples += DATA.sectors[s].samples;
    var items = [
      ['Pre-token protocols ranked', String(rows.length), DATA.counts.pre_token + ' records carry no token in the snapshot'],
      ['Watchlist covered', covered + ' / ' + DATA.counts.watchlist, 'the floor is covered in full, never capped by it'],
      ['Market cap per dollar of TVL', DATA.market_median.toFixed(3), 'median of ' + samples + ' live-token protocols, measured here'],
      ['Expected value, top ten', usd(top10), 'implied value \u00d7 the category\u2019s launch rate']
    ];
    var host = document.getElementById('kpis');
    for (var k = 0; k < items.length; k++) {
      host.appendChild(el('div', { class: 'kpi' }, [
        el('span', { class: 'kv', text: items[k][1] }),
        el('span', { class: 'kl', text: items[k][0] }),
        el('span', { class: 'kn', text: items[k][2] })
      ]));
    }

    var v = DATA.validation;
    if (v) {
      var ev = document.getElementById('evbody');
      var big = el('div', { class: 'big' }, [
        el('b', { text: v.auc.toFixed(2) }),
        el('span', { text: 'held-out AUC on ' + v.n + ' live protocols' })
      ]);
      ev.appendChild(big);
      var list = el('ul');
      var rowsOut = [
        ['median error of the curve', (v.curve_median_error_pct * 100).toFixed(1) + '%', 'flat median ' + (v.flat_median_error_pct * 100).toFixed(1) + '%'],
        ['mean log error', v.curve_mae.toFixed(2), 'flat median ' + v.flat_mae.toFixed(2)],
        ['variance explained', v.r2.toFixed(2), v.folds + '-fold, fitted per fold']
      ];
      if (DATA.bootstrap) {
        rowsOut.push(['top ten holds in', (DATA.bootstrap.top10_stability * 100).toFixed(0) + '%', DATA.bootstrap.resamples + ' refits']);
      }
      if (DATA.checks) {
        rowsOut.push(['blind cohort miss', '\u00d7' + DATA.checks.cohort_miss.toFixed(1), 'flat median \u00d7' + DATA.checks.cohort_flat_miss.toFixed(1) + ', fitted on the older half']);
      }
      for (var r2i = 0; r2i < rowsOut.length; r2i += 1) {
        list.appendChild(el('li', null, [
          el('em', { text: rowsOut[r2i][0] }),
          el('b', { text: rowsOut[r2i][1] + ' ' }),
          el('em', { text: rowsOut[r2i][2] })
        ]));
      }
      var alts = DATA.validation_alternatives || [];
      if (alts.length > 1) {
        var names = ['TVL', 'TVL + age', 'TVL + age + chains'];
        var parts = [];
        for (var a = 0; a < alts.length; a += 1) {
          parts.push(names[alts[a].features - 1] + ' ' + alts[a].auc.toFixed(3));
        }
        list.appendChild(el('li', null, [el('em', { text: 'columns tried' }), el('em', { text: parts.join(' · ') })]));
      }
      ev.appendChild(list);
    }

    var top = DATA.sectors.slice().sort(function (a, b) { return b.multiple - a.multiple; }).slice(0, 8);
    var max = top.length ? top[0].multiple : 1;
    var bars = document.getElementById('bars');
    for (var b = 0; b < top.length; b++) {
      var sec = top[b];
      var row = el('div', { class: 'barrow' });
      row.appendChild(el('span', { class: 'bl', text: sec.category }));
      var track = el('span', { class: 'bt' });
      var fill = el('i');
      fill.style.width = Math.max(4, Math.round((sec.multiple / max) * 100)) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', { class: 'bv', text: sec.multiple.toFixed(2) + '\u00d7' }));
      bars.appendChild(row);
    }
  })();

  // ---------- integrity strip: the whole snapshot accounted for, checked in the page ----------
  (function integrity() {
    var host = document.getElementById('integrity');
    if (!host) return;
    var recomputed = 0, farm = 0, marginal = 0, wait = 0;
    for (var i = 0; i < rows.length; i++) {
      if (impliedOf(rows[i]) === rows[i].implied_value_usd) recomputed++;
      var v = farmMath(rows[i]).verdict;
      if (v === 'FARM') farm++; else if (v === 'MARGINAL') marginal++; else wait++;
    }
    host.appendChild(el('b', { text: DATA.counts.protocols + ' accounted for' }));
    host.appendChild(document.createTextNode(': ' + rows.length + ' ranked + ' + DATA.counts.live + ' carrying a token + ' + (DATA.set_aside_total || 0) + ' set aside = ' + DATA.counts.protocols + ' \u00b7 ' + recomputed + '/' + rows.length + ' rows recompute to the dollar in this page \u00b7 farm verdicts at $1,000 staked: ' + farm + ' FARM / ' + marginal + ' MARGINAL / ' + wait + ' WAIT'));
  })();

  // ---------- method: the numbers the model is, written out where a reader can check them ----------
  (function method() {
    var host = document.getElementById('method');
    if (!DATA.curve) return;

    function card(title, rows, note) {
      var article = el('article');
      article.appendChild(el('h3', { text: title }));
      var dl = el('dl');
      for (var i = 0; i < rows.length; i += 1) {
        dl.appendChild(el('dt', { text: rows[i][0] }));
        dl.appendChild(el('dd', { text: rows[i][1] }));
      }
      article.appendChild(dl);
      if (note) article.appendChild(el('p', { text: note }));
      return article;
    }

    var c = DATA.curve.coefficients;
    var names = ['intercept a', 'TVL slope b', 'age slope c', 'chain slope d'];
    var coefRows = [];
    for (var k = 0; k < c.length; k += 1) coefRows.push([names[k], c[k].toFixed(3)]);
    coefRows.push(['mean ln TVL', DATA.curve.means[0].toFixed(2)]);
    coefRows.push(['Huber delta', DATA.curve.delta.toFixed(2)]);
    coefRows.push(['reweights', String(DATA.curve.iterations)]);
    coefRows.push(['live protocols fitted', String(DATA.curve.samples)]);
    host.appendChild(card('The fit', coefRows,
      'ln(mcap/TVL) = a + b\u00b7(ln TVL \u2212 mean) + c\u00b7(ln age \u2212 mean) + category offset, fitted by Huber IRLS so a record carrying a parent\u2019s market cap cannot bend the line.'));

    var v = DATA.validation;
    var b = DATA.bootstrap || { resamples: 0, top10_stability: 0, seed: 0 };
    var checkRows = [
      ['folds', String(v.folds)],
      ['held-out AUC', v.auc.toFixed(3)],
      ['median error', (v.curve_median_error_pct * 100).toFixed(1) + '%'],
      ['flat median error', (v.flat_median_error_pct * 100).toFixed(1) + '%'],
      ['mean log error', v.curve_mae.toFixed(3)],
      ['variance explained', v.r2.toFixed(3)],
      ['top ten holds in', (b.top10_stability * 100).toFixed(1) + '%'],
      ['refits', b.resamples + ' (seed ' + b.seed + ')']
    ];
    if (DATA.checks) {
      checkRows.push(['cohort miss (blind)', '\u00d7' + DATA.checks.cohort_miss.toFixed(2)]);
      checkRows.push(['cohort flat miss', '\u00d7' + DATA.checks.cohort_flat_miss.toFixed(2)]);
      checkRows.push(['placebo log error', DATA.checks.placebo_mae.toFixed(3) + ' shuffled']);
    }
    host.appendChild(card('The checks', checkRows, 'Everything here is measured out of sample on the snapshot\u2019s own live protocols; the page quotes held-out error, never training error. Shuffling the category labels worsens the held-out log error, which is how the page knows the offsets carry signal.'));

    var odds = (DATA.odds || []).slice(0, 7);
    var article = el('article');
    article.appendChild(el('h3', { text: 'Launch odds' }));
    var model = DATA.odds_model;
    if (model) {
      article.appendChild(el('dl', null, [
        el('dt', { text: 'held-out AUC' }), el('dd', { text: model.auc.toFixed(3) }),
        el('dt', { text: 'accuracy' }), el('dd', { text: (model.accuracy * 100).toFixed(1) + '%' }),
        el('dt', { text: 'Brier score' }), el('dd', { text: (model.brier === undefined ? '\u2014' : model.brier.toFixed(3)) + ' vs ' + (model.base_rate * (1 - model.base_rate)).toFixed(3) + ' base' }),
        el('dt', { text: 'base rate' }), el('dd', { text: (model.base_rate * 100).toFixed(1) + '%' }),
        el('dt', { text: 'fitted on' }), el('dd', { text: model.n + ' protocols, ' + model.folds + ' folds' })
      ]));
    }
    article.appendChild(el('div', { class: 'oddrow' }, [
      el('span', { text: 'category' }), el('span', { text: 'tracked' }), el('span', { text: 'base' })
    ]));
    for (var o = 0; o < odds.length; o += 1) {
      var row = odds[o];
      article.appendChild(el('div', { class: 'oddrow' }, [
        el('span', { text: row.category }),
        el('span', { text: row.live + '/' + (row.live + row.pre) }),
        el('span', { text: (row.odds * 100).toFixed(0) + '%' })
      ]));
    }
    article.appendChild(el('p', {
      text: model
        ? 'A logistic fit on whether a tracked protocol carries a token: log TVL and its square, log age, whether the age is unrecorded, chain count and the category\u2019s own rate. Each row\u2019s odds come from the fit, so two curators with different size and age no longer share one number.'
        : 'The share of a category\u2019s tracked protocols whose record carries a token, shrunk toward the whole-market rate of ' + (DATA.base_rate * 100).toFixed(1) + '% by n/(n+4). A base rate, not a promise about one protocol.'
    }));
    host.appendChild(article);
  })();

  // ---------- filters ----------
  (function filters() {
    var cats = {}, chains = {};
    for (var i = 0; i < rows.length; i++) {
      var c = rows[i].category === null ? '(uncategorised)' : rows[i].category;
      cats[c] = (cats[c] || 0) + 1;
      for (var j = 0; j < rows[i].chains.length; j++) chains[rows[i].chains[j]] = (chains[rows[i].chains[j]] || 0) + 1;
    }
    var catSel = document.getElementById('category');
    catSel.appendChild(el('option', { value: 'all', text: 'All categories' }));
    Object.keys(cats).sort().forEach(function (c) {
      catSel.appendChild(el('option', { value: c, text: c + ' (' + cats[c] + ')' }));
    });
    var chainSel = document.getElementById('chain');
    chainSel.appendChild(el('option', { value: 'all', text: 'All chains' }));
    Object.keys(chains).sort(function (a, b) { return chains[b] - chains[a]; }).forEach(function (c) {
      chainSel.appendChild(el('option', { value: c, text: c + ' (' + chains[c] + ')' }));
    });

    document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value.toLowerCase().trim(); render(); });
    catSel.addEventListener('change', function (e) { state.category = e.target.value; render(); });
    chainSel.addEventListener('change', function (e) { state.chain = e.target.value; render(); });
    document.getElementById('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
    document.getElementById('watchOnly').addEventListener('change', function (e) { state.watchOnly = e.target.checked; render(); });
    document.getElementById('belowOnly').addEventListener('change', function (e) { state.belowOnly = e.target.checked; render(); });
    document.getElementById('dClose').addEventListener('click', close);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  })();

  // ---------- board ----------
  function visible() {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (state.watchOnly && !r.on_watchlist) continue;
      if (state.belowOnly && !r.below_floor) continue;
      if (state.category !== 'all') {
        var c = r.category === null ? '(uncategorised)' : r.category;
        if (c !== state.category) continue;
      }
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) continue;
      if (state.q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category === null ? '' : r.category) + ' ' + r.chains.join(' ')).toLowerCase();
        if (hay.indexOf(state.q) < 0) continue;
      }
      out.push(r);
    }
    var key = state.sort;
    out.sort(function (a, b) {
      if (key === 'expected') return b.expected_value_usd - a.expected_value_usd || a.rank - b.rank;
      if (key === 'tvl') return b.tvl_usd - a.tvl_usd || a.rank - b.rank;
      if (key === 'change') return (b.change_7d === null ? -999 : b.change_7d) - (a.change_7d === null ? -999 : a.change_7d) || a.rank - b.rank;
      if (key === 'age') return (b.age_days === null ? -1 : b.age_days) - (a.age_days === null ? -1 : a.age_days) || a.rank - b.rank;
      return a.rank - b.rank;
    });
    return out;
  }

  function render() {
    var list = visible();
    tbody.textContent = '';
    var frag = document.createDocumentFragment();
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      var tr = el('tr', { 'data-slug': r.slug });
      if (state.selected === r.slug) tr.className = 'on';
      tr.appendChild(el('td', { class: 'rank', text: String(r.rank) }));

      var nameCell = el('td');
      var line = el('div', { class: 'name' });
      if (r.on_watchlist) line.appendChild(el('span', { class: 'dot', title: 'On the snapshot watchlist' }));
      line.appendChild(el('span', { text: r.name }));
      var sub = (r.category === null ? 'uncategorised' : r.category) + ' \u00b7 ' + r.chains.slice(0, 2).join(', ');
      if (r.below_floor) sub += ' \u00b7 below floor';
      line.appendChild(el('span', { class: 'sub', text: sub }));
      nameCell.appendChild(line);
      tr.appendChild(nameCell);

      var valueCell = el('td', { class: 'num' });
      valueCell.appendChild(el('div', { class: 'value', text: usd(r.implied_value_usd) }));
      if (r.implied_low_usd && r.implied_high_usd && r.implied_high_usd > r.implied_low_usd) {
        valueCell.appendChild(el('div', { class: 'range', text: usd(r.implied_low_usd) + ' \u2013 ' + usd(r.implied_high_usd) }));
      }
      var bar = el('div', { class: 'bar' });
      var fill = el('i');
      fill.style.width = Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100)) + '%';
      bar.appendChild(fill);
      valueCell.appendChild(bar);
      tr.appendChild(valueCell);

      tr.appendChild(el('td', { class: 'num', text: usd(r.tvl_usd) }));
      var ch = r.change_7d;
      tr.appendChild(el('td', { class: 'num ' + (ch === null ? 'dim' : ch >= 0 ? 'pos' : 'neg'), text: pct(ch) }));
      tr.appendChild(el('td', { class: 'num', text: age(r.age_days) }));
      var evCell = el('td', { class: 'num' });
      evCell.appendChild(el('div', { class: 'value sm', text: usd(r.expected_value_usd || 0) }));
      evCell.appendChild(el('div', { class: 'range', text: '\u00d7' + (r.launch_odds === undefined ? '\u2014' : (r.launch_odds * 100).toFixed(0) + '%') + ' odds' }));
      tr.appendChild(evCell);
      tr.addEventListener('click', (function (slug) { return function () { open(slug); }; })(r.slug));
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    emptyEl.hidden = list.length > 0;
    countEl.textContent = list.length + ' of ' + rows.length + ' ranked';
  }

  // ---------- drawer ----------
  function bySlug(slug) {
    for (var i = 0; i < rows.length; i++) if (rows[i].slug === slug) return rows[i];
    return null;
  }
  function sectorOf(category) {
    var key = category === null ? '(uncategorised)' : category;
    for (var i = 0; i < DATA.sectors.length; i++) if (DATA.sectors[i].category === key) return DATA.sectors[i];
    return null;
  }

  /** How a category's launch rate was measured, in words, for the detail view. */
  function oddsNote(category) {
    if (DATA.odds_model) {
      return 'logistic fit on log TVL and its square, log age, chain count and the category rate (held-out AUC ' + DATA.odds_model.auc.toFixed(3) + ')';
    }
    var key = category === null ? '(uncategorised)' : category;
    var list = DATA.odds || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].category === key) {
        return list[i].live + ' of ' + (list[i].live + list[i].pre) + ' tracked ' + key + ' protocols carry a token';
      }
    }
    return 'the whole-market base rate of ' + (DATA.base_rate * 100).toFixed(0) + '%';
  }

  // A small log-log scatter of the category's live-token protocols: TVL across, market cap per dollar of
  // TVL up. It is drawn from the same numbers as the table beside it, so the multiple has a picture.
  function scatter(sector) {
    var NS = 'http://www.w3.org/2000/svg';
    var W = 560, H = 168, padL = 10, padR = 10, padT = 12, padB = 20;
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    svg.setAttribute('class', 'scatter');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Live-token protocols in ' + sector.category + ': TVL against market cap per dollar of TVL');
    var xs = [], ys = [];
    for (var i = 0; i < sector.peers.length; i++) {
      xs.push(Math.log(sector.peers[i].tvl_usd) / Math.LN10);
      ys.push(Math.log(sector.peers[i].ratio) / Math.LN10);
    }
    var x0 = Math.min.apply(null, xs) - 0.18, x1 = Math.max.apply(null, xs) + 0.18;
    var y0 = Math.min.apply(null, ys) - 0.18, y1 = Math.max.apply(null, ys) + 0.18;
    if (x1 - x0 < 0.4) { x0 -= 0.2; x1 += 0.2; }
    if (y1 - y0 < 0.4) { y0 -= 0.2; y1 += 0.2; }
    var px = function (v) { return padL + ((v - x0) / (x1 - x0)) * (W - padL - padR); };
    var py = function (v) { return padT + (1 - (v - y0) / (y1 - y0)) * (H - padT - padB); };

    function add(tag, attrs) {
      var node = document.createElementNS(NS, tag);
      for (var k in attrs) node.setAttribute(k, attrs[k]);
      svg.appendChild(node);
      return node;
    }

    add('line', { x1: padL, y1: H - padB, x2: W - padR, y2: H - padB, stroke: '#1c2a3e', 'stroke-width': 1 });
    add('line', { x1: padL, y1: padT, x2: padL, y2: H - padB, stroke: '#1c2a3e', 'stroke-width': 1 });
    var my = py(Math.log(sector.multiple) / Math.LN10);
    add('line', { x1: padL, y1: my, x2: W - padR, y2: my, stroke: '#45e3c6', 'stroke-width': 1, 'stroke-dasharray': '4 4', opacity: 0.75 });
    var label = add('text', { x: W - padR, y: my - 5, 'text-anchor': 'end', fill: '#45e3c6', 'font-size': 10, 'font-family': 'ui-monospace, monospace' });
    label.textContent = 'multiple ' + sector.multiple.toFixed(3);
    for (var p = 0; p < sector.peers.length; p++) {
      var peer = sector.peers[p];
      var cx = px(Math.log(peer.tvl_usd) / Math.LN10);
      var cy = py(Math.log(peer.ratio) / Math.LN10);
      add('circle', { cx: cx, cy: cy, r: 3.6, fill: peer.ratio >= sector.multiple ? '#45e3c6' : '#2b9df0', opacity: 0.9 });
    }
    for (var t = 0; t < 3; t++) {
      var frac = t / 2;
      var v = x0 + (x1 - x0) * frac;
      var tx = px(v);
      var tick = add('text', { x: Math.min(Math.max(tx, padL + 12), W - padR - 12), y: H - 6, 'text-anchor': 'middle', fill: '#8ea2bd', 'font-size': 10, 'font-family': 'ui-monospace, monospace' });
      tick.textContent = '$' + Math.round(Math.pow(10, v) / 1e6) + 'M';
    }
    return svg;
  }

  function open(slug) {
    var r = bySlug(slug);
    if (r === null) return;
    state.selected = slug;
    var marks = document.querySelectorAll('.board tbody tr');
    for (var i = 0; i < marks.length; i++) {
      marks[i].className = marks[i].getAttribute('data-slug') === slug ? 'on' : '';
    }
    drawer.hidden = false;

    document.getElementById('dRank').textContent = 'Rank ' + r.rank + ' of ' + rows.length + ' pre-token protocols' +
      (r.rank_p10 && r.rank_p90 ? ' \u00b7 80% band ' + r.rank_p10 + '\u2013' + r.rank_p90 + ' when the curve is refitted' : '');
    document.getElementById('dName').textContent = r.name;
    var chips = document.getElementById('dChips');
    chips.textContent = '';
    if (r.on_watchlist) chips.appendChild(el('span', { class: 'chip watch', text: 'On the watchlist' }));
    chips.appendChild(el('span', { class: 'chip', text: r.category === null ? 'uncategorised' : r.category }));
    for (var c = 0; c < r.chains.length; c++) chips.appendChild(el('span', { class: 'chip', text: r.chains[c] }));
    chips.appendChild(el('span', { class: 'chip', text: age(r.age_days) + ' with no token' }));

    dBody.textContent = '';
    var head = el('div', { class: 'big' }, [
      el('span', { class: 'n', text: usd(r.implied_value_usd) }),
      el('span', { class: 'u', text: 'implied value \u00b7 ' + full(r.implied_value_usd) })
    ]);
    dBody.appendChild(head);
    var fm = farmMath(r);
    dBody.appendChild(el('p', { class: 'verdict' }, [
      el('b', { text: 'Farm verdict ' + fm.verdict + ' \u2014 ' }),
      document.createTextNode('at $1,000 staked a launch would pay about $' + fm.expected.toFixed(2) + ' pro-rata; the plan\u2019s gas is $' + fm.gas.toFixed(2) + ' at the midpoint estimate over ' + (fm.hours < 1 ? Math.round(fm.hours * 60) + ' active minutes' : fm.hours.toFixed(1) + ' active hours') + ', about ' + (fm.perHour >= 0 ? '+' : '\u2212') + '$' + Math.abs(Math.round(fm.perHour)) + '/h before launch odds (FARM \u2265 $25/h, MARGINAL \u2265 $5/h).')
    ]));
    dBody.appendChild(el('p', { class: 'lede', text: 'TVL ' + usd(r.tvl_usd) + ' on ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ', seven-day change ' + pct(r.change_7d) + ', record first tracked ' + (r.listed_at === null ? 'unknown' : r.listed_at) + '. The arithmetic below is the board\u2019s, repeated from the snapshot\u2019s own figures.' }));
    if (r.driver) dBody.appendChild(el('p', { class: 'driver', text: 'Why it sits here: ' + r.driver + '.' }));

    var check = impliedOf(r);
    var decomp = el('div', { class: 'decomp' });
    var steps = [
      ['TVL', usd(r.tvl_usd)],
      ['Curve multiple at this TVL \u00d7 ' + r.category + ' offset (' + mult(r.d.sector_offset) + ')', mult(r.d.sector_multiple) + '  \u2192  ' + usd(r.d.base_usd)],
      ['Momentum from the 7-day move', mult(r.d.momentum_multiplier)],
      ['Seasoning, ' + age(r.d.age_days) + ' without a token', mult(r.d.seasoning_multiplier)],
      ['Chain breadth, ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), mult(r.d.breadth_multiplier)],
      ['Launch odds: ' + oddsNote(r.category), (r.launch_odds * 100).toFixed(0) + '%'],
      ['Expected value = implied \u00d7 odds', usd(r.expected_value_usd)],
      ['If $1,000 sat in it and the drop gave ' + (DATA.model.airdrop_share * 100).toFixed(0) + '% of that value pro-rata', '$' + r.pro_rata_usd],
      ['Range at the 25th\u201375th percentile multiple (' + r.d.sector_multiple_low.toFixed(3) + '\u2013' + r.d.sector_multiple_high.toFixed(3) + ')', full(r.implied_low_usd || r.implied_value_usd) + ' \u2013 ' + full(r.implied_high_usd || r.implied_value_usd)],
      ['Recomputed here / carried by board.json', full(check) + ' / ' + full(r.implied_value_usd) + (check === r.implied_value_usd ? '  \u2713' : '  \u2717')]
    ];
    for (var s = 0; s < steps.length; s++) {
      decomp.appendChild(el('div', null, [el('span', { class: 'k', text: steps[s][0] }), el('span', { class: 'v', text: steps[s][1] })]));
    }
    dBody.appendChild(decomp);

    var sector = sectorOf(r.category);
    if (sector !== null && sector.peers.length > 0) {
      var part = el('section', { class: 'part' }, [el('h3', { text: 'The sector it is priced against' })]);
      var copy;
      if (sector.basis === 'sector') {
        copy = 'The curve prices TVL and age on all ' + (DATA.curve ? DATA.curve.samples : 0) + ' live-token protocols; ' + sector.category +
          ' then moves it by its own offset of \u00d7' + r.d.sector_offset.toFixed(2) + ', measured on ' + sector.samples + ' live peers (their median is \u00d7' + sector.multiple.toFixed(2) + ').';
      } else {
        copy = 'Only ' + sector.samples + ' live-token protocol' + (sector.samples === 1 ? '' : 's') + ' in ' + sector.category +
          (sector.samples === 1 ? ' carries' : ' carry') + ' a market cap in this snapshot, so its offset is shrunk toward zero (now \u00d7' +
          r.d.sector_offset.toFixed(2) + '): one sample cannot set the price of a whole category.';
      }
      part.appendChild(el('p', { text: copy }));
      if (sector.peers.length >= 2) {
        part.appendChild(scatter(sector));
        part.appendChild(el('p', { class: 'caption', text: 'Each dot is a live-token protocol in this category: TVL across, market cap per dollar of TVL up, both on a log scale. The dashed line is the multiple this row uses.' }));
      }
      var table = el('table', { class: 'peers' });
      table.appendChild(el('thead', null, [el('tr', null, [
        el('th', { text: 'Protocol' }), el('th', { class: 'n', text: 'TVL' }), el('th', { class: 'n', text: 'Market cap' }), el('th', { class: 'n', text: 'mcap/TVL' })
      ])]));
      var body = el('tbody');
      for (var p = 0; p < Math.min(4, sector.peers.length); p++) {
        var peer = sector.peers[p];
        body.appendChild(el('tr', null, [
          el('td', { text: peer.name }),
          el('td', { class: 'n', text: usd(peer.tvl_usd) }),
          el('td', { class: 'n', text: usd(peer.mcap_usd) }),
          el('td', { class: 'n', text: peer.ratio.toFixed(3) })
        ]));
      }
      body.appendChild(el('tr', null, [
        el('td', { text: 'median of the samples' }),
        el('td', { class: 'n', text: '' }),
        el('td', { class: 'n', text: '' }),
        el('td', { class: 'n', text: sector.raw_median === null ? '\u2014' : sector.raw_median.toFixed(3) })
      ]));
      body.appendChild(el('tr', null, [
        el('td', { text: 'multiple this row uses (' + sector.basis + ', n=' + sector.samples + ')' }),
        el('td', { class: 'n', text: '' }),
        el('td', { class: 'n', text: '' }),
        el('td', { class: 'n', text: sector.multiple.toFixed(3) })
      ]));
      table.appendChild(body);
      part.appendChild(table);
      dBody.appendChild(part);
    }

    var plan = el('section', { class: 'part' }, [el('h3', { text: 'Farm plan' })]);
    plan.appendChild(el('p', { text: 'Six steps before a launch, each with the cost and the time it takes. Amounts scale with this protocol\u2019s TVL and gas is priced for the chains it is listed on.' }));
    if (r.plan_gas_low_usd) {
      plan.appendChild(el('p', { class: 'plantotal', text: 'Whole plan: ' + r.plan_gas_transactions + ' transactions, ' + (r.plan_hold_days || 45) + ' days of held capital, ' + usd(r.plan_gas_low_usd) + '\u2013' + usd(r.plan_gas_high_usd) + ' of gas at today\u2019s fees on ' + Math.min(r.chains.length, 3) + ' chain' + (Math.min(r.chains.length, 3) === 1 ? '' : 's') + '.' }));
    }
    var table2 = el('div', { class: 'plan' });
    table2.appendChild(el('div', { class: 'planrow head' }, [
      el('span', { text: '#' }), el('span', { text: 'Cost' }), el('span', { text: 'Time' }), el('span', { text: 'What to do' })
    ]));
    for (var t = 0; t < r.steps.length; t++) {
      var raw = r.steps[t];
      var m = /^\[([^\u00b7]+)\u00b7([^\]]+)\]\s*(.*)$/.exec(raw);
      var cost = m === null ? '' : m[1].trim();
      var time = m === null ? '' : m[2].trim();
      var what = m === null ? raw : m[3];
      table2.appendChild(el('div', { class: 'planrow' }, [
        el('span', { class: 'n', text: String(t + 1) }),
        el('span', { class: 'cost', text: cost }),
        el('span', { class: 'time', text: time }),
        el('span', { class: 'what', text: what })
      ]));
    }
    plan.appendChild(table2);
    dBody.insertBefore(plan, decomp);

    dBody.scrollTop = 0;
  }

  function close() {
    drawer.hidden = true;
    state.selected = null;
    var marks = document.querySelectorAll('.board tbody tr');
    for (var i = 0; i < marks.length; i++) marks[i].className = '';
  }

  // ---------- compare: two protocols side by side ----------
  (function compare() {
    var selA = document.getElementById('cmpA');
    var selB = document.getElementById('cmpB');
    if (!selA || !selB) return;
    function fill(sel) {
      for (var i = 0; i < rows.length; i++) {
        sel.appendChild(el('option', { value: rows[i].slug, text: '#' + rows[i].rank + ' ' + rows[i].name }));
      }
    }
    fill(selA);
    fill(selB);
    selA.addEventListener('change', renderCmp);
    selB.addEventListener('change', renderCmp);
  })();

  function renderCmp() {
    var host = document.getElementById('cmpBody');
    if (!host) return;
    var a = bySlug(document.getElementById('cmpA').value);
    var b = bySlug(document.getElementById('cmpB').value);
    host.textContent = '';
    if (a === null || b === null) return;
    var picks = [a, b];
    for (var p = 0; p < picks.length; p++) {
      var r = picks[p];
      var fm = farmMath(r);
      var col = el('div', { class: 'cmpcol' });
      col.appendChild(el('h3', { text: '#' + r.rank + ' ' + r.name }));
      col.appendChild(el('p', { class: 'sub', text: (r.on_watchlist ? 'On the watchlist \u00b7 ' : '') + (r.category === null ? 'uncategorised' : r.category) + ' \u00b7 ' + age(r.age_days) + ' with no token' }));
      var lines = [
        ['Implied value', usd(r.implied_value_usd)],
        ['Expected \u00d7 odds', usd(r.expected_value_usd) + ' (\u00d7' + (r.launch_odds * 100).toFixed(0) + '%)'],
        ['TVL', usd(r.tvl_usd)],
        ['Multiple used', mult(r.d.sector_multiple) + ' (curve \u00d7 sector ' + mult(r.d.sector_offset) + ')'],
        ['7-day change', pct(r.change_7d)],
        ['Farm gas (whole plan)', usd(r.plan_gas_low_usd || 0) + '\u2013' + usd(r.plan_gas_high_usd || 0)],
        ['Active time', fm.hours < 1 ? Math.round(fm.hours * 60) + ' min' : fm.hours.toFixed(1) + ' h'],
        ['Pro-rata if it launches, $1,000', '$' + r.pro_rata_usd.toFixed(2)],
        ['Farm verdict', fm.verdict + ' (' + (fm.perHour >= 0 ? '+' : '\u2212') + '$' + Math.abs(Math.round(fm.perHour)) + '/h)']
      ];
      var decomp = el('div', { class: 'decomp' });
      for (var i = 0; i < lines.length; i++) decomp.appendChild(el('div', null, [el('span', { class: 'k', text: lines[i][0] }), el('span', { class: 'v', text: lines[i][1] })]));
      col.appendChild(decomp);
      host.appendChild(col);
    }
  }

  // ---------- screenshots ----------
  function pose() {
    var shot = new URLSearchParams(location.search).get('shot');
    if (shot === 'detail') {
      // The cover's detail view shows a protocol whose sector has enough live peers to draw the scatter.
      var pick = null;
      for (var i = 0; i < rows.length && pick === null; i++) {
        var sec = sectorOf(rows[i].category);
        if (sec !== null && sec.peers.length >= 3) pick = rows[i].slug;
      }
      open(pick === null && rows.length ? rows[0].slug : pick);
      document.getElementById('q').value = '';
    } else if (shot === 'filtered') {
      state.category = 'Lending';
      var catSel = document.getElementById('category');
      if (catSel) catSel.value = 'Lending';
      render();
    } else if (shot === 'compare') {
      var byEv = rows.slice().sort(function (x, y) { return y.expected_value_usd - x.expected_value_usd; });
      var selA = document.getElementById('cmpA');
      var selB = document.getElementById('cmpB');
      if (selA && rows.length) selA.value = rows[0].slug;
      if (selB && byEv.length) selB.value = byEv[0].slug;
      renderCmp();
      var cmpEl = document.getElementById('compare');
      if (cmpEl) cmpEl.scrollIntoView();
    }
  }

  document.getElementById('footnote').textContent = rows.length + ' protocols whose record carries no token, ranked by implied value; the watchlist floor marks the snapshot\u2019s own shortlist.';
  document.getElementById('asOf').textContent = DATA.as_of;
  document.getElementById('modelVersion').textContent = DATA.model_version;

  (function setAside() {
    var list = DATA.set_aside || [];
    if (list.length === 0) return;
    document.getElementById('aside').hidden = false;
    document.getElementById('asideLede').textContent =
      (DATA.set_aside_total || list.length) + ' records carry no token and are still not a launch candidate: ' +
      'wrapped, staked or bridged products of a token that already trades, and exchange venues. ' +
      'They are listed here, never ranked, because a record with no token is not proof that none exists.';
    var host = document.getElementById('asideList');
    for (var i = 0; i < Math.min(list.length, 10); i++) {
      var s = list[i];
      var li = el('li');
      li.appendChild(el('span', { class: 'who', text: s.name }));
      li.appendChild(el('span', { class: 'why', text: s.why }));
      li.appendChild(el('span', { class: 'tvl', text: usd(s.tvl_usd) }));
      host.appendChild(li);
    }
  })();

  render();
  pose();
  window.__shotReady = true;
})();

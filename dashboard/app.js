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
  var state = { q: '', category: 'all', chain: 'all', sort: 'implied', watchOnly: false, selected: null };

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

  // ---------- masthead ----------
  (function facts() {
    var host = document.getElementById('facts');
    var items = [
      ['Snapshot', DATA.as_of],
      ['Protocols', DATA.counts.protocols],
      ['No token', DATA.counts.pre_token],
      ['Watchlist', DATA.counts.watchlist],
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
      ['1', ['base = ', ['b', 'TVL'], ' \u00d7 ', ['b', 'sector multiple']]],
      ['2', ['implied = base \u00d7 momentum \u00d7 seasoning \u00d7 breadth']],
      ['3', ['momentum = 1 + 0.55 \u00d7 clamp(7d, \u221245%, +45%)']],
      ['4', ['seasoning = 0.72 \u2192 1.00 over 3 years with no token']],
      ['5', ['breadth = 1 + 0.05 per extra chain, to 1.15']]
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
    document.getElementById('minSamples').textContent = String(MODEL.min_samples);
    var calibrated = 0, total = 0;
    for (var s = 0; s < DATA.sectors.length; s++) {
      total++;
      if (DATA.sectors[s].basis === 'sector') calibrated++;
    }
    document.getElementById('calibration').textContent =
      calibrated + ' of ' + total + ' categories have at least ' + MODEL.min_samples +
      ' live-token samples and use their own measured median; the rest shrink toward the market median of ' +
      DATA.market_median.toFixed(3) + '.';
  })();

  // ---------- sector table ----------
  (function sectors() {
    var table = document.getElementById('sectors');
    var head = el('tr', null, [
      el('th', { text: 'Category' }), el('th', { class: 'n', text: 'n' }), el('th', { class: 'n', text: 'mcap/TVL' })
    ]);
    table.appendChild(el('thead', null, [head]));
    var body = el('tbody');
    var list = DATA.sectors.slice(0, 7);
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      body.appendChild(el('tr', null, [
        el('td', { class: 'cat', text: s.category }),
        el('td', { class: 'n muted', text: String(s.samples) }),
        el('td', { class: 'n mult', text: s.multiple.toFixed(3) })
      ]));
    }
    table.appendChild(body);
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
    document.getElementById('dClose').addEventListener('click', close);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  })();

  // ---------- board ----------
  function visible() {
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (state.watchOnly && !r.on_watchlist) continue;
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
      line.appendChild(el('span', { class: 'sub', text: (r.category === null ? 'uncategorised' : r.category) + ' \u00b7 ' + r.chains.slice(0, 2).join(', ') }));
      nameCell.appendChild(line);
      tr.appendChild(nameCell);

      var valueCell = el('td', { class: 'num' });
      valueCell.appendChild(el('div', { class: 'value', text: usd(r.implied_value_usd) }));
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
      tr.appendChild(el('td', { class: 'num dim', text: mult(r.d.sector_multiple) }));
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

  function open(slug) {
    var r = bySlug(slug);
    if (r === null) return;
    state.selected = slug;
    var marks = document.querySelectorAll('.board tbody tr');
    for (var i = 0; i < marks.length; i++) {
      marks[i].className = marks[i].getAttribute('data-slug') === slug ? 'on' : '';
    }
    drawer.hidden = false;

    document.getElementById('dRank').textContent = 'Rank ' + r.rank + ' of ' + rows.length + ' pre-token protocols';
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
    dBody.appendChild(el('p', { class: 'lede', text: 'TVL ' + usd(r.tvl_usd) + ' on ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ', seven-day change ' + pct(r.change_7d) + ', record first tracked ' + (r.listed_at === null ? 'unknown' : r.listed_at) + '. The arithmetic below is the board\u2019s, repeated from the snapshot\u2019s own figures.' }));

    var check = impliedOf(r);
    var decomp = el('div', { class: 'decomp' });
    var steps = [
      ['TVL', usd(r.tvl_usd)],
      ['Sector multiple, ' + r.category + ' (' + r.d.sector_basis + ', n=' + r.d.sector_samples + ')', mult(r.d.sector_multiple) + '  \u2192  ' + usd(r.d.base_usd)],
      ['Momentum from the 7-day move', mult(r.d.momentum_multiplier)],
      ['Seasoning, ' + age(r.d.age_days) + ' without a token', mult(r.d.seasoning_multiplier)],
      ['Chain breadth, ' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's'), mult(r.d.breadth_multiplier)],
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
        copy = 'Live-token protocols in ' + sector.category + ' in this snapshot: their market cap per dollar of TVL, and the median of those ' + sector.samples + ' samples is this row\u2019s multiple.';
      } else {
        copy = 'Only ' + sector.samples + ' live-token protocol' + (sector.samples === 1 ? '' : 's') + ' in ' + sector.category +
          (sector.samples === 1 ? ' carries' : ' carry') + ' a market cap in this snapshot, which is too few to price a sector: the multiple shrinks toward the market median of ' +
          DATA.market_median.toFixed(3) + ' and is clamped to between a third and three times it.';
      }
      part.appendChild(el('p', { text: copy }));
      var table = el('table', { class: 'peers' });
      table.appendChild(el('thead', null, [el('tr', null, [
        el('th', { text: 'Protocol' }), el('th', { class: 'n', text: 'TVL' }), el('th', { class: 'n', text: 'Market cap' }), el('th', { class: 'n', text: 'mcap/TVL' })
      ])]));
      var body = el('tbody');
      for (var p = 0; p < sector.peers.length; p++) {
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
    plan.appendChild(el('p', { text: 'What to do before a launch, what it costs and how long it takes. Amounts scale with this protocol\u2019s TVL; gas is priced for the chains it is listed on.' }));
    var ol = el('ol', { class: 'steps' });
    for (var t = 0; t < r.steps.length; t++) ol.appendChild(el('li', { text: r.steps[t] }));
    plan.appendChild(ol);
    dBody.appendChild(plan);

    dBody.scrollTop = 0;
  }

  function close() {
    drawer.hidden = true;
    state.selected = null;
    var marks = document.querySelectorAll('.board tbody tr');
    for (var i = 0; i < marks.length; i++) marks[i].className = '';
  }

  // ---------- screenshots ----------
  (function pose() {
    var shot = new URLSearchParams(location.search).get('shot');
    if (shot === 'detail') {
      open(rows.length ? rows[0].slug : '');
      document.getElementById('q').value = '';
    } else if (shot === 'filtered') {
      var target = null;
      for (var i = 0; i < rows.length; i++) if (rows[i].on_watchlist && rows[i].category !== null && target === null) target = rows[i].category;
      state.category = target === null ? 'all' : target;
      document.getElementById('category').value = state.category;
      state.watchOnly = true;
      document.getElementById('watchOnly').checked = true;
      state.sort = 'age';
      document.getElementById('sort').value = 'age';
    }
  })();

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
})();

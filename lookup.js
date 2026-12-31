/* Nuddies Atelier: Collection lookup, shared by all three designs. Find any Nuddies by number or name.
   The view is built here and lies over the builder, under the shared header. #collection opens it.
   Data: collection/nuddies.json, one row per Nuddies, pulled once from the chain:
     [name, number|0, givenName|"", oneOfOneSet|"", rarityRank|0, [[trait,value]…], mint]
   Art:  collection/thumbs/<mint>.webp (400 px) and collection/art/<mint>.webp (960 px). The grid
         offers both through srcset, so a 3x phone gets the 960 (a 174 px card needs 522 px) and a
         1x/2x screen keeps the light 400; the detail view always shows the 960.
   Nothing here talks to a wallet, an API or a marketplace; it only reads this site's own files. */
(function () {
  'use strict';
  // Paths are taken from this script's own address, so /b/ and /c/ read the same files.
  const BASE = new URL('collection/', document.currentScript.src).href;
  const CFG = {
    data: BASE + 'nuddies.json',
    src: (it, kind) => BASE + (kind === 'art' ? 'art' : 'thumbs') + '/' + it.mint + '.webp',
  };
  const PAGE = 32;
  // Internal art codes at the end of some on-chain trait values. Hidden on screen only; the data keeps them.
  const TRAIT_CODE = / (?:AG|BEP|BS|CEG|CGSM|CS|DFOM|EFM|EP|GFM|NM|OFS|OFV|SS|SSFG|SoVF|TCEGF|TF)$/;
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString('en-US');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  let items = null, loading = null, filter = 'all', shown = PAGE, results = [], cur = -1, lastFocus = null, paintGen = 0;

  // ---- the view -------------------------------------------------------------
  // Static markup only; everything from the data is set with textContent.
  const view = el('section'); view.id = 'colView'; view.hidden = true; view.setAttribute('aria-label', 'Collection');
  view.innerHTML = '<div class="nu-wrap">' +
    '<div class="nu-find"><label class="nu-row"><span class="nu-ico" aria-hidden="true">⌕</span><span class="nu-field">' +
    '<span class="lbl">Find a Nuddies</span>' +
    '<input class="nu-q" id="nuQ" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Number or name"></span></label>' +
    '<button class="nu-step" id="nuClear" type="button" aria-label="Clear search" hidden>×</button></div>' +
    '<div class="nu-tabs" role="group" aria-label="Show">' +
    '<button class="nu-btn" id="nuTabAll" type="button" aria-pressed="true">All</button>' +
    '<button class="nu-btn" id="nuTabCore" type="button" aria-pressed="false">Nuddies</button>' +
    '<button class="nu-btn" id="nuTabOne" type="button" aria-pressed="false">1:1s</button></div>' +
    '<p class="nu-count" id="nuCount" aria-live="polite"></p>' +
    '<div class="nu-grid" id="nuGrid"></div>' +
    '<div class="nu-empty" id="nuEmpty" hidden>No Nuddies answers to that. Try another name, or a number from 1 to 2,222.</div>' +
    '<button class="nu-btn" id="nuMore" type="button" hidden>Show more</button></div>';
  const sheet = el('div'); sheet.id = 'nuSheet'; sheet.hidden = true;
  sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true'); sheet.setAttribute('aria-labelledby', 'nuName');
  sheet.innerHTML = '<div class="nu-card-sheet">' +
    '<div class="nu-bar"><button class="nu-step" id="nuPrev" type="button" aria-label="Previous">‹</button>' +
    '<span class="nu-pos" id="nuPos"></span>' +
    '<span class="nu-pair"><button class="nu-step" id="nuNext" type="button" aria-label="Next">›</button><button class="nu-step" id="nuClose" type="button" aria-label="Close">×</button></span></div>' +
    '<div class="nu-frame"><img id="nuArt" alt="" width="960" height="960"></div>' +
    '<div class="nu-info"><p class="nu-name" id="nuName"></p><p class="nu-given" id="nuGiven" hidden></p><p class="nu-meta" id="nuMeta"></p>' +
    '<div class="nu-traits" id="nuTraits"></div>' +
    '<a class="nu-btn nu-gold" id="nuLink" target="_blank" rel="noopener">View on Magic Eden</a>' +
    '<button class="nu-btn" id="nuClose2" type="button">Close</button></div></div>';
  document.body.append(view, sheet);
  // The art is 960 px: never draw it larger than that in device pixels.
  const artCap = () => document.documentElement.style.setProperty('--nu-art', Math.floor(960 / (devicePixelRatio || 1)) + 'px');
  // The view starts where the shared header ends.
  const header = document.querySelector('.top'), toggle = $('navCol');
  const fit = () => { artCap(); document.documentElement.style.setProperty('--nu-top', Math.max(0, header.getBoundingClientRect().bottom) + 'px'); };
  addEventListener('resize', fit);
  if (window.ResizeObserver) new ResizeObserver(fit).observe(header);
  const under = () => document.querySelectorAll('main, .sky');
  const isOpen = () => !view.hidden;

  function load() {
    if (items) return Promise.resolve();
    if (!loading) loading = Promise.resolve(typeof CFG.data === 'string' ? fetch(CFG.data).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }) : CFG.data)
      .then((rows) => {
        items = rows.map((r, i) => ({ i, name: r[0], num: r[1], given: r[2], set: r[3], rank: r[4], traits: r[5], mint: r[6], hay: (r[0] + ' ' + r[2] + ' ' + r[3]).toLowerCase() }));
        const one = items.filter((x) => x.set).length;
        $('nuTabAll').textContent = 'All · ' + fmt(items.length); $('nuTabCore').textContent = 'Nuddies · ' + fmt(items.length - one); $('nuTabOne').textContent = '1:1s · ' + fmt(one);
      })
      .catch((e) => { loading = null; $('nuCount').textContent = 'Could not load the collection. Check your connection and try again.'; throw e; });
    return loading;
  }
  // Fill an <img> for one Nuddie. src() may answer with a URL or a promise of one.
  function paint(img, it, kind, gen) {
    Promise.resolve(CFG.src(it, kind)).then((u) => { if (gen == null || gen === paintGen) img.src = u; }).catch(() => {});
  }
  // Grid card: srcset/sizes so the browser picks the smallest source that is still sharp.
  // Follows .nu-grid's columns in collection.css: two on phones, then as many 168px columns as fit
  // (never wider than 230px; five of 204px at the 1100px page). Never declare less than what is drawn.
  const GRID_SIZES = '(max-width: 559px) calc(50vw - 19px), (max-width: 1099px) 230px, 204px';
  function paintCard(img, it, gen) {
    Promise.all([CFG.src(it, 'thumb'), CFG.src(it, 'art')]).then(([t, a]) => {
      if (gen !== paintGen) return;
      if (typeof t === 'string' && typeof a === 'string' && t !== a) { img.sizes = GRID_SIZES; img.srcset = t + ' 400w, ' + a + ' 960w'; }
      img.src = t;
    }).catch(() => {});
  }
  const sub = (it) => (it.set ? '1:1 · ' + it.set : (it.rank ? 'Rank ' + fmt(it.rank) : ''));

  function search() {
    if (!items) return;
    const raw = $('nuQ').value.trim(); $('nuClear').hidden = !raw;
    const pool = filter === 'core' ? items.filter((x) => !x.set) : filter === 'one' ? items.filter((x) => x.set) : items;
    let note = '';
    const m = raw.match(/^#?\s*(\d{1,4})$/);
    if (m) {
      const n = parseInt(m[1], 10), d = String(n);
      const exact = pool.filter((x) => x.num === n);
      const rest = exact.length ? [] : pool.filter((x) => x.num && String(x.num).startsWith(d));
      results = exact.concat(rest);
      if (!exact.length) note = (n >= 1 && n <= 2222)
        ? 'Nuddies #' + n + ' is not in the collection on-chain' + (rest.length ? '. Closest numbers:' : '.')
        : 'Nuddies are numbered 1 to 2,222.';
    } else if (raw) {
      const words = raw.toLowerCase().replace(/#/g, ' ').split(/\s+/).filter(Boolean), q = words.join(' ');
      results = pool.filter((x) => words.every((w) => x.hay.includes(w)));
      results.sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || (a.i - b.i));
    } else results = pool;
    shown = PAGE;
    $('nuCount').textContent = note || (raw ? (results.length === 1 ? '1 match' : fmt(results.length) + ' matches')
      : fmt(results.length) + (filter === 'one' ? ' one-of-ones' : ' Nuddies'));
    render(true);
  }
  function render(fresh) {
    const g = $('nuGrid'), n = results.length;
    if (fresh) { g.textContent = ''; paintGen++; }
    const gen = paintGen, from = g.children.length, frag = document.createDocumentFragment();
    results.slice(from, shown).forEach((it, k) => {
      const b = el('button', 'nu-card'); b.type = 'button'; b.dataset.idx = from + k;
      b.setAttribute('aria-label', it.name + (it.given ? ', ' + it.given : ''));
      const im = el('img'); im.alt = ''; im.width = 400; im.height = 400; im.decoding = 'async'; im.loading = 'lazy'; paintCard(im, it, gen);
      const cap = el('span', 'nu-cap'); cap.append(el('span', 'lbl', sub(it)), el('span', 'val', it.name));
      b.append(im, cap); frag.append(b);
    });
    g.append(frag);
    $('nuEmpty').hidden = n > 0;
    $('nuMore').hidden = shown >= n;
    if (shown < n) $('nuMore').textContent = 'Show more · ' + fmt(n - shown) + ' left';
  }

  function open(idx) {
    const it = results[idx]; if (!it) return; cur = idx;
    const img = $('nuArt'); img.removeAttribute('src'); img.alt = it.name;
    const gen = paintGen;
    paint(img, it, 'thumb', gen);                                   // instant, then the full-size art replaces it
    Promise.resolve(CFG.src(it, 'art')).then((u) => { const hi = new Image(); hi.onload = () => { if (cur === idx && gen === paintGen) img.src = u; }; hi.src = u; }).catch(() => {});
    $('nuName').textContent = it.name;
    $('nuGiven').hidden = !it.given; $('nuGiven').textContent = it.given;
    $('nuMeta').textContent = [it.set ? '1:1 · ' + it.set : '', it.rank ? 'Rarity rank ' + fmt(it.rank) : ''].filter(Boolean).join('  ·  ');
    const tr = $('nuTraits'); tr.textContent = ''; tr.hidden = !it.traits.length;
    it.traits.forEach(([k, v]) => { const d = el('div', 'nu-t'); d.append(el('div', 'lbl', k), el('div', 'val', v.replace(TRAIT_CODE, ''))); tr.append(d); });
    $('nuLink').href = 'https://magiceden.us/item-details/' + it.mint;
    $('nuPos').textContent = fmt(idx + 1) + ' / ' + fmt(results.length);
    $('nuPrev').disabled = idx <= 0; $('nuNext').disabled = idx >= results.length - 1;
    if ($('nuSheet').hidden) { lastFocus = document.activeElement; $('nuSheet').hidden = false; header.inert = view.inert = true; $('nuClose').focus(); }
    sheet.querySelector('.nu-card-sheet').scrollTop = 0;
  }
  function shut() { if (sheet.hidden) return; sheet.hidden = true; header.inert = view.inert = false; if (lastFocus && lastFocus.focus) lastFocus.focus(); }

  function mode(which, fromHash) {
    const col = which === 'collection';
    if (!col) shut();
    if (col) scrollTo(0, 0);
    view.hidden = !col;
    under().forEach((n) => { n.inert = col; });
    document.body.classList.toggle('nu-collection', col);
    toggle.setAttribute('aria-pressed', String(col)); toggle.textContent = col ? 'Atelier' : 'Collection';
    // The A / B / C links stay in the collection while it is open.
    document.querySelectorAll('.vsw a').forEach((a) => { a.setAttribute('href', a.getAttribute('href').split('#')[0] + (col ? '#collection' : '')); });
    if (!fromHash) { try { history.replaceState(null, '', col ? '#collection' : location.pathname + location.search); } catch (e) { if (col) location.hash = 'collection'; } }
    if (col) { fit(); if (!items) { $('nuCount').textContent = 'Summoning the collection…'; load().then(search).catch(() => {}); } }
  }
  // While the collection is open the builder underneath ignores its undo and redo keys.
  addEventListener('keydown', (e) => { if (isOpen() && (e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) e.stopImmediatePropagation(); }, true);

  let t;
  $('nuQ').addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 90); });
  $('nuQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); search(); if (results.length === 1) open(0); $('nuQ').blur(); } });
  $('nuClear').addEventListener('click', () => { $('nuQ').value = ''; search(); $('nuQ').focus(); });
  [['nuTabAll', 'all'], ['nuTabCore', 'core'], ['nuTabOne', 'one']].forEach(([id, f]) => $(id).addEventListener('click', () => {
    filter = f; ['nuTabAll', 'nuTabCore', 'nuTabOne'].forEach((x) => $(x).setAttribute('aria-pressed', String(x === id))); search(); }));
  $('nuGrid').addEventListener('click', (e) => { const c = e.target.closest('.nu-card'); if (c) open(+c.dataset.idx); });
  $('nuMore').addEventListener('click', () => { shown += PAGE; render(false); });
  $('nuPrev').addEventListener('click', () => open(cur - 1)); $('nuNext').addEventListener('click', () => open(cur + 1));
  $('nuClose').addEventListener('click', shut); $('nuClose2').addEventListener('click', shut);
  $('nuSheet').addEventListener('click', (e) => { if (e.target === $('nuSheet')) shut(); });
  document.addEventListener('keydown', (e) => { if ($('nuSheet').hidden) return;
    if (e.key === 'Escape') shut(); else if (e.key === 'ArrowLeft' && cur > 0) open(cur - 1); else if (e.key === 'ArrowRight' && cur < results.length - 1) open(cur + 1); });
  toggle.addEventListener('click', () => mode(isOpen() ? 'atelier' : 'collection'));
  addEventListener('hashchange', () => mode(location.hash === '#collection' ? 'collection' : 'atelier', true));
  if (location.hash === '#collection') mode('collection', true);
  window.NuLookup = { get items() { return items; }, get results() { return results; }, mode };
})();

/* Wizard Score Tracker — no dependencies, no build step. All data stays in localStorage. */
'use strict';

(function () {
  // ===========================================================================
  // Constants
  // ===========================================================================
  const STORAGE_KEY = 'wizard-score-tracker:v1';
  const DECK_SIZE = 60; // 52 standard cards + 4 Wizards + 4 Jesters
  const MIN_PLAYERS = 2;
  const MAX_PLAYERS = 8;
  const HISTORY_LIMIT = 100;
  const RECENT_LIMIT = 16;
  // Player colors, assigned by seat in this fixed order. Validated as a categorical palette on the
  // dark chart surface (#181d42): lightness band, chroma, colorblind separation and contrast all pass.
  const COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  const DEFAULT_SETTINGS = { noEvenBids: false, base: 20, perTrick: 10, penalty: 10 };
  // Wizard suits. Each chip also carries a letter so suits never rely on color alone.
  const SUITS = [
    { id: 'giants', letter: 'G', label: 'Giants', color: '#d28e05', ink: '#ffffff' },
    { id: 'dwarves', letter: 'D', label: 'Dwarves', color: '#dc3d3d', ink: '#ffffff' },
    { id: 'humans', letter: 'H', label: 'Humans', color: '#2f6fe0', ink: '#ffffff' },
    { id: 'elves', letter: 'E', label: 'Elves', color: '#26ad5b', ink: '#ffffff' },
  ];
  // The flipped trump card can also be a Wizard (dealer picks a suit) or a Narr/Jester (no trump).
  const TRUMPS = [
    ...SUITS,
    { id: 'wizard', letter: 'W', label: 'Wizard', color: '#e8e6f7', ink: '#1a1840', hint: 'Wizard turned up: the dealer picks the trump suit' },
    { id: 'narr', letter: 'N', label: 'Narr', color: '#59608f', ink: '#ffffff', hint: 'Narr turned up: no trump this round' },
  ];
  // Final full round: every card is dealt, so nothing is turned up.
  const NO_TRUMP = { id: 'none', letter: '–', label: 'No trump', color: 'transparent', ink: 'var(--muted)' };
  const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif";

  const svg = (body) =>
    `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    home: svg('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'),
    back: svg('<path d="M15 18l-6-6 6-6"/>'),
    more: svg('<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>'),
    trash: svg('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>'),
    close: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
    up: svg('<path d="M18 15l-6-6-6 6"/>'),
    down: svg('<path d="M6 9l6 6 6-6"/>'),
  };

  // ===========================================================================
  // Small helpers
  // ===========================================================================
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const sum = (arr) => arr.reduce((a, b) => a + (b ?? 0), 0);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);
  const fmtScore = (n) => (n < 0 ? `−${-n}` : `${n}`);
  const fmtDelta = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
  const fmtDate = (ts) =>
    new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const ordinal = (n) => {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  };
  const joinNames = (names) =>
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
  const trumpById = (id) => TRUMPS.find((t) => t.id === id) || (id === 'none' ? NO_TRUMP : null);
  /** Human-readable trump, e.g. "Wizard → Elves". */
  const trumpText = (id, suitId) => {
    const t = trumpById(id);
    if (!t) return '';
    const s = id === 'wizard' ? trumpById(suitId) : null;
    return s ? `${t.label} → ${s.label}` : t.label;
  };
  const safeColor = (c) => (/^#[0-9a-f]{3,8}$/i.test(c) ? c : COLORS[0]);

  // ===========================================================================
  // Game rules
  // ===========================================================================
  const maxRounds = (playerCount) => Math.floor(DECK_SIZE / Math.max(playerCount, 1));
  const dealerOf = (g, r) => (g.firstDealer + r) % g.players.length;
  /** Player indexes in bidding order for round r: left of the dealer first, dealer last. */
  const bidOrder = (g, r) => {
    const N = g.players.length;
    const d = dealerOf(g, r);
    return range(N).map((k) => (d + 1 + k) % N);
  };
  const scoreFor = (s, bid, took) => (bid === took ? s.base + s.perTrick * took : -s.penalty * Math.abs(bid - took));
  /** When every card is dealt there is nothing left to flip for trump. */
  const isNoTrumpRound = (g, r) => (r + 1) * g.players.length >= DECK_SIZE;

  /** Derive every score from the raw bids/tricks so edits always recalculate cleanly. */
  function tally(g) {
    const totals = g.players.map(() => 0);
    const rows = g.rounds.map((rd) =>
      rd.bids.map((bid, i) => {
        const took = rd.tricks[i];
        const delta = scoreFor(g.settings, bid, took);
        totals[i] += delta;
        return { bid, took, delta, total: totals[i], made: bid === took };
      })
    );
    return { rows, totals };
  }

  /** Competition ranking: ties share a rank (1, 1, 3). */
  const ranksOf = (totals) => totals.map((t) => 1 + totals.filter((o) => o > t).length);

  function standingsList(g) {
    const { totals } = tally(g);
    return g.players.map((p, i) => ({ ...p, i, total: totals[i] })).sort((a, b) => b.total - a.total);
  }

  function leaderText(g) {
    const list = standingsList(g);
    const top = list[0].total;
    const leaders = list.filter((p) => p.total === top);
    return leaders.length > 1
      ? `${joinNames(leaders.map((p) => p.name))} tied at ${fmtScore(top)}`
      : `${leaders[0].name} leads with ${fmtScore(top)}`;
  }

  function playerStats(g) {
    const { rows, totals } = tally(g);
    return g.players.map((p, i) => {
      let made = 0;
      let best = null;
      let streak = 0;
      let bestStreak = 0;
      rows.forEach((row) => {
        const c = row[i];
        if (c.made) {
          made++;
          streak++;
          bestStreak = Math.max(bestStreak, streak);
        } else {
          streak = 0;
        }
        best = best === null ? c.delta : Math.max(best, c.delta);
      });
      return { i, name: p.name, color: p.color, total: totals[i], made, played: rows.length, best: best ?? 0, bestStreak };
    });
  }

  function createGame(players, firstDealer, totalRounds, settings) {
    const g = {
      id: uid(),
      createdAt: Date.now(),
      finishedAt: null,
      players: players.map((p, i) => ({ name: p.name, color: COLORS[i % COLORS.length] })),
      firstDealer,
      totalRounds,
      settings: { ...DEFAULT_SETTINGS, ...settings },
      rounds: [],
      draft: null,
    };
    g.draft = newDraft(g);
    return g;
  }

  /** The round currently being entered. `active` is the player the number pad is for (-1 = none). */
  function newDraft(g) {
    const N = g.players.length;
    const r = g.rounds.length;
    return {
      phase: 'bid',
      bids: Array(N).fill(null),
      tricks: Array(N).fill(null),
      trump: isNoTrumpRound(g, r) ? 'none' : null,
      trumpSuit: null, // suit the dealer picked when a Wizard was turned up
      active: bidOrder(g, r)[0],
      auto: null, // index of a player whose tricks were filled in automatically
    };
  }

  const draftKey = (d) => (d.phase === 'bid' ? 'bids' : 'tricks');

  /** With "no even bids", the bid the dealer may not make (or null if unrestricted right now). */
  function forbiddenBid(g) {
    if (!g.settings.noEvenBids || !g.draft) return null;
    const r = g.rounds.length;
    const n = r + 1;
    const dealer = dealerOf(g, r);
    const others = g.draft.bids.filter((_, i) => i !== dealer);
    if (others.some((b) => b === null)) return null;
    const f = n - sum(others);
    return f >= 0 && f <= n ? f : null;
  }

  function nextEmpty(g, from) {
    const d = g.draft;
    const key = draftKey(d);
    const order = bidOrder(g, g.rounds.length);
    const start = order.indexOf(from);
    for (let k = 1; k <= order.length; k++) {
      const i = order[(start + k) % order.length];
      if (d[key][i] === null) return i;
    }
    return -1;
  }

  /** Once all but one player's tricks are in, the last one is whatever is left. */
  function autoFillLast(g) {
    const d = g.draft;
    const n = g.rounds.length + 1;
    const empty = range(d.tricks.length).filter((i) => d.tricks[i] === null);
    if (empty.length !== 1) return;
    const rem = n - sum(d.tricks);
    if (rem < 0 || rem > n) return;
    d.tricks[empty[0]] = rem;
    d.auto = empty[0];
    d.active = -1;
  }

  function enterValue(v) {
    const g = store.current;
    const d = g && g.draft;
    if (!d || d.active < 0) return;
    if (d.phase === 'bid' && d.active === dealerOf(g, g.rounds.length) && forbiddenBid(g) === v) {
      toast(`No even bids: the dealer can't bid ${v}`);
      return;
    }
    const key = draftKey(d);
    d[key][d.active] = v;
    if (key === 'tricks' && d.auto !== null) {
      // An auto-filled value is only a guess; re-derive it when someone else changes.
      if (d.auto !== d.active) d.tricks[d.auto] = null;
      d.auto = null;
    }
    d.active = nextEmpty(g, d.active);
    if (key === 'tricks') autoFillLast(g);
  }

  function clearActiveValue() {
    const d = store.current && store.current.draft;
    if (!d || d.active < 0) return;
    d[draftKey(d)][d.active] = null;
    if (d.auto === d.active) d.auto = null;
  }

  function moveActive(g, dir) {
    const d = g.draft;
    const order = bidOrder(g, g.rounds.length);
    const pos = order.indexOf(d.active);
    const next = pos < 0 ? (dir > 0 ? 0 : order.length - 1) : (pos + dir + order.length) % order.length;
    d.active = order[next];
  }

  function startPlay() {
    const g = store.current;
    const d = g.draft;
    if (d.bids.some((b) => b === null)) return;
    if (g.settings.noEvenBids && sum(d.bids) === g.rounds.length + 1) return;
    d.phase = 'tricks';
    d.auto = null;
    d.active = d.tricks.every((t) => t !== null) ? -1 : nextEmpty(g, -1);
    window.scrollTo({ top: 0 });
  }

  function finishRound() {
    const g = store.current;
    const d = g.draft;
    const n = g.rounds.length + 1;
    if (d.tricks.some((t) => t === null) || sum(d.tricks) !== n) return;
    g.rounds.push({ bids: [...d.bids], tricks: [...d.tricks], trump: d.trump, trumpSuit: d.trump === 'wizard' ? d.trumpSuit ?? null : null });
    if (g.rounds.length >= g.totalRounds) {
      g.finishedAt = Date.now();
      g.draft = null;
      ui.tab = 'round';
      toast(`Game over — ${leaderText(g).replace(' leads with', ' wins with').replace(' tied at', ' tie at')}`);
    } else {
      g.draft = newDraft(g);
      toast(`Round ${n} scored · ${leaderText(g)}`);
    }
    window.scrollTo({ top: 0 });
  }

  function undoLastRound() {
    const g = store.current;
    const last = g.rounds.pop();
    g.finishedAt = null;
    g.draft = {
      phase: 'tricks',
      bids: [...last.bids],
      tricks: [...last.tricks],
      trump: last.trump ?? null,
      trumpSuit: last.trumpSuit ?? null,
      active: -1,
      auto: null,
    };
  }

  // ===========================================================================
  // Storage
  // ===========================================================================
  const validGame = (g) =>
    !!g && Array.isArray(g.players) && g.players.length >= MIN_PLAYERS && Array.isArray(g.rounds) && !!g.settings;

  /**
   * Bring saved games up to date: colors always follow seat order (this also upgrades the older
   * palette), and a round in progress drops trump values from the old card-suit version.
   */
  function recolor(g) {
    g.players.forEach((p, i) => (p.color = COLORS[i % COLORS.length]));
    if (g.draft && !trumpById(g.draft.trump)) g.draft.trump = null;
    if (g.draft && !SUITS.some((s) => s.id === g.draft.trumpSuit)) g.draft.trumpSuit = null;
    return g;
  }

  function load() {
    const empty = { current: null, history: [], recentNames: [] };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return empty;
      const data = JSON.parse(raw);
      const current = validGame(data.current) ? recolor(data.current) : null;
      if (current && !current.finishedAt && !current.draft) current.draft = newDraft(current);
      return {
        current,
        history: Array.isArray(data.history) ? data.history.filter((h) => validGame(h) && h.finishedAt).map(recolor) : [],
        recentNames: Array.isArray(data.recentNames) ? data.recentNames.filter((n) => typeof n === 'string') : [],
      };
    } catch (err) {
      console.warn('Could not load saved games', err);
      return empty;
    }
  }

  let saveWarned = false;
  function persist() {
    const g = store.current;
    if (g) {
      // Finished games live in history; unfinished ones don't.
      store.history = store.history.filter((h) => h.id !== g.id);
      if (g.finishedAt) store.history.push(g);
    }
    store.history.sort((a, b) => b.finishedAt - a.finishedAt);
    if (store.history.length > HISTORY_LIMIT) store.history.length = HISTORY_LIMIT;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, ...store }));
    } catch (err) {
      console.warn('Could not save', err);
      if (!saveWarned) {
        saveWarned = true;
        toast("Heads up: this browser isn't saving data");
      }
    }
  }

  function rememberNames(names) {
    const seen = new Set();
    store.recentNames = [...names, ...store.recentNames]
      .filter((n) => {
        const k = n.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, RECENT_LIMIT);
  }

  const hasUnfinished = () => !!(store.current && !store.current.finishedAt);
  const findGame = (id) =>
    store.current && store.current.id === id ? store.current : store.history.find((h) => h.id === id) || null;

  // ===========================================================================
  // State
  // ===========================================================================
  const store = load();
  const ui = {
    view: hasUnfinished() ? 'game' : 'home', // home | setup | game | past
    tab: 'round', // round | scores
    setup: null,
    pastId: null,
    modal: null,
    focusAfter: null,
  };

  // ===========================================================================
  // Setup screen state
  // ===========================================================================
  function blankSetup() {
    const rows = [];
    for (let i = 0; i < 3; i++) rows.push({ name: '' });
    return { rows, dealer: 0, rounds: null, settings: { ...DEFAULT_SETTINGS }, showScoring: false, error: '' };
  }

  function setupFromGame(g) {
    const N = g.players.length;
    return {
      rows: g.players.map((p) => ({ name: p.name })),
      dealer: (g.firstDealer + 1) % N,
      rounds: g.totalRounds >= maxRounds(N) ? null : g.totalRounds,
      settings: { ...g.settings },
      showScoring: false,
      error: '',
    };
  }

  const namedRows = (s) => s.rows.filter((r) => r.name.trim());
  /** The color a setup row will get in the game: seat order among named rows (blank rows are skipped). */
  const setupDotColor = (s, i) =>
    s.rows[i].name.trim() ? COLORS[s.rows.slice(0, i).filter((r) => r.name.trim()).length % COLORS.length] : 'var(--border)';
  const setupCount = (s) => Math.max(MIN_PLAYERS, namedRows(s).length);

  function buildGameFromSetup(s) {
    const players = s.rows.map((r, i) => ({ name: r.name.trim(), row: i })).filter((p) => p.name);
    if (players.length < MIN_PLAYERS) return 'Add at least 2 players.';
    if (players.length > MAX_PLAYERS) return `Wizard supports up to ${MAX_PLAYERS} players here.`;
    const lower = players.map((p) => p.name.toLowerCase());
    if (new Set(lower).size !== lower.length) return 'Each player needs a different name.';
    let firstDealer = players.findIndex((p) => p.row === s.dealer);
    if (firstDealer < 0) firstDealer = 0;
    const max = maxRounds(players.length);
    const totalRounds = clamp(s.rounds ?? max, 1, max);
    return createGame(players, firstDealer, totalRounds, s.settings);
  }

  function beginGame(g) {
    store.current = g;
    rememberNames(g.players.map((p) => p.name));
    ui.view = 'game';
    ui.tab = 'round';
    ui.setup = null;
    window.scrollTo({ top: 0 });
  }

  function goSetup(fromGame) {
    ui.setup = fromGame ? setupFromGame(fromGame) : blankSetup();
    ui.view = 'setup';
    window.scrollTo({ top: 0 });
  }

  function ask(opts) {
    ui.modal = { type: 'confirm', ...opts };
  }

  // ===========================================================================
  // Shared UI pieces
  // ===========================================================================
  function stepper(action, key, val, min, max, step = 1, extra = '') {
    return `
      <div class="stepper">
        <button class="icon-btn sm" data-action="${action}" data-key="${key}" data-d="${-step}" ${extra} ${val <= min ? 'disabled' : ''} aria-label="Decrease">−</button>
        <output>${val}</output>
        <button class="icon-btn sm" data-action="${action}" data-key="${key}" data-d="${step}" ${extra} ${val >= max ? 'disabled' : ''} aria-label="Increase">+</button>
      </div>`;
  }

  function switchRow(action, key, on, label, desc) {
    return `
      <div class="field">
        <div class="field-text"><div class="field-label">${label}</div><div class="muted small">${desc}</div></div>
        <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-action="${action}" data-key="${key}"></button>
      </div>`;
  }

  function scoringFields(action, st) {
    const row = (key, label, desc) => `
      <div class="field">
        <div class="field-text"><div class="field-label">${label}</div><div class="muted small">${desc}</div></div>
        ${stepper(action, key, st[key], 0, 100, 5)}
      </div>`;
    return (
      row('base', 'Exact-bid bonus', 'Points for hitting your bid exactly') +
      row('perTrick', 'Per trick won', 'Added per trick when your bid is exact') +
      row('penalty', 'Penalty per trick off', 'Lost for each trick over or under')
    );
  }

  const isDefaultScoring = (s) =>
    s.base === DEFAULT_SETTINGS.base && s.perTrick === DEFAULT_SETTINGS.perTrick && s.penalty === DEFAULT_SETTINGS.penalty;
  const scoringSummary = (s) => `${s.base} + ${s.perTrick}/trick · −${s.penalty}/trick off`;

  function trumpChips(list, selected, action, label, small = false) {
    return `
      <div class="trumps" role="group" aria-label="${label}">
        ${list
          .map((t) => {
            const on = selected === t.id;
            return `<button class="trump ${small ? 'sm' : ''} ${on ? 'on' : ''} ${selected && !on ? 'dim' : ''}"
              style="--tc:${t.color};--ti:${t.ink}" data-action="${action}" data-id="${t.id}"
              aria-pressed="${on}" title="${t.hint || t.label}" aria-label="${t.label}">${t.letter}</button>`;
          })
          .join('')}
      </div>`;
  }

  /**
   * Trump picker: the four suits plus W (Wizard) and N (Narr). Picking W reveals a second row
   * for the suit the dealer chose. Returns the main row and the optional follow-up row separately.
   */
  function trumpPicker(trump, trumpSuit, action, suitAction) {
    return {
      main: trumpChips(TRUMPS, trump, action, 'Trump'),
      sub:
        trump === 'wizard'
          ? `<div class="trump-sub">
              <span class="muted small">Dealer chose</span>
              ${trumpChips(SUITS, trumpSuit, suitAction, 'Suit the dealer chose', true)}
            </div>`
          : '',
    };
  }

  /** Small read-only trump chip for the scoreboard. A Wizard takes the color of the suit the dealer chose. */
  function miniTrump(id, suitId) {
    const t = trumpById(id);
    if (!t) return '';
    const s = id === 'wizard' ? trumpById(suitId) : null;
    const look = s || t;
    return `<span class="mini-trump ${id === 'none' ? 'none' : ''}" style="--tc:${look.color};--ti:${look.ink}"
      title="${esc(trumpText(id, suitId))}" aria-label="Trump: ${esc(trumpText(id, suitId))}">${t.letter}</span>`;
  }

  function scoreChips(g) {
    const list = standingsList(g);
    const top = list[0].total;
    const anyRounds = g.rounds.length > 0;
    return `<div class="chips">${list
      .map(
        (p) => `<span class="score-chip ${anyRounds && p.total === top ? 'lead' : ''}"><i class="dot" style="--c:${safeColor(p.color)}"></i>${esc(p.name)} <b>${fmtScore(p.total)}</b></span>`
      )
      .join('')}</div>`;
  }

  // ===========================================================================
  // Views
  // ===========================================================================
  function renderHome() {
    const g = hasUnfinished() ? store.current : null;
    const past = store.history;
    return `
      <header class="hero">
        <div class="logo" aria-hidden="true">✦</div>
        <h1>Wizard Score Tracker</h1>
        <p class="muted">Bids, tricks and points for every round.</p>
      </header>
      ${
        g
          ? `<section class="card resume">
              <div class="resume-head">
                <span class="pill live">In progress</span>
                <span class="muted small">Round ${g.rounds.length + 1} of ${g.totalRounds}</span>
              </div>
              ${scoreChips(g)}
              <button class="btn primary block lg" data-action="resume">Resume game</button>
            </section>`
          : ''
      }
      <div class="stack">
        <button class="btn ${g ? '' : 'primary'} block lg" data-action="new-game">${g ? 'Start a new game' : 'New game'}</button>
        <button class="btn ghost block" data-action="help">How it works</button>
      </div>
      ${
        past.length
          ? `<section class="section">
              <div class="section-head"><h2>Past games</h2><button class="link danger" data-action="clear-history">Clear all</button></div>
              <div class="stack">
                ${past
                  .map(
                    (h) => `<button class="card past-item" data-action="open-past" data-id="${esc(h.id)}">
                      <div class="past-top"><span>${esc(fmtDate(h.finishedAt))}</span><span class="muted small">${plural(h.rounds.length, 'round')}</span></div>
                      ${scoreChips(h)}
                    </button>`
                  )
                  .join('')}
              </div>
            </section>`
          : ''
      }`;
  }

  function setupRoundsHTML(s) {
    const count = setupCount(s);
    const max = maxRounds(count);
    const val = clamp(s.rounds ?? max, 1, max);
    return `
      <div class="field">
        <div class="field-text">
          <div class="field-label">Rounds</div>
          <div class="muted small">${val === max ? `Full game for ${count} players` : `Shortened game (full game is ${max})`}</div>
        </div>
        ${stepper('setup-step', 'rounds', val, 1, max)}
      </div>`;
  }

  function setupRecentHTML(s) {
    const used = new Set(s.rows.map((r) => r.name.trim().toLowerCase()).filter(Boolean));
    const names = store.recentNames.filter((n) => !used.has(n.toLowerCase()));
    if (!names.length) return '';
    return `
      <div class="recent">
        <span class="muted small">Recent</span>
        ${names.map((n) => `<button class="chip" data-action="setup-recent" data-name="${esc(n)}">+ ${esc(n)}</button>`).join('')}
      </div>`;
  }

  function renderSetup() {
    const s = ui.setup;
    const last = s.rows.length - 1;
    const rows = s.rows
      .map(
        (row, i) => `
        <div class="setup-row">
          <span class="dot" style="--c:${setupDotColor(s, i)}"></span>
          <input class="input" type="text" value="${esc(row.name)}" placeholder="Player ${i + 1}" maxlength="20"
            data-field="name" data-i="${i}" autocomplete="off" autocapitalize="words" spellcheck="false"
            enterkeyhint="${i < last ? 'next' : 'done'}" aria-label="Player ${i + 1} name">
          <button class="dealer-btn ${s.dealer === i ? 'on' : ''}" data-action="setup-dealer" data-i="${i}"
            aria-pressed="${s.dealer === i}" title="Deals first" aria-label="Deals first">D</button>
          <button class="icon-btn sm" data-action="setup-move" data-i="${i}" data-d="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${ICON.up}</button>
          <button class="icon-btn sm" data-action="setup-move" data-i="${i}" data-d="1" ${i === last ? 'disabled' : ''} aria-label="Move down">${ICON.down}</button>
          <button class="icon-btn sm" data-action="setup-remove" data-i="${i}" ${s.rows.length <= MIN_PLAYERS ? 'disabled' : ''} aria-label="Remove player">${ICON.close}</button>
        </div>`
      )
      .join('');

    return `
      <header class="topbar">
        <button class="icon-btn" data-action="home" aria-label="Back" title="Back">${ICON.back}</button>
        <div class="topbar-title">New game</div>
        <span class="icon-spacer"></span>
      </header>

      <section class="card">
        <div class="card-head">
          <h2>Players</h2>
          <span class="muted small">Seating order · <b class="d-legend">D</b> deals first</span>
        </div>
        <div class="setup-rows">${rows}</div>
        <div class="row-btns">
          <button class="btn ghost grow" data-action="setup-add" ${s.rows.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Add player</button>
          <button class="btn ghost" data-action="setup-random-dealer">Random dealer</button>
        </div>
        <div id="recent-box">${setupRecentHTML(s)}</div>
      </section>

      <section class="card">
        <h2>Rules</h2>
        <div id="rounds-box">${setupRoundsHTML(s)}</div>
        ${switchRow('setup-toggle', 'noEvenBids', s.settings.noEvenBids, 'No even bids',
          "Total bids can't equal the cards dealt, so someone always misses. Restricts the dealer, who bids last.")}
        <div class="field">
          <div class="field-text">
            <div class="field-label">Scoring</div>
            <div class="muted small">${isDefaultScoring(s.settings) ? 'Standard: ' : 'Custom: '}${scoringSummary(s.settings)}</div>
          </div>
          <button class="btn ghost sm" data-action="setup-toggle-scoring" aria-expanded="${s.showScoring}">${s.showScoring ? 'Done' : 'Change'}</button>
        </div>
        ${s.showScoring ? `<div class="sub-fields">${scoringFields('setup-step', s.settings)}</div>` : ''}
      </section>

      ${s.error ? `<p class="error" role="alert">${esc(s.error)}</p>` : ''}
      <div class="dock">
        <button class="btn primary block lg" data-action="start-game">Start game</button>
      </div>`;
  }

  function renderGame() {
    const g = store.current;
    const finished = !!g.finishedAt;
    const title = finished
      ? 'Final results'
      : `Round ${g.rounds.length + 1} <span class="muted">/ ${g.totalRounds}</span>`;
    const body =
      ui.tab === 'scores'
        ? renderScoreboard(g, { editable: true })
        : ui.tab === 'graph'
          ? renderGraph(g, {})
          : finished
            ? renderResults(g, {})
            : renderRound(g);
    const tab = (id, label, on) =>
      `<button class="tab ${on ? 'on' : ''}" role="tab" aria-selected="${on}" data-action="tab" data-tab="${id}">${label}</button>`;
    const onRound = ui.tab !== 'scores' && ui.tab !== 'graph';
    return `
      <header class="topbar">
        <button class="icon-btn" data-action="home" aria-label="Home" title="Home">${ICON.home}</button>
        <div class="topbar-title">${title}</div>
        <button class="icon-btn" data-action="menu" aria-label="Game menu" title="Menu">${ICON.more}</button>
      </header>
      <nav class="tabs" role="tablist">
        ${tab('round', finished ? 'Results' : 'Round', onRound)}
        ${tab('scores', 'Scoreboard', ui.tab === 'scores')}
        ${tab('graph', 'Graph', ui.tab === 'graph')}
      </nav>
      ${body}`;
  }

  function renderRound(g) {
    const d = g.draft;
    const r = g.rounds.length;
    const n = r + 1;
    const dealer = dealerOf(g, r);
    const order = bidOrder(g, r);
    const { totals } = tally(g);
    const ranks = ranksOf(totals);
    const isBid = d.phase === 'bid';
    const bidSum = sum(d.bids);
    const tookSum = sum(d.tricks);
    const missingBids = d.bids.filter((b) => b === null).length;
    const missingTricks = d.tricks.filter((t) => t === null).length;
    const evenViolation = g.settings.noEvenBids && missingBids === 0 && bidSum === n;
    const forbidden = forbiddenBid(g);
    const noTrump = isNoTrumpRound(g, r);
    const picker = trumpPicker(d.trump, d.trumpSuit, 'trump', 'trump-suit');

    // --- Round info
    const info = `
      <section class="card round-info">
        <div class="ri-top">
          <div class="cards-badge" aria-label="${plural(n, 'card')} each"><b>${n}</b><small>${n === 1 ? 'card' : 'cards'}</small></div>
          <div class="ri-text">
            <div>Dealer: <b>${esc(g.players[dealer].name)}</b></div>
            <div class="muted small">${esc(g.players[order[0]].name)} bids first and leads</div>
          </div>
        </div>
        ${noTrump
          ? '<div class="ri-trump"><span class="muted small">Trump</span><span class="pill">None · every card is dealt</span></div>'
          : `<div class="ri-trump">
              <div class="trump-caption"><span class="muted small">Trump</span><b class="small">${trumpById(d.trump) ? esc(trumpById(d.trump).label) : '&nbsp;'}</b></div>
              ${picker.main}
            </div>
            ${picker.sub}`}
      </section>`;

    // --- Players
    const rows = order
      .map((i) => {
        const p = g.players[i];
        const bid = d.bids[i];
        const took = d.tricks[i];
        const delta = !isBid && bid !== null && took !== null ? scoreFor(g.settings, bid, took) : null;
        const cls = [
          d.active === i ? 'active' : '',
          delta === null ? '' : bid === took ? 'made' : 'missed',
          evenViolation && i === dealer ? 'invalid' : '',
        ].join(' ');
        const leader = r > 0 && ranks[i] === 1;
        return `
          <button class="prow ${cls}" data-action="select" data-i="${i}" style="--c:${safeColor(p.color)}" aria-pressed="${d.active === i}">
            <span class="prow-name">
              <span class="nm">${esc(p.name)}</span>
              ${i === dealer ? '<span class="badge">Dealer</span>' : ''}
            </span>
            <span class="stat ${isBid ? 'big' : ''}"><small>Bid</small><b>${bid ?? '–'}</b></span>
            ${isBid ? '' : `<span class="stat big took"><small>Took${d.auto === i ? ' <i class="auto">auto</i>' : ''}</small><b>${took ?? '–'}</b></span>`}
            <span class="stat score" ${delta !== null ? `title="${fmtScore(totals[i])} before this round"` : ''}>
              ${delta !== null ? `<small class="delta ${delta >= 0 ? 'pos' : 'neg'}">${fmtDelta(delta)}</small>` : `<small>${leader ? '★ ' : ''}Total</small>`}
              <b class="${delta !== null ? 'projected' : ''}">${fmtScore(totals[i] + (delta ?? 0))}</b>
            </span>
          </button>`;
      })
      .join('');

    // --- Running summary
    let summary;
    if (isBid) {
      const diff = bidSum - n;
      const status = missingBids
        ? `<span class="muted">${plural(missingBids, 'bid')} to go</span>`
        : evenViolation
          ? `<span class="bad">No even bids — ${esc(g.players[dealer].name)} can't bid ${d.bids[dealer]}</span>`
          : diff > 0
            ? `<span class="warn">Overbid by ${diff}</span>`
            : diff < 0
              ? `<span class="info">Underbid by ${-diff}</span>`
              : '<span class="good">Bids match the tricks</span>';
      summary = `<div class="summary"><span>Bids <b>${bidSum}</b> for ${plural(n, 'trick')}</span>${status}</div>`;
    } else {
      const left = n - tookSum;
      const status =
        left < 0
          ? `<span class="bad">${plural(-left, 'trick')} too many</span>`
          : missingTricks === 0 && left === 0
            ? '<span class="good">All tricks counted ✓</span>'
            : missingTricks === 0
              ? `<span class="bad">${plural(left, 'trick')} missing</span>`
              : `<span class="muted">${plural(left, 'trick')} left to assign</span>`;
      summary = `<div class="summary"><span>Tricks <b>${tookSum}</b> of ${n}</span>${status}</div>`;
    }

    // --- Number pad for the active player
    let pad = '';
    if (d.active >= 0) {
      const key = draftKey(d);
      const cur = d[key][d.active];
      const p = g.players[d.active];
      const maxPossible = n - (tookSum - (d.tricks[d.active] ?? 0));
      const vals = range(n + 1);
      const cols = vals.length <= 7 ? vals.length : Math.ceil(vals.length / Math.ceil(vals.length / 7));
      const restricted = isBid && d.active === dealer && forbidden !== null;
      pad = `
        <div class="pad" style="--cols:${cols}">
          <div class="pad-label">
            ${isBid ? 'Bid for' : 'Tricks won by'} <span class="pad-name"><i class="dot" style="--c:${safeColor(p.color)}"></i><b>${esc(p.name)}</b></span>
            ${isBid ? '' : `<span class="muted">· bid ${d.bids[d.active]}</span>`}
          </div>
          <div class="pad-grid">
            ${vals
              .map((v) => {
                const c = [
                  cur === v ? 'sel' : '',
                  !isBid && d.bids[d.active] === v ? 'hint' : '',
                  !isBid && v > maxPossible ? 'dim' : '',
                ].join(' ');
                const off = restricted && v === forbidden;
                return `<button class="${c}" data-action="pad" data-v="${v}" ${off ? 'disabled aria-label="' + v + ' (not allowed)"' : ''}>${v}</button>`;
              })
              .join('')}
          </div>
          ${restricted ? `<div class="pad-note">No even bids: the dealer can't bid ${forbidden}</div>` : ''}
          ${!isBid ? '<div class="pad-legend"><i class="ring"></i> = their bid</div>' : ''}
        </div>`;
    }

    // --- Primary actions
    const canPlay = missingBids === 0 && !evenViolation;
    const canScore = missingTricks === 0 && tookSum === n;
    const isLast = n >= g.totalRounds;
    const actions = isBid
      ? `<button class="btn primary block lg" data-action="start-play" data-primary ${canPlay ? '' : 'disabled'}>
          ${canPlay ? 'Bids are in — play the round' : missingBids ? `Waiting for ${plural(missingBids, 'bid')}` : "Change the dealer's bid"}
        </button>`
      : `<div class="row-btns">
          <button class="btn" data-action="back-to-bids">← Bids</button>
          <button class="btn primary lg grow" data-action="finish-round" data-primary ${canScore ? '' : 'disabled'}>
            ${isLast ? 'Finish game' : 'Score round'} ✓
          </button>
        </div>`;

    return `
      ${info}
      <div class="steps" aria-label="Round progress">
        <span class="step ${isBid ? 'on' : 'done'}">1 · Bids${isBid ? '' : ' ✓'}</span>
        <span class="step ${isBid ? '' : 'on'}">2 · Tricks won</span>
      </div>
      <div class="plist">${rows}</div>
      ${summary}
      <div class="dock">${pad}${actions}</div>`;
  }

  function renderScoreboard(g, { editable }) {
    const { rows, totals } = tally(g);
    const ranks = ranksOf(totals);
    const hasRounds = rows.length > 0;
    const head = g.players
      .map(
        (p, i) => `
        <th class="ph" style="--c:${safeColor(p.color)}" scope="col">
          <div class="ph-name">${esc(p.name)}</div>
          <div class="ph-total ${hasRounds && ranks[i] === 1 ? 'lead' : ''}">${fmtScore(totals[i])}</div>
          <div class="ph-rank">${hasRounds ? ordinal(ranks[i]) : '&nbsp;'}</div>
        </th>`
      )
      .join('');

    const body = rows
      .map((row, r) => {
        const rd = g.rounds[r];
        return `
        <tr class="${editable ? 'editable' : ''}" ${editable ? `data-action="edit-round" data-r="${r}" title="Edit round ${r + 1}"` : ''}>
          <th class="rd" scope="row"><div>${r + 1}</div>${miniTrump(rd.trump, rd.trumpSuit)}</th>
          ${row
            .map(
              (c) => `
            <td class="${c.made ? 'made' : 'missed'}">
              <div class="c-total">${fmtScore(c.total)}</div>
              <div class="c-sub"><span class="c-bt">${c.bid}/${c.took}</span> <span class="c-delta">${fmtDelta(c.delta)}</span></div>
            </td>`
            )
            .join('')}
        </tr>`;
      })
      .join('');

    let live = '';
    if (g.draft) {
      const d = g.draft;
      live = `
        <tr class="live" ${editable ? 'data-action="tab" data-tab="round" title="Go to the current round"' : ''}>
          <th class="rd" scope="row"><div>${rows.length + 1}</div><div class="rd-trump">now</div></th>
          ${g.players
            .map((_, i) => `<td><div class="c-sub">${d.bids[i] === null ? '–' : `bid ${d.bids[i]}`}${d.phase === 'tricks' && d.tricks[i] !== null ? ` · took ${d.tricks[i]}` : ''}</div></td>`)
            .join('')}
        </tr>`;
    }

    const remaining = g.totalRounds - rows.length - (g.draft ? 1 : 0);
    const notes = [];
    if (editable && hasRounds) notes.push('Tap a round to fix it.');
    notes.push('Cells show total, bid/took and points.');
    if (!g.finishedAt && remaining > 0) notes.push(`${plural(remaining, 'more round')} after this one.`);

    return `
      <div class="table-wrap">
        <table class="sb">
          <thead><tr><th class="rd corner" scope="col">Rd</th>${head}</tr></thead>
          <tbody>${body}${live}</tbody>
        </table>
      </div>
      ${!hasRounds && !g.draft ? '<p class="muted center">No rounds played.</p>' : ''}
      <p class="muted small center sb-note">${notes.join(' ')}</p>`;
  }

  function renderResults(g, { past = false }) {
    const stats = playerStats(g);
    const ranks = ranksOf(stats.map((s) => s.total));
    const sorted = [...stats].sort((a, b) => b.total - a.total);
    const top = sorted[0].total;
    const winners = sorted.filter((s) => s.total === top);
    const endedEarly = g.rounds.length < g.totalRounds;
    const title = !g.rounds.length
      ? 'No rounds played'
      : winners.length > 1
        ? `${joinNames(winners.map((w) => w.name))} tie!`
        : `${winners[0].name} wins!`;

    return `
      <section class="card winner">
        <div class="trophy" aria-hidden="true">🏆</div>
        <h2>${esc(title)}</h2>
        <p class="muted">${fmtScore(top)} points · ${plural(g.rounds.length, 'round')}${endedEarly ? ' (ended early)' : ''}</p>
      </section>
      <ol class="standings">
        ${sorted
          .map(
            (s) => `
          <li style="--c:${safeColor(s.color)}">
            <span class="rank ${ranks[s.i] === 1 ? 'first' : ''}">${ordinal(ranks[s.i])}</span>
            <div class="st-main">
              <div class="st-name">${esc(s.name)}</div>
              <div class="muted small st-stats">
                <span>Made ${s.made}/${s.played} bids (${s.played ? Math.round((100 * s.made) / s.played) : 0}%)</span>
                <span>Best round ${fmtDelta(s.best)}</span>
                <span>Best streak ${s.bestStreak}</span>
              </div>
            </div>
            <div class="st-total">${fmtScore(s.total)}</div>
          </li>`
          )
          .join('')}
      </ol>
      <div class="stack">
        <button class="btn primary block lg" data-action="rematch" data-id="${esc(g.id)}">Rematch</button>
        <div class="row-btns">
          <button class="btn grow" data-action="new-game" data-from="${esc(g.id)}">Change players</button>
          <button class="btn grow" data-action="share" data-id="${esc(g.id)}">Share results</button>
        </div>
        ${past ? '' : '<button class="btn ghost block" data-action="undo-round">Reopen last round to fix a mistake</button>'}
      </div>`;
  }

  function renderPast() {
    const g = store.history.find((h) => h.id === ui.pastId);
    if (!g) {
      ui.view = 'home';
      return renderHome();
    }
    return `
      <header class="topbar">
        <button class="icon-btn" data-action="home" aria-label="Back" title="Back">${ICON.back}</button>
        <div class="topbar-title small-title">${esc(fmtDate(g.finishedAt))}</div>
        <button class="icon-btn" data-action="delete-past" data-id="${esc(g.id)}" aria-label="Delete game" title="Delete game">${ICON.trash}</button>
      </header>
      ${renderResults(g, { past: true })}
      ${renderGraph(g, { past: true })}
      <h2 class="section-title">Scoreboard</h2>
      ${renderScoreboard(g, { editable: false })}`;
  }

  // ===========================================================================
  // Graph: each player's running total after every round
  // ===========================================================================
  const canHover = () => !!(window.matchMedia && window.matchMedia('(hover: hover)').matches);

  /** Card shell; the SVG itself is built by mountChart() once the container has a measurable width. */
  function renderGraph(g, { past = false }) {
    const R = g.rounds.length;
    return `
      <section class="card chart-card">
        <div class="chart-head">
          <h2>Points by round</h2>
          ${R ? `<span class="muted small">${canHover() ? 'Hover' : 'Tap or drag'} to see a round</span>` : ''}
        </div>
        <div class="chart-mount" data-chart data-id="${esc(g.id)}"></div>
        ${
          R
            ? `<p class="muted small center chart-note">${
                past
                  ? 'Exact numbers are in the scoreboard below.'
                  : 'Exact numbers are on the <button class="link" data-action="tab" data-tab="scores">Scoreboard</button>.'
              }</p>`
            : ''
        }
      </section>`;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  // Chart chrome stepped for the #181d42 card surface: hairline grid one step off the surface,
  // a stronger zero baseline, secondary ink for ticks.
  const CHART = { surface: '#181d42', grid: '#272e60', baseline: '#4b5394', crosshair: '#9aa1cf' };
  let chartPick = { id: null, round: null }; // inspected round; survives re-renders and resizes
  let measureCtx = null;

  function textWidth(str, font) {
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    measureCtx.font = font;
    return measureCtx.measureText(str).width;
  }
  function svgEl(tag, attrs, parent) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(el);
    return el;
  }
  function htmlEl(tag, cls, parent, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text; // names are user input: never via innerHTML
    if (parent) parent.appendChild(el);
    return el;
  }
  function niceStep(span, target) {
    const raw = span / target;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  }
  const truncate = (str, n) => (str.length > n ? `${str.slice(0, n - 1)}…` : str);

  function mountCharts() {
    $app.querySelectorAll('[data-chart]').forEach((el) => {
      const g = findGame(el.dataset.id);
      if (g) mountChart(el, g);
    });
  }

  function mountChart(el, g) {
    el.replaceChildren();
    const { rows } = tally(g);
    const R = rows.length;
    if (!R) {
      htmlEl('p', 'muted center chart-empty', el, 'The graph appears once the first round is scored.');
      return;
    }
    const series = g.players.map((p, i) => ({
      name: p.name,
      color: safeColor(p.color),
      values: [0, ...rows.map((row) => row[i].total)], // index 0 = start of the game
      deltas: [0, ...rows.map((row) => row[i].delta)],
    }));

    // Legend: line key + name + current total, ordered by standing (each color stays with its player).
    const legend = htmlEl('ul', 'legend', el);
    legend.setAttribute('aria-label', 'Players and current totals');
    [...series]
      .sort((a, b) => b.values[R] - a.values[R])
      .forEach((s) => {
        const li = htmlEl('li', '', legend);
        htmlEl('span', 'line-key', li).style.setProperty('--c', s.color);
        htmlEl('span', 'legend-name', li, s.name);
        htmlEl('b', 'legend-val', li, fmtScore(s.values[R]));
      });

    // --- Scales
    const W = Math.max(260, Math.floor(el.clientWidth));
    const plotH = clamp(Math.round(W * 0.58), 190, 340);
    const top = 12;
    const bottom = 28; // x-axis band is part of the chart height
    const all = series.flatMap((s) => s.values);
    let lo = Math.min(0, ...all);
    let hi = Math.max(0, ...all);
    if (hi === lo) hi = lo + 10;
    const step = niceStep(hi - lo, 5);
    lo = Math.floor(lo / step) * step;
    hi = Math.ceil(hi / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v));
    const tickFont = `11px ${FONT}`;
    const left = Math.ceil(Math.max(...ticks.map((t) => textWidth(fmtScore(t), tickFont)))) + 12;
    const y = (v) => top + ((hi - v) / (hi - lo)) * plotH;

    // Direct labels at the line ends: only for <= 4 players, and only when the ends sit well apart
    // (colliding labels fall back to the legend + tooltip rather than being nudged off their lines).
    const labelFont = `600 12px ${FONT}`;
    let labels = null;
    if (series.length <= 4) {
      const ends = series.map((s) => ({ y: y(s.values[R]), text: truncate(s.name, 10) })).sort((a, b) => a.y - b.y);
      if (ends.every((e, k) => k === 0 || e.y - ends[k - 1].y >= 15)) labels = ends;
    }
    const right = labels ? Math.ceil(Math.max(...labels.map((l) => textWidth(l.text, labelFont)))) + 18 : 12;
    const plotW = W - left - right;
    const x = (i) => left + (i / R) * plotW;
    const H = top + plotH + bottom;

    // --- Static layer
    const wrap = htmlEl('div', 'chart', el);
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'group');
    wrap.setAttribute(
      'aria-label',
      `Line graph of each player's points after every round, ${plural(R, 'round')}. Use the left and right arrow keys to read a round.`
    );
    const svg = svgEl('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' }, wrap);

    ticks.forEach((t) => {
      const yy = Math.round(y(t)) + 0.5;
      svgEl('line', { x1: left, x2: W - right, y1: yy, y2: yy, stroke: t === 0 ? CHART.baseline : CHART.grid, 'stroke-width': 1 }, svg);
      svgEl('text', { x: left - 8, y: yy + 4, 'text-anchor': 'end', class: 'tick' }, svg).textContent = fmtScore(t);
    });
    const xStep = [1, 2, 5, 10, 20].find((s) => (plotW / R) * s >= 26) || 20;
    const xTicks = [];
    for (let i = xStep; i <= R; i += xStep) xTicks.push(i);
    const lastTick = xTicks[xTicks.length - 1] || 0;
    if (lastTick !== R && (R - lastTick) * (plotW / R) >= 22) xTicks.push(R);
    xTicks.forEach((i) => {
      svgEl('text', { x: x(i), y: top + plotH + 19, 'text-anchor': 'middle', class: 'tick' }, svg).textContent = i;
    });

    series.forEach((s) => {
      const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
      svgEl('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);
    });
    // End markers: 8px fill with a 2px surface ring so overlapping ends stay legible.
    series.forEach((s) => {
      svgEl('circle', { cx: x(R), cy: y(s.values[R]), r: 5, fill: s.color, stroke: CHART.surface, 'stroke-width': 2 }, svg);
    });
    if (labels) {
      labels.forEach((l) => {
        svgEl('text', { x: x(R) + 10, y: l.y + 4, class: 'end-label' }, svg).textContent = l.text;
      });
    }

    // --- Hover layer: a crosshair that snaps to the nearest round + one tooltip listing every player
    const hover = svgEl('g', { visibility: 'hidden' }, svg);
    const cross = svgEl('line', { y1: top, y2: top + plotH, stroke: CHART.crosshair, 'stroke-width': 1, 'stroke-opacity': 0.7 }, hover);
    const dots = series.map((s) => svgEl('circle', { r: 5, fill: s.color, stroke: CHART.surface, 'stroke-width': 2 }, hover));
    const hit = svgEl('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent', 'pointer-events': 'all', class: 'hit' }, svg);
    const tip = htmlEl('div', 'chart-tip', wrap);
    tip.setAttribute('aria-live', 'polite');
    tip.hidden = true;

    function show(i) {
      chartPick = { id: g.id, round: i };
      if (i == null) {
        hover.setAttribute('visibility', 'hidden');
        tip.hidden = true;
        return;
      }
      const xx = x(i);
      cross.setAttribute('x1', xx);
      cross.setAttribute('x2', xx);
      dots.forEach((dot, k) => {
        dot.setAttribute('cx', xx);
        dot.setAttribute('cy', y(series[k].values[i]));
      });
      hover.setAttribute('visibility', 'visible');

      tip.replaceChildren();
      htmlEl('div', 'tip-head', tip, `After round ${i}`);
      series
        .map((s) => ({ s, v: s.values[i], d: s.deltas[i] }))
        .sort((a, b) => b.v - a.v)
        .forEach(({ s, v, d }) => {
          htmlEl('span', 'line-key', tip).style.setProperty('--c', s.color);
          htmlEl('b', 'tip-val', tip, fmtScore(v)); // value leads, name follows
          htmlEl('span', 'tip-name', tip, s.name);
          htmlEl('span', 'tip-delta', tip, fmtDelta(d));
        });
      tip.hidden = false;
      const tw = tip.offsetWidth;
      const pos = xx + 14 + tw <= W ? xx + 14 : xx - 14 - tw >= 0 ? xx - 14 - tw : clamp(xx - tw / 2, 0, W - tw);
      tip.style.left = `${pos}px`;
      tip.style.top = `${top}px`;
    }

    const roundAt = (clientX) => {
      const box = svg.getBoundingClientRect();
      return clamp(Math.round(((clientX - box.left - left) / plotW) * R), 1, R);
    };
    hit.addEventListener('pointerdown', (e) => show(roundAt(e.clientX)));
    hit.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' || e.buttons) show(roundAt(e.clientX));
    });
    hit.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse') show(null); // on touch the readout stays after lifting the finger
    });
    wrap.addEventListener('focus', () => {
      if (chartPick.id !== g.id || chartPick.round == null) show(R);
    });
    wrap.addEventListener('keydown', (e) => {
      const cur = chartPick.id === g.id ? chartPick.round : null;
      if (e.key === 'ArrowRight') show(clamp((cur ?? 0) + 1, 1, R));
      else if (e.key === 'ArrowLeft') show(clamp((cur ?? R + 1) - 1, 1, R));
      else if (e.key === 'Home') show(1);
      else if (e.key === 'End') show(R);
      else if (e.key === 'Escape') show(null);
      else return;
      e.preventDefault();
    });

    if (chartPick.id === g.id && chartPick.round != null && chartPick.round <= R) show(chartPick.round);
  }

  // ===========================================================================
  // Modals
  // ===========================================================================
  function modalShell(title, body, footer = '') {
    return `
      <div class="modal-backdrop">
        <div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" tabindex="-1">
          <div class="modal-head">
            <h2>${esc(title)}</h2>
            <button class="icon-btn" data-action="modal-close" aria-label="Close">${ICON.close}</button>
          </div>
          <div class="modal-body">${body}</div>
          ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
        </div>
      </div>`;
  }

  function renderModal() {
    const m = ui.modal;
    const g = store.current;
    switch (m.type) {
      case 'confirm':
        return modalShell(
          m.title,
          `<p>${esc(m.message)}</p>`,
          `<button class="btn ghost" data-action="modal-close">Cancel</button>
           <button class="btn ${m.danger ? 'danger-solid' : 'primary'} grow" data-action="confirm-ok">${esc(m.ok)}</button>`
        );
      case 'menu':
        return renderMenu(g);
      case 'edit-round':
        return renderEditRound(g, m);
      case 'settings':
        return renderSettings(g, m);
      case 'help':
        return renderHelp();
      case 'text':
        return modalShell(
          m.title,
          `<textarea class="input textarea" readonly rows="8" aria-label="${esc(m.title)}">${esc(m.text)}</textarea>
           <p class="muted small">Select and copy the text above.</p>`
        );
      default:
        return '';
    }
  }

  function renderMenu(g) {
    const finished = !!g.finishedAt;
    const items = [];
    if (!finished) items.push(['open-settings', '⚙', 'Game settings', 'Rename players, change rounds, rules or scoring']);
    if (g.rounds.length) items.push(['undo-round', '↶', 'Undo last round', `Reopen round ${g.rounds.length} to change it`]);
    if (!finished && g.rounds.length) items.push(['end-game', '■', 'End game now', `Final scores after ${plural(g.rounds.length, 'round')}`]);
    items.push(['help', '?', 'How it works', 'Using the tracker and scoring rules']);
    if (!finished) items.push(['abandon', '✕', 'Abandon game', 'Delete this game without saving', 'danger']);
    return modalShell(
      'Game menu',
      `<div class="menu">
        ${items
          .map(
            ([action, icon, label, desc, cls]) => `
          <button class="menu-item ${cls || ''}" data-action="${action}">
            <span class="mi-icon" aria-hidden="true">${icon}</span>
            <span><span class="mi-label">${label}</span><span class="muted small mi-desc">${desc}</span></span>
          </button>`
          )
          .join('')}
      </div>`
    );
  }

  function renderEditRound(g, m) {
    const n = m.r + 1;
    const order = bidOrder(g, m.r);
    const dealer = dealerOf(g, m.r);
    const took = sum(m.tricks);
    const ok = took === n;
    const rows = order
      .map((i) => {
        const p = g.players[i];
        const delta = scoreFor(g.settings, m.bids[i], m.tricks[i]);
        return `
        <div class="eg-name" style="--c:${safeColor(p.color)}">
          <div class="eg-line"><i class="dot"></i><span class="nm">${esc(p.name)}</span>${i === dealer ? '<span class="badge">D</span>' : ''}</div>
          <div class="small ${delta >= 0 ? 'good' : 'bad'}">${fmtDelta(delta)}</div>
        </div>
        ${stepper('edit-step', 'bids', m.bids[i], 0, n, 1, `data-i="${i}"`)}
        ${stepper('edit-step', 'tricks', m.tricks[i], 0, n, 1, `data-i="${i}"`)}`;
      })
      .join('');
    const evenWarn = g.settings.noEvenBids && sum(m.bids) === n;
    return modalShell(
      `Edit round ${n}`,
      `<p class="muted small">${plural(n, 'card')} each · dealer ${esc(g.players[dealer].name)}</p>
       <div class="edit-grid">
         <span></span><span class="eg-h">Bid</span><span class="eg-h">Took</span>
         ${rows}
       </div>
       <div class="summary">
         <span>Tricks <b>${took}</b> of ${n}</span>
         <span class="${ok ? 'good' : 'bad'}">${ok ? 'Adds up ✓' : took < n ? `${n - took} missing` : `${took - n} too many`}</span>
       </div>
       ${evenWarn ? '<p class="warn small">Note: these bids add up to the cards dealt (not allowed under "no even bids").</p>' : ''}
       ${isNoTrumpRound(g, m.r) ? '' : (() => {
         const picker = trumpPicker(m.trump, m.trumpSuit, 'edit-trump', 'edit-trump-suit');
         return `<div class="field trump-field"><span class="field-label">Trump</span>${picker.main}</div>${picker.sub}`;
       })()}`,
      `<button class="btn ghost" data-action="modal-close">Cancel</button>
       <button class="btn primary grow" data-action="edit-save" ${ok ? '' : 'disabled'}>Save changes</button>`
    );
  }

  function renderSettings(g, m) {
    const minR = g.rounds.length + 1;
    const maxR = maxRounds(g.players.length);
    return modalShell(
      'Game settings',
      `<h3>Players</h3>
       <div class="setup-rows">
         ${m.names
           .map(
             (name, i) => `
           <div class="setup-row">
             <span class="dot" style="--c:${safeColor(g.players[i].color)}"></span>
             <input class="input" type="text" value="${esc(name)}" maxlength="20" data-field="rename" data-i="${i}"
               autocomplete="off" autocapitalize="words" spellcheck="false" aria-label="Player ${i + 1} name">
           </div>`
           )
           .join('')}
       </div>
       <h3>Rules</h3>
       <div class="field">
         <div class="field-text"><div class="field-label">Rounds</div><div class="muted small">${m.totalRounds === maxR ? 'Full game' : `Full game is ${maxR}`}</div></div>
         ${stepper('settings-step', 'rounds', m.totalRounds, minR, maxR)}
       </div>
       ${switchRow('settings-toggle', 'noEvenBids', m.settings.noEvenBids, 'No even bids', "The dealer can't make total bids equal the cards dealt.")}
       ${scoringFields('settings-step', m.settings)}
       <p class="muted small">Changing scoring recalculates every round already played.</p>
       ${m.error ? `<p class="error" role="alert">${esc(m.error)}</p>` : ''}`,
      `<button class="btn ghost" data-action="modal-close">Cancel</button>
       <button class="btn primary grow" data-action="settings-save">Save</button>`
    );
  }

  function renderHelp() {
    const s = (store.current && store.current.settings) || DEFAULT_SETTINGS;
    return modalShell(
      'How it works',
      `<h3>Each round</h3>
       <ol class="help-list">
         <li><b>Bids.</b> Tap a number for each player. The list runs in bidding order, starting left of the dealer; the dealer bids last.</li>
         <li><b>Play.</b> When every bid is in, tap <i>play the round</i>. You can also mark the trump so nobody forgets it: <b>G</b>iants, <b>D</b>warves, <b>H</b>umans or <b>E</b>lves, <b>W</b> if a Wizard was turned up (then tap the suit the dealer chose), or <b>N</b> if a Narr was turned up (no trump).</li>
         <li><b>Tricks.</b> After the last trick, enter how many tricks each player won. The player's bid has a green ring, and the last player is filled in for you.</li>
         <li><b>Score.</b> Check the points and tap <i>Score round</i>.</li>
       </ol>
       <p class="muted small">Made a mistake? On the Scoreboard tab, tap any round to fix it, or use ⋯ → Undo last round. The Graph tab shows everyone's points over the game. Everything saves automatically. On a computer you can type numbers, and use ↑/↓ and Enter.</p>
       <h3>Scoring${isDefaultScoring(s) ? '' : ' (this game)'}</h3>
       <ul class="help-list">
         <li>Exact bid: <b>${s.base}</b> points + <b>${s.perTrick}</b> per trick won.</li>
         <li>Wrong bid: <b>−${s.penalty}</b> for each trick over or under.</li>
       </ul>
       <h3>Game length</h3>
       <p>Round 1 deals 1 card each, round 2 deals 2, and so on until the 60-card deck runs out: 3 players play 20 rounds, 4 play 15, 5 play 12, and 6 play 10. The last full round has no trump.</p>
       <h3>No even bids (optional)</h3>
       <p>The bids may not add up to the number of cards dealt, so at least one player must miss. The dealer bids last and is the one restricted.</p>`
    );
  }

  // ===========================================================================
  // Rendering
  // ===========================================================================
  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal-root');
  const $toast = document.getElementById('toast');
  let lastModal = null;

  function render() {
    if (ui.view === 'game' && !store.current) ui.view = 'home';
    if (ui.view === 'setup' && !ui.setup) ui.setup = blankSetup();

    // Re-rendering replaces the DOM, so carry over scroll positions of inner scrollers.
    const tw = $app.querySelector('.table-wrap');
    const twScroll = tw ? [tw.scrollLeft, tw.scrollTop] : null;
    const oldModal = $modal.querySelector('.modal');
    const modalScroll = oldModal ? oldModal.scrollTop : 0;

    let html;
    switch (ui.view) {
      case 'setup':
        html = renderSetup();
        break;
      case 'game':
        html = renderGame();
        break;
      case 'past':
        html = renderPast();
        break;
      default:
        html = renderHome();
    }
    $app.innerHTML = html;
    const wide = ui.view === 'past' || (ui.view === 'game' && (ui.tab === 'scores' || ui.tab === 'graph'));
    $app.className = `view-${ui.view} ${wide ? 'wide' : ''}`;
    mountCharts();

    const newTw = $app.querySelector('.table-wrap');
    if (newTw && twScroll) [newTw.scrollLeft, newTw.scrollTop] = twScroll;

    if (ui.modal) {
      $modal.innerHTML = renderModal();
      const el = $modal.querySelector('.modal');
      if (ui.modal === lastModal) {
        $modal.firstElementChild.classList.add('static'); // don't replay the open animation
        if (el) el.scrollTop = modalScroll;
      } else if (el) {
        el.focus({ preventScroll: true });
      }
    } else {
      $modal.innerHTML = '';
    }
    lastModal = ui.modal;
    document.body.classList.toggle('modal-open', !!ui.modal);

    if (ui.focusAfter) {
      const el = document.querySelector(ui.focusAfter);
      ui.focusAfter = null;
      if (el) el.focus();
    }
    if (!ui.modal) keepActiveRowVisible();
    syncWakeLock();
  }

  /** On short screens the pinned number pad can cover the list; scroll so the active player shows above it. */
  function keepActiveRowVisible() {
    const row = $app.querySelector('.prow.active');
    const dock = $app.querySelector('.dock');
    if (!row || !dock) return;
    const r = row.getBoundingClientRect();
    const limit = (dock.firstElementChild || dock).getBoundingClientRect().top - 6;
    if (r.bottom > limit) window.scrollBy(0, r.bottom - limit);
    else if (r.top < 0) window.scrollBy(0, r.top - 8);
  }

  function refreshSetupDerived() {
    // Update parts that depend on typed names without re-rendering the inputs (keeps focus/keyboard).
    document.querySelectorAll('.setup-row .dot').forEach((dot, i) => {
      if (ui.setup.rows[i]) dot.style.setProperty('--c', setupDotColor(ui.setup, i));
    });
    const rb = document.getElementById('rounds-box');
    if (rb) rb.innerHTML = setupRoundsHTML(ui.setup);
    const rc = document.getElementById('recent-box');
    if (rc) rc.innerHTML = setupRecentHTML(ui.setup);
  }

  let toastTimer = null;
  function toast(msg) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $toast.classList.remove('show'), 2800);
  }

  // Keep the screen on while a game is being played.
  let wakeLock = null;
  let wakePending = false;
  async function syncWakeLock() {
    if (!('wakeLock' in navigator)) return;
    const want = ui.view === 'game' && hasUnfinished() && document.visibilityState === 'visible';
    try {
      if (want && !wakeLock && !wakePending) {
        wakePending = true;
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
        });
      } else if (!want && wakeLock) {
        const lock = wakeLock;
        wakeLock = null;
        await lock.release();
      }
    } catch (err) {
      /* not allowed right now (e.g. battery saver) — ignore */
    } finally {
      wakePending = false;
    }
  }

  function resultsText(g) {
    const list = standingsList(g);
    const ranks = ranksOf(list.map((p) => p.total));
    const lines = list.map((p, k) => `${ranks[k]}. ${p.name}: ${fmtScore(p.total)}`);
    return `Wizard · ${fmtDate(g.finishedAt || Date.now())} · ${plural(g.rounds.length, 'round')}\n${lines.join('\n')}`;
  }

  async function shareResults(g) {
    const text = resultsText(g);
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Wizard results', text });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      toast('Results copied to clipboard');
    } catch (err) {
      ui.modal = { type: 'text', title: 'Results', text };
      render();
    }
  }

  // ===========================================================================
  // Actions (triggered by data-action attributes)
  // ===========================================================================
  const num = (el, key) => Number(el.dataset[key]);

  const actions = {
    // ---- navigation
    home() {
      ui.view = 'home';
      ui.modal = null;
      window.scrollTo({ top: 0 });
    },
    resume() {
      ui.view = 'game';
      ui.tab = 'round';
    },
    tab(el) {
      ui.tab = el.dataset.tab;
      window.scrollTo({ top: 0 });
    },
    help() {
      ui.modal = { type: 'help' };
    },
    menu() {
      ui.modal = { type: 'menu' };
    },
    'modal-close'() {
      ui.modal = null;
    },
    'confirm-ok'() {
      const fn = ui.modal && ui.modal.onOk;
      ui.modal = null;
      if (fn) fn();
    },
    'open-past'(el) {
      ui.view = 'past';
      ui.pastId = el.dataset.id;
      window.scrollTo({ top: 0 });
    },
    'new-game'(el) {
      goSetup(el.dataset.from ? findGame(el.dataset.from) : null);
    },
    'clear-history'() {
      ask({
        title: 'Clear all past games?',
        message: `This permanently deletes ${plural(store.history.length, 'finished game')}.`,
        ok: 'Delete all',
        danger: true,
        onOk: () => {
          store.history = [];
          if (store.current && store.current.finishedAt) store.current = null;
        },
      });
    },
    'delete-past'(el) {
      const id = el.dataset.id;
      ask({
        title: 'Delete this game?',
        message: 'It will be removed from your past games.',
        ok: 'Delete',
        danger: true,
        onOk: () => {
          store.history = store.history.filter((h) => h.id !== id);
          if (store.current && store.current.id === id) store.current = null;
          ui.view = 'home';
        },
      });
    },

    // ---- setup
    'setup-add'() {
      const s = ui.setup;
      if (s.rows.length >= MAX_PLAYERS) return;
      s.rows.push({ name: '' });
      ui.focusAfter = `[data-field="name"][data-i="${s.rows.length - 1}"]`;
    },
    'setup-remove'(el) {
      const s = ui.setup;
      const i = num(el, 'i');
      if (s.rows.length <= MIN_PLAYERS) return;
      s.rows.splice(i, 1);
      if (s.dealer === i) s.dealer = 0;
      else if (s.dealer > i) s.dealer--;
    },
    'setup-move'(el) {
      const s = ui.setup;
      const i = num(el, 'i');
      const j = i + num(el, 'd');
      if (j < 0 || j >= s.rows.length) return;
      [s.rows[i], s.rows[j]] = [s.rows[j], s.rows[i]];
      if (s.dealer === i) s.dealer = j;
      else if (s.dealer === j) s.dealer = i;
    },
    'setup-dealer'(el) {
      ui.setup.dealer = num(el, 'i');
    },
    'setup-random-dealer'() {
      const s = ui.setup;
      const candidates = s.rows.map((r, i) => (r.name.trim() ? i : -1)).filter((i) => i >= 0);
      const pool = candidates.length >= MIN_PLAYERS ? candidates : range(s.rows.length);
      s.dealer = pool[Math.floor(Math.random() * pool.length)];
      const name = s.rows[s.dealer].name.trim() || `Player ${s.dealer + 1}`;
      toast(`${name} deals first`);
    },
    'setup-recent'(el) {
      const s = ui.setup;
      const name = el.dataset.name;
      const empty = s.rows.find((r) => !r.name.trim());
      if (empty) empty.name = name;
      else if (s.rows.length < MAX_PLAYERS) s.rows.push({ name });
      else toast(`Up to ${MAX_PLAYERS} players`);
    },
    'setup-step'(el) {
      const s = ui.setup;
      const key = el.dataset.key;
      const d = num(el, 'd');
      if (key === 'rounds') {
        const max = maxRounds(setupCount(s));
        const v = clamp(clamp(s.rounds ?? max, 1, max) + d, 1, max);
        s.rounds = v === max ? null : v;
      } else {
        s.settings[key] = clamp(s.settings[key] + d, 0, 100);
      }
    },
    'setup-toggle'(el) {
      const k = el.dataset.key;
      ui.setup.settings[k] = !ui.setup.settings[k];
    },
    'setup-toggle-scoring'() {
      ui.setup.showScoring = !ui.setup.showScoring;
    },
    'start-game'() {
      const s = ui.setup;
      const result = buildGameFromSetup(s);
      if (typeof result === 'string') {
        s.error = result;
        return;
      }
      s.error = '';
      if (hasUnfinished()) {
        ask({
          title: 'Replace the game in progress?',
          message: `Your unfinished game (round ${store.current.rounds.length + 1}) will be discarded.`,
          ok: 'Start new game',
          danger: true,
          onOk: () => beginGame(result),
        });
      } else {
        beginGame(result);
      }
    },

    // ---- round entry
    select(el) {
      const d = store.current && store.current.draft;
      if (!d) return;
      const i = num(el, 'i');
      d.active = d.active === i ? -1 : i;
    },
    pad(el) {
      enterValue(num(el, 'v'));
    },
    trump(el) {
      const d = store.current.draft;
      d.trump = d.trump === el.dataset.id ? null : el.dataset.id;
      if (d.trump !== 'wizard') d.trumpSuit = null;
    },
    'trump-suit'(el) {
      const d = store.current.draft;
      d.trumpSuit = d.trumpSuit === el.dataset.id ? null : el.dataset.id;
    },
    'start-play'() {
      startPlay();
    },
    'back-to-bids'() {
      const d = store.current.draft;
      d.phase = 'bid';
      d.auto = null;
      d.active = -1;
    },
    'finish-round'() {
      finishRound();
    },

    // ---- corrections & game management
    'edit-round'(el) {
      const g = store.current;
      const r = num(el, 'r');
      const rd = g.rounds[r];
      ui.modal = { type: 'edit-round', r, bids: [...rd.bids], tricks: [...rd.tricks], trump: rd.trump ?? null, trumpSuit: rd.trumpSuit ?? null };
    },
    'edit-step'(el) {
      const m = ui.modal;
      const arr = m[el.dataset.key];
      const i = num(el, 'i');
      arr[i] = clamp(arr[i] + num(el, 'd'), 0, m.r + 1);
    },
    'edit-trump'(el) {
      const m = ui.modal;
      m.trump = m.trump === el.dataset.id ? null : el.dataset.id;
      if (m.trump !== 'wizard') m.trumpSuit = null;
    },
    'edit-trump-suit'(el) {
      const m = ui.modal;
      m.trumpSuit = m.trumpSuit === el.dataset.id ? null : el.dataset.id;
    },
    'edit-save'() {
      const g = store.current;
      const m = ui.modal;
      if (sum(m.tricks) !== m.r + 1) return;
      g.rounds[m.r] = { bids: [...m.bids], tricks: [...m.tricks], trump: m.trump, trumpSuit: m.trump === 'wizard' ? m.trumpSuit : null };
      ui.modal = null;
      toast(`Round ${m.r + 1} updated · ${leaderText(g)}`);
    },
    'open-settings'() {
      const g = store.current;
      ui.modal = { type: 'settings', names: g.players.map((p) => p.name), totalRounds: g.totalRounds, settings: { ...g.settings }, error: '' };
    },
    'settings-step'(el) {
      const g = store.current;
      const m = ui.modal;
      const key = el.dataset.key;
      const d = num(el, 'd');
      if (key === 'rounds') m.totalRounds = clamp(m.totalRounds + d, g.rounds.length + 1, maxRounds(g.players.length));
      else m.settings[key] = clamp(m.settings[key] + d, 0, 100);
    },
    'settings-toggle'(el) {
      const k = el.dataset.key;
      ui.modal.settings[k] = !ui.modal.settings[k];
    },
    'settings-save'() {
      const g = store.current;
      const m = ui.modal;
      const names = m.names.map((n) => n.trim());
      if (names.some((n) => !n)) {
        m.error = 'Every player needs a name.';
        return;
      }
      if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
        m.error = 'Each player needs a different name.';
        return;
      }
      g.players.forEach((p, i) => (p.name = names[i]));
      g.totalRounds = m.totalRounds;
      g.settings = { ...m.settings };
      rememberNames(names);
      ui.modal = null;
      toast('Settings saved');
    },
    'undo-round'() {
      const g = store.current;
      if (!g || !g.rounds.length) return;
      const n = g.rounds.length;
      const hasDraft = g.draft && g.draft.bids.some((b) => b !== null);
      ask({
        title: `Reopen round ${n}?`,
        message: `Round ${n} goes back to the tricks step so you can change bids or tricks.${hasDraft ? ` Anything entered for round ${n + 1} is cleared.` : ''}`,
        ok: 'Reopen round',
        onOk: () => {
          undoLastRound();
          ui.view = 'game';
          ui.tab = 'round';
        },
      });
    },
    'end-game'() {
      const g = store.current;
      ask({
        title: 'End the game now?',
        message: `Final scores use the ${plural(g.rounds.length, 'round')} played so far. The current round won't count.`,
        ok: 'End game',
        onOk: () => {
          g.finishedAt = Date.now();
          g.draft = null;
          ui.tab = 'round';
        },
      });
    },
    abandon() {
      ask({
        title: 'Abandon this game?',
        message: 'All scores for this game will be deleted.',
        ok: 'Abandon game',
        danger: true,
        onOk: () => {
          store.current = null;
          ui.view = 'home';
        },
      });
    },
    rematch(el) {
      const src = findGame(el.dataset.id);
      if (!src) return;
      const N = src.players.length;
      const start = () => beginGame(createGame(clone(src.players), (src.firstDealer + 1) % N, src.totalRounds, src.settings));
      if (hasUnfinished()) {
        ask({
          title: 'Replace the game in progress?',
          message: 'Your unfinished game will be discarded.',
          ok: 'Start rematch',
          danger: true,
          onOk: start,
        });
      } else {
        start();
      }
    },
    share(el) {
      const g = findGame(el.dataset.id);
      if (g) shareResults(g);
    },
  };

  // ===========================================================================
  // Events
  // ===========================================================================
  document.addEventListener('click', (e) => {
    if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
      ui.modal = null;
      render();
      return;
    }
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.action];
    if (!fn) return;
    e.preventDefault();
    fn(el, e);
    persist();
    render();
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.field === 'name' && ui.setup) {
      const row = ui.setup.rows[num(t, 'i')];
      if (row) row.name = t.value;
      refreshSetupDerived();
    } else if (t.dataset.field === 'rename' && ui.modal && ui.modal.type === 'settings') {
      ui.modal.names[num(t, 'i')] = t.value;
    }
  });

  let keyBuf = '';
  let keyTimer = null;
  function typeDigit(ch, n) {
    clearTimeout(keyTimer);
    keyBuf += ch;
    let v = Number(keyBuf);
    if (v > n) {
      keyBuf = ch;
      v = Number(ch);
      if (v > n) {
        keyBuf = '';
        return;
      }
    }
    const commit = () => {
      keyBuf = '';
      enterValue(v);
      persist();
      render();
    };
    // With 10+ cards, wait briefly for a possible second digit.
    if (keyBuf.length === 1 && v !== 0 && v * 10 <= n) keyTimer = setTimeout(commit, 650);
    else commit();
  }

  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t.matches && t.matches('input[data-field="name"]') && e.key === 'Enter') {
      e.preventDefault();
      const i = num(t, 'i');
      const s = ui.setup;
      if (i < s.rows.length - 1) {
        const next = document.querySelector(`[data-field="name"][data-i="${i + 1}"]`);
        if (next) next.focus();
      } else if (t.value.trim() && s.rows.length < MAX_PLAYERS) {
        actions['setup-add']();
        render();
      } else {
        t.blur();
      }
      return;
    }
    if (ui.modal) {
      if (e.key === 'Escape') {
        ui.modal = null;
        render();
      }
      return;
    }
    if (t.closest && t.closest('input, textarea, select')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const g = store.current;
    if (ui.view !== 'game' || ui.tab !== 'round' || !g || !g.draft) return;
    const d = g.draft;

    if (/^\d$/.test(e.key) && d.active >= 0) {
      e.preventDefault();
      typeDigit(e.key, g.rounds.length + 1);
    } else if (e.key === 'Enter' && (t === document.body || t === document.documentElement)) {
      const btn = $app.querySelector('[data-primary]');
      if (btn && !btn.disabled) {
        e.preventDefault();
        btn.click();
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveActive(g, e.key === 'ArrowDown' ? 1 : -1);
      render();
    } else if ((e.key === 'Backspace' || e.key === 'Delete') && d.active >= 0) {
      e.preventDefault();
      clearActiveValue();
      persist();
      render();
    } else if (e.key === 'Escape' && d.active >= 0) {
      d.active = -1;
      persist();
      render();
    }
  });

  document.addEventListener('visibilitychange', syncWakeLock);

  // The graph is drawn at the container's pixel width, so redraw it when that changes.
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if ($app.querySelector('[data-chart]')) mountCharts();
    }, 120);
  });

  // Other tabs/windows editing the same data: pick up their changes.
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    const fresh = load();
    store.current = fresh.current;
    store.history = fresh.history;
    store.recentNames = fresh.recentNames;
    render();
  });

  // We position the page ourselves (e.g. keeping the active player above the pad).
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  render();
})();

// Rating Check: the rating you actually played at in your recent games vs your real rating — no sugar-coating.
// You pick how many recent games (default 15) and which time control; only those games get analysed.
import { state, save, myGames } from '../store.js';
import { playedRating, opponentPlayedRating, verdict, overallVerdict } from '../perf.js';
import { analyzer } from '../analyzer.js';
import { $, esc, fmtDate, cap, toast } from '../ui.js';

let charts = [], unsub = null;
export function destroy() { charts.forEach(c => c.destroy()); charts = []; unsub?.(); unsub = null; }

const COUNTS = [5, 10, 15, 25, 50];
const FAST_DEPTH = 18; // "keep the depth under 20" when checking more than 10 games (endgames included)
const deltaColor = d => d == null ? 'var(--muted)' : d >= 100 ? '#a7dc75' : d > -100 ? 'var(--text)' : d > -300 ? 'var(--orange)' : 'var(--red)';
const sign = d => d == null ? '—' : (d > 0 ? '+' : '') + d;
const myElo = g => g.userColor === 'w' ? g.whiteElo : g.blackElo;
const avg = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const SITE = { chesscom: 'Chess.com', lichess: 'Lichess' };

// Your rating right now for a time control, straight from Chess.com or Lichess (fetched once per visit).
const live = {};
async function fetchCurrent(source, tc) {
  const key = `${source}:${tc}`;
  if (key in live) return live[key];
  live[key] = null;
  try {
    if (source === 'chesscom' && state.settings.chesscomUser) {
      const r = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(state.settings.chesscomUser.trim().toLowerCase())}/stats`);
      if (r.ok) live[key] = (await r.json())[`chess_${tc}`]?.last?.rating ?? null;
    } else if (source === 'lichess' && state.settings.lichessUser) {
      const r = await fetch(`https://lichess.org/api/user/${encodeURIComponent(state.settings.lichessUser.trim())}`);
      if (r.ok) live[key] = (await r.json()).perfs?.[tc === 'daily' ? 'correspondence' : tc]?.rating ?? null;
    }
  } catch { /* offline: fall back to your latest game */ }
  return live[key];
}

export function render(root, params = {}) {
  destroy();
  const s = state.settings;
  if (params.tc !== undefined) { s.rcTc = params.tc; save('settings'); }
  const games = myGames(); // newest first
  const classCount = {};
  for (const g of games.slice(0, 200)) if (g.timeClass) classCount[g.timeClass] = (classCount[g.timeClass] || 0) + 1;
  const classes = Object.keys(classCount).sort((a, b) => classCount[b] - classCount[a]);
  const tc = s.rcTc == null ? (classes[0] || '') : s.rcTc;
  const n = COUNTS.includes(s.rcGames) ? s.rcGames : 15;
  const fast = s.rcFast !== false;

  const target = games.filter(g => !tc || g.timeClass === tc).slice(0, n); // the games this check is about
  const todo = target.filter(g => !g.analysis);
  const busy = todo.filter(g => analyzer.running === g.id || analyzer.queue.includes(g.id));
  const list = target.filter(g => g.analysis).map(g => ({ g, p: playedRating(g) })).filter(x => x.p);
  const capped = n > 10 && fast;
  const cut = x => capped ? Math.min(x, FAST_DEPTH) : x;
  const depthNote = `depth ${cut(s.depth)}${s.endgameDepth ? `, endgames ${cut(s.endgameDepth)}` : ''}`;
  const what = `${n} ${tc ? tc + ' ' : ''}game${n === 1 ? '' : 's'}`;

  const head = `<div class="page-head"><div><h1>🔥 Rating check</h1><p>The rating you <i>actually</i> played at in your recent games, based on how well you played compared with your opponent — no sugar-coating.</p></div></div>
    <div class="card rc-controls">
      <label>Check my last <select id="rc-n">${COUNTS.map(c => `<option value="${c}" ${c === n ? 'selected' : ''}>${c}</option>`).join('')}</select> games</label>
      <label>Time control <select id="rc-tc"><option value="" ${!tc ? 'selected' : ''}>All</option>${classes.map(c => `<option value="${c}" ${c === tc ? 'selected' : ''}>${cap(c)} (${classCount[c]})</option>`).join('')}</select></label>
      <label class="rc-fast"><input type="checkbox" id="rc-fast" ${fast ? 'checked' : ''}> Keep depth under 20 when checking more than 10 games <span class="muted">(much faster)</span></label>
    </div>
    ${todo.length ? `<div class="card rc-status">${busy.length
      ? `<div class="spread"><b>⏳ Analysing your last ${esc(what)}: ${target.length - todo.length} of ${target.length} done</b><span class="muted small">${esc(depthNote)}</span></div><div class="bar" style="margin-top:10px"><i id="rc-prog" style="width:${Math.round(((target.length - todo.length + analyzer.progress) / (target.length || 1)) * 100)}%"></i></div><p class="muted small" style="margin:8px 0 0">The report below fills in as each game finishes. You can leave this page; it keeps going in the background.</p>`
      : `<div class="spread"><span><b>${todo.length} of your last ${esc(what)}</b> still need analysing.</span><button class="btn primary" id="rc-an">⚡ Analyse ${todo.length === 1 ? 'it' : `these ${todo.length}`} (${esc(depthNote)})</button></div>`}</div>` : ''}`;

  if (!list.length) {
    root.innerHTML = head + `<div class="card empty"><div class="big">🔥</div><p>${games.length ? (todo.length ? `Analyse your last ${esc(what)} and we'll tell you how strong you <b>really</b> played.` : 'No games with enough moves to judge yet.') : 'Import your games first, then we\'ll tell you how strong you <b>really</b> played.'}</p>${games.length ? '' : '<a class="btn primary" href="#/import">Import games</a>'}</div>`;
    wire();
    return;
  }

  // Short games are shown in the table but don't count towards the averages.
  const solid = list.filter(x => !x.p.lowConfidence).length ? list.filter(x => !x.p.lowConfidence) : list;
  const withActual = solid.filter(x => x.p.actual);
  const avgPlayed = Math.round(avg(solid.map(x => x.p.rating)) / 25) * 25;
  const spread = Math.round(Math.sqrt(avg(solid.map(x => (x.p.rating - avgPlayed) ** 2))) / 25) * 25;
  const below = Math.round((withActual.filter(x => x.p.delta < -50).length / (withActual.length || 1)) * 100);
  const best = [...solid].sort((a, b) => b.p.rating - a.p.rating)[0];
  const worst = [...solid].sort((a, b) => a.p.rating - b.p.rating)[0];

  // Your rating: right now for one time control (live from the site, else your latest game);
  // across several time controls, each game is compared with your rating in that game.
  let ratingKpi, d, verdictText;
  if (tc) {
    const latest = target[0];
    const src = latest.source;
    const key = `${src}:${tc}`;
    const now = live[key] ?? myElo(latest) ?? null;
    if (!(key in live) && SITE[src]) fetchCurrent(src, tc).then(v => { if (v != null && v !== myElo(latest) && root.isConnected) render(root, {}); });
    d = now ? avgPlayed - now : null;
    ratingKpi = `<div class="kpi"><span class="l">Your ${esc(tc)} rating</span><span class="v">${now ?? '—'}</span><span class="d">${live[key] != null ? `right now on ${SITE[src]}` : 'from your latest game'}</span></div>`;
    verdictText = overallVerdict(avgPlayed, now || avgPlayed, spread, below);
  } else {
    const byClass = {};
    for (const g of target) if (g.timeClass && !(g.timeClass in byClass)) byClass[g.timeClass] = myElo(g);
    const perGame = withActual.map(x => x.p.delta);
    d = perGame.length ? Math.round(avg(perGame)) : null;
    const avgActual = Math.round(avg(withActual.map(x => x.p.actual)));
    ratingKpi = `<div class="kpi"><span class="l">Your ratings</span><span class="v" style="font-size:20px;line-height:1.35">${Object.entries(byClass).map(([c, r]) => `${cap(c)} ${r ?? '—'}`).join('<br>')}</span><span class="d">from your latest game in each</span></div>`;
    verdictText = overallVerdict(avgActual + (d || 0), avgActual, spread, below);
  }

  root.innerHTML = head + `
  <div class="card hero" style="margin-bottom:16px">
    <div class="grid g3" style="align-items:center">
      ${ratingKpi}
      <div class="kpi"><span class="l">${tc ? 'You actually play like' : 'Compared with your rating'}</span><span class="v" style="font-size:40px;color:${deltaColor(d)}">${tc ? avgPlayed : sign(d)}</span><span class="d">${tc ? `${sign(d)} vs your rating` : 'per game, on average'}</span></div>
      <div class="kpi"><span class="l">Consistency</span><span class="v">±${spread}</span><span class="d">${below}% of games played below your rating</span></div>
    </div>
    <p style="margin:16px 0 0;font-size:15px;line-height:1.6"><b>Verdict:</b> ${esc(verdictText)}</p>
    <p class="muted small" style="margin:8px 0 0">Based on ${solid.length} of your last ${esc(what)}${todo.length ? ` (${todo.length} not analysed yet)` : ''}.</p>
  </div>

  <div class="grid g2">
    <div class="card"><h2>Rating vs how you actually played</h2><div class="chart-box"><canvas id="rc-chart"></canvas></div></div>
    <div class="card stack">
      <h2>Best & worst</h2>
      <div class="insight" style="cursor:pointer" onclick="location.hash='#/review/${encodeURIComponent(best.g.id)}'"><span class="ic">🏆</span><span>Best: played like a <b>${best.p.rating}</b> vs ${esc(best.g.userColor === 'w' ? best.g.black : best.g.white)} (${fmtDate(best.g.date)}).<br><span class="muted">${esc(verdict(best.p, 1))}</span></span></div>
      <div class="insight" style="cursor:pointer" onclick="location.hash='#/review/${encodeURIComponent(worst.g.id)}'"><span class="ic">💀</span><span>Worst: played like a <b>${worst.p.rating}</b> vs ${esc(worst.g.userColor === 'w' ? worst.g.black : worst.g.white)} (${fmtDate(worst.g.date)}).<br><span class="muted">${esc(verdict(worst.p, 2))}</span></span></div>
    </div>
  </div>

  <div class="card" style="margin-top:16px;padding:0"><div class="table-wrap"><table class="tbl">
    <thead><tr><th>Date</th><th>Opponent</th><th>Result</th><th>Your rating</th><th>You played like</th><th>Diff</th><th>Accuracy<br><span style="font-weight:400">you · them</span></th><th>They played like</th><th>Verdict</th></tr></thead>
    <tbody>${list.map(({ g, p }, i) => {
      const o = opponentPlayedRating(g);
      const od = o && p.opp ? o.rating - p.opp : null;
      return `<tr class="click" onclick="location.hash='#/review/${encodeURIComponent(g.id)}'">
      <td class="muted">${fmtDate(g.date)}${tc ? '' : `<div class="small">${esc(cap(g.timeClass || ''))}</div>`}</td>
      <td>${esc(g.userColor === 'w' ? g.black : g.white)} <span class="muted">(${p.opp ?? '?'})</span></td>
      <td>${p.res ? `<span class="pill ${p.res}">${cap(p.res)}</span>` : ''}</td>
      <td>${p.actual ?? '—'}</td>
      <td><b style="font-size:16px">${p.rating}</b>${p.lowConfidence ? ' <span class="muted small" title="Short game">*</span>' : ''}</td>
      <td style="font-weight:700;color:${deltaColor(p.delta)}">${sign(p.delta)}</td>
      <td style="white-space:nowrap"><b>${g.analysis.accuracy[g.userColor] ?? '—'}</b> <span class="muted">· ${g.analysis.accuracy[g.userColor === 'w' ? 'b' : 'w'] ?? '—'}</span></td>
      <td style="white-space:nowrap">${o ? `<b>${o.rating}</b> <span class="small" style="color:${deltaColor(od)}">${od != null ? `(${sign(od)})` : ''}</span>` : '—'}</td>
      <td class="small" style="max-width:420px;line-height:1.45">${esc(verdict(p, i))}</td></tr>`;
    }).join('')}</tbody></table></div></div>
  <p class="muted small" style="margin-top:10px">How it's estimated: we start from your opponent's rating, then adjust by how much more or less accurately you played than they did (engine accuracy on non-book moves), plus a little for the result and any thrown wins. * = short game, not counted in the averages. It's a rough guide, not an official rating.</p>`;

  wire();
  if (window.Chart) {
    const pts = [...list].reverse();
    charts.push(new Chart($('#rc-chart', root), {
      type: 'line',
      data: {
        labels: pts.map(x => fmtDate(x.g.date)),
        datasets: [
          { label: 'Your rating', data: pts.map(x => x.p.actual), borderColor: '#9b9790', pointRadius: 0, borderWidth: 2, tension: .2 },
          { label: 'Played like', data: pts.map(x => x.p.rating), borderColor: 'transparent', pointRadius: 5, showLine: false, backgroundColor: pts.map(x => x.p.delta == null ? '#5c8bb0' : x.p.delta >= 100 ? '#81b64c' : x.p.delta > -100 ? '#f1f1f1' : x.p.delta > -300 ? '#e6912c' : '#e2503f') },
        ],
      },
      options: { maintainAspectRatio: false, scales: { x: { ticks: { maxTicksLimit: 6 } } } },
    }));
  }

  function wire() {
    const set = (k, v) => { s[k] = v; save('settings'); render(root, {}); };
    $('#rc-n', root).onchange = e => set('rcGames', +e.target.value);
    $('#rc-tc', root).onchange = e => set('rcTc', e.target.value);
    $('#rc-fast', root).onchange = e => set('rcFast', e.target.checked);
    $('#rc-an', root)?.addEventListener('click', () => {
      const opts = capped ? { depth: Math.min(s.depth, FAST_DEPTH), endgameDepth: s.endgameDepth ? Math.min(s.endgameDepth, FAST_DEPTH) : 0 } : null;
      analyzer.add(todo.map(g => g.id), true, opts);
      toast(`Analysing ${todo.length} game${todo.length === 1 ? '' : 's'}: the report fills in as each one finishes.`, 'success');
      render(root, {});
    });
    // live progress: move the bar as the current game is analysed, redraw when one of these games finishes
    const ids = new Set(todo.map(g => g.id));
    const onUpdate = () => { const bar = $('#rc-prog', root); if (bar) bar.style.width = `${Math.round(((target.length - todo.length + analyzer.progress) / (target.length || 1)) * 100)}%`; };
    const onDone = e => { if (ids.has(e.detail.id) && root.isConnected) render(root, {}); };
    analyzer.events.addEventListener('update', onUpdate);
    analyzer.events.addEventListener('gameDone', onDone);
    unsub = () => { analyzer.events.removeEventListener('update', onUpdate); analyzer.events.removeEventListener('gameDone', onDone); };
  }
}

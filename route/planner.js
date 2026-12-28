/* Route planner for the morning run: bakery -> stops -> AIRPORT (hard window) -> stops -> bakery.
 * Pure functions, no DOM, so it can be tested in node (see tools/test_planner.js).
 *
 * Nodes: index 0 = depot, index 1 = airport, 2.. = stops.
 * Stop fields: svc (min or null), nb (not before, min-of-day or null), na (not after),
 *              pastry (bool), side ('auto'|'pre'|'post'), lock ('first'|'last'|null).
 * M[i][j] = drive minutes (unpadded). cfg.pad = % padding added to every leg.
 */
(function (root) {
  const svcOf = (b, nodes, cfg) => (b === 0 ? 0 : b === 1 ? cfg.airSvc : (nodes[b].svc ?? cfg.defSvc));

  function sim(path, t0, nodes, M, cfg) {
    const k = 1 + cfg.pad / 100;
    let t = t0;
    const arr = [t0], start = [t0], dep = [t0], wait = [0], late = [false];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      t += M[a][b] * k;
      arr[i] = t;
      let lo = null, hi = null;
      if (b === 1) { lo = cfg.aOpen; hi = cfg.aClose; }
      else if (b > 1) { lo = nodes[b].nb; hi = nodes[b].na; }
      let w = 0;
      if (lo != null && t < lo) { w = lo - t; t = lo; }
      wait[i] = w;
      late[i] = hi != null && t > hi + 1e-9;
      start[i] = t;
      t += svcOf(b, nodes, cfg);
      dep[i] = t;
    }
    return { arr, start, dep, wait, late, end: t };
  }

  const travel = (path, M) => { let s = 0; for (let i = 1; i < path.length; i++) s += M[path[i - 1]][path[i]]; return s; };
  const lateCount = (r) => r.late.reduce((n, x) => n + (x ? 1 : 0), 0);

  function twoOpt(seq, fixedPrefix, wrap, M, okFn, scoreFn) {
    let best = seq.slice(), improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = fixedPrefix; i < best.length - 1; i++) {
        for (let j = i + 1; j < best.length; j++) {
          const cand = best.slice(0, i).concat(best.slice(i, j + 1).reverse(), best.slice(j + 1));
          if (okFn(cand) && scoreFn(cand) < scoreFn(best) - 1e-6) { best = cand; improved = true; }
        }
      }
    }
    return best;
  }

  /** Cafes need pastry early and bread can wait, so score an order by drive time PLUS how late the last pastry lands
   *  and the average pastry arrival. Local search from a few fixed starting orders (same input, same answer). */
  function pastryFirst(seed, wrap, M, nodes, cfg) {
    const W = cfg.pastryWeight ?? 0.5;
    const score = p => {
      const path = wrap(p), r = sim(path, cfg.depart, nodes, M, cfg);
      let sum = 0, n = 0, last = 0;
      for (let i = 1; i < path.length - 1; i++) if (nodes[path[i]].pastry) { const a = r.arr[i] - cfg.depart; sum += a; n++; if (a > last) last = a; }
      return travel(path, M) * (1 + cfg.pad / 100) + 1000 * lateCount(r) + (n ? W * (last + sum / n) : 0);
    };
    let rnd = 7; const rand = () => (rnd = (rnd * 48271) % 2147483647) / 2147483647;
    const starts = [seed, seed.slice().sort((a, b) => (nodes[b].pastry ? 1 : 0) - (nodes[a].pastry ? 1 : 0))];
    for (let s = 0; s < 6; s++) { const o = seed.slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; } starts.push(o); }
    let best = null, bv = Infinity;
    for (const st of starts) {
      let o = st.slice(), v = score(o), better = true, guard = 0;
      const tryIt = c => { const w = score(c); if (w < v - 1e-6) { o = c; v = w; better = true; } };
      while (better && guard++ < 40) {
        better = false;
        for (let L = 1; L <= 3; L++) for (let i = 0; i + L <= o.length; i++) for (let j = 0; j <= o.length - L; j++) {
          if (i === j) continue;
          const seg = o.slice(i, i + L), rest = o.slice(0, i).concat(o.slice(i + L));
          tryIt(rest.slice(0, j).concat(seg, rest.slice(j)));
        }
        for (let i = 0; i < o.length - 1; i++) for (let j = i + 1; j < o.length; j++) tryIt(o.slice(0, i).concat(o.slice(i, j + 1).reverse(), o.slice(j + 1)));
      }
      if (v < bv) { bv = v; best = o; }
    }
    return best || seed;
  }

  /** No airport today (north route, Sunday, or the driver switched it off): bakery -> stops -> bakery.
   *  Honours "first"/"last", time windows and the pastry-early nudge. Never includes node 1. */
  function planLoop(M, nodes, cfg) {
    const idx = []; for (let i = 2; i < nodes.length; i++) idx.push(i);
    const firstL = idx.filter(i => nodes[i].lock === 'first');
    const lastL = idx.filter(i => nodes[i].lock === 'last' && !firstL.includes(i));
    const rem = idx.filter(i => !firstL.includes(i) && !lastL.includes(i));
    const wrap = p => [0, ...firstL, ...p, ...lastL, 0];
    let mid = [];
    while (rem.length) {
      let best = null;
      const baseT = travel(wrap(mid), M);
      for (const c of rem) {
        for (let pos = 0; pos <= mid.length; pos++) {
          const p = mid.slice(0, pos).concat(c, mid.slice(pos));
          const r = sim(wrap(p), cfg.depart, nodes, M, cfg);
          let cost = travel(wrap(p), M) - baseT + 1000 * lateCount(r);
          if (nodes[c].pastry) cost += 0.2 * (r.arr[firstL.length + pos + 1] - cfg.depart) - (cfg.pastryBonus ?? 8);
          if (!best || cost < best.cost) best = { c, p, cost };
        }
      }
      mid = best.p; rem.splice(rem.indexOf(best.c), 1);
    }
    if (idx.length <= 40 && idx.some(i => nodes[i].pastry)) mid = pastryFirst(mid, wrap, M, nodes, cfg);
    else {
      const late = p => lateCount(sim(wrap(p), cfg.depart, nodes, M, cfg));
      const lc0 = late(mid);
      mid = twoOpt(mid, 0, wrap, M, p => late(p) <= lc0, p => travel(wrap(p), M));
    }
    return [...firstL, ...mid, ...lastL];
  }

  /** Returns order: array of node indices; includes 1 (airport) only when cfg.airport is on. */
  function plan(M, nodes, cfg) {
    if (!cfg.airport) return planLoop(M, nodes, cfg);
    const limit = cfg.aClose - cfg.buffer;
    const idx = []; for (let i = 2; i < nodes.length; i++) idx.push(i);
    const firstL = idx.filter(i => nodes[i].lock === 'first' && nodes[i].side !== 'post');
    const lastL = idx.filter(i => nodes[i].lock === 'last');
    const taken = new Set([...firstL, ...lastL]);
    const cand = idx.filter(i => !taken.has(i) && nodes[i].side !== 'post' &&
      !(nodes[i].nb != null && nodes[i].nb > cfg.aClose));

    // ---- pre-airport leg: cheapest insertion, keep the airport arrival <= limit
    const preWrap = p => [0, ...p, 1];
    const feasPre = p => {
      const r = sim(preWrap(p), cfg.depart, nodes, M, cfg);
      return lateCount(r) === 0 && r.arr[r.arr.length - 1] <= limit + 1e-9;
    };
    let pre = firstL.slice();
    let base = travel(preWrap(pre), M);
    for (;;) {
      let best = null;
      for (const c of cand) {
        if (pre.includes(c)) continue;
        for (let pos = firstL.length; pos <= pre.length; pos++) {
          const p = pre.slice(0, pos).concat(c, pre.slice(pos));
          if (!feasPre(p)) continue;
          const cost = travel(preWrap(p), M) - base - (nodes[c].pastry ? (cfg.pastryBonus ?? 8) : 0);
          if (!best || cost < best.cost) best = { p, cost };
        }
      }
      if (!best) break;
      pre = best.p; base = travel(preWrap(pre), M);
    }
    pre = twoOpt(pre, firstL.length, preWrap, M, feasPre, p => travel(preWrap(p), M));

    const rPre = sim(preWrap(pre), cfg.depart, nodes, M, cfg);
    const airDep = rPre.dep[rPre.dep.length - 1];

    // ---- post-airport leg: cheapest insertion, pastry nudged earlier
    const postWrap = p => [1, ...p, ...lastL, 0];
    const rem = idx.filter(i => !pre.includes(i) && !lastL.includes(i));
    let post = [];
    while (rem.length) {
      let best = null;
      const baseT = travel(postWrap(post), M);
      for (const c of rem) {
        for (let pos = 0; pos <= post.length; pos++) {
          const p = post.slice(0, pos).concat(c, post.slice(pos));
          const r = sim(postWrap(p), airDep, nodes, M, cfg);
          let cost = travel(postWrap(p), M) - baseT + 1000 * lateCount(r);
          if (nodes[c].pastry) cost += 0.2 * (r.arr[pos + 1] - airDep);
          if (!best || cost < best.cost) best = { c, p, cost };
        }
      }
      post = best.p; rem.splice(rem.indexOf(best.c), 1);
    }
    const postLate = p => lateCount(sim(postWrap(p), airDep, nodes, M, cfg));
    const lc0 = postLate(post);
    post = twoOpt(post, 0, postWrap, M, p => postLate(p) <= lc0, p => travel(postWrap(p), M));

    return [...pre, 1, ...post, ...lastL];
  }

  /** Full-day timing for a given order (node indices incl. 1). */
  function evaluate(order, M, nodes, cfg) {
    const path = [0, ...order, 0];
    const r = sim(path, cfg.depart, nodes, M, cfg);
    const ai = path.indexOf(1);          // -1 when there is no airport today
    return {
      path, r,
      airportIndex: ai,
      airportArrive: ai < 0 ? null : r.arr[ai],
      airportSlack: ai < 0 ? null : cfg.aClose - r.arr[ai],
      preCount: ai < 0 ? path.length - 2 : ai - 1,
      postCount: ai < 0 ? 0 : path.length - 2 - ai,
      finish: r.end,
      driveMin: travel(path, M) * (1 + cfg.pad / 100),
      lateCount: lateCount(r),
    };
  }

  // Two habits read off Dennis's 12/26 and 12/28 lists, applied to a replayed order on a day without a list.
  // 1. The far north is one loop. With Georgetown: Domain, Round Rock, Georgetown, Leander, Cedar Park, Parmer.
  //    Without it: Leander, Cedar Park, Parmer, Round Rock, Domain.
  // 2. Bread-only stops near the bakery go last. His exception: Local Pastures goes before Violet Crown.
  const NEAR_HOME_KM = 4.5;
  function zoneOf(n, georgetown) {
    if (n.lat < 30.38) return null;
    if (n.lat > 30.57) return n.lng > -97.75 ? 'G' : 'L';
    if (n.lat > 30.46 && n.lng > -97.72) return 'RR';
    if (n.lat > 30.49 && n.lng <= -97.79) return 'CP';
    if (n.lat > 30.44 && n.lng <= -97.74) return 'PA';
    if (n.lat > 30.46) return 'RR';
    return georgetown && n.lng <= -97.735 ? 'DW' : 'D';
  }
  function dennisHabits(order, nodes, depot) {
    let out = order.slice();
    // Learned from North lists only: leave South, out-of-city and very short runs alone.
    if (out.length < 8 || out.some((i) => nodes[i].lat < 30.24)) return out;
    const georgetown = out.some((i) => nodes[i].lat > 30.57 && nodes[i].lng > -97.75);
    const ring = georgetown ? ['D', 'RR', 'G', 'L', 'CP', 'PA', 'DW'] : ['L', 'CP', 'PA', 'RR', 'D'];
    const far = out.filter((i) => zoneOf(nodes[i], georgetown));
    if (far.length) {
      const at = out.indexOf(far[0]);
      const loop = far.slice().sort((a, b) => ring.indexOf(zoneOf(nodes[a], georgetown)) - ring.indexOf(zoneOf(nodes[b], georgetown)));
      out = out.filter((i) => !far.includes(i));
      out.splice(at, 0, ...loop);
    }
    const km = (a, b) => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 96);
    const isLP = (i) => /local pastures/i.test(nodes[i].name), isVC = (i) => /violet crown/i.test(nodes[i].name);
    const home = out.filter((i) => nodes[i].breadOnly && km(nodes[i], depot || nodes[0]) <= NEAR_HOME_KM && !(isLP(i) && out.some(isVC)));
    out = out.filter((i) => !home.includes(i)).concat(home);
    const lp = out.find(isLP);
    if (lp !== undefined && out.some(isVC)) { out = out.filter((i) => i !== lp); out.splice(out.findIndex(isVC), 0, lp); }
    return out;
  }

  const api = { plan, evaluate, sim, travel, dennisHabits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Planner = api;
})(typeof window !== 'undefined' ? window : globalThis);

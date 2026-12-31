/* Scan clean-up and place matching for the Morning Run page. Pure functions, no DOM, so node can test them
 * (tools/test_scanmatch.js). Rules and reasons: docs/outbound-scan-format.md.
 *
 * The reader hands back whatever the Outbound card says: "Jo`s Coffee Red River - Order",
 * "1000 E 41st, Suite G100, Texas, 78751". Printed addresses have NO city: the ZIP is the locality.
 */
(function (root) {
  const STOPW = new Set(['coffee', 'cafe', 'the', 'and', 'co', 'bar', 'shop', 'house', 'roasters', 'roasting', 'bakery', 'austin', 'tx', 'of', 'at', 'in', 'order']);
  // Words that say which side of a road or what kind of road. They never identify a street by themselves.
  const FILLER = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'st', 'rd', 'blvd', 'ave', 'ln', 'dr', 'pkwy', 'hwy', 'ct', 'cir', 'pl', 'trl', 'way', 'fwy', 'expy', 'loop', 'jr']);
  const ABBR = { north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
    street: 'st', road: 'rd', boulevard: 'blvd', avenue: 'ave', lane: 'ln', drive: 'dr', parkway: 'pkwy', highway: 'hwy', court: 'ct',
    circle: 'cir', place: 'pl', trail: 'trl', freeway: 'fwy', expressway: 'expy' };

  /** Lowercase, no accents, no apostrophes of ANY kind (the Outbound app prints a backtick: Jo`s). */
  const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[`'\u2018\u2019\u00b4\u02bc]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const toks = (s) => norm(s).split(' ').filter((t) => t && !STOPW.has(t)).map((t) => ABBR[t] || t);

  /** "Jo`s Coffee Red River - Order" -> "Jo's Coffee Red River". */
  function cleanName(s) {
    return String(s == null ? '' : s).replace(/\s*[-\u2013\u2014]\s*Order\s*$/i, '').replace(/[`\u00b4\u2018\u2019]/g, "'")
      .replace(/(\S)-\s+/g, '$1 - ').replace(/\s{2,}/g, ' ').trim();
  }

  /** Street words reduced to the ones that identify the road: "N Lamar Boulevard" -> ["lamar"]; "E MLK Jr" -> [martin luther king]. */
  function coreTokens(street) {
    const out = [];
    norm(street).split(' ').forEach((t) => {
      if (!t) return;
      if (t === 'mlk') { out.push('martin', 'luther', 'king'); return; }
      const a = ABBR[t] || t;
      if (!FILLER.has(a)) out.push(a);
    });
    return out;
  }

  const ZIPCITY = { '78613': 'Cedar Park', '78641': 'Leander', '78664': 'Round Rock', '78665': 'Round Rock', '78681': 'Round Rock',
    '78626': 'Georgetown', '78628': 'Georgetown', '78633': 'Georgetown', '78660': 'Pflugerville', '78653': 'Manor', '78734': 'Lakeway',
    '78738': 'Bee Cave', '78620': 'Dripping Springs', '78666': 'San Marcos', '78640': 'Kyle', '78610': 'Buda', '78746': 'Austin' };
  /** City for a ZIP, or null if unknown. Austin ZIPs are 787xx (78613, 78641 and the like are listed above and win). */
  function zipCity(zip) {
    if (!zip) return null;
    if (ZIPCITY[zip]) return ZIPCITY[zip];
    return /^787\d\d$/.test(zip) ? 'Austin' : null;
  }

  const UNIT_WORD = /^(suite|ste|unit|bldg|building|apt|room|rm|fl|floor|#)/i;
  /** "1551 E Old Settlers Blvd, Ste 240, Texas, 78664" -> { num, street, unit, zip, city }. City is only what is printed. */
  function parseAddress(raw) {
    let s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
    const o = { num: null, street: '', unit: '', zip: '', city: '' };
    if (!s) return o;
    const z = s.match(/\b(\d{5})(?:-\d{4})?\s*$/);
    if (z) { o.zip = z[1]; s = s.slice(0, z.index).trim().replace(/[,\s]+$/, ''); }
    s = s.replace(/[,\s]*\b(Texas|TX)\.?\s*$/i, '').trim();
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    let street = parts.shift() || '';
    const inline = street.match(/\s+(#\S.*|(?:suite|ste|unit|bldg|building|apt|room|rm)\.?\s+\S.*)$/i);
    if (inline) { o.unit = inline[1].trim(); street = street.slice(0, inline.index).trim(); }
    const units = [];
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      if (UNIT_WORD.test(p) || /^[a-z]?\d{1,5}[a-z]?$/i.test(p) || /^[a-z]\d+$/i.test(p)) units.push(p);
      else if (last && /^[a-z .'-]+$/i.test(p)) o.city = p;     // "Austin", "Round Rock"
      else units.push(p);
    });
    if (units.length) o.unit = [o.unit, ...units].filter(Boolean).join(' ');
    const n = street.match(/^(\d{1,6})\b\s*(.*)$/);
    if (n) { o.num = n[1]; o.street = n[2].replace(/[.,]+$/, '').trim(); } else o.street = street;
    return o;
  }

  const meters = (a, b) => { if (a.lat == null || b.lat == null) return Infinity; const d = Math.PI / 180, R = 6371000;
    const x = (b.lng - a.lng) * d * Math.cos((a.lat + b.lat) / 2 * d), y = (b.lat - a.lat) * d; return R * Math.sqrt(x * x + y * y); };
  const plain = (s) => norm(s).split(' ').map((t) => ABBR[t] || t).join(' ');
  const subset = (a, b) => a.length && a.every((t) => b.includes(t));
  const parsedCache = new WeakMap();   // never store the parse on the place itself: places get saved to disk and localStorage
const accAddr = (a) => { let p = parsedCache.get(a); if (!p) { p = parseAddress(a.address); parsedCache.set(a, p); } return p; };
  const cityOf = (a) => a.zip ? zipCity(a.zip) : (accAddr(a).city || 'Austin');

  /**
   * Ranked places for one thing the reader found.
   * item: { name, address, location_hint }.  accounts: [{name, chain, address, zip?, lat, lng}].
   * score 1.0 = same street number + same road (+ ZIP/town when known) and the name agrees;
   * 0.6 = same address, name unrelated (a different business may have moved in): never auto-picked;
   * name-only matches cap at 0.8, and at 0.5 when both sides print a street number and they differ.
   */
  function candidates(item, accounts) {
    const p = parseAddress(item.address);
    const qn = toks(cleanName(item.name)), qh = toks(item.location_hint);
    const core = coreTokens(p.street);
    const pcity = zipCity(p.zip);
    const out = [];
    for (const a of accounts) {
      const ap = accAddr(a), acity = cityOf(a), acore = coreTokens(ap.street);
      if (pcity && acity && pcity !== acity) continue;                 // a Round Rock ZIP never matches an Austin place
      if (p.zip && a.zip && p.zip !== a.zip) continue;
      const set = new Set(toks(a.name + ' ' + (a.chain || '') + ' ' + (a.address || '')));
      const nameHit = qn.length ? qn.filter((t) => set.has(t)).length / qn.length : 0;
      const hintHit = qh.length ? qh.filter((t) => set.has(t)).length / qh.length : 0;
      const sameAddr = !!(p.num && ap.num === p.num && (core.length && acore.length ? (subset(core, acore) || subset(acore, core))
        : !core.length && !acore.length && plain(p.street) === plain(ap.street)));      // "48 East Ave" is all filler words
      let score, why;
      if (sameAddr) { score = nameHit > 0 ? 1 : 0.6; why = nameHit > 0 ? 'address+name' : 'address only'; }
      else {
        score = nameHit * 0.8 + hintHit * 0.2; why = 'name';
        if (p.num && ap.num && p.num !== ap.num) score = Math.min(score, 0.5);   // a different branch
        if (score > 0.8) score = 0.8;
        if (!p.num && norm(cleanName(item.name)) === norm(a.name)) { score = 0.95; why = 'exact name'; }   // card cut off at the edge of the photo
      }
      if (score >= 0.4) out.push({ a, score, why, nameHit, curated: a.source === 'osm' ? 0 : 1 });
    }
    // Ties go to the hand-curated entry: the directory also holds loose OpenStreetMap copies of the same shop.
    return out.sort((x, y) => y.score - x.score || y.nameHit - x.nameHit || y.curated - x.curated || x.a.name.localeCompare(y.a.name)).slice(0, 8);
  }

  /** The place to select without asking, or null. Two entries for the same spot (under 60 m) count as one place. */
  function autoPick(c) {
    const top = c && c[0]; if (!top || top.score < 0.9) return null;
    const key = (a) => { const q = accAddr(a); return q.num ? q.num + '|' + coreTokens(q.street).join('-') : null; };
    const rivals = c.slice(1).filter((x) => x.score >= top.score - 0.01 && meters(top.a, x.a) > 60 && !(key(top.a) && key(top.a) === key(x.a)));
    return rivals.length ? null : top.a;
  }

  /** Structured Nominatim parameters. Never "Austin" unless the ZIP says Austin. */
  function geocodeParams(item) {
    const p = parseAddress(item.address);
    const city = p.city || zipCity(p.zip) || '';
    if (!p.num || !p.street) return null;
    const q = { street: p.num + ' ' + p.street.replace(/\.$/, '').replace(/\bMLK\b\.?(\s+Jr\.?)?/i, 'Martin Luther King Jr Blvd'), state: 'Texas', country: 'us' };
    if (p.zip) q.postalcode = p.zip;
    if (city) q.city = city;
    return q;
  }
  /** The same lookup without the house number: finds the road when the map lacks that number. Result is approximate. */
  function geocodeStreetOnly(item) { const q = geocodeParams(item); if (!q) return null; q.street = q.street.replace(/^\d+\s+/, ''); return q; }
  /** Looser second attempt: the business by name in its own town. */
  function geocodeFallback(item) {
    const p = parseAddress(item.address);
    return [cleanName(item.name), p.city || zipCity(p.zip) || '', 'TX', p.zip || ''].filter(Boolean).join(' ');
  }

  /** The record we keep for a new place (public info only). */
  function placeFromScan(item, geo, source) {
    const p = parseAddress(item.address);
    const city = p.city || zipCity(p.zip) || 'Austin';
    return { name: cleanName(item.name), chain: '', address: [p.num ? p.num + ' ' + p.street : p.street, city + ', TX' + (p.zip ? ' ' + p.zip : '')].join(', '),
      unit: p.unit || '', zip: p.zip || '', lat: +geo.lat, lng: +(geo.lng != null ? geo.lng : geo.lon), source: source || 'photo lookup' };
  }

  const dropOf = (it) => { const m = [it.name, it.items, it.instructions, it.location_hint].filter(Boolean).join(' ').match(/drop:?\s*(\d{1,3})/i); return m ? +m[1] : null; };

  // ---- sections: four lists a day (north/south x pastry/bread), plus out of city on its own days ----
  const REGION3 = { NOR: 'north', SOU: 'south', OOC: 'out_of_city', OUT: 'out_of_city', OOT: 'out_of_city' };   // OOC/OUT/OOT are guesses until a real out-of-city header is seen
  const PRODUCT3 = { PAS: 'pastry', BRD: 'bread' };
  const REGION_NAME = { north: 'North', south: 'South', out_of_city: 'Out of city' };
  const CODE3 = { north: 'NOR', south: 'SOU', out_of_city: 'OOC' };
  /** "NORPAS" -> { code, raw3, region: 'north', product: 'pastry' }. Any 3 letters + PAS/BRD parse; region is null if the 3 letters are unknown. */
  function parseListCode(text, regionMap) {
    const m = String(text == null ? '' : text).match(/\b([A-Za-z]{3})(PAS|BRD)\b/i);
    if (!m) return null;
    const raw3 = m[1].toUpperCase();
    return { code: raw3 + m[2].toUpperCase(), raw3, region: (regionMap && regionMap[raw3]) || REGION3[raw3] || null, product: PRODUCT3[m[2].toUpperCase()] };
  }
  const listKey = (region, product) => region + '|' + product;
  const listName = (key) => { const [r, p] = String(key).split('|'); return (REGION_NAME[r] || r) + ' ' + p; };
  const sectionsOf = (key) => { const [r, p] = String(key).split('|'); return { region: r, product: p }; };

  /** The page header, wherever the reader put it. Returns { code, raw3, region, product, route } or null. `route` is kept as an alias of region. */
  function listOf(read, regionMap) {
    const hay = JSON.stringify([read && read.notes, ...((read && read.stops) || []).map((s) => [s.name, s.instructions, s.items, s.location_hint, s.list_code])]);
    const l = parseListCode(hay, regionMap);
    if (l) return { ...l, route: l.region };
    const routes = new Set(((read && read.stops) || []).map((s) => s.route).filter((r) => r && r !== 'unknown'));
    return routes.size === 1 ? { code: null, raw3: null, region: [...routes][0], product: null, route: [...routes][0] } : null;
  }

  /** Business type from the name. Public-facing guess only: Jesse can correct it in the saved place. */
  function inferKind(name) {
    const t = ' ' + norm(name) + ' ';
    const has = (re) => re.test(t);
    if (has(/ (books?|bookstore|bookshop|bookpeople) /)) return 'bookstore';
    if (has(/ (butcher|grocery|market|cheese|deli|provisions?|mercantile|pantry|foods?) /)) return 'grocery';
    if (has(/ (brewing|brewery|brewers?|beerworks|beer|taproom|brew works) /)) return 'brewery';
    if (has(/ (pub|tavern|saloon|cocktails?|lounge|bar|beer|ale|biergarten) /)) return 'bar';
    if (has(/ (hotel|inn|suites|resort) /)) return 'hotel';
    if (has(/ (coffee|cafe|espresso|roasters?|roasting|beans|tea|teahouse|bakery|donuts?|kolaches?|eats) /)) return 'cafe';
    if (has(/ (houndstooth|perky|instill|mazur|cuppa|dame|jos|saten|sa ten) /)) return 'cafe';
    return 'other';
  }

  const uniq = (a, v) => (v && !a.includes(v) ? [...a, v] : a);
  /** Put a list (and its drop number) onto a stop or saved place. A place on both lists ends up with both products. */
  function tagStop(st, key, drop) {
    if (!key) return st;
    const { region, product } = sectionsOf(key);
    st.lists = uniq(st.lists || [], key); st.regions = uniq(st.regions || [], region); st.products = uniq(st.products || [], product);
    if (drop != null) { st.drops = { ...(st.drops || {}), [key]: drop }; }
    if (st.products.includes('pastry')) st.pastry = true;   // a pastry list means deliver early; never switch off a manual yes
    return st;
  }
  /** Same, onto a saved place record: sections / products / drops, never touching name or address. */
  function learnPlace(place, key, drop, kind) {
    if (!key) return place;
    const { region, product } = sectionsOf(key);
    place.sections = uniq(place.sections || [], region); place.products = uniq(place.products || [], product);
    if (drop != null) place.drops = { ...(place.drops || {}), [key]: drop };
    if (!place.kind && kind) place.kind = kind;
    return place;
  }
  /** Stable key for a place so what we learn about a directory entry can be kept beside it. */
  function placeKey(a) { const p = parseAddress(a.address); return p.num ? [p.num, coreTokens(p.street).join('-'), a.zip || p.zip || ''].join('|') : 'n:' + norm(a.name); }

  /** One entry per business when top and bottom photos overlap (the same card read twice). */
  // Overlapping photos of the same iPad page repeat cards. A repeat is the same address, or the same
  // business name where the street numbers agree (or one photo cut the number off). Two branches of a
  // chain have different numbers, so they stay separate.
  function dedupeStops(stops) {
    const out = [], infos = [];
    for (const s of stops) {
      const p = parseAddress(s.address), nm = norm(cleanName(s.name)), key = p.num ? [p.num, coreTokens(p.street).join('-'), p.zip].join('|') : '';
      let at = -1;
      for (let i = 0; i < out.length && at < 0; i++) {
        const q = infos[i];
        if (key && q.key && key === q.key) at = i;
        else if (nm && nm === q.nm && (!p.num || !q.p.num || p.num === q.p.num) && (!p.zip || !q.p.zip || p.zip === q.p.zip)) at = i;
      }
      if (at < 0) { infos.push({ key, nm, p }); out.push(s); continue; }
      const prev = out[at];
      if (nm && infos[at].nm && nm !== infos[at].nm && p.num) prev.orders = uniq(prev.orders || [cleanName(prev.name)], cleanName(s.name));   // two accounts, one door
      ['address', 'items', 'instructions', 'location_hint', 'position', 'not_before', 'be_there_by', 'drop', 'list_code'].forEach((f) => { if ((prev[f] == null || prev[f] === '') && s[f] != null && s[f] !== '') prev[f] = s[f]; });
      if (s.items && prev.items && !prev.items.includes(s.items)) prev.items += ' · ' + s.items;
      if (prev.confidence === 'low' && s.confidence === 'high') prev.confidence = 'high';
      if (!infos[at].p.num && p.num) { infos[at].p = p; infos[at].key = key; }
    }
    return out;
  }

  /** Several photos, each read on its own, into one list. A photo without the page header takes the list of the photo it
   *  overlaps, or else the photo before it. Repeats are merged inside a list; a place on both lists stays on both. */
  function mergePhotos(reads, regionMap) {
    const ph = reads.map((r) => ({ stops: r.stops.map((s) => ({ ...s, name: cleanName(s.name) })), list: listOf(r, regionMap) }));
    const code = ph.map((p) => (p.list && p.list.code) || null);
    const idOf = (s) => { const p = parseAddress(s.address); return p.num ? placeKey(s) + '#' + norm(s.name) : null; };
    const own = code.slice();
    ph.forEach((p, i) => {
      if (code[i]) return;
      const ids = new Set(p.stops.filter((s) => !s.is_airport || idOf(s)).map(idOf).filter(Boolean));
      const hits = ph.map((o, j) => (own[j] ? o.stops.filter((s) => ids.has(idOf(s))).length : 0)), best = Math.max(0, ...hits);
      if (best) code[i] = own[hits.indexOf(best)];
      else code[i] = code.slice(0, i).reverse().find(Boolean) || null;
    });
    const groups = new Map();
    ph.forEach((p, i) => p.stops.forEach((s) => { s.list_code = code[i]; const k = code[i] || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }));
    return { stops: [...groups.values()].flatMap(dedupeStops), uncoded: code.some((c, i) => !c && ph[i].stops.length), notes: reads.map((r) => r.notes).filter(Boolean).join(' ') };
  }
  /** A stand-in spot until the map answers: the middle of the places we know in that ZIP, else downtown. */
  function roughSpot(item, accounts) {
    const z = parseAddress(item.address).zip, near = accounts.filter((a) => z && (a.zip || accAddr(a).zip) === z && a.lat != null);
    const mid = (f) => near.reduce((t, a) => t + a[f], 0) / near.length;
    return near.length ? { lat: mid('lat'), lng: mid('lng') } : { lat: 30.2672, lng: -97.7431 };
  }

  const api = { mergePhotos, roughSpot, REGION3, CODE3, REGION_NAME, parseListCode, listKey, listName, sectionsOf, inferKind, tagStop, learnPlace, placeKey, norm, toks, cleanName, coreTokens, zipCity, parseAddress, candidates, autoPick, geocodeParams, geocodeFallback, geocodeStreetOnly, placeFromScan, dropOf, listOf, dedupeStops };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ScanMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);

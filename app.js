/* FlowNourish — app logic. Everything stays on this device (localStorage),
   optionally encrypted with a passcode (AES-GCM, key from PBKDF2). */
'use strict';

/* ---------------- Utilities ---------------- */
// "?ns=name" keeps a separate data set, so automated tests never touch real data.
const NS = new URLSearchParams(location.search).get('ns');
const STORE = 'flownourish.v1' + (NS ? `.${NS.replace(/[^a-z0-9_-]/gi, '')}` : '');
const ENC = STORE + '.enc';

const pad = n => String(n).padStart(2, '0');
const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => toISO(new Date());
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return toISO(d); };
const diffDays = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000); // b minus a
const fmt = (iso, o = { weekday: 'short', month: 'short', day: 'numeric' }) => parseISO(iso).toLocaleDateString(undefined, o);
const fmtShort = iso => fmt(iso, { month: 'short', day: 'numeric' });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9%\s-]/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const r1 = n => n == null ? '–' : (Math.round(n * 10) / 10).toString();
const uid = () => Math.random().toString(36).slice(2, 10);
const range = (a, b) => { const out = []; for (let d = a; d <= b; d = addDays(d, 1)) out.push(d); return out; };

/* ---------------- State & storage ---------------- */
function defaultState() {
  return {
    version: 1,
    profile: {
      onboarded: false, cycleLength: 28, periodLength: 5, topSymptoms: [],
      theme: 'system', reminders: { enabled: false, time: '20:00' }, lastReminder: null, waterGoal: 8,
    },
    periods: [],     // { start, end|null }
    days: {},        // iso -> { flow, clots, sym:{}, checked, foods:[] }
    personal: {},    // food key -> { status:'safe'|'trigger', name, reason, auto }
    wrapups: {},     // period start -> { generatedAt, seen }
    stats: { checks: {}, recent: [] },
  };
}
function hydrate(obj) {
  const d = defaultState();
  const s = Object.assign(d, obj || {});
  s.profile = Object.assign(defaultState().profile, s.profile || {});
  s.profile.reminders = Object.assign({ enabled: false, time: '20:00' }, s.profile.reminders || {});
  s.stats = Object.assign({ checks: {}, recent: [] }, s.stats || {});
  return migrate(s);
}

// Bring older saved data up to the current shape.
function migrate(s) {
  Object.values(s.days || {}).forEach(d => {
    d.sym = d.sym && typeof d.sym === 'object' ? d.sym : {};
    d.foods = Array.isArray(d.foods) ? d.foods : [];
    if (d.remedies !== undefined && !Array.isArray(d.remedies)) d.remedies = [];
  });
  s.periods = (s.periods || []).filter(p => p && /^\d{4}-\d{2}-\d{2}$/.test(p.start));
  s.version = 2;
  return s;
}

// A backup must look like FlowNourish data before it replaces anything.
function validBackup(obj) {
  const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
  const isoOk = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
  return isObj(obj) && isObj(obj.profile) && isObj(obj.days) && Object.keys(obj.days).every(isoOk) &&
    (obj.periods === undefined || (Array.isArray(obj.periods) && obj.periods.every(p => isObj(p) && isoOk(p.start) && (p.end == null || isoOk(p.end)))));
}

let S = defaultState();
let cryptoKey = null, cryptoSalt = null;
let saveChain = Promise.resolve();

const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const canEncrypt = !!(window.crypto && crypto.subtle);

async function deriveKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 250000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptText(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, new TextEncoder().encode(text));
  return { v: 1, salt: b64(cryptoSalt), iv: b64(iv), data: b64(data) };
}
async function decryptBlob(blob, pin) {
  const salt = unb64(blob.salt);
  const k = await deriveKey(pin, salt);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, k, unb64(blob.data));
  return { key: k, salt, text: new TextDecoder().decode(plain) };
}

function save() {
  const snapshot = JSON.stringify(S);
  if (cryptoKey) {
    saveChain = saveChain.then(() => encryptText(snapshot)).then(blob => {
      localStorage.setItem(ENC, JSON.stringify(blob));
      localStorage.removeItem(STORE);
    }).catch(err => { console.error(err); toast('Could not save. Storage may be full.'); });
  } else {
    try {
      localStorage.setItem(STORE, snapshot);
      localStorage.removeItem(ENC);
    } catch (err) { console.error(err); toast('Could not save. Storage may be full.'); }
  }
}

/* ---------------- Food engine ---------------- */
const FOOD_BY_TERM = new Map();
const TERMS = [];
FOODS.forEach(f => {
  f.tags = f.t.split(/\s+/).filter(Boolean);
  f.key = norm(f.n);
  [f.n, ...(f.a || [])].forEach(t => {
    const k = norm(t);
    if (!FOOD_BY_TERM.has(k)) FOOD_BY_TERM.set(k, f);
    TERMS.push({ term: k, food: f });
  });
});
TERMS.sort((a, b) => b.term.length - a.term.length);
const findFood = name => FOOD_BY_TERM.get(norm(name));

function singular(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 3 && w.endsWith('es') && FOOD_BY_TERM.has(w.slice(0, -2))) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s')) return w.slice(0, -1);
  return w;
}

// Break a free-text query into known foods and modifiers.
function parseQuery(text) {
  const q = norm(text);
  if (!q) return null;
  const exact = FOOD_BY_TERM.get(q) || FOOD_BY_TERM.get(singular(q));
  if (exact) return { foods: [exact], mods: [] };
  const fixed = typoFix(q);
  if (fixed) return { foods: [fixed], mods: [], corrected: true };

  let rest = ` ${q} `;
  const found = []; // { food, pos } so components keep the order they were typed in
  const add = (food, pos, term) => { if (!found.some(x => x.food === food)) found.push({ food, pos, term }); };
  for (const { term, food } of TERMS) {
    const pat = ` ${term} `;
    if (rest.includes(pat)) {
      add(food, ` ${q} `.indexOf(pat), term);
      rest = rest.split(pat).join(' | ');
    }
  }
  // "decaf black tea": "decaf" is a describing word here, not the food Decaf coffee.
  const isWord = x => x.term && (x.term in REMOVERS || x.term in MODIFIERS);
  if (found.length > 1 && found.some(x => !isWord(x))) {
    for (let i = found.length - 1; i >= 0; i--) if (isWord(found[i])) found.splice(i, 1);
  }
  rest.split(/[\s|]+/).filter(w => w.length > 2).forEach(w => {
    const f = FOOD_BY_TERM.get(singular(w));
    if (f) add(f, ` ${q} `.indexOf(` ${w}`));
  });
  found.sort((a, b) => a.pos - b.pos);
  const foods = found.map(x => x.food);
  // A describing word ("spicy", "fried") belongs to the next food after it, else the one before it.
  const mods = [];
  const modsFor = new Map();
  const removeFor = new Map();
  const attach = (map, word, tags) => {
    const pos = ` ${q} `.indexOf(` ${word} `);
    if (pos < 0) return false;
    const target = found.find(x => x.pos >= pos) || found[found.length - 1];
    if (!target) return true;
    const list = map.get(target.food) || [];
    tags.forEach(t => { if (!list.includes(t)) list.push(t); });
    map.set(target.food, list);
    return true;
  };
  Object.entries(MODIFIERS).forEach(([word, tag]) => {
    if (tag && attach(modsFor, word, [tag]) && !mods.includes(tag)) mods.push(tag);
  });
  let removed = false;
  Object.entries(REMOVERS).forEach(([word, tags]) => { if (attach(removeFor, word, tags)) removed = true; });
  return { foods, mods, modsFor, removeFor, changed: mods.length > 0 || removed };
}

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// Foods whose name is a small typo away from what was typed ("bananna", "gnger tea").
function closeMatches(text, limit = 4) {
  const q = norm(text);
  if (q.length < 3) return [];
  const words = q.split(' ').filter(w => w.length >= 4);
  const best = new Map();
  for (const { term, food } of TERMS) {
    let d = editDistance(q, term);
    if (!term.includes(' ')) words.forEach(w => { d = Math.min(d, editDistance(w, term)); });
    const allowed = term.length >= 7 ? 2 : 1;
    if (d > 0 && d <= allowed && (!best.has(food) || best.get(food) > d)) best.set(food, d);
  }
  return [...best.entries()].sort((a, b) => a[1] - b[1]).map(([f]) => f).slice(0, limit);
}

// The whole search is one small typo away from a single food: use that food.
function typoFix(q) {
  let best = null, bestD = 9;
  for (const { term, food } of TERMS) {
    if (term.length < 5) continue;
    const d = editDistance(q, term);
    if (d > 0 && d <= (term.length >= 7 ? 2 : 1) && d < bestD) { best = food; bestD = d; }
  }
  return best;
}

function suggestions(text, limit = 6) {
  const q = norm(text);
  if (q.length < 2) return [];
  const starts = [], contains = [];
  for (const { term, food } of TERMS) {
    if (term.startsWith(q) || term.split(' ').some(w => w.startsWith(q))) { if (!starts.includes(food)) starts.push(food); }
    else if (term.includes(q) && !contains.includes(food)) contains.push(food);
  }
  return [...starts, ...contains.filter(f => !starts.includes(f))].slice(0, limit);
}

const GI_SENSITIVE = ['fried', 'spicy', 'satfat', 'dairy', 'alcohol', 'caffeine', 'carbonated'];
const BLOAT_SENSITIVE = ['sodium', 'carbonated', 'dairy'];
const CRAMP_SENSITIVE = ['caffeine', 'redmeat', 'alcohol', 'sugar'];
const verdictFromScore = s => s >= 2 ? 'great' : s <= -1.5 ? 'avoid' : 'moderate';
const worse = (a, b) => VERDICTS[a].rank <= VERDICTS[b].rank ? a : b;
const stepUp = v => v === 'avoid' ? 'moderate' : 'great';

function judge(tags, fixed, sym) {
  const uniq = [...new Set(tags)];
  let score = 0;
  const good = [], bad = [], context = [];
  uniq.forEach(t => {
    const info = TAGS[t];
    if (!info) return;
    score += info.w;
    if (info.good) good.push(info.text);
    else if (info.w < 0) bad.push(info.text);
  });
  let verdict = fixed || verdictFromScore(score);
  let ctxScore = 0;
  if (sym) {
    const gi = ['nausea', 'diarrhea'].filter(k => (sym[k] || 0) >= 2);
    const giHits = uniq.filter(t => GI_SENSITIVE.includes(t));
    if (gi.length && giHits.length) {
      ctxScore -= 3;
      context.push(`You logged ${gi.map(symName).join(' and ').toLowerCase()} today. ${capital(tagWords(giHits))} can make it worse.`);
      if (giHits.includes('dairy')) bad.push(TAGS.dairy.text);
    }
    const bloatHits = uniq.filter(t => BLOAT_SENSITIVE.includes(t));
    if ((sym.bloating || 0) >= 3 && bloatHits.length) {
      ctxScore -= 1;
      context.push(`You logged bloating today, and ${tagWords(bloatHits)} can add to it.`);
      if (bloatHits.includes('dairy') && !bad.includes(TAGS.dairy.text)) bad.push(TAGS.dairy.text);
    }
    const crampHits = uniq.filter(t => CRAMP_SENSITIVE.includes(t));
    if ((sym.cramps || 0) >= 3 && crampHits.length) {
      ctxScore -= 1;
      context.push(`Your cramps are strong today, and ${tagWords(crampHits)} can intensify them.`);
    }
    if ((sym.constipation || 0) >= 2 && uniq.includes('fiber')) {
      ctxScore += 0.5;
      context.push('The fibre here can help with the constipation you logged.');
    }
  }
  if (ctxScore) verdict = fixed && ctxScore > 0 ? fixed : verdictFromScore((fixed ? { great: 2, moderate: 0, avoid: -2 }[fixed] : score) + ctxScore);
  if (sym && verdict === 'great' && (sym.cramps || 0) >= 2 && (uniq.includes('mag') || uniq.includes('omega3') || uniq.includes('warm'))) {
    context.push('A good pick for the cramps you logged today.');
  }
  return { verdict, score, good, bad, context };
}
const TAG_WORDS = { fried: 'fried food', spicy: 'spice', satfat: 'heavy fats', dairy: 'dairy', alcohol: 'alcohol', caffeine: 'caffeine',
  carbonated: 'fizzy drinks', sodium: 'salt', redmeat: 'red meat', sugar: 'sugar' };
function tagWords(tags) {
  const w = tags.map(t => TAG_WORDS[t] || t);
  return w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}` : w[0];
}
const capital = s => s.charAt(0).toUpperCase() + s.slice(1);
const symName = id => (SYMPTOMS.find(s => s.id === id) || { label: id }).label;

function analyze(text, iso = today()) {
  const parsed = parseQuery(text);
  if (!parsed) return null;
  const d = S.days[iso];
  const sym = d && d.sym ? d.sym : null;
  const result = { query: text.trim(), iso, components: [], good: [], bad: [], context: [], personal: [], swaps: [], unknown: false };

  let foods = parsed.foods;
  if (!foods.length) {
    if (!parsed.mods.length) {
      result.unknown = true;
      result.title = capital(text.trim());
      result.verdict = 'moderate';
      result.keys = [norm(text)];
      result.tags = [];
      result.suggest = [...new Set([...closeMatches(text), ...suggestions(text.split(/\s+/)[0] || text, 4)])].slice(0, 4);
      applyPersonal(result, [{ key: norm(text), name: result.title, tags: [] }]);
      return result;
    }
    foods = [{ n: capital(text.trim()), key: norm(text), tags: [] }];
  }

  foods.forEach(f => {
    const mods = (parsed.modsFor && parsed.modsFor.get(f)) || (parsed.foods.length ? [] : parsed.mods);
    const removes = (parsed.removeFor && parsed.removeFor.get(f)) || [];
    const tags = [...f.tags.filter(t => !removes.includes(t)), ...mods];
    const changed = mods.length > 0 || f.tags.some(t => removes.includes(t));
    const j = judge(tags, changed ? null : f.f, sym);
    const name = changed && foods.length === 1 ? capital(text.trim()) : f.n;
    result.components.push({ name, key: name === f.n ? f.key : norm(text), region: f.r, tags, food: f, ...j });
  });
  applyPersonal(result, result.components);

  result.verdict = result.components.map(c => c.verdict).reduce(worse);
  result.title = foods.length === 1 && result.components[0].name === foods[0].n ? foods[0].n : capital(text.trim());
  result.keys = result.components.map(c => c.key);
  if (parsed.corrected) result.corrected = text.trim();
  result.tags = [...new Set(result.components.flatMap(c => c.tags))];
  const uniq = a => [...new Set(a)];
  result.good = uniq(result.components.flatMap(c => c.good));
  result.bad = uniq(result.components.flatMap(c => c.bad));
  result.context = result.components.length > 1 ? judge(result.tags, null, sym).context : result.components[0].context;
  result.swaps = result.verdict === 'great' ? [] : findSwaps(result);
  if (result.verdict === 'moderate') result.portion = portionTip(result.tags);
  return result;
}

// One practical tip for foods that are fine in moderation.
function portionTip(tags) {
  if (tags.includes('lowcaffeine')) return 'One cup is fine. Skip a second one today.';
  if (tags.includes('natsugar')) return 'Pair it with protein or nuts to soften the sugar spike.';
  if (tags.includes('refined')) return 'Keep the portion small and add vegetables or protein.';
  if (tags.includes('spicy')) return 'Go easy on the heat if your stomach feels unsettled.';
  if (tags.includes('fried')) return 'A small portion is fine. Balance it with something fresh.';
  if (tags.includes('sodium')) return 'Drink extra water today to offset the salt.';
  if (tags.includes('dairy')) return 'Fine for most people. Skip it if dairy usually bloats you.';
  return 'Fine in a normal portion. Notice how you feel afterwards.';
}

function applyPersonal(result, comps) {
  const lower = s => s && s.charAt(0).toLowerCase() + s.slice(1);
  comps.forEach(c => {
    const p = S.personal[c.key];
    if (!p) return;
    if (p.status === 'trigger') {
      c.verdict = 'avoid';
      result.personal.push({ status: 'trigger', text: `Your history: ${lower(p.reason) || 'you marked this as a personal trigger.'}`, name: c.name });
    } else if (p.status === 'safe') {
      if (c.verdict && !c.tags.includes('alcohol')) c.verdict = stepUp(c.verdict);
      result.personal.push({ status: 'safe', text: `Your history: ${lower(p.reason) || 'you marked this as working well for you.'}`, name: c.name });
    }
  });
}

// Better options for every flagged item, taken in turns so a meal gets a swap for each part.
function findSwaps(result) {
  const inMeal = new Set(result.components.map(c => c.food && c.food.n));
  const usable = n => {
    const f = findFood(n);
    if (!f || inMeal.has(f.n)) return false;
    const p = S.personal[f.key];
    return !(p && p.status === 'trigger');
  };
  const lists = result.components.filter(c => c.verdict !== 'great').map(c => {
    const names = [...(c.food && c.food.s || [])];
    c.tags.filter(t => TAG_SWAPS[t]).sort((a, b) => TAGS[a].w - TAGS[b].w).forEach(t => names.push(...TAG_SWAPS[t]));
    return names.filter(usable);
  });
  const max = lists.length > 1 ? 4 : 3;
  const out = [];
  for (let i = 0; out.length < max && lists.some(l => i < l.length); i++) {
    lists.forEach(l => { if (out.length < max && l[i] && !out.includes(l[i])) out.push(l[i]); });
  }
  return out;
}

/* ---------------- Cycle logic ---------------- */
const sortedPeriods = () => S.periods.slice().sort((a, b) => a.start < b.start ? -1 : 1);
const periodOn = iso => S.periods.find(p => p.start <= iso && iso <= (p.end || today()));
const openPeriod = () => S.periods.find(p => !p.end);

function getDay(iso, create) {
  if (!S.days[iso] && create) S.days[iso] = { flow: null, clots: false, sym: {}, checked: false, foods: [] };
  const d = S.days[iso];
  if (d) { d.sym = d.sym || {}; d.foods = d.foods || []; }
  return d;
}

function cycleStats() {
  const ps = sortedPeriods();
  const starts = ps.map(p => p.start);
  const gaps = [];
  for (let i = 1; i < starts.length; i++) {
    const g = diffDays(starts[i - 1], starts[i]);
    if (g >= 15 && g <= 60) gaps.push(g);
  }
  const lens = ps.filter(p => p.end).map(p => diffDays(p.start, p.end) + 1).filter(l => l >= 1 && l <= 12);
  const cycleLen = gaps.length ? Math.round(avg(gaps.slice(-6))) : S.profile.cycleLength;
  const periodLen = lens.length ? Math.round(avg(lens.slice(-6))) : S.profile.periodLength;
  const lastStart = starts.length ? starts[starts.length - 1] : null;
  return { cycleLen, periodLen, lastStart, count: ps.length };
}

function predictions(n = 3) {
  const { cycleLen, lastStart } = cycleStats();
  if (!lastStart) return [];
  const out = [];
  let s = addDays(lastStart, cycleLen);
  while (out.length < n) { out.push(s); s = addDays(s, cycleLen); }
  return out;
}

function predictedDays() {
  const { periodLen } = cycleStats();
  const t = today();
  const set = new Set();
  predictions(4).forEach(start => {
    for (let i = 0; i < periodLen; i++) {
      const d = addDays(start, i);
      if (d > t && !periodOn(d)) set.add(d);
    }
  });
  return set;
}

function startPeriod(iso) {
  if (periodOn(iso)) return false;
  const { periodLen } = cycleStats();
  const t = today();
  // Flow resumed within 2 days of an ended period: treat it as the same period.
  const near = S.periods.find(p => p.end && diffDays(p.end, iso) >= 1 && diffDays(p.end, iso) <= 2);
  if (near) { near.end = iso >= t ? null : iso; return true; }
  // A period starting a few days later already exists: move its start earlier.
  const later = S.periods.find(p => p.start > iso && diffDays(iso, p.start) <= 7);
  if (later) { delete S.wrapups[later.start]; later.start = iso; return true; }
  S.periods.forEach(p => {
    if (!p.end && p.start < iso) {
      const guess = addDays(p.start, periodLen - 1);
      p.end = guess < iso ? guess : addDays(iso, -1);
    }
  });
  let end = null;
  if (iso < t) {
    const guess = addDays(iso, periodLen - 1);
    const next = sortedPeriods().find(p => p.start > iso);
    end = next && guess >= next.start ? addDays(next.start, -1) : guess;
    if (end >= t) end = null;
  }
  S.periods.push({ start: iso, end });
  return true;
}

function endPeriod(iso) {
  const p = periodOn(iso) || sortedPeriods().filter(x => x.start <= iso).pop();
  if (!p) return false;
  p.end = iso;
  return true;
}

function lastFlowDay(p) {
  const days = range(p.start, p.end || today()).filter(d => S.days[d] && S.days[d].flow);
  return days.length ? days[days.length - 1] : null;
}

function autoClosePeriods() {
  const t = today();
  S.periods.forEach(p => {
    if (!p.end && diffDays(p.start, t) >= 10) {
      const { periodLen } = cycleStats();
      p.end = lastFlowDay(p) || addDays(p.start, periodLen - 1);
    }
  });
}

function cycleInfo() {
  const t = today();
  const { cycleLen, periodLen, lastStart } = cycleStats();
  const current = periodOn(t);
  const info = { cycleLen, periodLen, lastStart, inPeriod: !!current, period: current };
  if (!lastStart) return info;
  info.cycleDay = diffDays(lastStart, t) + 1;
  if (current) info.periodDay = diffDays(current.start, t) + 1;
  const next = predictions(1)[0];
  info.next = next;
  info.daysUntil = diffDays(t, next);
  const ov = cycleLen - 14;
  info.phase = current ? 'Menstrual' : info.cycleDay < ov - 1 ? 'Follicular' : info.cycleDay <= ov + 1 ? 'Ovulatory' : 'Luteal';
  return info;
}

/* ---------------- Cycle Wrap-Up ---------------- */
const METRICS = [['cramps', 'cramps'], ['bloating', 'bloating'], ['backPain', 'back pain'], ['nausea', 'nausea'], ['headache', 'headaches'], ['fatigue', 'fatigue']];
const TAG_GROUPS = [
  { label: 'Salty foods', tags: ['sodium'] },
  { label: 'Caffeine', tags: ['caffeine', 'lowcaffeine'] },
  { label: 'Sugary foods', tags: ['sugar'] },
  { label: 'Fried or greasy foods', tags: ['fried', 'satfat'] },
  { label: 'Alcohol', tags: ['alcohol'] },
  { label: 'Red meat', tags: ['redmeat'] },
  { label: 'Magnesium-rich foods', tags: ['mag'] },
  { label: 'Omega-3 foods', tags: ['omega3'] },
  { label: 'Warm drinks and soups', tags: ['warm'] },
];

function compare(checked, hasIt) {
  let best = null;
  METRICS.forEach(([m, label]) => {
    const w = checked.filter(r => hasIt(r)).map(r => r.sym[m] || 0);
    const wo = checked.filter(r => !hasIt(r)).map(r => r.sym[m] || 0);
    if (!w.length || !wo.length) return;
    const a = avg(w), b = avg(wo), diff = a - b;
    if (!best || Math.abs(diff) > Math.abs(best.diff)) best = { metric: m, label, with: a, without: b, diff, n: w.length };
  });
  return best;
}

function computeReport(p) {
  const end = p.end || today();
  const days = range(p.start, end);
  const rows = days.map(iso => {
    const d = S.days[iso] || {};
    return { iso, sym: d.sym || {}, checked: !!d.checked, flow: d.flow, clots: !!d.clots, foods: d.foods || [],
      remedies: d.remedies || [], water: d.water || 0, note: d.note || '' };
  });
  const checked = rows.filter(r => r.checked);
  const symSummary = SYMPTOMS.map(s => {
    const vals = checked.map(r => r.sym[s.id] || 0);
    return { id: s.id, label: s.label, avg: avg(vals), peak: vals.length ? Math.max(...vals) : 0 };
  }).filter(s => s.peak > 0).sort((a, b) => b.avg - a.avg);

  const foodMap = new Map();
  rows.forEach(r => r.foods.forEach(f => (f.keys || [norm(f.name)]).forEach((k, i) => {
    if (!foodMap.has(k)) foodMap.set(k, { key: k, name: (f.names && f.names[i]) || f.name, days: new Set() });
    foodMap.get(k).days.add(r.iso);
  })));

  const effects = [];
  foodMap.forEach(f => {
    const c = compare(checked, r => f.days.has(r.iso));
    if (c) effects.push({ ...f, ...c });
  });
  const strong = e => Math.abs(e.diff) >= (e.n >= 2 ? 1 : 1.5);
  const helpful = effects.filter(e => e.diff <= -1).sort((a, b) => a.diff - b.diff).slice(0, 5);
  const harmful = effects.filter(e => e.diff >= 1).sort((a, b) => b.diff - a.diff).slice(0, 5);

  const groups = [];
  TAG_GROUPS.forEach(g => {
    const has = r => r.foods.some(f => (f.tags || []).some(t => g.tags.includes(t)));
    const c = compare(checked, has);
    if (c && Math.abs(c.diff) >= 1) {
      const firstDays = rows.map((r, i) => has(r) ? i + 1 : null).filter(Boolean);
      groups.push({ name: g.label, tags: g.tags, ...c, onDays: firstDays });
    }
  });

  const allFoods = rows.flatMap(r => r.foods);
  const mix = { great: 0, moderate: 0, avoid: 0 };
  allFoods.forEach(f => { if (mix[f.verdict] != null) mix[f.verdict]++; });
  const checks = days.reduce((n, d) => n + (S.stats.checks[d] || 0), 0);

  const prev = sortedPeriods().filter(x => x.end && x.start < p.start).pop();
  let prevCramps = null;
  if (prev) {
    const pc = range(prev.start, prev.end).map(d => S.days[d]).filter(d => d && d.checked).map(d => (d.sym || {}).cramps || 0);
    prevCramps = avg(pc);
  }
  const crampAvg = avg(checked.map(r => r.sym.cramps || 0));
  const prevSym = {};
  if (prev) {
    const prevDays = range(prev.start, prev.end).map(d => S.days[d]).filter(d => d && d.checked);
    if (prevDays.length) SYMPTOMS.forEach(s => { prevSym[s.id] = avg(prevDays.map(d => (d.sym || {})[s.id] || 0)); });
  }

  const remedyEffects = [];
  REMEDIES.forEach(name => {
    const c = compare(checked, r => r.remedies.includes(name));
    if (c && c.diff <= -1) remedyEffects.push({ name, ...c });
  });
  remedyEffects.sort((a, b) => a.diff - b.diff);

  return { period: p, days, rows, checked, symSummary, helpful, harmful, strong, groups, mix, foodCount: allFoods.length, checks, prevCramps, crampAvg,
    remedyEffects, prevSym,
    water: { days: rows.filter(r => r.water > 0).length, avg: avg(rows.filter(r => r.water > 0).map(r => r.water)),
      goalDays: rows.filter(r => r.water >= (S.profile.waterGoal || 8)).length } };
}

// Plain-text version of a Wrap-Up for sharing or pasting into a message.
function wrapSummaryText(rep) {
  const p = rep.period;
  const lines = [`FlowNourish Cycle Wrap-Up: ${fmt(p.start)} to ${fmt(p.end || today())}`, `${rep.days.length} days, ${rep.foodCount} foods logged`];
  if (rep.symSummary.length) lines.push('', 'Symptoms (average / peak):', ...rep.symSummary.map(s => `- ${s.label}: ${r1(s.avg)}/5 / ${s.peak}/5`));
  if (rep.helpful.length) lines.push('', 'What helped:', ...rep.helpful.map(e => '- ' + effectText(e)));
  if (rep.harmful.length) lines.push('', 'What may have made things worse:', ...rep.harmful.map(e => '- ' + effectText(e)));
  return lines.join('\n');
}

function changeWord(now, before) {
  const d = now - before;
  return Math.abs(d) < 0.3 ? 'about the same as' : d < 0 ? 'lower than' : 'higher than';
}

function effectText(e) {
  return `On days you had ${e.name.toLowerCase()}, your ${e.label} averaged ${r1(e.with)}/5, compared with ${r1(e.without)}/5 on other days.`;
}

function updatePersonalFromReport(rep) {
  let changes = 0;
  const apply = (e, status) => {
    if (!rep.strong(e)) return;
    const cur = S.personal[e.key];
    if (cur && !cur.auto) return;
    S.personal[e.key] = { status, name: e.name, auto: true, reason: effectText(e), from: rep.period.start };
    changes++;
  };
  rep.helpful.forEach(e => apply(e, 'safe'));
  rep.harmful.forEach(e => apply(e, 'trigger'));
  return changes;
}

function processWrapups() {
  const t = today();
  let fresh = 0;
  S.periods.forEach(p => {
    if (!p.end || t < addDays(p.end, 1) || S.wrapups[p.start]) return;
    const rep = computeReport(p);
    S.wrapups[p.start] = { generatedAt: t, seen: false, personalUpdates: updatePersonalFromReport(rep) };
    fresh++;
  });
  if (fresh) save();
}

/* ---------------- Reminders ---------------- */
function reminderDue() {
  const r = S.profile.reminders;
  if (!r.enabled) return false;
  const t = today();
  if (S.profile.lastReminder === t) return false;
  const now = new Date();
  const [h, m] = r.time.split(':').map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return false;
  const active = periodOn(t) || predictedDays().has(t);
  if (!active) return false;
  const d = S.days[t];
  return !(d && d.checked && d.foods && d.foods.length);
}
async function checkReminder() {
  if (!S.profile.onboarded || !reminderDue()) return;
  S.profile.lastReminder = today();
  save();
  if (await notify('FlowNourish check-in', 'Take 10 seconds to log how you feel and what you ate today.')) return;
  ui.reminderBanner = true;
  render();
}

// Shows a system notification. Returns false when notifications aren't allowed.
async function notify(title, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) reg.showNotification(title, { body, icon: 'icon.svg', tag: 'checkin' });
      else new Notification(title, { body, icon: 'icon.svg' });
      return true;
    }
  } catch (e) { console.warn(e); }
  return false;
}

/* ---------------- UI state ---------------- */
const ui = {
  view: 'today', calMonth: today().slice(0, 7), sheet: null,
  check: { query: '', result: null, date: null, photo: null, meal: null },
  onb: { step: 0, last: '', cycle: 28, period: 5, top: [] },
  listening: false, reminderBanner: false, locked: false, lockError: '',
};

const ICONS = {
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3c3 4 6 7.2 6 10.5A6 6 0 0 1 6 13.5C6 10.2 9 7 12 3z"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>',
  insights: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  logo: '<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M16 3c4.5 6 9 10.8 9 15.6A9 9 0 0 1 7 18.6C7 13.8 11.5 9 16 3z"/><path fill="#fff" d="M16 25c-2.6-1.6-4.6-3.8-4.6-6.2 0-1.6 1.2-2.8 2.6-2.8.9 0 1.6.4 2 1.1.4-.7 1.1-1.1 2-1.1 1.4 0 2.6 1.2 2.6 2.8 0 2.4-2 4.6-4.6 6.2z"/></svg>',
};

function verdictBadge(v) {
  const info = VERDICTS[v];
  return `<span class="verdict ${v}"><span aria-hidden="true">${info.icon}</span>${info.label}</span>`;
}

/* ---------------- Views ---------------- */
function viewToday() {
  const t = today();
  const info = cycleInfo();
  const d = getDay(t) || { sym: {}, foods: [] };
  const parts = [];

  // Wrap-up banners
  Object.entries(S.wrapups).filter(([, w]) => !w.seen).sort((a, b) => a[0] < b[0] ? 1 : -1).slice(0, 1).forEach(([start]) => {
    const p = S.periods.find(x => x.start === start);
    if (!p) return;
    parts.push(`<div class="banner" role="status"><div><strong>Your Cycle Wrap-Up is ready</strong><div class="small">See how food and symptoms lined up during your period from ${fmtShort(p.start)} to ${fmtShort(p.end)}.</div></div>
      <button class="btn" data-act="openWrap" data-start="${start}">View my Wrap-Up</button></div>`);
  });

  if (ui.reminderBanner) {
    parts.push(`<div class="banner"><strong>Time for your daily check-in</strong><div class="small">Log your flow, symptoms and meals below.</div>
      <button class="btn secondary" data-act="dismissReminder">Dismiss</button></div>`);
  }

  // Has your period ended?
  if (info.inPeriod && info.period && !info.period.end && info.periodDay > info.periodLen + 1) {
    const lf = lastFlowDay(info.period);
    parts.push(`<div class="banner"><strong>Has your period ended?</strong><div class="small">You're on day ${info.periodDay}. Marking the end unlocks your Cycle Wrap-Up.</div>
      <div class="row">${lf && lf < t ? `<button class="btn" data-act="endOn" data-iso="${lf}">Ended ${fmtShort(lf)}</button>` : ''}
      <button class="btn ${lf && lf < t ? 'secondary' : ''}" data-act="endOn" data-iso="${t}">Ends today</button></div></div>`);
  }

  // Hero
  let hero;
  if (!info.lastStart) {
    hero = `<div class="card hero"><div class="muted">No period logged yet</div><div class="big">Welcome</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="startOn" data-iso="${t}">My period started today</button></div></div>`;
  } else if (info.inPeriod) {
    hero = `<div class="card hero"><div class="muted">${greeting()} · ${fmt(t, { weekday: 'long', month: 'long', day: 'numeric' })}</div>
      <div class="big">Period day ${info.periodDay}</div>
      <div class="muted">Be gentle with yourself. Warm, magnesium-rich foods can help.</div>
      <div class="row" style="margin-top:12px"><button class="btn secondary" data-act="endOn" data-iso="${t}">My period ended today</button></div></div>`;
  } else {
    const late = info.daysUntil < 0;
    const nextTxt = late ? `Period is ${-info.daysUntil} day${info.daysUntil === -1 ? '' : 's'} later than predicted`
      : info.daysUntil === 0 ? 'Period expected today'
      : `Next period in ${info.daysUntil} day${info.daysUntil === 1 ? '' : 's'} · ${fmtShort(info.next)}`;
    hero = `<div class="card hero"><div class="muted">${greeting()} · ${info.phase} phase (estimate)</div>
      ${cycleRing(info.cycleDay, info.cycleLen)}
      <div class="big">Cycle day ${info.cycleDay}</div>
      <div class="muted">${nextTxt}</div>
      <div class="row" style="margin-top:12px"><button class="btn" data-act="startOn" data-iso="${t}">My period started today</button></div></div>`;
  }
  parts.push(hero);
  if (!info.inPeriod && PHASE_TIPS[info.phase]) {
    const tip = PHASE_TIPS[info.phase];
    parts.push(`<section class="card" aria-labelledby="phase-h"><h2 id="phase-h">${esc(info.phase)} phase focus</h2>
      <p class="small" style="margin-top:0">${esc(tip.text)}</p>
      <div class="chips">${tip.foods.map(n => `<button class="chip sm" data-act="check" data-q="${esc(n)}">${esc(n)}</button>`).join('')}</div></section>`);
  }

  parts.push(flowCard(t, d));
  parts.push(symptomCard(t, d));
  parts.push(reliefCard(t, d));

  // Quick food check + diary
  const favs = favoriteFoods();
  parts.push(`<section class="card" aria-labelledby="eat-h"><h2 id="eat-h">Can I eat this?</h2>
    <form class="search" data-form="quickCheck" role="search">
      <label class="sr-only" for="quick-q">Food or drink</label>
      <input id="quick-q" type="search" placeholder="e.g. ginger tea, fried plantain" autocomplete="off" enterkeyhint="search">
      <button class="icon-btn" type="button" data-act="goCamera" aria-label="Check a photo">${ICONS.camera}</button>
    </form>
    ${favs.length ? `<h3>Quick log</h3><div class="chips">${favs.map((n, i) => `<button class="chip sm" id="fav-${i}" data-act="quickLog" data-q="${esc(n)}"><span aria-hidden="true">+</span> ${esc(n)}</button>`).join('')}</div>` : ''}
    <h3>Today's food diary ${diarySummary(t)}</h3>${diaryList(t)}</section>`);
  parts.push(waterCard(t, d));
  parts.push(remediesCard(t, d));
  parts.push(notesCard(t, d));

  parts.push(disclaimer());
  return parts.join('');
}

// A tiny vibration on phones confirms a tap without needing to look.
function buzz() {
  if (S.profile.haptics === false || !navigator.vibrate) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate(8); } catch (e) { /* not allowed */ }
}

// Progress ring for the Today hero: how far through the expected cycle today is.
function cycleRing(day, len) {
  const r = 26, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, day / len));
  return `<svg class="hero-ring" viewBox="0 0 64 64" role="img" aria-label="Day ${day} of about ${len}">
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".25" stroke-width="6"/>
    <circle cx="32" cy="32" r="${r}" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"
      stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/></svg>`;
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

// Ideas for the two strongest symptoms logged today (3/5 or more).
function reliefCard(iso, d) {
  const strong = SYMPTOMS.filter(s => (d.sym[s.id] || 0) >= 3).sort((a, b) => d.sym[b.id] - d.sym[a.id]).slice(0, 2);
  if (!strong.length) return '';
  const usable = n => { const f = findFood(n); const p = f && S.personal[f.key]; return !(p && p.status === 'trigger'); };
  return `<section class="card relief" aria-labelledby="relief-h-${iso}"><h2 id="relief-h-${iso}">Relief ideas</h2>
    ${strong.map(s => `<div class="relief-item"><h3>For your ${esc(s.label.toLowerCase())} (${d.sym[s.id]}/5)</h3>
      <p class="small" style="margin:0 0 8px">${esc(RELIEF[s.id].tip)}</p>
      <div class="chips">${RELIEF[s.id].foods.filter(usable).map(n => `<button class="chip sm" data-act="check" data-q="${esc(n)}">${esc(n)}</button>`).join('')}</div></div>`).join('')}
  </section>`;
}

function waterCard(iso, d) {
  const n = d.water || 0, goal = S.profile.waterGoal || 8;
  const pct = Math.min(100, Math.round((n / goal) * 100));
  return `<section class="card" aria-labelledby="water-h-${iso}"><div class="row between">
      <h2 id="water-h-${iso}" style="margin:0">Water</h2><span class="muted small">${n >= goal ? 'Goal reached' : `Goal ${goal} glasses`}</span></div>
    <div class="water-row">
      <button class="icon-btn" id="water-${iso}-m" data-act="water" data-iso="${iso}" data-d="-1" aria-label="Remove a glass" ${n ? '' : 'disabled'}>−</button>
      <div class="water-meter"><output aria-live="polite"><b>${n}</b> ${n === 1 ? 'glass' : 'glasses'}</output>
        <span class="track" aria-hidden="true"><i style="width:${pct}%"></i></span></div>
      <button class="icon-btn" id="water-${iso}-p" data-act="water" data-iso="${iso}" data-d="1" aria-label="Add a glass">+</button>
    </div></section>`;
}

function remediesCard(iso, d) {
  const on = d.remedies || [];
  return `<section class="card" aria-labelledby="rem-h-${iso}"><h2 id="rem-h-${iso}">What did you try?</h2>
    <div class="chips" role="group" aria-labelledby="rem-h-${iso}">
      ${REMEDIES.map((r, i) => `<button class="chip sm" id="remedy-${iso}-${i}" data-act="remedy" data-iso="${iso}" data-v="${esc(r)}" aria-pressed="${on.includes(r)}">${esc(r)}</button>`).join('')}
    </div></section>`;
}

function notesCard(iso, d) {
  return `<section class="card" aria-labelledby="note-h-${iso}"><h2 id="note-h-${iso}">Notes</h2>
    <label class="sr-only" for="note-${iso}">Notes for ${fmt(iso)}</label>
    <textarea id="note-${iso}" class="note-input" data-on="note" data-iso="${iso}" rows="3" maxlength="1000"
      placeholder="Anything worth remembering? Sleep, stress, exercise, how your body feels…">${esc(d.note || '')}</textarea>
  </section>`;
}

function flowCard(iso, d) {
  return `<section class="card" aria-labelledby="flow-h-${iso}"><h2 id="flow-h-${iso}">Flow</h2>
    <div class="chips" role="group" aria-label="Flow intensity">
      ${FLOWS.map(f => `<button class="chip" id="flow-${iso}-${f.id}" data-act="flow" data-iso="${iso}" data-v="${f.id}" aria-pressed="${d.flow === f.id}">${f.label}</button>`).join('')}
    </div>
    <div class="chips" style="margin-top:8px"><button class="chip sm" id="clots-${iso}" data-act="clots" data-iso="${iso}" aria-pressed="${!!d.clots}">Clots present</button></div>
  </section>`;
}

function symptomRow(iso, s, val) {
  return `<div class="sym"><div class="label"><span id="sl-${iso}-${s.id}">${s.full}</span><span class="muted small">${val ? `${val}/5` : 'none'}</span></div>
    <div class="sev" role="group" aria-labelledby="sl-${iso}-${s.id}">
    ${[1, 2, 3, 4, 5].map(n => `<button id="sev-${iso}-${s.id}-${n}" data-act="sev" data-iso="${iso}" data-s="${s.id}" data-n="${n}" aria-pressed="${val === n}" class="${val && n < val ? 'fill' : ''}" aria-label="${s.label} severity ${n} of 5">${n}</button>`).join('')}
    </div></div>`;
}

function symptomCard(iso, d) {
  const top = S.profile.topSymptoms.length ? S.profile.topSymptoms : ['cramps', 'bloating', 'fatigue'];
  const main = SYMPTOMS.filter(s => top.includes(s.id));
  const rest = SYMPTOMS.filter(s => !top.includes(s.id));
  const anyRest = rest.some(s => d.sym[s.id]);
  const prev = S.days[addDays(iso, -1)];
  const canCopy = !d.checked && prev && prev.checked && Object.values(prev.sym || {}).some(v => v > 0);
  return `<section class="card" aria-labelledby="sym-h-${iso}"><div class="row between"><h2 id="sym-h-${iso}" style="margin:0">How do you feel?</h2><span class="muted small">Tap 1 (mild) to 5 (severe). Tap again to clear.</span></div>
    ${canCopy ? `<button class="chip sm" id="copy-${iso}" data-act="copySym" data-iso="${iso}" style="margin-top:10px">Same as yesterday</button>` : ''}
    <div style="margin-top:8px">${main.map(s => symptomRow(iso, s, d.sym[s.id] || 0)).join('')}</div>
    <details ${anyRest || ui.moreOpen ? 'open' : ''} data-toggle="more"><summary>More symptoms</summary>${rest.map(s => symptomRow(iso, s, d.sym[s.id] || 0)).join('')}</details>
  </section>`;
}

function diarySummary(iso) {
  const foods = (getDay(iso) || { foods: [] }).foods;
  if (!foods.length) return '';
  const n = v => foods.filter(f => f.verdict === v).length;
  const bits = [[n('great'), 'great'], [n('moderate'), 'in moderation'], [n('avoid'), 'to avoid']].filter(([c]) => c).map(([c, l]) => `${c} ${l}`);
  return `<span class="small muted" style="font-weight:600">· ${bits.join(', ')}</span>`;
}

function diaryList(iso) {
  const d = getDay(iso);
  const foods = d ? d.foods : [];
  if (!foods.length) return `<p class="muted small">Nothing logged yet. Check a food above, then tap “Log it”.</p>`;
  const rank = f => { const i = MEALS.indexOf(f.meal); return i < 0 ? MEALS.length : i; };
  const sorted = foods.slice().sort((a, b) => rank(a) - rank(b));
  return `<ul class="diary">${sorted.map((f, i) => `${i === 0 || sorted[i - 1].meal !== f.meal ? `<li class="meal-head">${esc(f.meal || 'Other')}</li>` : ''}<li>
    ${f.photo ? `<img src="${f.photo}" alt="">` : ''}
    <div class="name">${esc(f.name)}</div>
    ${verdictBadge(f.verdict)}
    <button class="del" data-act="delFood" data-iso="${iso}" data-id="${f.id}" aria-label="Remove ${esc(f.name)}">×</button></li>`).join('')}</ul>`;
}

// Nutrients that target each symptom, used to find helpful foods.
const HELP_TAGS = {
  cramps: ['mag', 'omega3'], backPain: ['omega3', 'antiinf'], bloating: ['debloat', 'potassium'], nausea: ['warm'],
  constipation: ['fiber'], diarrhea: ['potassium'], headache: ['hydrating', 'mag'], fatigue: ['iron'], mood: ['b6', 'omega3'],
};
const baseVerdict = f => judge(f.tags, f.f, null).verdict;

function helpfulFoods(symptom, limit = 12) {
  const tags = HELP_TAGS[symptom] || [];
  const picks = [...(RELIEF[symptom] ? RELIEF[symptom].foods.map(findFood) : []),
    ...FOODS.filter(f => baseVerdict(f) === 'great' && f.tags.some(t => tags.includes(t)))];
  return [...new Set(picks.filter(Boolean))].filter(f => !(S.personal[f.key] && S.personal[f.key].status === 'trigger')).slice(0, limit);
}

function foodList(foods) {
  return `<ul class="suggest">${foods.map(f => `<li><button type="button" data-act="check" data-q="${esc(f.n)}"><span>${esc(f.n)}${f.r ? ` <span class="muted small">· ${esc(f.r)}</span>` : ''}</span>${verdictBadge(baseVerdict(f))}</button></li>`).join('')}</ul>`;
}

function cuisines() {
  const set = new Set();
  FOODS.forEach(f => (f.r || '').split(' / ').forEach(r => { if (r.trim()) set.add(r.trim()); }));
  return [...set].sort();
}

function exploreCard() {
  const sym = ui.explore || 'cramps';
  return `<section class="card" aria-labelledby="explore-h"><h2 id="explore-h">Foods that help with…</h2>
    <div class="chips" role="group" aria-label="Symptom">${SYMPTOMS.map(s => `<button class="chip sm" id="explore-${s.id}" data-act="explore" data-v="${s.id}" aria-pressed="${sym === s.id}">${esc(s.label)}</button>`).join('')}</div>
    <div style="margin-top:12px">${foodList(helpfulFoods(sym))}</div>
    <details ${ui.cuisine ? 'open' : ''} style="margin-top:12px"><summary>Explore by cuisine</summary>
      <div class="chips">${cuisines().map((c, i) => `<button class="chip sm" id="cuisine-${i}" data-act="cuisine" data-v="${esc(c)}" aria-pressed="${ui.cuisine === c}">${esc(c)}</button>`).join('')}</div>
      ${ui.cuisine ? `<div style="margin-top:12px">${foodList(FOODS.filter(f => (f.r || '').split(' / ').map(x => x.trim()).includes(ui.cuisine)))}</div>` : ''}
    </details>
  </section>`;
}

function viewCheck() {
  const c = ui.check;
  const date = c.date || today();
  const r = c.result;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const examples = ['Ginger tea', 'Fried plantain', 'Iced coffee', 'Jollof rice', 'Dark chocolate', 'Spicy beef with soda'];
  const parts = [];
  parts.push(`<section class="card" aria-labelledby="chk-h"><h2 id="chk-h">Can I eat this?</h2>
    ${date !== today() ? `<div class="note" style="margin-bottom:10px">Checking and logging for <strong>${fmt(date)}</strong>. <button class="chip sm" data-act="checkToday">Switch to today</button></div>` : ''}
    <form class="search" data-form="check" role="search">
      <label class="sr-only" for="q">Food or drink</label>
      <input id="q" type="search" aria-controls="suggest" aria-autocomplete="list" value="${esc(c.query)}" placeholder="Type a food or drink" autocomplete="off" enterkeyhint="search">
      ${SR ? `<button class="icon-btn ${ui.listening ? 'listening' : ''}" type="button" data-act="voice" aria-label="${ui.listening ? 'Listening… tap to stop' : 'Search by voice'}">${ICONS.mic}</button>` : ''}
      <button class="icon-btn" type="button" data-act="camera" aria-label="Take or choose a photo">${ICONS.camera}</button>
    </form>
    <input type="file" id="photo-input" accept="image/*" capture="environment" hidden>
    <ul class="suggest" id="suggest" hidden></ul>
    ${!r && !c.photo ? `<h3>Try</h3><div class="chips">${examples.map(e => `<button class="chip sm" data-act="check" data-q="${esc(e)}">${esc(e)}</button>`).join('')}</div>
      ${S.stats.recent.length ? `<div class="row between"><h3>Recent</h3><button class="chip sm" data-act="clearRecent">Clear</button></div><div class="chips">${S.stats.recent.map(e => `<button class="chip sm" data-act="check" data-q="${esc(e)}">${esc(e)}</button>`).join('')}</div>` : ''}` : ''}
  </section>`);

  if (!r && !c.photo) parts.push(exploreCard());
  if (c.photo) {
    parts.push(`<section class="card"><img class="photo-preview" src="${c.photo}" alt="Your food photo">
      ${!r ? `<p class="small muted" style="margin:10px 0 0">Automatic photo recognition isn't available yet. Type what's in the photo above and we'll check it. Separate items with “and”, for example “spicy beef and soda”.</p>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn ghost" data-act="clearPhoto">Remove photo</button></div></section>`);
  }

  if (r) parts.push(resultCard(r, date));
  parts.push(`<section class="card"><h2>Food diary · ${date === today() ? 'today' : fmtShort(date)}</h2>${diaryList(date)}</section>`);
  parts.push(disclaimer());
  return parts.join('');
}

function resultCard(r, date) {
  const multi = r.components.length > 1;
  const single = r.components.length === 1 ? r.components[0] : null;
  const pKey = single ? single.key : r.unknown ? r.keys[0] : null;
  const personal = pKey && S.personal[pKey];
  const reasons = [
    ...r.good.map(t => `<li><span class="mk good" aria-hidden="true">+</span><span><span class="sr-only">Helps: </span>${esc(t)}</span></li>`),
    ...r.bad.map(t => `<li><span class="mk bad" aria-hidden="true">−</span><span><span class="sr-only">Watch out: </span>${esc(t)}</span></li>`),
  ].join('');
  const meal = ui.check.meal || defaultMeal(r);
  return `<section class="card result ${r.verdict}" id="result" aria-live="polite" tabindex="-1">
    <div class="result-head"><div><h2>${esc(r.title)}</h2>${single && single.region ? `<div class="muted small">${esc(single.region)}</div>` : ''}</div>${verdictBadge(r.verdict)}</div>
    ${nutrientPills(r)}
    ${r.corrected ? `<p class="small muted" style="margin:8px 0 0">Showing results for ${esc(r.title)}. You searched “${esc(r.corrected)}”.</p>` : ''}
    ${r.unknown ? `<p class="note" style="margin-top:12px">We don't have “${esc(r.query)}” in our food list yet. Try a simpler name, such as “rice” or “chicken soup”, or log it anyway to track how it affects you.</p>
      ${r.suggest && r.suggest.length ? `<p class="small muted" style="margin:10px 0 6px">Did you mean</p><div class="chips">${r.suggest.map(f => `<button class="chip sm" data-act="check" data-q="${esc(f.n)}">${esc(f.n)}</button>`).join('')}</div>` : ''}` : ''}
    ${multi ? `<div class="components">${r.components.map(c => `<div class="comp"><span>${esc(c.name)}</span>${verdictBadge(c.verdict)}</div>`).join('')}</div>` : ''}
    ${reasons ? `<ul class="reasons">${reasons}</ul>` : ''}
    ${r.portion ? `<p class="note" style="margin:10px 0 0"><strong>Portion tip:</strong> ${esc(r.portion)}</p>` : ''}
    ${r.context.map(t => `<p class="note" style="margin:10px 0 0"><strong>Right now:</strong> ${esc(t)}</p>`).join('')}
    ${r.personal.map(p => `<p class="note personal" style="margin:10px 0 0">${multi ? `<strong>${esc(p.name)}:</strong> ` : ''}${esc(p.text)}</p>`).join('')}
    ${r.swaps.length ? `<h3>${r.verdict === 'avoid' ? 'Try this instead' : 'Even better options'}</h3>
      <div class="chips">${r.swaps.map(n => `<button class="chip" data-act="check" data-q="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
    <h3>Log it</h3>
    <div class="chips" role="group" aria-label="Meal">${MEALS.map(m => `<button class="chip sm" id="meal-${m}" data-act="meal" data-v="${m}" aria-pressed="${meal === m}">${m}</button>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn ghost" id="new-search" data-act="newSearch">New search</button><button class="btn" style="flex:1" data-act="logFood">Log to ${date === today() ? "today's" : fmtShort(date) + ''} diary</button></div>
    ${pKey ? `<div class="row" style="margin-top:12px">
      ${personal ? `<span class="small muted">On your ${personal.status === 'safe' ? 'safe' : 'trigger'} list.</span> <button class="chip sm" data-act="unmark" data-key="${esc(pKey)}">Remove</button>`
        : `<button class="chip sm" data-act="mark" data-status="safe" data-key="${esc(pKey)}" data-name="${esc(r.title)}">Works for me</button>
           <button class="chip sm" data-act="mark" data-status="trigger" data-key="${esc(pKey)}" data-name="${esc(r.title)}">Triggers my symptoms</button>`}</div>` : ''}
  </section>`;
}

// Foods logged at least twice in the last 90 days, most frequent first.
function favoriteFoods(limit = 5) {
  const counts = new Map();
  const since = addDays(today(), -90);
  Object.entries(S.days).forEach(([iso, d]) => {
    if (iso < since) return;
    (d.foods || []).forEach(f => counts.set(f.name, (counts.get(f.name) || 0) + 1));
  });
  return [...counts.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name]) => name);
}

function addToDiary(r, date, meal, photo = null) {
  const entry = {
    id: uid(), name: r.title, names: r.components.length ? r.components.map(c => c.name) : [r.title],
    keys: r.keys, verdict: r.verdict, tags: r.tags, meal, time: new Date().toISOString(), photo,
  };
  getDay(date, true).foods.push(entry);
  return entry;
}

const NUTRIENT_NAMES = { mag: 'Magnesium', iron: 'Iron', omega3: 'Omega-3', potassium: 'Potassium', calcium: 'Calcium',
  b6: 'Vitamin B6', fiber: 'Fibre', protein: 'Protein', probiotic: 'Probiotics', hydrating: 'Hydrating', antiinf: 'Anti-inflammatory' };
function nutrientPills(r) {
  const names = r.tags.filter(t => NUTRIENT_NAMES[t]).map(t => NUTRIENT_NAMES[t]);
  return names.length ? `<div class="pill-list" style="margin-top:10px" aria-label="Good for you">${names.map(n => `<span class="pill safe">${esc(n)}</span>`).join('')}</div>` : '';
}

function defaultMeal(r) {
  const drinkish = r.components.length && r.components.every(c => c.tags.includes('hydrating') || c.tags.includes('alcohol') || c.tags.includes('caffeine') || c.tags.includes('lowcaffeine'));
  if (drinkish) return 'Drink';
  const h = new Date().getHours();
  return h < 11 ? 'Breakfast' : h < 15 ? 'Lunch' : h < 17 ? 'Snack' : 'Dinner';
}

function viewCalendar() {
  const [y, mo] = ui.calMonth.split('-').map(Number);
  const first = new Date(y, mo - 1, 1);
  const weekStart = S.profile.weekStart === 0 ? 0 : 1;
  const startDow = (first.getDay() - weekStart + 7) % 7;
  const gridStart = addDays(toISO(first), -startDow);
  const lastOfMonth = toISO(new Date(y, mo, 0));
  const t = today();
  const pred = predictedDays();
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const iso = addDays(gridStart, i);
    if (i >= 35 && iso > lastOfMonth) break;
    const d = S.days[iso];
    const inP = periodOn(iso);
    const cls = ['day'];
    if (iso.slice(0, 7) !== ui.calMonth) cls.push('out');
    if (inP) { cls.push('period'); if (d && d.flow) cls.push('f-' + d.flow); }
    else if (d && d.flow) cls.push('period', 'spot');
    else if (pred.has(iso)) cls.push('predicted');
    if (iso === t) cls.push('today');
    const dots = [];
    if (d && d.checked) dots.push('<i></i>');
    if (d && d.foods && d.foods.length) dots.push('<i></i>');
    const label = [fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' }),
      inP ? 'period' : d && d.flow ? 'spotting' : pred.has(iso) ? 'predicted period' : '',
      d && d.checked ? 'symptoms logged' : '', d && d.foods && d.foods.length ? `${d.foods.length} foods logged` : '', iso === t ? 'today' : ''].filter(Boolean).join(', ');
    cells.push(`<button class="${cls.join(' ')}" id="cal-${iso}" data-act="openDay" data-iso="${iso}" aria-label="${label}">${Number(iso.slice(8))}<span class="dots">${dots.join('')}</span></button>`);
  }
  const info = cycleInfo();
  const preds = predictions(3);
  return `<section class="card">
    <div class="cal-head"><button class="icon-btn" id="cal-prev" data-act="calPrev" aria-label="Previous month">‹</button>
      <h2 style="margin:0">${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
      <button class="icon-btn" id="cal-next" data-act="calNext" aria-label="Next month">›</button></div>
    <div class="cal">${[0, 1, 2, 3, 4, 5, 6].map(i => (i + weekStart) % 7).map(d => `<div class="dow" aria-hidden="true" title="${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]}">${'SMTWTFS'[d]}</div>`).join('')}${cells.join('')}</div>
    <div class="legend"><span><i class="sw period"></i>Period (darker = heavier)</span><span><i class="sw predicted"></i>Predicted</span><span>• Symptoms / food logged</span></div>
    ${ui.calMonth !== t.slice(0, 7) ? `<button class="btn ghost block" style="margin-top:12px" data-act="calToday">Back to today</button>` : ''}
  </section>
  <section class="card"><h2>Predictions</h2>
    ${preds.length ? `<div class="stats"><div class="stat"><b>${info.cycleLen}</b><span>day cycle</span></div><div class="stat"><b>${info.periodLen}</b><span>day period</span></div><div class="stat"><b>${S.periods.length}</b><span>periods logged</span></div></div>
    <ul class="reasons" style="margin-top:12px">${preds.map(p => `<li><span class="mk info" aria-hidden="true">◷</span>${fmt(p, { weekday: 'short', month: 'long', day: 'numeric' })}</li>`).join('')}</ul>
    <p class="small muted">Predictions use your average cycle from up to six logged periods and get more accurate over time. Not for use as contraception.</p>`
    : '<p class="muted">Log a period to see predictions.</p>'}
  </section>${disclaimer()}`;
}

function viewInsights() {
  const t = today();
  const ps = sortedPeriods().reverse();
  const info = cycleInfo();
  const parts = [];

  const streak = loggingStreak();
  if (streak >= 2) {
    parts.push(`<section class="card streak"><div class="row between"><div><h2 style="margin:0">${streak}-day logging streak</h2>
      <p class="small muted" style="margin:4px 0 0">Every check-in makes your patterns clearer.</p></div><span class="streak-num" aria-hidden="true">${streak}</span></div></section>`);
  }

  // This period's engagement
  if (info.inPeriod) {
    const days = range(info.period.start, t);
    const checks = days.reduce((n, d) => n + (S.stats.checks[d] || 0), 0);
    parts.push(`<section class="card"><h2>This period</h2><div class="stats">
      <div class="stat"><b>${checks}</b><span>food checks${checks < 5 ? ` (goal 5)` : ''}</span></div>
      <div class="stat"><b>${days.filter(d => S.days[d] && S.days[d].checked).length}/${days.length}</b><span>days with symptoms</span></div>
      <div class="stat"><b>${days.reduce((n, d) => n + ((S.days[d] && S.days[d].foods.length) || 0), 0)}</b><span>foods logged</span></div></div>
      <p class="small muted" style="margin-bottom:0">The more you log, the clearer your Cycle Wrap-Up will be.</p></section>`);
  }

  // Trend across cycles (single series, so no legend)
  const metric = SYMPTOMS.find(s => s.id === ui.trendMetric) || SYMPTOMS[0];
  const label = metric.label.toLowerCase();
  const done = sortedPeriods().filter(p => p.end).slice(-6);
  const trend = done.map(p => {
    const vals = range(p.start, p.end).map(d => S.days[d]).filter(d => d && d.checked).map(d => (d.sym || {})[metric.id] || 0);
    return { p, v: avg(vals) };
  }).filter(x => x.v != null);
  if (trend.length >= 2) {
    parts.push(`<section class="card"><h2>Average per period</h2>
      <div class="chips" role="group" aria-label="Symptom to show">${['cramps', 'bloating', 'backPain', 'fatigue', 'headache', 'mood'].map(id => `<button class="chip sm" id="trend-${id}" data-act="trendMetric" data-v="${id}" aria-pressed="${metric.id === id}">${esc(symName(id))}</button>`).join('')}</div>
      ${barChart(trend.map(x => ({ v: x.v, label: fmtShort(x.p.start), title: `Period starting ${fmt(x.p.start)}: average ${label} ${r1(x.v)} out of 5` })))}
      <p class="small muted">${trendSentence(trend, label)}</p></section>`);
  }

  // Cycle history
  const hist = sortedPeriods();
  if (hist.length >= 2) {
    const lengths = hist.slice(1).map((p, i) => diffDays(hist[i].start, p.start));
    const rows = hist.slice(0, -1).map((p, i) => ({ p, len: lengths[i] })).reverse().slice(0, 6);
    const min = Math.min(...lengths), max = Math.max(...lengths);
    parts.push(`<section class="card"><h2>Cycle history</h2>
      <p class="small" style="margin-top:0">${lengths.length === 1 ? `Your last cycle was ${lengths[0]} days.` : `Your cycles ranged from ${min} to ${max} days${max - min > 7 ? '. Cycles that vary by more than a week are worth mentioning to a doctor.' : '.'}`}</p>
      <table class="history"><thead><tr><th scope="col">Started</th><th scope="col">Cycle</th><th scope="col">Period</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${fmt(r.p.start, { month: 'short', day: 'numeric', year: 'numeric' })}</td><td>${r.len} days</td><td>${r.p.end ? diffDays(r.p.start, r.p.end) + 1 + ' days' : '–'}</td></tr>`).join('')}
      </tbody></table></section>`);
  }

  // Wrap-ups
  parts.push(`<section class="card"><h2>Cycle Wrap-Ups</h2>
    ${ps.length ? `<div class="stack">${ps.map(p => {
      const w = S.wrapups[p.start];
      const ready = p.end && t >= addDays(p.end, 1);
      return `<div class="row between"><div><strong>${fmtShort(p.start)} – ${p.end ? fmtShort(p.end) : 'ongoing'}</strong>
        <div class="small muted">${w ? (w.seen ? 'Viewed' : 'New report ready') : ready ? 'Ready' : p.end ? 'Ready tomorrow' : 'Available after your period ends'}</div></div>
        ${p.end ? `<button class="btn ${w && !w.seen ? '' : 'secondary'}" data-act="openWrap" data-start="${p.start}">${ready ? 'View' : 'Preview'}</button>` : ''}</div>`;
    }).join('')}</div>` : '<p class="muted">Your first Wrap-Up arrives a day after your period ends.</p>'}
  </section>`);

  parts.push(`<section class="card"><h2>For your doctor</h2><p class="small" style="margin-top:0">A one-page summary of your cycles, symptoms, flow and food patterns. Print it or save it as a PDF.</p>
    <button class="btn secondary block" id="open-report" data-act="openReport">Open health summary</button></section>`);
  parts.push(personalListCard());
  parts.push(disclaimer());
  return parts.join('');
}

// Consecutive days with a check-in or a logged food, counting back from today (or yesterday).
function loggingStreak() {
  const logged = iso => { const d = S.days[iso]; return !!(d && (d.checked || (d.foods && d.foods.length) || d.water)); };
  let day = today();
  if (!logged(day)) day = addDays(day, -1);
  let n = 0;
  while (logged(day) && n < 3650) { n++; day = addDays(day, -1); }
  return n;
}

function trendSentence(trend, label = 'cramps') {
  const first = trend[0].v, last = trend[trend.length - 1].v;
  if (last < first - 0.4) return `Your average ${label} went from ${r1(first)}/5 to ${r1(last)}/5 over ${trend.length} periods.`;
  if (last > first + 0.4) return `Your average ${label} rose from ${r1(first)}/5 to ${r1(last)}/5. Consider sharing this with your doctor.`;
  return `Your average ${label} has stayed around ${r1(last)}/5.`;
}

function personalListCard() {
  const entries = Object.entries(S.personal);
  const pill = ([k, p]) => `<span class="pill ${p.status}" title="${esc(p.reason || '')}">${esc(p.name)}<button data-act="unmark" data-key="${esc(k)}" aria-label="Remove ${esc(p.name)} from your list">×</button></span>`;
  const safe = entries.filter(([, p]) => p.status === 'safe');
  const trig = entries.filter(([, p]) => p.status === 'trigger');
  return `<section class="card"><h2>My safe and trigger foods</h2>
    <p class="small muted" style="margin-top:0">Built from your Wrap-Ups and your own choices. Food checks use this list alongside general nutrition rules.</p>
    <h3>Works for me</h3>${safe.length ? `<div class="pill-list">${safe.map(pill).join('')}</div>` : '<p class="small muted">None yet.</p>'}
    <h3>My triggers</h3>${trig.length ? `<div class="pill-list">${trig.map(pill).join('')}</div>` : '<p class="small muted">None yet.</p>'}
  </section>`;
}

function barChart(items) {
  const max = 5;
  return `<div class="bars" role="img" aria-label="${esc(items.map(i => i.title).join('. '))}">${items.map(i => `<div class="b" title="${esc(i.title)}">
    ${i.v != null ? `<span class="val">${r1(i.v)}</span>` : ''}
    <span class="fill ${!i.v ? 'zero' : ''}" style="height:${i.v ? Math.max(2, (i.v / max) * 100) : 2}%"></span></div>`).join('')}</div>
    <div class="bar-labels" aria-hidden="true">${items.map(i => `<span>${esc(i.label)}</span>`).join('')}</div>`;
}

function viewSettings() {
  const p = S.profile;
  const remindersOn = p.reminders.enabled;
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  return `
  ${installPrompt ? `<section class="card"><h2>Install the app</h2><p class="small" style="margin-top:0">Add FlowNourish to your home screen. It opens full screen and works offline.</p>
    <button class="btn block" data-act="install">Install FlowNourish</button></section>` : ''}
  <section class="card"><h2>Appearance</h2>
    <div class="chips" role="group" aria-label="Theme">${[['system', 'Match device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button class="chip" id="theme-${v}" data-act="theme" data-v="${v}" aria-pressed="${p.theme === v}">${l}</button>`).join('')}</div>
    <div class="row between" style="margin-top:12px"><span>High contrast</span>
      <button class="chip" id="contrast-toggle" data-act="toggleContrast" aria-pressed="${!!p.highContrast}">${p.highContrast ? 'On' : 'Off'}</button></div>
    ${navigator.vibrate ? `<div class="row between" style="margin-top:12px"><span>Vibrate on tap</span>
      <button class="chip" id="haptics-toggle" data-act="toggleHaptics" aria-pressed="${p.haptics !== false}">${p.haptics !== false ? 'On' : 'Off'}</button></div>` : ''}
    <h3>Week starts on</h3>
    <div class="chips" role="group" aria-label="Week starts on">${[[1, 'Monday'], [0, 'Sunday']].map(([v, l]) => `<button class="chip" id="week-${v}" data-act="weekStart" data-v="${v}" aria-pressed="${(p.weekStart === 0 ? 0 : 1) === v}">${l}</button>`).join('')}</div>
    <h3>Text size</h3>
    <div class="chips" role="group" aria-label="Text size">${[['normal', 'Normal'], ['large', 'Large'], ['xl', 'Extra large']].map(([v, l]) => `<button class="chip" id="text-${v}" data-act="textSize" data-v="${v}" aria-pressed="${(p.textSize || 'normal') === v}">${l}</button>`).join('')}</div>
  </section>
  <section class="card"><h2>My cycle</h2>
    <div class="stack">
      ${stepper('Typical cycle length', 'cycleLength', p.cycleLength, 'days')}
      ${stepper('Typical period length', 'periodLength', p.periodLength, 'days')}
      ${stepper('Daily water goal', 'waterGoal', p.waterGoal || 8, 'glasses')}
    </div>
    <p class="small muted">Used until you've logged enough periods for FlowNourish to learn your averages.</p>
    <h3>Top symptoms (up to 3)</h3>
    <div class="chips">${SYMPTOMS.map(s => `<button class="chip sm" id="top-${s.id}" data-act="topSym" data-v="${s.id}" aria-pressed="${p.topSymptoms.includes(s.id)}">${s.label}</button>`).join('')}</div>
  </section>
  <section class="card"><h2>Reminders</h2>
    <div class="row between"><span>Daily check-in during period days</span>
      <button class="chip" id="rem-toggle" data-act="toggleReminders" aria-pressed="${remindersOn}">${remindersOn ? 'On' : 'Off'}</button></div>
    ${remindersOn ? `<label class="field" style="margin-top:12px">Remind me at<input type="time" id="rem-time" data-on="remTime" value="${esc(p.reminders.time)}"></label>
      <button class="btn ghost" style="margin-top:10px" data-act="testReminder">Send a test reminder</button>` : ''}
    <p class="small muted">${perm === 'denied' ? 'Notifications are blocked in your browser settings, so reminders will appear inside the app instead. ' : ''}Reminders fire while FlowNourish is open or installed to your home screen. SMS reminders aren't available because no data leaves your device.</p>
  </section>
  <section class="card"><h2>Privacy</h2>
    <p class="small" style="margin-top:0">Your data is stored only on this device. Nothing is uploaded, shared or sold, and you don't need an account.</p>
    ${canEncrypt ? (cryptoKey
      ? `<p class="small"><strong>Passcode lock is on.</strong> Your data is encrypted on this device and locks again after 5 minutes away.</p>
         <div class="row"><button class="btn secondary" data-act="lockNow">Lock now</button><button class="btn danger" data-act="removePin">Turn off passcode</button></div>
         <label class="field" style="margin-top:12px">New passcode<input type="password" id="pin-change" autocomplete="new-password" minlength="4" placeholder="At least 4 characters"></label>
         <button class="btn ghost" style="margin-top:10px" data-act="changePin">Change passcode</button>`
      : `<label class="field">Set a passcode to encrypt your data<input type="password" id="pin-new" inputmode="numeric" autocomplete="new-password" minlength="4" placeholder="At least 4 characters"></label>
         <button class="btn secondary" style="margin-top:10px" data-act="setPin">Turn on passcode lock</button>
         <p class="small muted">If you forget your passcode, your data can't be recovered.</p>`) : ''}
  </section>
  <section class="card"><h2>Your data</h2>
    <p class="small muted" style="margin-top:0">Using about ${Math.max(1, Math.round(((localStorage.getItem(STORE) || '').length + (localStorage.getItem(ENC) || '').length) / 1024))} KB on this device.</p>
    <div class="stack">
      <button class="btn secondary block" data-act="export">Export my data (JSON)</button>
      <button class="btn ghost block" data-act="exportCsv">Export daily log (CSV for spreadsheets)</button>
      <button class="btn ghost block" data-act="import">Import data</button>
      <input type="file" id="import-input" accept="application/json,.json" hidden>
      <button class="btn danger block" data-act="wipe">Delete all data</button>
    </div>
  </section>
  <section class="card"><h2>About</h2><p class="small" style="margin:0">FlowNourish v1.0 (Phase 1). Food guidance uses general period nutrition rules plus what your own logs show. It is not medical advice. If your pain is severe, your bleeding is very heavy, or your cycle changes suddenly, please see a healthcare provider.</p></section>`;
}

function stepper(label, field, value, unit) {
  return `<div class="row between"><span>${label}</span><div class="stepper">
    <button class="icon-btn" id="st-${field}-m" data-act="step" data-f="${field}" data-d="-1" aria-label="Decrease ${label.toLowerCase()}">−</button>
    <output aria-live="polite">${value}<span class="small muted"> ${unit}</span></output>
    <button class="icon-btn" id="st-${field}-p" data-act="step" data-f="${field}" data-d="1" aria-label="Increase ${label.toLowerCase()}">+</button></div></div>`;
}

const disclaimer = () => `<p class="disclaimer">For information only, not medical advice. For diagnosis or treatment, talk to a healthcare professional.</p>`;

/* ---------------- Sheets ---------------- */
function sheetDay(iso) {
  const t = today();
  const d = getDay(iso) || { sym: {}, foods: [] };
  const p = periodOn(iso);
  const future = iso > t;
  const pred = predictedDays().has(iso);
  let periodCtl = '';
  if (!future) {
    if (p) {
      periodCtl = `<p class="small muted" style="margin:0">Part of your period from ${fmtShort(p.start)}${p.end ? ` to ${fmtShort(p.end)}` : ' (ongoing)'}.</p>
        <div class="row">${p.end !== iso ? `<button class="btn secondary" data-act="endOn" data-iso="${iso}">Period ended this day</button>` : ''}
        <button class="btn danger" data-act="removePeriod" data-start="${p.start}">Remove this period</button></div>`;
    } else {
      periodCtl = `<div class="row"><button class="btn" data-act="startOn" data-iso="${iso}">Period started this day</button></div>`;
    }
  }
  return `<div class="sheet-head"><h2>${fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
    <button class="icon-btn" data-act="closeSheet" aria-label="Close">×</button></div>
    ${future ? `<p class="muted">${pred ? 'Your period is predicted around this day.' : 'This day is in the future.'} You can log it when it arrives.</p>` : `
    ${periodCtl}
    ${flowCard(iso, d)}
    ${symptomCard(iso, d)}
    ${waterCard(iso, d)}
    ${remediesCard(iso, d)}
    ${notesCard(iso, d)}
    <section class="card"><div class="row between"><h2 style="margin:0">Food diary</h2><button class="btn secondary" data-act="addFoodFor" data-iso="${iso}">Add food</button></div>
      <div style="margin-top:10px">${diaryList(iso)}</div></section>`}`;
}

// A printable summary of the last three periods for a gynaecologist or GP.
function sheetReport() {
  const done = sortedPeriods().filter(p => p.end).slice(-3);
  const st = cycleStats();
  const reps = done.map(computeReport);
  const rows = reps.flatMap(r => r.rows);
  const checked = rows.filter(r => r.checked);
  const sym = SYMPTOMS.map(s => {
    const vals = checked.map(r => r.sym[s.id] || 0);
    return { label: s.label, avg: avg(vals), peak: vals.length ? Math.max(...vals) : 0 };
  }).filter(s => s.peak > 0);
  const list = status => Object.values(S.personal).filter(p => p.status === status).map(p => esc(p.name)).join(', ') || 'None yet';
  return `<div class="sheet-head"><h2>Health summary</h2><button class="icon-btn no-print" data-act="closeSheet" aria-label="Close">×</button></div>
    <p class="muted" style="margin:0">Prepared ${fmt(today(), { day: 'numeric', month: 'long', year: 'numeric' })} from self-reported FlowNourish logs${done.length ? ` covering the last ${done.length} period${done.length === 1 ? '' : 's'}` : ''}.</p>
    <section class="card"><h2>Cycle</h2><div class="stats">
      <div class="stat"><b>${st.cycleLen}</b><span>day average cycle</span></div>
      <div class="stat"><b>${st.periodLen}</b><span>day average period</span></div>
      <div class="stat"><b>${S.periods.length}</b><span>periods logged</span></div></div></section>
    ${reps.length ? `<section class="card"><h2>Recent periods</h2><table class="history"><thead><tr><th scope="col">Started</th><th scope="col">Days</th><th scope="col">Avg cramps</th><th scope="col">Heavy days</th></tr></thead><tbody>
      ${reps.map(r => `<tr><td>${fmt(r.period.start, { month: 'short', day: 'numeric', year: 'numeric' })}</td><td>${r.days.length}</td><td>${r1(r.crampAvg)}/5</td><td>${r.rows.filter(x => x.flow === 'heavy').length}</td></tr>`).join('')}
      </tbody></table></section>` : ''}
    ${sym.length ? `<section class="card"><h2>Symptoms (average and peak)</h2><div class="stack">${sym.map(s => `<div class="meter"><span>${esc(s.label)}</span><span class="track" aria-hidden="true"><i style="width:${(s.avg / 5) * 100}%"></i></span><span class="small">${r1(s.avg)} / ${s.peak}</span></div>`).join('')}</div></section>` : ''}
    <section class="card"><h2>Flow and pain relief</h2><ul class="reasons">
      <li>Heavy flow on ${rows.filter(r => r.flow === 'heavy').length} day(s)</li>
      <li>Clots noted on ${rows.filter(r => r.clots).length} day(s)</li>
      <li>Pain reliever used on ${rows.filter(r => r.remedies.includes('Pain reliever')).length} day(s)</li></ul></section>
    <section class="card"><h2>Food patterns</h2><p class="small" style="margin-top:0"><strong>Seems to help:</strong> ${list('safe')}</p><p class="small" style="margin-bottom:0"><strong>Seems to worsen symptoms:</strong> ${list('trigger')}</p></section>
    <p class="small muted" style="margin:0">These are personal logs, not a diagnosis. Patterns show what happened on the same days, not proven causes.</p>
    <div class="row no-print"><button class="btn secondary" data-act="printWrap">Print or save as PDF</button></div>`;
}

function sheetWrap(start) {
  const p = S.periods.find(x => x.start === start);
  if (!p) return '<p>Period not found.</p>';
  const rep = computeReport(p);
  const len = rep.days.length;
  const flowLabel = f => (FLOWS.find(x => x.id === f) || {}).label || '';
  const crampBars = rep.rows.map((r, i) => ({ v: r.checked ? (r.sym.cramps || 0) : null, label: `D${i + 1}`,
    title: `Day ${i + 1} (${fmtShort(r.iso)}): ${r.checked ? `cramps ${r.sym.cramps || 0}/5` : 'not logged'}${r.flow ? `, ${flowLabel(r.flow).toLowerCase()} flow` : ''}` }));
  const totalMix = rep.mix.great + rep.mix.moderate + rep.mix.avoid;
  const pct = n => totalMix ? Math.round((n / totalMix) * 100) : 0;
  const w = S.wrapups[start];

  let compareTxt = '';
  if (rep.prevCramps != null && rep.crampAvg != null) {
    const dlt = rep.crampAvg - rep.prevCramps;
    compareTxt = Math.abs(dlt) < 0.3 ? `About the same cramp level as your previous period (${r1(rep.prevCramps)}/5).`
      : dlt < 0 ? `Cramps were lighter than your previous period (${r1(rep.crampAvg)}/5 compared with ${r1(rep.prevCramps)}/5).`
      : `Cramps were stronger than your previous period (${r1(rep.crampAvg)}/5 compared with ${r1(rep.prevCramps)}/5).`;
  }

  return `<div class="sheet-head"><h2>Cycle Wrap-Up</h2><button class="icon-btn no-print" data-act="closeSheet" aria-label="Close">×</button></div>
    <p class="muted" style="margin:0">${fmt(p.start, { month: 'long', day: 'numeric' })} – ${fmt(p.end || today(), { month: 'long', day: 'numeric', year: 'numeric' })}</p>
    <section class="card"><div class="stats">
      <div class="stat"><b>${len}</b><span>days</span></div>
      <div class="stat"><b>${r1(rep.crampAvg)}</b><span>avg cramps /5</span></div>
      <div class="stat"><b>${rep.foodCount}</b><span>foods logged</span></div></div>
      ${compareTxt ? `<p class="small" style="margin-bottom:0">${compareTxt}</p>` : ''}
    </section>
    ${rep.checked.length ? `<section class="card"><h2>Cramps by day</h2>${barChart(crampBars)}
      <p class="small muted">Gaps are days without a symptom check-in.</p></section>
    <section class="card"><h2>Symptoms</h2>${rep.symSummary.length ? `<div class="stack">${rep.symSummary.map(s => `<div class="meter"><span>${esc(s.label)}</span><span class="track" aria-hidden="true"><i style="width:${(s.avg / 5) * 100}%"></i></span><span class="small">${r1(s.avg)}/5</span></div><div class="small muted" style="margin:-6px 0 4px">Peak ${s.peak}/5${rep.prevSym[s.id] != null ? ` · ${changeWord(s.avg, rep.prevSym[s.id])} last period (${r1(rep.prevSym[s.id])}/5)` : ''}</div>`).join('')}</div>`
      : '<p class="muted">No symptoms logged. Lucky you!</p>'}</section>` : `<section class="card"><p class="muted" style="margin:0">You didn't log any symptoms this period, so there's nothing to compare yet. Daily check-ins make next month's Wrap-Up much more useful.</p></section>`}
    <section class="card"><h2>What helped</h2>${rep.helpful.length ? rep.helpful.map(e => `<div class="insight"><span class="mk good" aria-hidden="true">+</span><div>${esc(effectText(e))}</div></div>`).join('') : '<p class="muted small" style="margin:0">No clear helpers yet. Patterns need a few days with and without a food.</p>'}</section>
    <section class="card"><h2>What may have made things worse</h2>${rep.harmful.length ? rep.harmful.map(e => `<div class="insight"><span class="mk bad" aria-hidden="true">−</span><div>${esc(effectText(e))}</div></div>`).join('') : '<p class="muted small" style="margin:0">No clear triggers found this period.</p>'}</section>
    ${rep.groups.length ? `<section class="card"><h2>Food patterns</h2>${rep.groups.map(g => `<div class="insight"><span class="mk ${g.diff < 0 ? 'good' : 'bad'}" aria-hidden="true">${g.diff < 0 ? '+' : '−'}</span>
      <div><strong>${esc(g.name)}</strong> on period day${g.onDays.length > 1 ? 's' : ''} ${g.onDays.join(', ')}: your ${esc(g.label)} averaged ${r1(g.with)}/5 on those days, compared with ${r1(g.without)}/5 on other days.</div></div>`).join('')}</section>` : ''}
    ${rep.rows.some(r => r.note) ? `<section class="card"><h2>Your notes</h2><div class="stack">${rep.rows.filter(r => r.note).map(r => `<div><strong class="small">${fmtShort(r.iso)}</strong><div>${esc(r.note)}</div></div>`).join('')}</div></section>` : ''}
    ${rep.water.days ? `<section class="card"><h2>Hydration</h2><p style="margin:0">You averaged <strong>${r1(rep.water.avg)} glasses</strong> a day on the ${rep.water.days} day${rep.water.days === 1 ? '' : 's'} you logged water, and reached your goal on ${rep.water.goalDays}.</p></section>` : ''}
    ${rep.remedyEffects.length ? `<section class="card"><h2>Remedies that helped</h2>${rep.remedyEffects.map(e => `<div class="insight"><span class="mk good" aria-hidden="true">+</span>
      <div>On days with ${esc(e.name.toLowerCase())}, your ${esc(e.label)} averaged ${r1(e.with)}/5, compared with ${r1(e.without)}/5 on other days.</div></div>`).join('')}</section>` : ''}
    ${totalMix ? `<section class="card"><h2>Your food choices</h2><div class="stack">${['great', 'moderate', 'avoid'].map(v => `<div class="meter"><span>${VERDICTS[v].label}</span><span class="track" aria-hidden="true"><i style="width:${pct(rep.mix[v])}%"></i></span><span class="small">${pct(rep.mix[v])}%</span></div>`).join('')}</div>
      <p class="small muted" style="margin-bottom:0">${rep.checks} food check${rep.checks === 1 ? '' : 's'} during this period.</p></section>` : ''}
    ${w && w.personalUpdates ? `<p class="note personal">We added ${w.personalUpdates} food${w.personalUpdates === 1 ? '' : 's'} to your safe and trigger list. Future food checks will take ${w.personalUpdates === 1 ? 'it' : 'them'} into account.</p>` : ''}
    <p class="small muted" style="margin:0">Based on ${rep.checked.length} day${rep.checked.length === 1 ? '' : 's'} of check-ins. Patterns become more reliable over several cycles, and a pattern doesn't prove a food caused a symptom.</p>
    <div class="row no-print"><button class="btn secondary" data-act="printWrap">Print or save as PDF</button>
      <button class="btn ghost" data-act="shareWrap" data-start="${start}">Share summary</button>
      ${w ? '' : `<button class="btn ghost" data-act="refreshWrap" data-start="${start}">Add results to my food list</button>`}</div>`;
}

/* ---------------- Onboarding & lock ---------------- */
function viewOnboarding() {
  const o = ui.onb;
  const steps = `<div class="steps" aria-hidden="true">${[0, 1, 2, 3].map(i => `<i class="${i <= o.step ? 'on' : ''}"></i>`).join('')}</div>`;
  const back = o.step > 0 ? `<button class="btn ghost" data-act="onbBack">Back</button>` : '';
  let body = '';
  if (o.step === 0) {
    body = `<div class="logo" style="font-size:22px">${ICONS.logo}<span>FlowNourish</span></div>
      <h1>Eat for how your body feels today</h1>
      <p>Log your period and symptoms, check any food in seconds, and see which foods ease or worsen your cramps, bloating and fatigue.</p>
      <div class="note"><strong>Private by design.</strong> No account and no uploads. Everything stays on this device, and you can lock it with a passcode.</div>
      <button class="btn block" data-act="onbNext">Get started</button>
      <button class="btn ghost block" data-act="import">Restore from a backup</button>
      <input type="file" id="import-input" accept="application/json,.json" hidden>`;
  } else if (o.step === 1) {
    body = `<h1>When did your last period start?</h1>
      <label class="field">First day of your last period<input type="date" id="onb-last" data-on="onbLast" max="${today()}" value="${esc(o.last)}"></label>
      ${o.last && diffDays(o.last, today()) > 60 ? `<p class="note small" style="margin:0">That was over two months ago. That's fine: predictions will get better as you log new periods. If your periods have stopped unexpectedly, it's worth checking in with a doctor.</p>` : ''}
      <div class="row">${back}<button class="btn" data-act="onbNext" style="flex:1">${o.last ? 'Next' : 'Skip for now'}</button></div>`;
  } else if (o.step === 2) {
    body = `<h1>What's typical for you?</h1>
      <div class="card stack">${onbStepper('Cycle length', 'cycle', o.cycle)}${onbStepper('Period length', 'period', o.period)}</div>
      <p class="small muted">Not sure? Leave the defaults. FlowNourish learns your real averages as you log.</p>
      <div class="row">${back}<button class="btn" data-act="onbNext" style="flex:1">Next</button></div>`;
  } else {
    body = `<h1>Which symptoms bother you most?</h1><p class="muted">Pick up to 3. They'll be first in your daily check-in.</p>
      <div class="chips">${SYMPTOMS.map(s => `<button class="chip" id="onb-${s.id}" data-act="onbSym" data-v="${s.id}" aria-pressed="${o.top.includes(s.id)}">${s.label}</button>`).join('')}</div>
      <div class="row">${back}<button class="btn" data-act="onbFinish" style="flex:1">Finish</button></div>`;
  }
  return `<div class="onb">${steps}${body}${disclaimer()}</div>`;
}
function onbStepper(label, f, v) {
  return `<div class="row between"><span>${label}</span><div class="stepper">
    <button class="icon-btn" id="onb-${f}-m" data-act="onbStep" data-f="${f}" data-d="-1" aria-label="Decrease ${label.toLowerCase()}">−</button>
    <output aria-live="polite">${v}<span class="small muted"> days</span></output>
    <button class="icon-btn" id="onb-${f}-p" data-act="onbStep" data-f="${f}" data-d="1" aria-label="Increase ${label.toLowerCase()}">+</button></div></div>`;
}
function viewLock() {
  return `<div class="onb"><div class="logo" style="font-size:22px">${ICONS.logo}<span>FlowNourish</span></div>
    <h1>Welcome back</h1>
    <form class="stack" data-form="unlock">
      <label class="field">Passcode<input type="password" id="pin" autocomplete="current-password" autofocus></label>
      ${ui.lockError ? `<p role="alert" style="color:var(--avoid);margin:0">${esc(ui.lockError)}</p>` : ''}
      <button class="btn block" type="submit">Unlock</button>
    </form>
    <button class="btn ghost" data-act="forgotPin">Forgot passcode?</button></div>`;
}

/* ---------------- Rendering ---------------- */
const VIEWS = {
  today: ['Today', viewToday], calendar: ['Calendar', viewCalendar], check: ['Food check', viewCheck],
  insights: ['Insights', viewInsights], settings: ['Settings', viewSettings],
};
const NAV = [['today', 'Today'], ['calendar', 'Calendar'], ['check', 'Check'], ['insights', 'Insights'], ['settings', 'Settings']];

function applyTheme() {
  const t = S.profile.theme;
  const dark = t === 'dark' || (t === 'system' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.text = S.profile.textSize || 'normal';
  document.documentElement.dataset.contrast = S.profile.highContrast ? 'high' : 'normal';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#120c0e' : '#8a1538';
}

function render() {
  applyTheme();
  const app = document.getElementById('app');
  const nav = document.getElementById('nav');
  const activeId = document.activeElement && document.activeElement.id;
  if (ui.locked || !S.profile.onboarded) {
    app.innerHTML = ui.locked ? viewLock() : viewOnboarding();
    nav.hidden = true;
    document.getElementById('sheet-root').innerHTML = '';
    const el = (activeId && document.getElementById(activeId)) || (ui.locked && document.getElementById('pin'));
    if (el) el.focus({ preventScroll: true });
    return;
  }
  const [title, fn] = VIEWS[ui.view] || VIEWS.today;
  document.title = `${title} · FlowNourish`;
  if (location.hash.slice(1) !== ui.view) history.replaceState(history.state, '', '#' + ui.view);
  app.innerHTML = `<header class="topbar"><div class="logo">${ICONS.logo}<span>FlowNourish</span></div><span class="sub">${navigator.onLine === false ? '<span class="offline-pill" title="Everything still works offline">Offline</span> ' : ''}${title}</span></header><main id="main" tabindex="-1">${fn()}</main>`;
  const unseen = Object.values(S.wrapups).some(w => !w.seen);
  nav.hidden = false;
  nav.innerHTML = `<ul>${NAV.map(([v, l]) => `<li><button id="nav-${v}" data-act="nav" data-v="${v}" class="${v === 'check' ? 'scan-tab' : ''}" ${ui.view === v ? 'aria-current="page"' : ''}>
    ${v === 'check' ? `<span class="ring">${ICONS.check}</span>` : ICONS[v]}<span>${l}${v === 'insights' && unseen ? ' •' : ''}</span></button></li>`).join('')}</ul>`;
  renderSheet();
  if (activeId) {
    const el = document.getElementById(activeId);
    if (el) el.focus({ preventScroll: true });
  }
}

function renderSheet() {
  const root = document.getElementById('sheet-root');
  const old = root.querySelector('.sheet');
  const scroll = old ? old.scrollTop : 0;
  if (!ui.sheet) { root.innerHTML = ''; document.body.style.overflow = ''; return; }
  const content = ui.sheet.type === 'day' ? sheetDay(ui.sheet.iso) : ui.sheet.type === 'report' ? sheetReport() : sheetWrap(ui.sheet.start);
  const label = ui.sheet.type === 'day' ? fmt(ui.sheet.iso) : ui.sheet.type === 'report' ? 'Health summary' : 'Cycle Wrap-Up';
  root.innerHTML = `<div class="sheet-backdrop" data-act="backdrop"><div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(label)}"><div class="grab" aria-hidden="true"></div>${content}</div></div>`;
  document.body.style.overflow = 'hidden';
  const sheet = root.querySelector('.sheet');
  if (old) sheet.scrollTop = scroll;
  else { const c = sheet.querySelector('[data-act="closeSheet"]'); if (c) c.focus({ preventScroll: true }); }
}

function openSheet(sheet, opener) {
  if (!ui.sheet) history.pushState({ sheet: true }, '');
  ui.sheet = sheet;
  ui.sheetOpener = opener && opener.id;
  render();
}
function closeSheet() {
  ui.sheet = null;
  render();
  if (history.state && history.state.sheet) { ignorePop = true; history.back(); }
  const el = ui.sheetOpener && document.getElementById(ui.sheetOpener);
  if (el) el.focus({ preventScroll: true });
}

let toastTimer = null;
// action: optional { label, run } shown as a button, for example Undo.
function toast(msg, action) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = '';
  const text = document.createElement('span');
  text.textContent = msg;
  el.appendChild(text);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.addEventListener('click', () => { el.hidden = true; action.run(); });
    el.appendChild(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 6000 : 2800);
}

/* ---------------- Install ---------------- */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  if (ui.view === 'settings' && S.profile.onboarded) render();
});
window.addEventListener('appinstalled', () => { installPrompt = null; toast('FlowNourish is on your home screen.'); });

/* ---------------- Navigation ---------------- */
// Each view has its own address (#today, #check...), so the browser back button works.
let ignorePop = false;
function go(view) {
  ui.view = view;
  ui.sheet = null;
  if (view !== 'check') ui.check.date = null;
  if (location.hash !== '#' + view) history.pushState(null, '', '#' + view);
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop = false; return; }
  if (ui.locked || !S.profile.onboarded) return;
  if (ui.sheet) { ui.sheet = null; render(); return; }
  const v = location.hash.slice(1);
  if (VIEWS[v] && v !== ui.view) { ui.view = v; render(); window.scrollTo(0, 0); }
});

/* ---------------- Actions ---------------- */
let recognizer = null;

function runCheck(q) {
  q = String(q || '').trim();
  if (!q) return;
  const date = ui.check.date || today();
  ui.view = 'check';
  ui.sheet = null;
  ui.check.query = q;
  ui.check.meal = null;
  ui.check.result = analyze(q, date);
  S.stats.checks[date] = (S.stats.checks[date] || 0) + 1;
  S.stats.recent = [q, ...S.stats.recent.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  save();
  render();
  const r = document.getElementById('result');
  if (r) { r.scrollIntoView({ block: 'start', behavior: 'smooth' }); r.focus({ preventScroll: true }); }
}

function updateSuggest() {
  const ul = document.getElementById('suggest');
  if (!ul) return;
  const list = suggestions(ui.check.query);
  if (!list.length) { ul.hidden = true; ul.innerHTML = ''; return; }
  const date = ui.check.date || today();
  ul.hidden = false;
  ul.innerHTML = list.map(f => {
    const a = analyze(f.n, date);
    return `<li><button type="button" data-act="check" data-q="${esc(f.n)}"><span>${esc(f.n)}${f.r ? ` <span class="muted small">· ${esc(f.r)}</span>` : ''}</span>${verdictBadge(a.verdict)}</button></li>`;
  }).join('');
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = reject;
    img.src = url;
  });
}
function scaled(img, max, q) {
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}

function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

// One row per logged day, ready for a spreadsheet or a doctor.
function toCsv() {
  const cell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['date', 'period', 'flow', 'clots', ...SYMPTOMS.map(s => s.id), 'water', 'remedies', 'foods', 'note'];
  const rows = Object.keys(S.days).sort().map(iso => {
    const d = S.days[iso];
    return [iso, periodOn(iso) ? 'yes' : '', d.flow || '', d.clots ? 'yes' : '', ...SYMPTOMS.map(s => (d.sym || {})[s.id] || ''),
      d.water || '', (d.remedies || []).join('; '), (d.foods || []).map(f => `${f.name} (${VERDICTS[f.verdict] ? VERDICTS[f.verdict].label : ''})`).join('; '), d.note || ''];
  });
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\n');
}

// Forget the decrypted data and key, then show the lock screen. Waits for pending saves first.
function lockApp() {
  return saveChain.then(() => {
    S = defaultState();
    cryptoKey = null; cryptoSalt = null;
    ui.locked = true; ui.sheet = null; ui.lockError = '';
    render();
  });
}

function wipeAll() {
  localStorage.removeItem(STORE);
  localStorage.removeItem(ENC);
  cryptoKey = null; cryptoSalt = null;
  S = defaultState();
  ui.locked = false; ui.sheet = null; ui.view = 'today';
  ui.onb = { step: 0, last: '', cycle: 28, period: 5, top: [] };
  ui.check = { query: '', result: null, date: null, photo: null, meal: null };
  render();
}

function afterDataChange(msg) {
  processWrapups();
  save();
  render();
  if (msg) toast(msg);
}

const ACT = {
  nav(el) { go(el.dataset.v); },
  flow(el) {
    const { iso, v } = el.dataset;
    const d = getDay(iso, true);
    d.flow = d.flow === v ? null : v;
    buzz();
    let msg = null;
    if (d.flow && d.flow !== 'spotting' && !periodOn(iso) && iso <= today()) {
      startPeriod(iso);
      msg = `Period started on ${fmtShort(iso)}.`;
    }
    afterDataChange(msg);
  },
  quickLog(el) {
    const r = analyze(el.dataset.q, today());
    if (!r) return;
    const entry = addToDiary(r, today(), defaultMeal(r));
    buzz(); save(); render();
    toast(`Logged ${r.title}.`, { label: 'Undo', run: () => { const d = getDay(today()); d.foods = d.foods.filter(f => f.id !== entry.id); save(); render(); } });
  },
  copySym(el) {
    const iso = el.dataset.iso;
    const prev = S.days[addDays(iso, -1)];
    if (!prev) return;
    const d = getDay(iso, true);
    d.sym = { ...prev.sym };
    d.checked = true;
    buzz(); save(); render();
    toast("Copied yesterday's symptoms. Adjust anything that changed.");
  },
  openReport(el) { openSheet({ type: 'report' }, el); },
  newSearch() {
    ui.check.result = null; ui.check.query = ''; ui.check.photo = null; ui.check.thumb = null; ui.check.meal = null;
    render();
    window.scrollTo(0, 0);
    const q = document.getElementById('q'); if (q) q.focus();
  },
  clearRecent() { S.stats.recent = []; save(); render(); toast('Recent searches cleared.'); },
  cuisine(el) { ui.cuisine = ui.cuisine === el.dataset.v ? null : el.dataset.v; render(); },
  explore(el) { ui.explore = el.dataset.v; render(); },
  trendMetric(el) { ui.trendMetric = el.dataset.v; render(); },
  water(el) {
    const d = getDay(el.dataset.iso, true);
    d.water = Math.max(0, Math.min(30, (d.water || 0) + Number(el.dataset.d)));
    buzz(); save(); render();
  },
  remedy(el) {
    const d = getDay(el.dataset.iso, true);
    const list = d.remedies || (d.remedies = []);
    const v = el.dataset.v;
    d.remedies = list.includes(v) ? list.filter(x => x !== v) : [...list, v];
    buzz(); save(); render();
  },
  clots(el) { const d = getDay(el.dataset.iso, true); d.clots = !d.clots; save(); render(); },
  sev(el) {
    const { iso, s } = el.dataset;
    const n = Number(el.dataset.n);
    const d = getDay(iso, true);
    d.sym[s] = d.sym[s] === n ? 0 : n;
    d.checked = true;
    buzz();
    save(); render();
  },
  startOn(el) {
    const iso = el.dataset.iso;
    if (!startPeriod(iso)) { toast('That day is already part of a period.'); return; }
    const d = getDay(iso, true);
    if (!d.flow) d.flow = 'medium';
    afterDataChange(`Period start saved for ${fmtShort(iso)}.`);
  },
  endOn(el) {
    const iso = el.dataset.iso;
    if (!endPeriod(iso)) { toast('No period found to end.'); return; }
    afterDataChange(iso < today() ? 'Period end saved. Your Cycle Wrap-Up is ready in Insights.' : 'Period end saved. Your Cycle Wrap-Up will be ready tomorrow.');
  },
  removePeriod(el) {
    const start = el.dataset.start;
    if (!confirm('Remove this period? Your symptom and food logs for those days are kept.')) return;
    S.periods = S.periods.filter(p => p.start !== start);
    delete S.wrapups[start];
    afterDataChange('Period removed.');
  },
  openDay(el) { openSheet({ type: 'day', iso: el.dataset.iso }, el); },
  closeSheet() { closeSheet(); },
  skip() { const m = document.getElementById('main'); if (m) m.focus(); },
  backdrop() { closeSheet(); },
  calPrev() { const [y, m] = ui.calMonth.split('-').map(Number); ui.calMonth = toISO(new Date(y, m - 2, 1)).slice(0, 7); render(); },
  calNext() { const [y, m] = ui.calMonth.split('-').map(Number); ui.calMonth = toISO(new Date(y, m, 1)).slice(0, 7); render(); },
  calToday() { ui.calMonth = today().slice(0, 7); render(); },
  check(el) { runCheck(el.dataset.q); },
  checkToday() { ui.check.date = null; ui.check.result = ui.check.query ? analyze(ui.check.query, today()) : null; render(); },
  voice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast("Voice search isn't supported in this browser."); return; }
    if (ui.listening && recognizer) { recognizer.stop(); return; }
    recognizer = new SR();
    recognizer.lang = navigator.language || 'en-US';
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;
    recognizer.onresult = e => { ui.listening = false; runCheck(e.results[0][0].transcript); };
    recognizer.onerror = e => { ui.listening = false; render(); toast(e.error === 'not-allowed' ? 'Microphone access is blocked.' : "Didn't catch that. Please try again."); };
    recognizer.onend = () => { if (ui.listening) { ui.listening = false; render(); } };
    ui.listening = true;
    render();
    try { recognizer.start(); } catch (err) { ui.listening = false; render(); }
  },
  camera() { const i = document.getElementById('photo-input'); if (i) i.click(); },
  goCamera() { ui.view = 'check'; ui.check.date = null; render(); const i = document.getElementById('photo-input'); if (i) i.click(); },
  clearPhoto() { ui.check.photo = null; ui.check.thumb = null; render(); },
  meal(el) { ui.check.meal = el.dataset.v; render(); },
  logFood() {
    const r = ui.check.result;
    if (!r) return;
    const date = ui.check.date || today();
    addToDiary(r, date, ui.check.meal || defaultMeal(r), ui.check.thumb || null);
    ui.check = { query: '', result: null, date: null, photo: null, meal: null };
    if (date !== today()) { ui.view = 'calendar'; ui.sheet = { type: 'day', iso: date }; }
    save(); render();
    buzz();
    toast(`Logged ${r.title}.`);
  },
  delFood(el) {
    const d = getDay(el.dataset.iso);
    if (!d) return;
    const i = d.foods.findIndex(f => f.id === el.dataset.id);
    if (i < 0) return;
    const [removed] = d.foods.splice(i, 1);
    save(); render();
    toast(`Removed ${removed.name}.`, { label: 'Undo', run: () => { d.foods.splice(i, 0, removed); save(); render(); } });
  },
  mark(el) {
    S.personal[el.dataset.key] = { status: el.dataset.status, name: el.dataset.name, auto: false, reason: el.dataset.status === 'safe' ? 'you marked this as working well for you.' : 'you marked this as a personal trigger.' };
    if (ui.check.result) ui.check.result = analyze(ui.check.query, ui.check.date || today());
    save(); render();
    toast(el.dataset.status === 'safe' ? 'Added to foods that work for you.' : 'Added to your triggers.');
  },
  unmark(el) {
    delete S.personal[el.dataset.key];
    if (ui.check.result) ui.check.result = analyze(ui.check.query, ui.check.date || today());
    save(); render();
  },
  addFoodFor(el) {
    ui.check = { query: '', result: null, date: el.dataset.iso === today() ? null : el.dataset.iso, photo: null, meal: null };
    ui.sheet = null; ui.view = 'check'; render(); window.scrollTo(0, 0);
    const q = document.getElementById('q'); if (q) q.focus();
  },
  openWrap(el) {
    const start = el.dataset.start;
    if (S.wrapups[start]) { S.wrapups[start].seen = true; save(); }
    openSheet({ type: 'wrap', start }, el);
  },
  refreshWrap(el) {
    const p = S.periods.find(x => x.start === el.dataset.start);
    if (!p) return;
    const n = updatePersonalFromReport(computeReport(p));
    save(); render();
    toast(n ? `Added ${n} food${n === 1 ? '' : 's'} to your list.` : 'No strong patterns to add yet.');
  },
  async shareWrap(el) {
    const p = S.periods.find(x => x.start === el.dataset.start);
    if (!p) return;
    const text = wrapSummaryText(computeReport(p));
    try {
      if (navigator.share) { await navigator.share({ title: 'My Cycle Wrap-Up', text }); return; }
      await navigator.clipboard.writeText(text);
      toast('Summary copied. Paste it anywhere.');
    } catch (err) {
      if (err && err.name !== 'AbortError') toast("Couldn't share the summary.");
    }
  },
  printWrap() {
    document.body.classList.add('print-sheet');
    window.print();
  },
  dismissReminder() { ui.reminderBanner = false; render(); },
  weekStart(el) { S.profile.weekStart = Number(el.dataset.v); save(); render(); },
  toggleHaptics() { S.profile.haptics = S.profile.haptics === false; save(); render(); },
  toggleContrast() { S.profile.highContrast = !S.profile.highContrast; save(); render(); },
  textSize(el) { S.profile.textSize = el.dataset.v; save(); render(); },
  theme(el) { S.profile.theme = el.dataset.v; save(); render(); },
  step(el) {
    const f = el.dataset.f;
    const lim = { cycleLength: [21, 45], periodLength: [2, 10], waterGoal: [4, 16] }[f] || [2, 10];
    S.profile[f] = Math.min(lim[1], Math.max(lim[0], (S.profile[f] || lim[0]) + Number(el.dataset.d)));
    save(); render();
  },
  topSym(el) {
    const v = el.dataset.v, top = S.profile.topSymptoms;
    if (top.includes(v)) S.profile.topSymptoms = top.filter(x => x !== v);
    else if (top.length >= 3) { toast('Pick up to 3. Remove one first.'); return; }
    else top.push(v);
    save(); render();
  },
  async toggleReminders() {
    const r = S.profile.reminders;
    if (!r.enabled && 'Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch (e) { /* ignore */ }
    }
    r.enabled = !r.enabled;
    save(); render();
  },
  async setPin() {
    const pin = (document.getElementById('pin-new') || {}).value || '';
    if (pin.length < 4) { toast('Use at least 4 characters.'); return; }
    cryptoSalt = crypto.getRandomValues(new Uint8Array(16));
    cryptoKey = await deriveKey(pin, cryptoSalt);
    save(); render();
    toast('Passcode lock is on.');
  },
  lockNow() { lockApp(); },
  async testReminder() {
    const sent = await notify('FlowNourish check-in', 'This is how your daily reminder will look.');
    toast(sent ? 'Test reminder sent.' : 'Notifications are off for this site, so reminders will show inside the app.');
  },
  async changePin() {
    const pin = (document.getElementById('pin-change') || {}).value || '';
    if (pin.length < 4) { toast('Use at least 4 characters.'); return; }
    cryptoSalt = crypto.getRandomValues(new Uint8Array(16));
    cryptoKey = await deriveKey(pin, cryptoSalt);
    save(); render();
    toast('Passcode changed.');
  },
  removePin() {
    if (!confirm('Turn off the passcode? Your data will be stored unencrypted on this device.')) return;
    cryptoKey = null; cryptoSalt = null;
    save(); render();
  },
  export() { download(`flownourish-backup-${today()}.json`, JSON.stringify(S, null, 2)); },
  async install() {
    if (!installPrompt) return;
    installPrompt.prompt();
    try { await installPrompt.userChoice; } catch (e) { /* dismissed */ }
    installPrompt = null;
    render();
  },
  exportCsv() { download(`flownourish-log-${today()}.csv`, toCsv(), 'text/csv'); },
  import() { const i = document.getElementById('import-input'); if (i) i.click(); },
  wipe() { if (confirm('Delete all FlowNourish data on this device? This cannot be undone.')) { wipeAll(); toast('All data deleted.'); } },
  forgotPin() { if (confirm("Your data is encrypted and can't be recovered without the passcode. Delete everything and start over?")) wipeAll(); },
  onbNext() { ui.onb.step++; render(); },
  onbBack() { ui.onb.step = Math.max(0, ui.onb.step - 1); render(); },
  onbStep(el) {
    const f = el.dataset.f;
    const lim = f === 'cycle' ? [21, 45] : [2, 10];
    ui.onb[f] = Math.min(lim[1], Math.max(lim[0], ui.onb[f] + Number(el.dataset.d)));
    render();
  },
  onbSym(el) {
    const v = el.dataset.v, top = ui.onb.top;
    if (top.includes(v)) ui.onb.top = top.filter(x => x !== v);
    else if (top.length >= 3) { toast('Pick up to 3.'); return; }
    else top.push(v);
    render();
  },
  onbFinish() {
    const o = ui.onb;
    Object.assign(S.profile, { onboarded: true, cycleLength: o.cycle, periodLength: o.period, topSymptoms: o.top.slice(0, 3) });
    if (o.last && o.last <= today()) startPeriod(o.last);
    ui.view = 'today';
    afterDataChange('All set. Log how you feel today.');
  },
};

/* ---------------- Events ---------------- */
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'backdrop' && ev.target !== el) return;
  const fn = ACT[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  fn(el, ev);
});

document.addEventListener('submit', async ev => {
  const form = ev.target.closest('[data-form]');
  if (!form) return;
  ev.preventDefault();
  const kind = form.dataset.form;
  if (kind === 'check') runCheck(document.getElementById('q').value);
  if (kind === 'quickCheck') { ui.check.date = null; runCheck(document.getElementById('quick-q').value); }
  if (kind === 'unlock') {
    const pin = document.getElementById('pin').value;
    try {
      const blob = JSON.parse(localStorage.getItem(ENC));
      const { key, salt, text } = await decryptBlob(blob, pin);
      cryptoKey = key; cryptoSalt = salt;
      S = hydrate(JSON.parse(text));
      ui.locked = false; ui.lockError = '';
      afterLoad();
    } catch (err) {
      ui.lockError = 'That passcode is incorrect.';
      render();
    }
  }
});

document.addEventListener('input', ev => {
  if (ev.target.id === 'q') { ui.check.query = ev.target.value; updateSuggest(); }
});

document.addEventListener('change', async ev => {
  const t = ev.target;
  if (t.dataset.on === 'note') {
    const d = getDay(t.dataset.iso, true);
    d.note = t.value.trim();
    save();
    toast('Note saved.');
  }
  if (t.dataset.on === 'remTime') { S.profile.reminders.time = t.value || '20:00'; S.profile.lastReminder = null; save(); }
  if (t.dataset.on === 'onbLast') { ui.onb.last = t.value; render(); }
  if (t.id === 'photo-input' && t.files && t.files[0]) {
    try {
      const img = await loadImage(t.files[0]);
      ui.check.photo = scaled(img, 800, 0.8);
      ui.check.thumb = scaled(img, 120, 0.6);
      ui.check.result = null;
      ui.check.query = '';
      render();
      const q = document.getElementById('q'); if (q) q.focus();
    } catch (err) { toast("Couldn't open that image."); }
  }
  if (t.id === 'import-input' && t.files && t.files[0]) {
    try {
      const obj = JSON.parse(await t.files[0].text());
      if (!validBackup(obj)) throw new Error('bad');
      if (S.profile.onboarded && !confirm('Replace the data on this device with this backup?')) return;
      S = hydrate(obj);
      ui.view = 'today';
      afterLoad();
      toast('Backup restored.');
    } catch (err) { toast("That file isn't a FlowNourish backup."); }
  }
});

document.addEventListener('toggle', ev => {
  if (ev.target.dataset && ev.target.dataset.toggle === 'more') ui.moreOpen = ev.target.open;
}, true);

document.addEventListener('keydown', ev => {
  const t = ev.target;
  const items = () => [...document.querySelectorAll('#suggest button')];
  if (t.id === 'q' && ev.key === 'ArrowDown' && items().length) { ev.preventDefault(); items()[0].focus(); return; }
  if (t.id === 'q' && ev.key === 'Escape') { const ul = document.getElementById('suggest'); if (ul && !ul.hidden) { ul.hidden = true; return; } }
  if (t.closest && t.closest('#suggest') && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')) {
    ev.preventDefault();
    const list = items();
    const i = list.indexOf(t) + (ev.key === 'ArrowDown' ? 1 : -1);
    if (i < 0) document.getElementById('q').focus();
    else if (list[i]) list[i].focus();
    return;
  }
  if (ev.key === 'Escape' && ui.sheet) closeSheet();
  if (ev.key === 'Tab' && ui.sheet) {
    const sheet = document.querySelector('.sheet');
    const f = sheet ? [...sheet.querySelectorAll('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.offsetParent !== null) : [];
    if (!f.length) return;
    if (ev.shiftKey && document.activeElement === f[0]) { ev.preventDefault(); f[f.length - 1].focus(); }
    else if (!ev.shiftKey && document.activeElement === f[f.length - 1]) { ev.preventDefault(); f[0].focus(); }
  }
});

window.addEventListener('afterprint', () => document.body.classList.remove('print-sheet'));

// Swipe left or right on the calendar to change month.
let swipeX = null;
document.addEventListener('touchstart', ev => { swipeX = ev.target.closest && ev.target.closest('.cal') ? ev.touches[0].clientX : null; }, { passive: true });
document.addEventListener('touchend', ev => {
  if (swipeX === null) return;
  const dx = ev.changedTouches[0].clientX - swipeX;
  swipeX = null;
  if (Math.abs(dx) > 60) (dx < 0 ? ACT.calNext : ACT.calPrev)();
}, { passive: true });

/* ---------------- Start ---------------- */
let lastDay = today();
function afterLoad() {
  autoClosePeriods();
  processWrapups();
  save();
  render();
  checkReminder();
}

function init() {
  const startView = location.hash.slice(1);
  if (VIEWS[startView]) ui.view = startView;
  if (localStorage.getItem(ENC) && canEncrypt) { ui.locked = true; render(); return; }
  try { S = hydrate(JSON.parse(localStorage.getItem(STORE) || 'null')); } catch (err) { S = defaultState(); }
  afterLoad();
}

if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!ui.locked) applyTheme(); });
setInterval(() => {
  if (ui.locked) return;
  if (today() !== lastDay) { lastDay = today(); processWrapups(); if (!ui.sheet) render(); }
  checkReminder();
}, 60000);
// With a passcode, lock again after 5 minutes in the background.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') hiddenAt = Date.now();
  else if (cryptoKey && hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) lockApp();
});
window.addEventListener('online', () => { if (!ui.locked) render(); });
window.addEventListener('offline', () => { if (!ui.locked) render(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !ui.locked && today() !== lastDay) { lastDay = today(); processWrapups(); render(); }
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker not registered', err));
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('FlowNourish was updated.', { label: 'Reload', run: () => location.reload() });
    hadController = true;
  });
}

init();

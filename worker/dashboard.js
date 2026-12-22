/* ============================================================
   FAT POSSUM — Warehouse TV dashboard summary
   GET /dashboard/summary?key=<DASHBOARD_KEY>

   The TV can't sign in with Google, so this route is gated by a
   shared key (the DASHBOARD_KEY Worker secret) instead, and returns
   counts, SKUs, and the order numbers of backordered orders (so the floor
   can look them up) — no customer names or addresses.

   One Packiyo pass every CACHE_MS at most, however many screens poll.
   ============================================================ */

import { loadTasks, keepingCheck } from './tv-tasks.js';

const PACKIYO_BASE = 'https://fatpossum.app.packiyo.com/api/v1';
const TZ           = 'America/Chicago';
const CACHE_MS     = 60 * 1000;
const PAGE_SIZE    = 100;

// Every UPS shipping method in Packiyo (UPS Domestic, UPS International and
// UPS WWE carriers). The order's own shipping_method_name is short ("Ground"),
// so the method id is the reliable test; the name check is a fallback for
// methods added later.
const UPS_METHOD_IDS = new Set([
  '242','244','248','249','250','251','252','253',
  '281','282','283','284','285','290','291',
  '302','303','305',
  '377','378','379','380','381','382','383','384','385','386','387','388',
  '415','416','417','418','419','420','421','422','423','424','425','426',
  '427','428','429','430','431','432','433','434','435','436','437','438',
]);

const PREORDERS_FILE = 'fp_preorders.json'; // Pre-Orders page campaigns, in the app's Gist
const RELEASES_MAX   = 6;

let _cache = null; // { at, body }

// readGistFile(fileName, env) is the Worker's own Gist reader (fp-gist-proxy.js).
export async function handleDashboard(request, url, env, corsHeaders, readGistFile) {
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders(), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

  if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
  if (!env.DASHBOARD_KEY) return json({ error: 'Dashboard is not set up (no DASHBOARD_KEY secret)' }, 503);
  if (url.searchParams.get('key') !== env.DASHBOARD_KEY) return json({ error: 'Bad dashboard key' }, 401);

  // The TV's "Next up" suggestions, fetched separately from the order numbers.
  const part = url.searchParams.get('part');
  if (part) {
    try {
      if (part === 'tasks') return json(await loadTasks(env, readGistFile, packiyoGet, startOfTodayISO()));
      if (part === 'keeping-check') return json(await keepingCheck(env));
      return json({ error: 'Unknown part' }, 400);
    } catch (e) { return json({ error: e.message }, 502); }
  }

  // Friday "this week" banner data; ?week=1 forces it on other days (for testing).
  const weekly = (isFridayCT() || url.searchParams.get('week') === '1') ? await loadWeekly(env) : null;

  if (_cache && Date.now() - _cache.at < CACHE_MS) return json({ ..._cache.body, weekly });

  try {
    const body = await buildSummary(env, readGistFile);
    _cache = { at: Date.now(), body };
    return json({ ...body, weekly });
  } catch (e) {
    // Serve the last good numbers rather than a blank TV if Packiyo hiccups.
    if (_cache) return json({ ..._cache.body, stale: true, error: e.message });
    return json({ error: e.message }, 502);
  }
}

// ── PACKIYO ─────────────────────────────────────────────────
async function packiyoGet(path, env) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(PACKIYO_BASE + path, {
      headers: { Authorization: `Bearer ${env.PACKIYO_TOKEN}`, Accept: 'application/vnd.api+json' },
    });
    if (res.status === 429) { await sleep(1500 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error('Packiyo HTTP ' + res.status + ' on ' + path.split('?')[0]);
    return res.json();
  }
  throw new Error('Packiyo rate limit');
}

async function fetchAll(endpoint, env) {
  const sep = endpoint.includes('?') ? '&' : '?';
  const page = n => packiyoGet(`${endpoint}${sep}page[number]=${n}&page[size]=${PAGE_SIZE}`, env);
  const first = await page(1);
  const meta = (first.meta && (first.meta.page || first.meta)) || {};
  const last = parseInt(meta.lastPage || meta.last_page || meta.total_pages || 0) || 1;
  const data = [...(first.data || [])], included = [...(first.included || [])];
  for (let n = 2; n <= Math.min(last, 30); n++) {
    const r = await page(n);
    data.push(...(r.data || []));
    included.push(...(r.included || []));
  }
  return { data, included };
}

// ── SUMMARY ─────────────────────────────────────────────────
async function buildSummary(env, readGistFile) {
  const dayStart = startOfTodayISO();
  const [open, shipped, campaigns, lastPick] = await Promise.all([
    fetchAll('/orders?include=order_items,shipping_method&filter[fulfilled]=false&filter[cancelled]=false', env),
    fetchAll('/orders?filter[fulfilled]=true&filter[fulfilled_at_min]=' + encodeURIComponent(dayStart), env),
    loadActiveCampaigns(env, readGistFile),
    loadLastPick(env),
  ]);

  const itemsById = {};
  for (const inc of open.included) if (inc.type === 'order-items') itemsById[inc.id] = inc.attributes || {};

  const c = {
    toShip: 0, onHold: 0, preorderHeld: 0, unpickable: 0, inTotes: 0, international: 0, backordered: 0,
    ups: { d2c: 0, b2b: 0 },
    // arrivals: when each waiting order reached Packiyo, so the TV can tell
    // orders due by the goal time from ones that came in after it.
    // blocked: waiting orders nobody can pick right now, so "Next up" can move on.
    d2c: { toShip: 0, shipped: 0, blocked: 0, arrivals: [] },
    b2b: { toShip: 0, shipped: 0, blocked: 0, arrivals: [] },
  };
  const bulkGroups = {};      // contents key -> { count, label }
  const unpickableSkus = {};  // sku -> number of unpickable orders it's on
  const backorders = [];      // { number, ordered_at } for not-held orders that aren't ready to ship
  const otherHolds = [];      // { number, ordered_at } for held orders that aren't campaign pre-orders

  const linesOf = o => ((o.relationships && o.relationships.order_items && o.relationships.order_items.data) || [])
    .map(r => itemsById[r.id]).filter(Boolean)
    .map(it => ({ sku: it.sku || it.product_sku || '', qty: parseInt(it.quantity || 0) }))
    .filter(l => l.sku && l.qty > 0)
    .sort((x, y) => x.sku.localeCompare(y.sku));

  for (const o of open.data) {
    const a = o.attributes || {};
    if (!isOpen(a)) continue;
    const seg = isB2B(a) ? 'b2b' : 'd2c';

    if (isHeld(a)) {
      c.onHold++;
      // Held orders matching an active pre-order campaign are pre-orders;
      // every other hold (fraud, address, payment, operator) is listed by number.
      if (countForCampaigns(campaigns, a, linesOf(o))) c.preorderHeld++;
      else otherHolds.push({ number: String(a.number || o.id), at: a.ordered_at || '' });
      continue;
    }

    // Same split as Packiyo's dashboard: "to be shipped" is ready to ship;
    // anything else not on hold is waiting on stock (backordered).
    if (!truthy(a.ready_to_ship)) {
      c.backordered++;
      backorders.push({ number: String(a.number || o.id), at: a.ordered_at || '' });
      continue;
    }

    c.toShip++;
    c[seg].toShip++;
    if (a.created_at) c[seg].arrivals.push(a.created_at);
    if (!truthy(a.ready_to_pick)) {
      c.unpickable++;
      if (!toteOf(o)) c[seg].blocked++;
      for (const sku of new Set(linesOf(o).map(l => l.sku))) unpickableSkus[sku] = (unpickableSkus[sku] || 0) + 1;
    }
    if (toteOf(o)) c.inTotes++;
    if (isUPS(o)) c.ups[seg]++;
    if (isInternational(a)) c.international++;

    // Bulk ship candidates: pickable orders whose contents are identical.
    if (truthy(a.ready_to_pick) && !toteOf(o)) {
      const lines = linesOf(o);
      if (lines.length) {
        const key = (isUPS(o) ? 'ups|' : 'std|') + lines.map(l => l.sku + 'x' + l.qty).join(',');
        const g = bulkGroups[key] || (bulkGroups[key] = {
          count: 0,
          label: lines.map(l => (l.qty > 1 ? l.qty + '× ' : '') + l.sku).join(' + '),
        });
        g.count++;
      }
    }
  }

  let lastShip = null;
  for (const o of shipped.data) {
    const a = o.attributes || {};
    if (/cancel/i.test(a.status_text || '')) continue;
    c[isB2B(a) ? 'b2b' : 'd2c'].shipped++;
    if (a.fulfilled_at && (!lastShip || a.fulfilled_at > lastShip.at)) {
      lastShip = { at: a.fulfilled_at, order: a.number || '' };
    }
  }

  const releases = campaigns
    .sort((x, y) => x.releaseDate.localeCompare(y.releaseDate) || x.name.localeCompare(y.name))
    .slice(0, RELEASES_MAX)
    .map(cp => ({ name: cp.name, releaseDate: cp.releaseDate, orders: cp.orders, units: cp.units }));

  const bulk = Object.values(bulkGroups)
    .filter(g => g.count >= 2)
    .sort((x, y) => y.count - x.count)
    .slice(0, 5);

  return {
    updatedAt: new Date().toISOString(),
    timezone: TZ,
    toShip: c.toShip,
    shippedToday: c.d2c.shipped + c.b2b.shipped,
    onHold: c.onHold,
    preorderHeld: c.preorderHeld,
    otherHolds: otherHolds.length,
    otherHoldNumbers: otherHolds.sort((x, y) => x.at.localeCompare(y.at)).map(b => b.number).slice(0, 20),
    unpickable: c.unpickable,
    backordered: c.backordered,
    backorderNumbers: backorders.sort((x, y) => x.at.localeCompare(y.at)).map(b => b.number).slice(0, 20),
    unpickableSkus: Object.entries(unpickableSkus)
      .sort((x, y) => y[1] - x[1]).slice(0, 5)
      .map(([sku, orders]) => ({ sku, orders })),
    inTotes: c.inTotes,
    ups: c.ups.d2c + c.ups.b2b,
    upsD2C: c.ups.d2c,
    upsB2B: c.ups.b2b,
    international: c.international,
    d2c: c.d2c,
    b2b: c.b2b,
    bulk,
    releases,
    lastPick,   // { at, tote } or null
    lastShip,   // { at, order } or null; today only
  };
}

// ── THIS WEEK (Fridays) ─────────────────────────────────────
// Weeks run Monday 00:00 to Monday 00:00 Central. "Items" is the units on this
// week's shipments (every item shipped was picked). Rank compares this week so
// far against every week of the year by shipment count, so a strong Friday
// morning can already rank. Voided shipments don't count.
const WEEKLY_CACHE_MS = 5 * 60 * 1000;
let _weekly = null;            // { at, body }
// Past weeks' shipment counts don't change, so they're kept in KV (DASH_KV,
// key weeks:YYYY) as { 'YYYY-MM-DD' week start: shipments }. Cloudflare allows
// 50 outbound requests per call, so missing weeks are looked up a batch per
// refresh; the rank appears once all are in (a few minutes, once a year).
const WEEK_LOOKUPS_PER_CALL = 15;

async function loadWeekly(env) {
  if (_weekly && Date.now() - _weekly.at < WEEKLY_CACHE_MS) return _weekly.body;
  try {
    const body = await buildWeekly(env);
    // Until the rank is ready, keep filling on every refresh instead of caching.
    _weekly = { at: body.rank == null ? 0 : Date.now(), body };
    return body;
  } catch (e) {
    return _weekly ? _weekly.body : null;   // never sink the main numbers over this
  }
}

async function buildWeekly(env) {
  const t = todayCT();
  const today = new Date(Date.UTC(t.y, t.m - 1, t.d));
  const dow = (today.getUTCDay() + 6) % 7;                        // Mon = 0
  const mon = new Date(today.getTime() - dow * 86400000);
  const weekStart = midnightCT(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate());

  // This week: every shipment with its items.
  const cur = await fetchAll('/shipments?filter[voided]=false&include=shipment_items&filter[created_at_min]='
    + encodeURIComponent(weekStart.toISOString()), env);
  const shipments = cur.data.length;
  const items = cur.included
    .filter(i => i.type === 'shipment-items')
    .reduce((n, i) => n + (parseInt(i.attributes && i.attributes.quantity) || 0), 0);

  // Earlier weeks of this year: shipment counts only (one tiny request each, cached).
  const weeks = [];   // [startDate, endDate) as UTC-midnight dates of calendar days
  let start = new Date(Date.UTC(t.y, 0, 1));
  while (start < mon) {
    const sDow = (start.getUTCDay() + 6) % 7;
    const next = new Date(start.getTime() + (7 - sDow) * 86400000);   // following Monday
    weeks.push([start, next > mon ? mon : next]);
    start = next;
  }
  const ct = d => midnightCT(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()).toISOString();
  const keyOf = d => d.toISOString().slice(0, 10);
  const kvKey = 'weeks:' + t.y;
  const _pastWeekCounts = (env.DASH_KV && await env.DASH_KV.get(kvKey, 'json')) || {};
  const missing = weeks.filter(([s]) => !(keyOf(s) in _pastWeekCounts)).slice(0, WEEK_LOOKUPS_PER_CALL);
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(missing.slice(i, i + 5).map(async ([s, e]) => {
      const r = await packiyoGet('/shipments?page[size]=1&filter[voided]=false'
        + '&filter[created_at_min]=' + encodeURIComponent(ct(s))
        + '&filter[created_at_max]=' + encodeURIComponent(ct(e)), env);
      const m = (r.meta && (r.meta.page || r.meta)) || {};
      _pastWeekCounts[keyOf(s)] = parseInt(m.total) || 0;
    }));
  }
  if (missing.length && env.DASH_KV) await env.DASH_KV.put(kvKey, JSON.stringify(_pastWeekCounts));
  const ready = weeks.every(([s]) => keyOf(s) in _pastWeekCounts);
  const past = weeks.map(([s]) => _pastWeekCounts[keyOf(s)] || 0);
  const best = past.length ? Math.max(...past) : 0;

  return {
    weekStart: weekStart.toISOString(),
    shipments,
    items,
    rank: ready ? 1 + past.filter(n => n > shipments).length : null,   // null while still counting
    weeks: past.length + 1,
    year: t.y,
    bestWeek: best,
  };
}

// ── LAST ACTIVITY ───────────────────────────────────────────
// Packiyo's API records when items were picked into totes and when orders
// shipped, but not which user did it, so this reports time and tote only.
async function loadLastPick(env) {
  try {
    const r = await packiyoGet('/totes?include=order_items&sort=-updated_at&page[size]=100', env);
    const toteOf = {};
    for (const t of r.data || []) {
      for (const it of ((t.relationships && t.relationships.order_items && t.relationships.order_items.data) || [])) {
        toteOf[it.id] = (t.attributes && t.attributes.name) || '';
      }
    }
    let best = null;
    for (const inc of r.included || []) {
      const at = inc.attributes && inc.attributes.picked_at;
      if (at && (!best || at > best.at)) best = { at, tote: toteOf[inc.id] || '' };
    }
    return best;
  } catch (e) {
    return null;   // never let this sink the whole summary
  }
}

// ── PRE-ORDER RELEASES ──────────────────────────────────────
// Active campaigns from the Pre-Orders page. A campaign's orders are the
// held orders with one of its SKUs — the same match the Pre-Orders page
// makes — counted live here rather than from the page's cached list.
async function loadActiveCampaigns(env, readGistFile) {
  if (!readGistFile) return [];
  try {
    const raw = await readGistFile(PREORDERS_FILE, env);
    const data = raw ? JSON.parse(raw) : {};
    return (data.preOrderCampaigns || [])
      .filter(cp => cp && cp.status === 'active' && cp.releaseDate)
      .map(cp => ({
        name: String(cp.name || 'Pre-order').slice(0, 80),
        releaseDate: String(cp.releaseDate).slice(0, 10),
        skus: new Set((cp.skus || []).map(x => String(x).trim().toLowerCase()).filter(Boolean)),
        orders: 0,
        units: 0,
      }));
  } catch (e) {
    return []; // a Gist hiccup shouldn't blank the rest of the TV
  }
}

// Returns true when the order is a pre-order for at least one active campaign.
function countForCampaigns(campaigns, a, lines) {
  if (!campaigns.length) return false;
  if (!(truthy(a.operator_hold) || a.hold_until)) return false; // pre-orders are held one of these two ways
  let matched = false;
  for (const cp of campaigns) {
    const units = lines.filter(l => cp.skus.has(l.sku.toLowerCase())).reduce((n, l) => n + l.qty, 0);
    if (units) { cp.orders++; cp.units += units; matched = true; }
  }
  return matched;
}

// ── ORDER TESTS ─────────────────────────────────────────────
function truthy(v) { return v === true || v === 1 || v === '1' || v === 'true'; }

function tagsOf(a) {
  return (Array.isArray(a.tags) ? a.tags : String(a.tags || '').split(','))
    .map(t => String(t).trim().toLowerCase()).filter(Boolean);
}

function isOpen(a) {
  if (a.cancelled_at || a.archived_at || a.fulfilled_at) return false;
  if (/cancel|merged|fulfilled/i.test(a.status_text || '')) return false;
  return true;
}

// Any hold, or held until a date that hasn't come (pre-orders).
function isHeld(a) {
  if (truthy(a.operator_hold) || truthy(a.payment_hold) || truthy(a.address_hold) || truthy(a.fraud_hold)) return true;
  if (a.hold_until && new Date(a.hold_until) > new Date()) return true;
  return false;
}

// B2B orders also carry a D2C tag (Co-Pilot adds it), so B2B wins.
function isB2B(a) { return tagsOf(a).includes('b2b'); }

function isInternational(a) {
  if (tagsOf(a).includes('international')) return true;
  return false;
}

function isUPS(o) {
  const rel = o.relationships && o.relationships.shipping_method && o.relationships.shipping_method.data;
  if (rel && UPS_METHOD_IDS.has(String(rel.id))) return true;
  return /\bups\b/i.test((o.attributes && o.attributes.shipping_method_name) || '');
}

function toteOf(o) {
  const a = o.attributes || {};
  const t = a.tote || a.tote_name || a.tote_barcode;
  if (t && typeof t === 'object') return t.name || t.barcode || 'yes';
  if (t) return String(t);
  const rel = o.relationships && (o.relationships.tote || o.relationships.totes);
  const d = rel && rel.data;
  if (Array.isArray(d) ? d.length : d) return 'yes';
  return '';
}

// ── TIME ────────────────────────────────────────────────────
// Midnight today in the warehouse's time zone, as a UTC ISO string.
function startOfTodayISO() {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(p => [p.type, p.value]));
  const asIfUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMs = asIfUTC - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offsetMs).toISOString();
}

// Midnight Central on a given calendar date, as a UTC instant (DST-aware).
function midnightCT(y, m, d) {
  const probe = new Date(Date.UTC(y, m - 1, d, 12));
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(probe).map(x => [x.type, x.value]));
  const offsetMs = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - probe.getTime();
  return new Date(Date.UTC(y, m - 1, d) - offsetMs);
}

function todayCT() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, weekday: p.weekday };
}

function isFridayCT() { return todayCT().weekday === 'Fri'; }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

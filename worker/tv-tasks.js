/* ============================================================
   FAT POSSUM — "Next up" tasks for the warehouse TV
   GET /dashboard/summary?part=tasks&key=<DASHBOARD_KEY>

   scripts/tv-tasks.js (GitHub Actions, every 30 min) works out the putaway,
   replenishment and cycle count suggestions and saves them to the Gist. This
   rechecks each one against live Packiyo stock, so an item leaves the TV a
   minute or two after the stock is moved, not at the next run.

   Kept apart from the main summary so it has its own share of Cloudflare's 50
   requests per call, and so a problem here can't blank the order numbers.
   ============================================================ */

const TASKS_FILE    = 'fp_tv_tasks.json';
const COUNT_FILES   = ['fp_cycle_counts_v2.json', 'fp_cycle_counts.json'];
const TASKS_CACHE   = 60 * 1000;
const COUNTS_CACHE  = 5 * 60 * 1000;
const LIST_MAX_AGE  = 26 * 3600 * 1000;   // older than this, the job has stopped: suggest nothing
const KEEPING_URL   = 'https://mcp.keeping.com/';

let _tasks = null;    // { at, body }
let _counts = null;   // { at, latest } latest finished count, ms

export async function loadTasks(env, readGistFile, packiyoGet, dayStartISO) {
  if (_tasks && Date.now() - _tasks.at < TASKS_CACHE) return _tasks.body;
  const raw = await readGistFile(TASKS_FILE, env);
  const list = raw ? JSON.parse(raw) : null;
  const usable = list && Date.now() - Date.parse(list.at) < LIST_MAX_AGE;
  const body = { updatedAt: new Date().toISOString(), listedAt: list ? list.at : null,
    putaway: [], putawayMore: 0, replenish: [], replenishMore: 0, count: null, tickets: null };

  if (usable) {
    // Live stock per product: { location name: quantity }
    const ids = [...new Set([...list.putaway, ...list.replenish].map(t => t.productId).filter(Boolean))];
    const stock = {};
    for (let i = 0; i < ids.length; i += 6) {
      await Promise.all(ids.slice(i, i + 6).map(async id => {
        try { stock[id] = stockByLocation(await packiyoGet(`/products/${id}?include=location_products.location`, env)); }
        catch (e) { /* no live answer: keep the listed suggestion */ }
      }));
    }
    body.putaway = list.putaway
      .map(t => ({ sku: t.sku, loc: t.loc, qty: stock[t.productId] ? (stock[t.productId][t.loc] || 0) : t.qty }))
      .filter(t => t.qty > 0);
    body.putawayMore = Math.max(0, (list.putawayTotal || 0) - list.putaway.length);
    // Sales only lower a pick bin, so more in it than when listed means it was refilled.
    body.replenish = list.replenish
      .filter(t => !stock[t.productId] || (stock[t.productId][t.to] || 0) <= t.binQty)
      .map(t => ({ sku: t.sku, name: t.name, units: t.units, from: t.from, to: t.to, urgent: !!t.urgent }));
    body.replenishMore = Math.max(0, (list.replenishTotal || 0) - list.replenish.length);
    if (list.count) body.count = { label: list.count.label, last: list.count.last, doneToday: await countedSince(dayStartISO, env, readGistFile) };
  }
  _tasks = { at: Date.now(), body };
  return body;
}

function stockByLocation(r) {
  const names = {}, out = {};
  for (const i of r.included || []) if (i.type === 'locations') names[i.id] = (i.attributes && i.attributes.name) || '';
  for (const i of r.included || []) {
    if (i.type !== 'location-products') continue;
    const loc = i.relationships && i.relationships.location && i.relationships.location.data;
    if (loc && names[loc.id]) out[names[loc.id]] = (out[names[loc.id]] || 0) + (parseInt(i.attributes && i.attributes.quantity_on_hand) || 0);
  }
  return out;
}

// True once any cycle count has been submitted since midnight.
async function countedSince(dayStartISO, env, readGistFile) {
  if (!_counts || Date.now() - _counts.at > COUNTS_CACHE) {
    try {
      let raw = null;
      for (const f of COUNT_FILES) { raw = await readGistFile(f, env); if (raw) break; }
      const latest = JSON.parse(raw || '[]').filter(h => h.complete && h.submittedAt)
        .map(h => Date.parse(h.submittedAt)).reduce((a, b) => Math.max(a, b), 0);
      _counts = { at: Date.now(), latest };
    } catch (e) { return false; }
  }
  return _counts.latest >= Date.parse(dayStartISO);
}

// ── KEEPING ─────────────────────────────────────────────────
// Setup check for the KEEPING_TOKEN secret: which ticket tools the plan allows
// and what they accept. Tool definitions only, never ticket contents.
export async function keepingCheck(env) {
  if (!env.KEEPING_TOKEN) return { ok: false, error: 'No KEEPING_TOKEN secret' };
  const res = await fetch(KEEPING_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.KEEPING_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  if (!res.ok) return { ok: false, error: 'Keeping HTTP ' + res.status };
  const text = await res.text();
  const line = text.split('\n').find(l => l.startsWith('data:'));
  const msg = JSON.parse(line ? line.slice(5) : text);
  const tools = (msg.result && msg.result.tools) || [];
  return {
    ok: tools.length > 0, count: tools.length,
    tools: tools.filter(t => /^(search_conversations|list_conversations|get_current_counters|list_agents)$/.test(t.name))
      .map(t => ({ name: t.name, input: t.inputSchema, output: t.outputSchema || null })),
  };
}

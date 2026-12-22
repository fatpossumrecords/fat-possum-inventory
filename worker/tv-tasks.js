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
  body.tickets = await loadTickets(env);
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
// One read-only call to Keeping's MCP server. KEEPING_TOKEN can also change
// tickets, so only the read tool listed here may ever be called.
const KEEPING_READS = ['list_conversations'];

async function keepingCall(env, tool, args) {
  if (!KEEPING_READS.includes(tool)) throw new Error('Keeping tool not allowed: ' + tool);
  const res = await fetch(KEEPING_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.KEEPING_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
  });
  if (!res.ok) throw new Error('Keeping HTTP ' + res.status);
  const text = await res.text();
  const line = text.split('\n').find(l => l.startsWith('data:'));
  const msg = JSON.parse(line ? line.slice(5) : text);
  if (msg.error || !msg.result || msg.result.isError) throw new Error('Keeping refused ' + tool);
  if (msg.result.structuredContent) return msg.result.structuredContent;
  return JSON.parse(((msg.result.content || []).find(c => c.type === 'text') || {}).text);
}

// Open tickets nobody has taken, plus those assigned to the warehouse person
// (KEEPING_ASSIGNEE, a secret so the name stays out of this public repo).
// Counts only: no names, subjects or addresses leave the Worker.
const TICKETS_CACHE = 2 * 60 * 1000;
const TICKETS_KEEP  = 15 * 60 * 1000;   // show the last good count this long if Keeping is down
let _tickets = null;   // { at, okAt, body }

async function countOpen(env, assignee) {
  const r = await keepingCall(env, 'list_conversations', { status: 'open', assignee, limit: 100 });
  if (!Array.isArray(r.conversations)) throw new Error('Unexpected answer from Keeping');
  return r.conversations.length;
}

async function loadTickets(env) {
  if (!env.KEEPING_TOKEN) return null;
  if (_tickets && Date.now() - _tickets.at < TICKETS_CACHE) return _tickets.body;
  try {
    const [unassigned, warehouse] = await Promise.all([
      countOpen(env, 'unassigned'), env.KEEPING_ASSIGNEE ? countOpen(env, env.KEEPING_ASSIGNEE) : 0,
    ]);
    _tickets = { at: Date.now(), okAt: Date.now(), body: { unassigned, warehouse } };
  } catch (e) {
    const okAt = _tickets ? _tickets.okAt : 0;
    _tickets = { at: Date.now(), okAt, body: Date.now() - okAt < TICKETS_KEEP ? _tickets.body : null };
  }
  return _tickets.body;
}

// Setup check: says why ticket counts are missing. Counts only.
export async function keepingCheck(env) {
  if (!env.KEEPING_TOKEN) return { ok: false, error: 'No KEEPING_TOKEN secret' };
  try {
    return { ok: true, assigneeSet: !!env.KEEPING_ASSIGNEE, unassigned: await countOpen(env, 'unassigned'),
      warehouse: env.KEEPING_ASSIGNEE ? await countOpen(env, env.KEEPING_ASSIGNEE) : null };
  } catch (e) { return { ok: false, assigneeSet: !!env.KEEPING_ASSIGNEE, error: e.message }; }
}

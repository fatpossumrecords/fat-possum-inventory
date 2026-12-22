/* ============================================================
   FAT POSSUM — Warehouse TV task list
   Works out what the TV's "Next up" panel can suggest between orders:
   putaway, replenishment, and the next cycle count. Writes the result to
   fp_tv_tasks.json in the app's Gist; worker/dashboard.js reads it and
   rechecks each item against live stock before showing it.

   The replenishment math and the cycle count rotation are NOT copied here:
   this runs the app's own wh_module.js and cycle_count_module.js, so the TV
   always agrees with the Replenishment and Cycle Count pages (at their
   default settings).

   Workflow logs on this repo are public, so only totals are printed.
   ============================================================ */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PACKIYO_BASE  = 'https://fatpossum.app.packiyo.com/api/v1';
const PACKIYO_TOKEN = process.env.PACKIYO_TOKEN;
const GIST_ID       = process.env.GIST_ID;
const GIST_TOKEN    = process.env.GIST_TOKEN;
const DRY_RUN       = process.env.DRY_RUN === 'true';
const ONLY_IF_DUE   = process.env.ONLY_IF_DUE === 'true';   // automatic runs: skip when not needed
const OUT_FILE      = 'fp_tv_tasks.json';
const MAX_REPLENISH = 6;
const MAX_PUTAWAY   = 12;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function request(url, opts, label) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(1000 * 2 ** (attempt - 1));
    try {
      const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
      if (res.ok) return res;
      last = new Error(`${label} HTTP ${res.status}`);
      if (res.status !== 429 && res.status !== 409 && res.status < 500) throw Object.assign(last, { fatal: true });
    } catch (e) {
      if (e.fatal) throw e;
      last = e;
    }
  }
  throw last;
}

const packiyoFetch = async p => (await request(PACKIYO_BASE + p, {
  headers: { Authorization: `Bearer ${PACKIYO_TOKEN}`, Accept: 'application/vnd.api+json' },
}, 'Packiyo')).json();

const gistHeaders = { Authorization: `Bearer ${GIST_TOKEN}`, Accept: 'application/vnd.github+json' };
let gistFiles = null;
async function readGist(name) {
  if (!gistFiles) gistFiles = (await (await request(`https://api.github.com/gists/${GIST_ID}`, { headers: gistHeaders }, 'Gist')).json()).files || {};
  const f = gistFiles[name];
  if (!f) return null;
  if (!f.truncated && f.content != null) return f.content;
  return (await request(f.raw_url, { headers: gistHeaders }, 'Gist file')).text();
}

// ── Run the app's modules without a browser ─────────────────
function loadApp(campaigns, history) {
  const noop = () => {};
  const document = {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    addEventListener: noop, createElement: () => ({ style: {}, classList: { add: noop }, appendChild: noop }),
    body: { appendChild: noop }, head: { appendChild: noop }, readyState: 'loading',
  };
  const sandbox = {
    document, console: { log: noop, warn: noop, error: noop },
    navigator: { onLine: true }, localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    setInterval: noop, setTimeout: noop, clearTimeout: noop, clearInterval: noop,
    MutationObserver: class { observe() {} disconnect() {} },
    addEventListener: noop, packiyoFetch, POState: { campaigns }, CONFIG: {},
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ['wh_module.js', 'cycle_count_module.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), sandbox, { filename: f });
  }
  // Nothing to draw here, and errors must stop the job rather than go to a page.
  sandbox.__history = history;
  vm.runInContext(`
    whRenderAll = function() {};
    whShowError = function(msg) { globalThis.__whError = msg; };
    CCState.history = __history;
  `, sandbox);
  return {
    run: src => vm.runInContext(src, sandbox),
    get error() { return sandbox.__whError; },
  };
}

// Locations that hold stock waiting to be put away: "Receiving" itself and the
// AA containers. Never "Receiving (Unsellable)", "Received Returns" or "Reship".
const isPutawayLoc = name => /^receiving$/i.test(name.trim()) || /^(container\s+)?AA\d+$/i.test(name.trim());

async function putawayList() {
  const out = [], productIds = {}, stockAt = {};   // sku -> Packiyo id; 'sku|location' -> quantity
  for (let page = 1, last = 1; page <= last && page <= 60; page++) {
    const r = await packiyoFetch(`/products?include=location_products.location&page[number]=${page}&page[size]=100`);
    const m = (r.meta && (r.meta.page || r.meta)) || {};
    last = parseInt(m.lastPage || m.last_page || m.total_pages || 1);
    const locs = {}, lps = {};
    for (const i of r.included || []) {
      if (i.type === 'locations') locs[i.id] = (i.attributes && i.attributes.name) || '';
      if (i.type === 'location-products') lps[i.id] = i;
    }
    for (const p of r.data || []) {
      if (p.attributes && p.attributes.sku) productIds[p.attributes.sku] = p.id;
      for (const ref of ((p.relationships && p.relationships.location_products && p.relationships.location_products.data) || [])) {
        const lp = lps[ref.id];
        const locId = lp && lp.relationships && lp.relationships.location && lp.relationships.location.data && lp.relationships.location.data.id;
        const qty = parseInt(lp && lp.attributes && lp.attributes.quantity_on_hand) || 0;
        if (locId && qty) stockAt[(p.attributes.sku || '') + '|' + locs[locId]] = qty;
        if (locId && qty > 0 && isPutawayLoc(locs[locId] || '')) {
          out.push({ productId: p.id, sku: p.attributes.sku || '', loc: locs[locId], qty });
        }
      }
    }
  }
  return { items: out, productIds, stockAt };
}

(async () => {
  for (const k of ['PACKIYO_TOKEN', 'GIST_ID', 'GIST_TOKEN']) if (!process.env[k]) throw new Error('Missing ' + k);

  if (ONLY_IF_DUE) {
    const t = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map(p => [p.type, p.value]));
    if (/^S/.test(t.weekday) || +t.hour < 7 || +t.hour >= 17) { console.log('Outside warehouse hours: skipped'); return; }
    const last = JSON.parse(await readGist(OUT_FILE) || '{}').at;
    if (last && Date.now() - Date.parse(last) < 20 * 60000) { console.log('List is fresh: skipped'); return; }
  }

  const preorders = JSON.parse(await readGist('fp_preorders.json') || '{}');
  const history = JSON.parse(await readGist('fp_cycle_counts_v2.json') || await readGist('fp_cycle_counts.json') || '[]');
  const app = loadApp(preorders.preOrderCampaigns || [], history);

  await app.run('runReplenishment()');
  if (app.error) throw new Error('Replenishment: ' + app.error);
  const rows = app.run('WHState.allRows');
  if (!rows.length) throw new Error('Replenishment returned no rows');

  const putaway = await putawayList();

  // Urgent first (empty bin with orders), then the fastest sellers.
  const due = rows.filter(r => r.suggest > 0 && r.bulkQty > 0 && r.pickLocs.length)
    .sort((a, b) => (b.priority === 'urgent') - (a.priority === 'urgent') || b.velocity - a.velocity);
  const replenish = due.slice(0, MAX_REPLENISH).map(r => ({
    productId: putaway.productIds[r.sku] || null, sku: r.sku, name: r.name.slice(0, 80), units: Math.min(r.suggest, r.bulkQty),
    from: r.bulkLocs[0].name, to: r.pickLocs[0], urgent: r.priority === 'urgent', binQty: putaway.stockAt[r.sku + '|' + r.pickLocs[0]] || 0,
  }));

  const next = app.run('ccSuggestSubZone()');
  const lastCounted = next && history.filter(h => h.complete && h.subZone === next.id)
    .map(h => h.submittedAt).filter(Boolean).sort().pop();

  const tasks = {
    putaway: putaway.items.slice(0, MAX_PUTAWAY), putawayTotal: putaway.items.length,
    replenish, replenishTotal: due.length,
    count: next ? { id: next.id, label: next.label, last: lastCounted || null } : null,
  };
  console.log(`putaway ${putaway.items.length}, replenish ${due.length} of ${rows.length} SKUs, next count ${next ? 'found' : 'none'}`);

  if (DRY_RUN) { console.log('Dry run: nothing written'); return; }
  await request(`https://api.github.com/gists/${GIST_ID}`, {
    method: 'PATCH', headers: { ...gistHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: { [OUT_FILE]: { content: JSON.stringify({ at: new Date().toISOString(), ...tasks }) } } }),
  }, 'Gist save');
  console.log('Saved ' + OUT_FILE);
})().catch(e => { console.error(e.message); process.exit(1); });

/* ============================================================
   FAT POSSUM -- SETTINGS MODULE
   settings_module.js
   User preferences saved to localStorage under fp_user_prefs
   ============================================================ */

const SETTINGS_KEY = 'fp_user_prefs';

// ── DEFAULTS ─────────────────────────────────────────────────
const SETTINGS_DEFAULTS = {
  // Appearance
  defaultDarkMode:        false,
  // Dashboard
  dashCards: {
    totalProducts:        true,
    globalStock:          true,
    reorderAlerts:        true,
    resolved:             true,
    walkReplenish:        true,
    productionRuns:       true,
    mfgPredictions:       true,
    preOrders:            true,
  },
  // Inventory
  defaultWarehouse:       'fp',   // fp | us | total
  tableDensity:           'comfortable', // comfortable | compact
  // Alerts
  alertBadges: {
    reorder:              true,
    movements:            false,
    productionRuns:       false,
  },
  // Replenishment defaults (applied on page load)
  replen: {
    lookback:             30,
    daysSupply:           7,
    triggerDays:          3,   // refill only when the pick bin holds less than this many days
    outlier:              20,
    maxUnits:             50,
    minUnits:             5,
  },
  // Pre-order
  poAutoRefresh:          false,  // auto-refresh orders on view load
};

// ── LOAD / SAVE ───────────────────────────────────────────────
function loadSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      // Deep merge with defaults so new keys always exist
      return deepMerge(SETTINGS_DEFAULTS, parsed);
    }
  } catch(e) {}
  return JSON.parse(JSON.stringify(SETTINGS_DEFAULTS));
}

function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch(e) {}
}

function deepMerge(defaults, overrides) {
  const result = JSON.parse(JSON.stringify(defaults));
  for (const key of Object.keys(overrides)) {
    if (key in result && typeof result[key] === 'object' && !Array.isArray(result[key])) {
      result[key] = deepMerge(result[key], overrides[key]);
    } else {
      result[key] = overrides[key];
    }
  }
  return result;
}

// Global settings object
window._FPUserSettings = loadSettings();

// ── APPLY SETTINGS ON BOOT ────────────────────────────────────
function applySettings(s) {
  s = s || window._FPUserSettings;

  // Dark mode — toggle both ways so Reset to Defaults actually turns it off too
  const icon = document.getElementById('darkmode-icon');
  if (s.defaultDarkMode) {
    document.body.classList.add('dark-mode');
    if (icon) icon.innerHTML = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
  } else {
    document.body.classList.remove('dark-mode');
    if (icon) icon.innerHTML = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
  try { localStorage.setItem('fp_dark_mode', s.defaultDarkMode ? '1' : '0'); } catch(e) {}

  // Apply replen defaults to the inputs
  applyReplenDefaults(s.replen);

  // Dashboard card visibility
  applyDashCardVisibility(s);

  // Table density
  const invTable = document.getElementById('inventory-table');
  if (invTable) invTable.classList.toggle('density-compact', s.tableDensity === 'compact');

  // Default warehouse filter
  if (s.defaultWarehouse) {
    const whFilter = document.getElementById('filter-warehouse');
    if (whFilter && !whFilter.value) whFilter.value = s.defaultWarehouse;
  }
}

// Shared by applySettings(), saveSettingsFromForm(), and boot init so the
// dashboard-card hide/show list can't drift between save, reset, and page load.
const DASH_CARD_MAP = {
  totalProducts:  'total products',
  globalStock:    'global stock',
  reorderAlerts:  'reorder alerts',
  resolved:       'resolved',
  walkReplenish:  'walk replenish',
  productionRuns: 'production runs',
  mfgPredictions: 'mfg predictions',
  preOrders:      'open pre-orders',
};
function applyDashCardVisibility(s) {
  s = s || window._FPUserSettings;
  window._fpHiddenCards = Object.entries(DASH_CARD_MAP)
    .filter(function(entry) { return s.dashCards && s.dashCards[entry[0]] === false; })
    .map(function(entry) { return entry[1]; });
  document.querySelectorAll('.dash-card').forEach(function(card) {
    const lbl = card.querySelector('.dash-label');
    if (!lbl) return;
    const text = lbl.textContent.toLowerCase();
    const shouldHide = (window._fpHiddenCards || []).some(function(h) { return text.includes(h); });
    card.style.display = shouldHide ? 'none' : '';
  });
}
// Exposed so wh_module.js can reapply the current list after every dashboard grid rebuild
window._fpApplyCardVisibility = applyDashCardVisibility;

function applyReplenDefaults(replen) {
  if (!replen) return;
  const fields = [
    ['wh-lookback',    replen.lookback],
    ['wh-days-supply', replen.daysSupply],
    ['wh-trigger-days', replen.triggerDays ?? 3],
    ['wh-outlier',     replen.outlier],
    ['wh-max-units',   replen.maxUnits],
    ['wh-min-units',   replen.minUnits],
  ];
  const obj = {};
  fields.forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (el) { el.value = val; obj[id] = String(val); }
  });
  // Also update the WH settings cache so whLoadSettings doesn't overwrite us
  try { localStorage.setItem('fp_wh_replen_settings', JSON.stringify(obj)); } catch(e) {}
}

// ── SETTINGS PANEL ────────────────────────────────────────────
window.openSettings = function() {
  const s = window._FPUserSettings;
  const modal = document.getElementById('settings-modal');
  if (!modal) return;

  // Populate all fields
  _settingsSetCheck('s-dark-mode',         s.defaultDarkMode);
  _settingsSetCheck('s-card-total',        s.dashCards.totalProducts);
  _settingsSetCheck('s-card-global',       s.dashCards.globalStock);
  _settingsSetCheck('s-card-alerts',       s.dashCards.reorderAlerts);
  _settingsSetCheck('s-card-resolved',     s.dashCards.resolved);
  _settingsSetCheck('s-card-wh',           s.dashCards.walkReplenish);
  _settingsSetCheck('s-card-runs',         s.dashCards.productionRuns);
  _settingsSetCheck('s-card-mfg',          s.dashCards.mfgPredictions);
  _settingsSetCheck('s-card-preorders',    s.dashCards.preOrders);
  _settingsSetVal('s-default-warehouse',   s.defaultWarehouse);
  _settingsSetVal('s-table-density',       s.tableDensity);
  _settingsSetCheck('s-badge-reorder',     s.alertBadges.reorder);
  _settingsSetCheck('s-badge-movements',   s.alertBadges.movements);
  _settingsSetCheck('s-badge-runs',        s.alertBadges.productionRuns);
  _settingsSetVal('s-replen-lookback',     s.replen.lookback);
  _settingsSetVal('s-replen-supply',       s.replen.daysSupply);
  _settingsSetVal('s-replen-trigger',      s.replen.triggerDays ?? 3);
  _settingsSetVal('s-replen-outlier',      s.replen.outlier);
  _settingsSetVal('s-replen-max',          s.replen.maxUnits);
  _settingsSetVal('s-replen-min',          s.replen.minUnits);
  _settingsSetCheck('s-po-autorefresh',    s.poAutoRefresh);

  // Show admin section if user is admin
  if (window.adminInitSettings) adminInitSettings();

  modal.style.display = 'flex';
};

window.closeSettings = function() {
  const modal = document.getElementById('settings-modal');
  if (modal) modal.style.display = 'none';
};

window.saveSettingsFromForm = function() {
  const s = window._FPUserSettings;

  s.defaultDarkMode        = _settingsGetCheck('s-dark-mode');
  s.dashCards.totalProducts  = _settingsGetCheck('s-card-total');
  s.dashCards.globalStock    = _settingsGetCheck('s-card-global');
  s.dashCards.reorderAlerts  = _settingsGetCheck('s-card-alerts');
  s.dashCards.resolved       = _settingsGetCheck('s-card-resolved');
  s.dashCards.walkReplenish  = _settingsGetCheck('s-card-wh');
  s.dashCards.productionRuns = _settingsGetCheck('s-card-runs');
  s.dashCards.mfgPredictions = _settingsGetCheck('s-card-mfg');
  s.dashCards.preOrders      = _settingsGetCheck('s-card-preorders');
  s.defaultWarehouse         = _settingsGetVal('s-default-warehouse');
  s.tableDensity             = _settingsGetVal('s-table-density');
  s.alertBadges.reorder      = _settingsGetCheck('s-badge-reorder');
  s.alertBadges.movements    = _settingsGetCheck('s-badge-movements');
  s.alertBadges.productionRuns = _settingsGetCheck('s-badge-runs');
  s.replen.lookback          = parseInt(_settingsGetVal('s-replen-lookback'))  || 30;
  s.replen.daysSupply        = parseInt(_settingsGetVal('s-replen-supply'))    || 7;
  const trig                 = parseInt(_settingsGetVal('s-replen-trigger'));
  s.replen.triggerDays       = Number.isFinite(trig) && trig >= 0 ? trig : 3;
  s.replen.outlier           = parseInt(_settingsGetVal('s-replen-outlier'))   || 20;
  s.replen.maxUnits          = parseInt(_settingsGetVal('s-replen-max'))       || 50;
  s.replen.minUnits          = parseInt(_settingsGetVal('s-replen-min'))       || 5;
  s.poAutoRefresh            = _settingsGetCheck('s-po-autorefresh');

  window._FPUserSettings = s;
  saveSettings(s);
  applySettings(s);

  closeSettings();
  if (window.toast) toast('Settings saved.', 'success');
};

window.resetSettings = function() {
  if (!confirm('Reset all settings to defaults?')) return;
  window._FPUserSettings = JSON.parse(JSON.stringify(SETTINGS_DEFAULTS));
  saveSettings(window._FPUserSettings);
  applySettings(window._FPUserSettings);
  openSettings(); // re-open with reset values
  if (window.toast) toast('Settings reset to defaults.', '');
};

// Close on backdrop click
document.addEventListener('click', function(e) {
  if (e.target.id === 'settings-modal') closeSettings();
});

// ── HELPERS ───────────────────────────────────────────────────
function _settingsSetCheck(id, val) { const el = document.getElementById(id); if (el) el.checked = !!val; }
function _settingsGetCheck(id)      { const el = document.getElementById(id); return el ? el.checked : false; }
function _settingsSetVal(id, val)   { const el = document.getElementById(id); if (el) el.value = val; }
function _settingsGetVal(id)        { const el = document.getElementById(id); return el ? el.value : ''; }

// ── STATUS PERSISTENCE ───────────────────────────────────────
// Save sync status to localStorage so it survives page refresh
(function() {
  const STATUS_KEY = 'fp_sync_status';

  function saveStatus() {
    try {
      const statuses = {};
      ['packiyo', 'orchard', 'shopify', 'gist', 'sheets'].forEach(function(id) {
        const dot  = document.getElementById(id + '-dot');
        const text = document.getElementById(id + '-status-text');
        if (dot && text && text.textContent && text.textContent !== '—') {
          statuses[id] = { cls: dot.className, text: text.textContent };
        }
      });
      localStorage.setItem(STATUS_KEY, JSON.stringify(statuses));
    } catch(e) {}
  }

  function restoreStatus() {
    try {
      const saved = JSON.parse(localStorage.getItem(STATUS_KEY) || '{}');
      Object.entries(saved).forEach(function([id, val]) {
        const dot  = document.getElementById(id + '-dot');
        const text = document.getElementById(id + '-status-text');
        if (dot && text) {
          dot.className  = val.cls;
          text.textContent = val.text;
        }
      });
    } catch(e) {}
  }

  document.addEventListener('DOMContentLoaded', function() {
    // Restore saved statuses immediately
    setTimeout(restoreStatus, 500);

    // Watch for status changes and save them
    const sidebar = document.querySelector('.sidebar-footer');
    if (sidebar) {
      new MutationObserver(function() {
        clearTimeout(window._fpStatusSaveTimer);
        window._fpStatusSaveTimer = setTimeout(saveStatus, 300);
      }).observe(sidebar, { childList: true, subtree: true, characterData: true });
    }
  });
})();

// ── GIST SIZE STATUS ─────────────────────────────────────────
(function() {
  const GIST_LIMIT_KB = 10240;

  function _fpUpdateGistSizes() {
    let gistId;
    try { gistId = CONFIG.GIST_ID; } catch(e) {}
    if (!gistId) {
      try {
        const c = JSON.parse(localStorage.getItem('fp_config_cache') || '{}');
        gistId = c.GIST_ID;
      } catch(e) {}
    }
    if (!gistId) return;

    fetch(gistUrl(gistId), { cache: 'no-store', headers: authHeader() }).then(function(r) { return r.json(); }).then(function(g) {
      const files = Object.values(g.files || {});
      const totalKb  = files.reduce(function(s, f) { return s + (f.size || 0); }, 0) / 1024;
      const largestKb = Math.max.apply(null, files.map(function(f) { return (f.size || 0) / 1024; }));
      const pct = Math.min(100, (largestKb / GIST_LIMIT_KB) * 100);

      const dot  = document.getElementById('gist-dot');
      const text = document.getElementById('gist-status-text');
      const bar  = document.getElementById('gist-bar');

      if (dot)  dot.className = 'status-dot ok';
      if (text) text.textContent = totalKb.toFixed(0) + 'kb total · largest ' + largestKb.toFixed(0) + 'kb / 10MB';
      if (bar)  { bar.style.width = pct + '%'; bar.style.background = pct > 80 ? 'var(--red)' : pct > 50 ? 'var(--yellow)' : 'var(--green)'; }
    }).catch(function() {});
  }

  document.addEventListener('DOMContentLoaded', function() {
    setTimeout(_fpUpdateGistSizes, 4000);
  });
})();

document.addEventListener('DOMContentLoaded', function() {
  setTimeout(function() {
    if (window._FPUserSettings) applySettings(window._FPUserSettings);
  }, 2000);
});

// ── ADMIN: USER MANAGEMENT ────────────────────────────────────────

// Roles: 'admin' | 'full' | 'warehouse'
// warehouse = Locations, Replenishment, Pre-Orders only
const ROLE_LABELS = {
  admin:     'Admin (Full Access)',
  full:      'Full Access',
  warehouse: 'Locations / Replenishment / Pre-Orders',
};

// Called from openSettings — show admin section only to admin
window.adminInitSettings = function() {
  const user = State.user;
  if (!user) return;
  const isAdmin = user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()
    || (State.userRole && State.userRole === 'admin');
  const section = document.getElementById('s-admin-section');
  if (section) section.style.display = isAdmin ? 'block' : 'none';
  if (isAdmin) {
    adminRenderUsers();
    adminRenderLog();
    adminRenderErrorLog();
    adminRenderAuthLog();
  }
};

const ERROR_LOG_FILE = 'fp_error_log.json';
const AUTH_LOG_FILE  = 'fp_auth_shadow_log.json';

window.adminRenderAuthLog = async function() {
  const el = document.getElementById('s-auth-log');
  if (!el) return;

  let log;
  try {
    const content = await fetchGistFile(AUTH_LOG_FILE);
    log = content ? JSON.parse(content) : [];
  } catch(e) {
    el.innerHTML = '<div style="color:var(--red);">⚠ Could not load auth log: ' + e.message + '</div>';
    return;
  }

  if (!log.length) { el.textContent = 'No auth failures logged — clean.'; return; }

  // Only failures get logged (passing checks don't, to limit GitHub API
  // usage — see worker/fp-gist-proxy.js checkAuth). Older entries from
  // before that change may still show PASS rows mixed in.
  const failCount = log.filter(function(e) { return !e.ok; }).length;
  const summary = '<div style="margin-bottom:8px;color:' + (failCount ? 'var(--red)' : 'var(--text-muted)') + ';">' + failCount + ' would-fail entr' + (failCount === 1 ? 'y' : 'ies') + ' (of last ' + log.length + ' logged — failures only)</div>';

  el.innerHTML = summary + log.slice(0, 50).map(function(e) {
    const when = e.ts ? new Date(e.ts).toLocaleDateString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '—';
    const statusColor = e.ok ? 'var(--green)' : 'var(--red)';
    const statusText  = e.ok ? 'PASS (' + esc(e.role||'') + ')' : 'WOULD FAIL: ' + esc(e.reason||'');
    return '<div style="padding:3px 0;border-bottom:1px solid var(--border);">'
      + '<span style="color:' + statusColor + ';font-weight:600;">' + statusText + '</span>'
      + ' <span style="color:var(--text-dim);">·</span> '
      + esc(e.method||'') + ' ' + esc(e.route||'')
      + (e.email ? ' <span style="color:var(--text-dim);">·</span> ' + esc(e.email) : '')
      + '<span style="color:var(--text-dim);float:right;">' + when + '</span>'
      + '</div>';
  }).join('');
};

async function adminRenderErrorLog() {
  const el = document.getElementById('s-error-log');
  if (!el) return;

  let log;
  try {
    const content = await fetchGistFile(ERROR_LOG_FILE);
    log = content ? JSON.parse(content) : [];
  } catch(e) {
    el.innerHTML = '<div style="color:var(--red);">⚠ Could not load error log: ' + e.message + '</div>';
    return;
  }

  if (!log.length) { el.textContent = 'No errors reported yet.'; return; }

  el.innerHTML = log.slice(0, 50).map(function(e) {
    const when = e.ts ? new Date(e.ts).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}) : '—';
    return '<div style="padding:5px 0;border-bottom:1px solid var(--border);">'
      + '<div><span style="color:var(--red);font-weight:600;">' + esc(e.message||'(no message)') + '</span></div>'
      + '<div style="color:var(--text-dim);font-size:10px;margin-top:2px;">'
      + when + ' · ' + esc(e.view||'—') + ' · ' + esc(e.user||'unknown user')
      + '</div>'
      + '</div>';
  }).join('');
}

window.adminClearErrorLog = async function() {
  if (!confirm('Clear the error log? This cannot be undone.')) return;
  try {
    const res = await fetch(gistUrl(CONFIG.GIST_ID), {
      method: 'PATCH',
      headers: Object.assign({ 'Content-Type': 'application/json' }, authHeader()),
      body: JSON.stringify({ files: { [ERROR_LOG_FILE]: { content: '[]' } } }),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (window.toast) toast('Error log cleared.', 'success');
    adminRenderErrorLog();
  } catch(e) {
    if (window.toast) toast('Could not clear error log: ' + e.message, 'error');
  }
};

async function adminLoadUsers() {
  const content = await fetchGistFile(USERS_GIST_FILE);
  return content ? JSON.parse(content) : { users: [] };
}

async function adminSaveUsers(data) {
  const res = await fetch(gistUrl(CONFIG.GIST_ID), {
    method: 'PATCH',
    headers: Object.assign({ 'Content-Type': 'application/json' }, authHeader()),
    body: JSON.stringify({ files: { [USERS_GIST_FILE]: { content: JSON.stringify(data, null, 2) } } }),
  });
  if (!res.ok) {
    throw new Error('Gist save failed: HTTP ' + res.status + ' — check the Worker is deployed and its GIST_TOKEN secret is valid');
  }
}

// Sign-in activity lives in its own file (fp_access_log.json), separate
// from fp_users.json — see ACCESS_LOG_FILE comment in app.js. "Last sign-in"
// per user is derived from it rather than stored on the user record.
async function adminLoadAccessLog() {
  const content = await fetchGistFile(ACCESS_LOG_FILE);
  return content ? JSON.parse(content) : [];
}

async function adminRenderUsers() {
  const el = document.getElementById('s-users-list');
  if (!el) return;

  let data, accessLog;
  try {
    data = await adminLoadUsers();
    accessLog = await adminLoadAccessLog();
  } catch(e) {
    el.innerHTML = '<div style="font-size:12px;color:var(--red);">⚠ Could not load user list: ' + e.message + '</div>';
    return;
  }

  const users = data.users || [];
  const lastSeenByEmail = {};
  for (const entry of accessLog) {
    const email = (entry.email || '').toLowerCase();
    if (!email) continue;
    if (!lastSeenByEmail[email] || entry.at > lastSeenByEmail[email]) lastSeenByEmail[email] = entry.at;
  }

  if (!users.length) {
    el.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">No users added yet.</div>';
    return;
  }

  el.innerHTML = '<table style="width:100%;border-collapse:collapse;font-size:12px;">'
    + '<thead><tr>'
    + '<th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border);">Email</th>'
    + '<th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border);">Role</th>'
    + '<th style="text-align:left;padding:4px 8px;color:var(--text-muted);font-weight:600;border-bottom:1px solid var(--border);">Last Sign-in</th>'
    + '<th style="padding:4px 8px;border-bottom:1px solid var(--border);"></th>'
    + '</tr></thead><tbody>'
    + users.map((u, i) => {
        const isMe = u.email.toLowerCase() === ADMIN_EMAIL.toLowerCase();
        const lastSignIn = lastSeenByEmail[u.email.toLowerCase()];
        const lastSeen = lastSignIn ? new Date(lastSignIn).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}) : '—';
        return '<tr style="border-bottom:1px solid var(--border);">'
          + '<td style="padding:6px 8px;">' + u.email + (isMe ? ' <span style="font-size:9px;background:var(--accent);color:#fff;border-radius:3px;padding:1px 5px;">you</span>' : '') + '</td>'
          + '<td style="padding:6px 8px;">'
          + '<select onchange="adminChangeRole(' + i + ',this.value)" style="font-size:11px;padding:2px 6px;border:1px solid var(--border2);border-radius:4px;background:var(--surface);color:var(--text);"' + (isMe ? ' disabled' : '') + '>'
          + Object.entries(ROLE_LABELS).map(([k,v]) => '<option value="'+k+'"'+(u.role===k?' selected':'')+'>'+v+'</option>').join('')
          + '</select>'
          + '</td>'
          + '<td style="padding:6px 8px;color:var(--text-muted);">' + lastSeen + '</td>'
          + '<td style="padding:6px 8px;text-align:right;">'
          + (isMe ? '' : '<button onclick="adminRemoveUser('+i+')" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:12px;" title="Remove">✕</button>')
          + '</td>'
          + '</tr>';
      }).join('')
    + '</tbody></table>';
}

async function adminRenderLog() {
  const el = document.getElementById('s-access-log');
  if (!el) return;

  let accessLog;
  try {
    accessLog = await adminLoadAccessLog();
  } catch(e) {
    el.textContent = 'Could not load sign-in log: ' + e.message;
    return;
  }

  const log = accessLog.slice(-50).reverse();
  if (!log.length) { el.textContent = 'No sign-ins recorded yet.'; return; }
  el.innerHTML = log.map(e =>
    '<div style="padding:2px 0;border-bottom:1px solid var(--border);">'
    + '<span style="color:var(--text);">' + e.email + '</span>'
    + ' <span style="color:var(--text-dim);">·</span> '
    + new Date(e.at).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})
    + '</div>'
  ).join('');
}

window.adminAddUser = async function() {
  const emailEl = document.getElementById('s-new-user-email');
  const roleEl  = document.getElementById('s-new-user-role');
  const email   = (emailEl?.value || '').trim().toLowerCase();
  const role    = roleEl?.value || 'full';
  if (!email || !email.includes('@')) { alert('Enter a valid email.'); return; }

  try {
    const data  = await adminLoadUsers();
    const users = data.users || [];
    if (users.find(u => u.email.toLowerCase() === email)) {
      alert(email + ' is already in the list.'); return;
    }
    users.push({ email, role, addedAt: new Date().toISOString(), addedBy: State.user?.email });
    data.users = users;
    await adminSaveUsers(data);
    if (emailEl) emailEl.value = '';
    adminRenderUsers();
    if (window.toast) toast('User added: ' + email, 'success');
  } catch(e) {
    alert('Could not update the user list — nothing was changed.\n\n' + e.message + '\n\nCheck that the Worker is deployed and its GIST_TOKEN secret is valid.');
  }
};

window.adminRemoveUser = async function(idx) {
  try {
    const data  = await adminLoadUsers();
    const users = data.users || [];
    const user  = users[idx];
    if (!user) return;
    if (!confirm('Remove ' + user.email + '?')) return;
    users.splice(idx, 1);
    data.users = users;
    await adminSaveUsers(data);
    adminRenderUsers();
    if (window.toast) toast('User removed: ' + user.email, 'success');
  } catch(e) {
    alert('Could not update the user list — nothing was changed.\n\n' + e.message + '\n\nCheck that the Worker is deployed and its GIST_TOKEN secret is valid.');
  }
};

window.adminChangeRole = async function(idx, newRole) {
  try {
    const data  = await adminLoadUsers();
    const users = data.users || [];
    if (!users[idx]) return;
    users[idx].role = newRole;
    data.users = users;
    await adminSaveUsers(data);
    if (window.toast) toast('Role updated', 'success');
  } catch(e) {
    alert('Could not update the user list — nothing was changed.\n\n' + e.message + '\n\nCheck that the Worker is deployed and its GIST_TOKEN secret is valid.');
    adminRenderUsers(); // reset the dropdown to actual saved state
  }
};

// Called from app.js after login — looks up user role and applies nav restrictions
window.applyUserRole = function(role) {
  State.userRole = role;
  if (role === 'admin' || role === 'full') return; // full access — nothing to hide

  // warehouse role: hide everything except Locations, Replenishment, Pre-Orders, Cycle Count
  const hideViews = ['dashboard','inventory','movements','manufacturing','alerts','invoices','reports'];
  hideViews.forEach(v => {
    const el = document.querySelector('.nav-item[data-view="' + v + '"]');
    if (el) el.style.display = 'none';
  });
  // Hide nav sub-sections
  ['#inv-nav-sub','#mfg-nav-sub'].forEach(sel => {
    const el = document.querySelector(sel);
    if (el) el.style.display = 'none';
  });
  // If current view is one of the hidden ones, redirect to replenishment
  if (hideViews.includes(State.currentView || 'dashboard')) {
    if (typeof switchView === 'function') switchView('replenishment');
  }
};

// Web views for M26 T4 (WebPages.md): Users (/users, /users/audit), Status (/status), who is signed
// in (/me and the shell's user block). Markup only: every action is a POST with the one-time form
// token (H33), and every refusal comes from the API's roles, not from what is shown here.
import { esc } from './rss.js';
import { LocalNames } from '../bus/names.js';
import { displaySourceTitle } from '../core/sources.js';
import { icon } from './icons.js';
import { estimateNeedsDecision } from '../core/estimates.js';

export interface Who { name: string; role: string; sees_private?: boolean; may_research?: boolean }

const hidden = (f: string) => `<input type=hidden name=_f value="${esc(f)}">`;
const card = (title: string, body: string, cls = 'mb-3') => `<div class="card ${cls}"><div class="card-header"><h3 class="card-title">${title}</h3></div>${body}</div>`;
const yesNo = (b: unknown) => (b ? '<span class="badge bg-green-lt">yes</span>' : '<span class="badge bg-secondary-lt">no</span>');
const usd = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? `${x < 0.01 && x > 0 ? x.toFixed(4) : x.toFixed(2)} USD` : '—');
const day = (x: unknown) => esc(String(x ?? '').slice(0, 16).replace('T', ' '));

export interface SettingsNavItem {
  readonly href: string;
  readonly label: string;
  readonly group: 'ops' | 'admin';
  readonly roles: readonly string[];
  readonly personOnly?: boolean;
}

export const SETTINGS_NAV: readonly SettingsNavItem[] = [
  { href: '/sources', label: 'Sources', group: 'ops', roles: ['admin'] },
  { href: '/status', label: 'Status', group: 'ops', roles: ['admin', 'client', 'agent'] },
  { href: '/config/limit', label: 'Daily limit', group: 'ops', roles: ['admin'] },
  { href: '/config/categories', label: 'Categories', group: 'admin', roles: ['admin'] },
  { href: '/users', label: 'Users', group: 'admin', roles: ['admin'] },
  { href: '/groups', label: 'Groups', group: 'admin', roles: ['admin'] },
];

export function settingsNavFor(who: Who | null): readonly SettingsNavItem[] {
  if (!who) return [];
  return SETTINGS_NAV.filter(n => n.roles.includes(who.role) && (!n.personOnly || !who.name.includes('#')));
}

export type ThemePref = 'auto' | 'light' | 'dark';

const THEME_OPTIONS: readonly { key: ThemePref; label: string }[] = [
  { key: 'auto', label: 'Auto' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' },
];

/** The shell's right-side block: Help dropdown (? shortcuts + Docs) + primary Add button + Full width toggle + Settings gear dropdown + compact user chip dropdown. */
export function userBlock(
  who: Who | null,
  form: () => string,
  active = '',
  wide = false,
  docsUrl: string | null = null,
  theme: ThemePref = 'auto',
  back = '/',
  ideaProposalsCount = 0,
): string {
  if (!who) return '';
  const initial = esc(who.name.trim().charAt(0).toUpperCase() || '?');
  const settings = settingsNavFor(who);
  const settingsActive = settings.some(n => n.href === active);
  const opsItems = settings.filter(n => n.group === 'ops');
  const adminItems = settings.filter(n => n.group === 'admin');
  const renderItem = (n: SettingsNavItem) =>
    `<a class="dropdown-item d-flex align-items-center justify-content-between gap-2${active === n.href ? ' active' : ''}" href="${n.href}"><span>${esc(n.label)}</span></a>`;
  const settingsBody = [
    opsItems.map(renderItem).join(''),
    opsItems.length && adminItems.length ? '<div class="dropdown-divider"></div>' : '',
    adminItems.map(renderItem).join(''),
  ].join('');
  const helpMenu = `<details class="memex-user-menu">
    <summary class="btn btn-ghost-secondary btn-sm btn-icon mmx-tip" aria-label="Help" title="Help" data-tip="Help">
      ${icon('help')}
    </summary>
    <div class="dropdown-menu dropdown-menu-end memex-user-dropdown">
      <button type="button" class="dropdown-item d-flex align-items-center justify-content-between gap-2" data-shortcuts-open aria-haspopup="dialog" aria-controls="memex-shortcuts-modal"><span>Keyboard shortcuts</span><kbd>?</kbd></button>
      ${docsUrl ? `<a class="dropdown-item d-flex align-items-center justify-content-between gap-2" href="${esc(docsUrl)}" target="_blank" rel="noopener noreferrer"><span>Documentation</span>${icon('external-link')}</a>` : ''}
    </div>
  </details>`;
  const wideBtn = `<button type="button" class="btn ${wide ? 'btn-primary' : 'btn-ghost-secondary'} btn-sm btn-icon d-none d-xl-inline-flex mmx-tip" data-mmx-wide-toggle aria-pressed="${wide ? 'true' : 'false'}" aria-label="Full width" title="Full width (w)" data-tip="Full width (w)">${icon('arrows-horizontal')}</button>`;
  const gearMenu = settings.length
    ? `<details class="memex-user-menu d-none d-md-block">
      <summary class="btn ${settingsActive ? 'btn-outline-primary' : 'btn-ghost-secondary'} btn-sm d-inline-flex align-items-center gap-1 mmx-tip" aria-label="Settings" title="Settings (g ,)" data-tip="Settings (g ,)">
        ${icon('settings')}
        ${icon('chevron-down')}
      </summary>
      <div class="dropdown-menu dropdown-menu-end memex-user-dropdown">
        <span class="dropdown-header">Settings</span>
        ${settingsBody}
      </div>
    </details>`
    : '';
  const themeItems = THEME_OPTIONS.map(t => {
    const on = theme === t.key;
    return `<form method=post action="/theme" class="m-0">${hidden(form())}<input type=hidden name=theme value="${t.key}"><input type=hidden name=back value="${esc(back)}"><button type="submit" class="dropdown-item d-flex align-items-center justify-content-between gap-2${on ? ' active' : ''}" role="menuitemradio" aria-checked="${on ? 'true' : 'false'}" data-mmx-theme-set="${t.key}"><span>${t.label}</span><span class="mmx-theme-check${on ? '' : ' invisible'}" aria-hidden="true">${icon('check')}</span></button></form>`;
  }).join('');
  return `<div class="navbar-nav flex-row order-md-last align-items-center gap-2">
    ${helpMenu}
    <a href="/add" class="btn btn-primary btn-sm memex-icon-btn mmx-tip" title="Add (a)" data-tip="Add (a)">${icon('plus')}Add</a>
    ${wideBtn}
    ${gearMenu}
    <details class="memex-user-menu">
      <summary class="btn btn-ghost-secondary btn-sm d-inline-flex align-items-center gap-2" aria-label="Account menu for ${esc(who.name)}">
        <span class="avatar avatar-xs rounded-circle bg-primary-lt fw-bold" aria-hidden="true">${initial}</span>
        <span>${esc(who.name)}</span>
        ${icon('chevron-down')}
      </summary>
      <div class="dropdown-menu dropdown-menu-end memex-user-dropdown">
        <span class="dropdown-header">${esc(who.role)}</span>
        <a class="dropdown-item" href="/me">Me</a>
        <div class="dropdown-divider"></div>
        <span class="dropdown-header">Theme</span>
        <div role="group" aria-label="Theme">${themeItems}</div>
        <div class="dropdown-divider"></div>
        <form method=post action="/logout" class="m-0">${hidden(form())}<button class="dropdown-item text-danger">Sign out</button></form>
      </div>
    </details>
  </div>`;
}

/** /me: the session's principal, scope and the operations it may call. */
export function meView(d: { operations?: string[]; you?: Who }): string {
  const y = d.you;
  const opsList = d.operations ?? [];
  const ops = opsList.map(o => `<span class="badge bg-secondary-lt">${esc(o)}</span>`).join(' ');
  return `<div class="card mb-3"><div class="card-body"><dl class="row mb-0">
    <dt class="col-sm-3">name</dt><dd class="col-sm-9">${esc(y?.name ?? '')}</dd>
    <dt class="col-sm-3">role</dt><dd class="col-sm-9"><span class="badge bg-azure-lt">${esc(y?.role ?? '')}</span></dd>
    <dt class="col-sm-3">sees private items</dt><dd class="col-sm-9">${yesNo(y?.sees_private)}</dd>
    <dt class="col-sm-3">may start research</dt><dd class="col-sm-9">${yesNo(y?.may_research)}</dd>
  </dl></div><div class="card-footer text-secondary small">Your name and role refresh at sign-in and when you open this page. Memex checks permissions on every request.</div></div>` +
    card(`Permissions (${opsList.length})`, `<div class="card-body"><details data-mmx-me-perms><summary class="small text-secondary">Show commands</summary><div class="d-flex flex-wrap gap-1 mt-2">${ops || '<span class="text-secondary">nothing</span>'}</div></details></div>`);
}

export const ISSUABLE_ROLES = ['client', 'capture', 'reader', 'agent', 'admin'] as const;

/**
 * The principals in display order: a bare bus name (`#x`) and its local-realm spelling (`#x@<local
 * realm>`) are put together, and marked, because both rows apply to one local identity and the
 * spelling a message arrives under decides which one (M27). A name of another realm is an ordinary
 * row; with the local realm unknown nothing is paired. Nothing is merged or removed.
 */
export function groupSpellings(list: any[], names: LocalNames): { row: any; pair: boolean }[] {
  const keyOf = (name: string) => (String(name).startsWith('#') ? names.key(name) : '') || `\0${name}`;
  const groups = new Map<string, any[]>();
  for (const p of list) { const k = keyOf(p.name); groups.set(k, [...(groups.get(k) ?? []), p]); }
  const out: { row: any; pair: boolean }[] = [];
  for (const p of list) {
    const k = keyOf(p.name);
    const g = groups.get(k);
    if (!g) continue;
    groups.delete(k);
    const pair = String(p.name).startsWith('#') && g.some(x => !x.name.includes('@')) && g.some(x => x.name.includes('@'));
    for (const row of g) out.push({ row, pair });
  }
  return out;
}

/** /users: principals with role, scope and tokens; issue, revoke, change scope. */
export function usersView(list: any[], form: () => string, names: LocalNames = new LocalNames(''), bus?: { grants: any[]; groups: string[] }): string {
  // with the bus agents' section shown, the grants live there; hand-made rows stay here, as before
  if (bus) list = list.filter(p => !p.granted_at);
  const post = (fields: Record<string, string>, label: string, cls: string) =>
    `<form method=post action="/users" class="memex-inline">${hidden(form())}${Object.entries(fields).map(([k, v]) => `<input type=hidden name=${k} value="${esc(v)}">`).join('')}<button class="${cls}">${label}</button></form>`;
  const scopeBtn = (p: any, key: 'sees_private' | 'may_research', label: string) =>
    post({ action: 'scope', name: p.name, [key]: p[key] ? 'no' : 'yes' }, p[key] ? `No ${label}` : `Allow ${label}`, 'btn btn-outline-secondary btn-sm');
  const rows = groupSpellings(list, names).map(({ row: p, pair }) => {
    const tokens = (p.token_list ?? []).map((t: any) => `<div class="d-flex flex-wrap align-items-center gap-2 mb-1">
      <code>${esc(t.id)}</code>${t.label ? `<span class="text-secondary small">${esc(t.label)}</span>` : ''}
      <span class="text-secondary small">made ${day(t.created_at)}${t.last_used ? `, used ${day(t.last_used)}` : ', never used'}</span>
      ${post({ action: 'revoke', id: String(t.id) }, 'Revoke', 'btn btn-outline-danger btn-sm')}</div>`).join('');
    const admin = p.role === 'admin';
    return `<tr>
      <td class="fw-medium">${esc(p.name)}${pair ? '<div><span class="badge bg-yellow-lt" title="The spelling a message arrives under decides which row applies">same local identity, two spellings</span></div>' : ''}</td>
      <td><span class="badge bg-azure-lt">${esc(p.role)}</span></td>
      <td>${yesNo(p.sees_private)}</td>
      <td>${yesNo(p.may_research)}</td>
      <td>${tokens || '<span class="text-secondary small">no active token</span>'}</td>
      <td class="text-end"><div class="btn-list flex-nowrap justify-content-end">${admin ? '<span class="text-secondary small">admin sees all</span>' : scopeBtn(p, 'sees_private', 'private') + scopeBtn(p, 'may_research', 'research')}</div></td>
    </tr>`;
  }).join('');
  return `<div class="btn-list mb-3"><a href="/users/audit" class="btn btn-outline-secondary btn-sm">Audit log</a></div>
  <div class="card mb-3"><div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>name</th><th>role</th><th>sees private</th><th>may research</th><th>tokens</th><th class="w-1"></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="text-secondary">No principals yet.</td></tr>'}</tbody>
  </table></div></div>
  ${card('Issue a token', `<div class="card-body"><form method=post action="/users">${hidden(form())}<input type=hidden name=action value=issue>
    <div class="row g-3 mb-3">
      <div class="col-md-4"><label class="form-label" for="u-name">Name</label><input id="u-name" name=name class="form-control" placeholder="claude-code" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{1,40}" required></div>
      <div class="col-md-4"><label class="form-label" for="u-role">Role</label><select id="u-role" name=role class="form-select">${ISSUABLE_ROLES.map(r => `<option>${r}</option>`).join('')}</select></div>
      <div class="col-md-4"><label class="form-label" for="u-label">Label</label><input id="u-label" name=label class="form-control" placeholder="laptop"></div>
    </div>
    <div class="form-hint mb-3">A new client sees nothing private and may not start research until its scope is widened. The token is shown once.</div>
    <button class="btn btn-primary">Issue</button></form></div>`, '')}
  ${bus ? busAgentsView(bus.grants, bus.groups, form) : ''}`;
}

/**
 * Bus agents (D57): an agent may do nothing without a grant. Each grant: what it may read (its groups), add,
 * research, when it was last seen and what it spent; revoke. The form makes or replaces a grant.
 */
export function busAgentsView(grants: any[], groups: string[], form: () => string): string {
  const post = (fields: Record<string, string>, label: string, cls: string) =>
    `<form method=post action="/users" class="memex-inline">${hidden(form())}${Object.entries(fields).map(([k, v]) => `<input type=hidden name=${k} value="${esc(v)}">`).join('')}<button class="${cls}">${label}</button></form>`;
  const rows = grants.filter(g => g.role !== 'admin').map(g => {
    const u = g.usage ?? {};
    const spent = Number(u.query_usd ?? 0) + Number(u.items_usd ?? 0);
    const rights = [g.may_add && 'add', g.may_research && 'research'].filter(Boolean).join(', ') || (g.groups?.length ? 'read' : 'status only');
    return `<tr>
      <td class="fw-medium"><code>${esc(g.name)}</code></td>
      <td>${esc(rights)}</td>
      <td>${(g.groups ?? []).map((x: string) => `<span class="badge bg-azure-lt me-1">${esc(x)}</span>`).join('') || '<span class="text-secondary small">none</span>'}</td>
      <td class="text-secondary small">${g.last_seen ? day(g.last_seen) : 'never'}</td>
      <td class="text-secondary small" title="query vectors ${esc(String(u.queries ?? 0))}, items added ${esc(String(u.items_added ?? 0))}">${spent.toFixed(4)} USD</td>
      <td class="text-end">${post({ action: 'agentrevoke', name: g.name }, 'Revoke', 'btn btn-outline-danger btn-sm')}</td>
    </tr>`;
  }).join('');
  const admins = grants.filter(g => g.role === 'admin').map(g => `<div class="text-secondary small"><code>${esc(g.name)}</code> is an admin principal (made by hand, not a grant)</div>`).join('');
  const boxes = groups.map((g, i) => `<label class="form-check form-check-inline"><input class="form-check-input" type=checkbox name=groups value="${esc(g)}" id="ag-g${i}"><span class="form-check-label">${esc(g)}</span></label>`).join('')
    || '<span class="text-secondary small">no groups yet: make one on <a href="/groups">Groups</a> to let an agent read</span>';
  return card('Bus agents', `<div class="card-body pb-0"><div class="form-hint mb-2">A bus agent may do nothing in memex without a grant: it reads only what its groups are shared, adds notes and links only with "add", starts research only with "research". A grant with neither lets it ask for status and see nothing. Never an admin.</div>${admins}</div>
    <div class="table-responsive"><table class="table table-vcenter card-table">
      <thead><tr><th>agent</th><th>may</th><th>reads groups</th><th>last seen</th><th>spent</th><th class="w-1"></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="6" class="text-secondary">No bus agent has a grant.</td></tr>'}</tbody>
    </table></div>
    <div class="card-body border-top"><form method=post action="/users">${hidden(form())}<input type=hidden name=action value=agentgrant>
      <div class="row g-3 mb-3">
        <div class="col-md-4"><label class="form-label" for="ag-name">Agent</label><input id="ag-name" name=name class="form-control" placeholder="#team/helper" pattern="#[A-Za-z0-9][A-Za-z0-9._/\-]*(@[A-Za-z0-9.\-]+)?" required></div>
        <div class="col-md-8"><div class="form-label">Reads the groups</div>${boxes}</div>
      </div>
      <div class="mb-3"><label class="form-check form-check-inline"><input class="form-check-input" type=checkbox name=add value=yes><span class="form-check-label">may add notes and links (paid work, within the daily limit)</span></label>
        <label class="form-check form-check-inline"><input class="form-check-input" type=checkbox name=research value=yes><span class="form-check-label">may start research (paid)</span></label></div>
      <div class="form-hint mb-3">Granting again replaces the agent's grant.</div>
      <button class="btn btn-primary">Grant</button></form></div>`, 'mb-3');
}

/** The answer page of an issue: the token, once. Never stored, never in an address. */
export function issuedView(d: { token: string; id: string }, name: string): string {
  return `<div class="alert alert-warning" role="alert"><h4 class="alert-title">Copy this token now</h4>It is shown only once and cannot be shown again. If it is lost, revoke it and issue a new one.</div>
  ${card(`Token for ${esc(name)}`, `<div class="card-body"><div class="mb-2 text-secondary small">id <code>${esc(d.id)}</code></div><pre class="memex-pre mb-0 user-select-all">${esc(d.token)}</pre></div>`)}
  <a href="/users" class="btn btn-outline-secondary">Back to users</a>`;
}

/** /users/audit: the audit log, newest first, paged by id. */
export function auditView(list: any[], pageSize: number): string {
  const rows = list.map(x => `<tr><td class="text-secondary small text-nowrap">${day(x.at)}</td><td>${esc(x.principal)}</td><td><span class="badge bg-secondary-lt">${esc(x.op)}</span></td>
    <td>${esc(x.target ?? '')}</td><td class="text-secondary small"><code>${esc(JSON.stringify(x.detail ?? {}))}</code></td></tr>`).join('');
  const last = list[list.length - 1];
  const older = list.length >= pageSize && last ? `<a href="/users/audit?before=${esc(last.id)}" class="btn btn-outline-secondary btn-sm">Older</a>` : '';
  return `<div class="btn-list mb-3"><a href="/users" class="btn btn-outline-secondary btn-sm">Users</a><a href="/users/audit" class="btn btn-outline-secondary btn-sm">Newest</a></div>
  <div class="card mb-3"><div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>at</th><th>who</th><th>operation</th><th>target</th><th>detail</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="text-secondary">Nothing here.</td></tr>'}</tbody>
  </table></div></div><div class="btn-list">${older}</div>`;
}

/**
 * /config/limit (admin): the daily limit, today's spending against it, and the one form that sets it (the same setter
 * as `mmx limit`, audited). A refused value keeps what was typed and says why next to the field.
 */
export function limitView(st: { spent_today_usd?: number; reserved_usd?: number; daily_limit_usd?: number; left_usd?: number }, form: () => string, o: { saved?: boolean; error?: string; draft?: string } = {}): string {
  const held = Number(st.reserved_usd ?? 0);
  const today = `Spent today ${esc(usd(st.spent_today_usd ?? 0))}${held > 0 ? ` · held by running work ${esc(usd(held))}` : ''} · left ${esc(usd(st.left_usd ?? 0))}`;
  const value = o.draft ?? String(st.daily_limit_usd ?? '');
  const bad = o.error ? ' is-invalid' : '';
  return `<div class="card mb-3" data-mmx-limit><div class="card-body">
    <div class="text-secondary mb-3">${today}</div>
    <form method=post action="/config/limit" class="row g-2 align-items-end">${hidden(form())}
      <div class="col-auto"><label class="form-label" for="limit-usd">USD per day</label><input id="limit-usd" name=usd type=number min=0 max=1000 step=0.01 required value="${esc(value)}" class="form-control${bad}" aria-describedby="limit-help"${o.error ? ' aria-invalid="true"' : ''}>${o.error ? `<div class="invalid-feedback d-block">⚠ ${esc(o.error)}</div>` : ''}</div>
      <div class="col-auto"><button class="btn btn-primary">Save</button></div>
      ${o.saved ? '<div class="col-auto text-success small" role="status">Saved</div>' : ''}
    </form>
    <div class="form-hint mt-2" id="limit-help">At the limit, paid AI and data requests pause for the day. Set 0 to stop them now.</div>
  </div></div>`;
}

const STEP_LABELS: Record<string, string> = {
  enrich: 'Enrichment',
  extract: 'Extraction',
  research: 'Research',
  fetch: 'Page fetch',
  refetch: 'Page refetch',
  triage: 'Triage',
  decide: 'Decision',
  rewrite: 'Rewrite',
  digest: 'Digest',
  categorize: 'Categorization',
};

/** Plain-language summary of a parked job (used on /status and /confirm). */
export function formatParkedJob(j: any): string {
  const stepKey = String(j.step ?? '').toLowerCase();
  const stepLabel = STEP_LABELS[stepKey] ?? (stepKey ? stepKey.charAt(0).toUpperCase() + stepKey.slice(1) : 'Job');
  const rawErr = String(j.error ?? '').trim();
  const errPart = /timeout|timed out/i.test(rawErr)
    ? 'timed out'
    : rawErr ? `failed: ${esc(rawErr)}` : 'failed';
  const attempts = Number(j.attempts ?? 0);
  const attPart = attempts > 0 ? ` after ${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}` : '';
  return `${esc(stepLabel)} of <a href="/item/${esc(j.item_id)}">item ${esc(j.item_id)}</a> ${errPart}${attPart}.`;
}

/** /status: readable sections; the admin sees everything and may set the daily limit. */
export function statusView(st: any, usage: any | null, admin: boolean, form: () => string): string {
  const jobs = st.jobs ?? {};
  const parkedCount = Number(jobs.failed ?? (st.parked ?? []).length ?? 0);
  const tileCol = parkedCount > 0 ? 'col-sm-6 col-lg-3' : 'col-sm-4';
  const stat = (label: string, value: string, hint = '', extraCls = '') => `<div class="${tileCol}"><div class="card card-sm${extraCls ? ` ${extraCls}` : ''}"><div class="card-body"><div class="subheader">${label}</div><div class="h2 mb-0">${value}</div>${hint ? `<div class="text-secondary small">${hint}</div>` : ''}</div></div></div>`;
  const parkedHint = parkedCount > 0
    ? (admin ? '<a href="/confirm">Review job</a>' : '<a href="#mmx-parked-jobs">Needs attention</a>')
    : '';
  const top = `<div class="row row-cards mb-3">
    ${stat('items', esc(st.items ?? 0))}
    ${stat('spent today', esc(usd(st.spent_today_usd)), `limit ${esc(usd(st.daily_limit_usd))} · left ${esc(usd(st.left_usd))}`)}
    ${stat('cost per item', esc(usd(st.cost_per_item_usd)), 'last 7 days')}
    ${parkedCount > 0 ? stat('<span class="text-danger me-1" aria-hidden="true">⚠</span>parked jobs', esc(parkedCount), parkedHint, 'mmx-edge-red') : ''}
  </div>`;
  const nonZeroQueues = Object.entries(jobs).filter(([, v]) => Number(v) > 0);
  const queueBadge = ([k, v]: [string, unknown]) => {
    if (k === 'failed' || k === 'held') {
      return admin
        ? `<a href="/confirm" class="badge bg-red-lt text-danger text-decoration-none"><span aria-hidden="true">⚠</span> ${esc(k)}: ${esc(v)}</a>`
        : `<span class="badge bg-red-lt text-danger"><span aria-hidden="true">⚠</span> ${esc(k)}: ${esc(v)}</span>`;
    }
    return `<span class="badge bg-secondary-lt">${esc(k)}: ${esc(v)}</span>`;
  };
  const queues = card('Queues', `<div class="card-body"><div class="d-flex flex-wrap gap-2">${nonZeroQueues.map(queueBadge).join('') || '<span class="text-secondary">Idle</span>'}</div></div>`);
  const limit = admin ? card('Daily spending limit', `<div class="card-body"><form method=post action="/status" class="row g-2 align-items-end">${hidden(form())}<input type=hidden name=action value=limit>
    <div class="col-auto"><label class="form-label" for="s-usd">USD per day</label><input id="s-usd" name=usd type=number min=0 max=1000 step=0.01 value="${esc(st.daily_limit_usd ?? '')}" class="form-control"></div>
    <div class="col-auto"><button class="btn btn-primary">Set</button></div></form>
    <div class="form-hint mt-2">At the limit, paid AI and data requests pause for the day. Set 0 to stop them now.</div></div>`) : '';
  if (!admin) return top + queues;
  const titleOf = new Map<string, string>();
  for (const s of st.sources ?? []) {
    titleOf.set(s.name, displaySourceTitle(s.name, s.settings?.title));
  }
  const srcName = (name: string) => titleOf.get(name) ?? displaySourceTitle(name);
  const byDay = new Map<string, { items: number; sources: string[] }>();
  for (const a of st.arrivals ?? []) { const d = byDay.get(a.day) ?? { items: 0, sources: [] }; d.items += a.items; d.sources.push(`${srcName(a.source)} ${a.items}`); byDay.set(a.day, d); }
  const cost = new Map<string, number>();
  for (const u of usage?.days ?? []) cost.set(u.day, (cost.get(u.day) ?? 0) + Number(u.cost_usd));
  const days = [...new Set([...byDay.keys(), ...cost.keys()])].sort().reverse();
  const arrivals = card('Arrivals and spending, last 7 days', `<div class="table-responsive"><table class="table table-vcenter card-table mmx-sources-table">
    <thead><tr><th>day</th><th>items</th><th>by source</th><th>spent</th><th>per item</th></tr></thead>
    <tbody>${days.map(d => { const a = byDay.get(d); const c = cost.get(d) ?? 0; return `<tr><td data-label="Day">${esc(d)}</td><td data-label="Items">${esc(a?.items ?? 0)}</td><td data-label="By source" class="text-secondary small">${esc((a?.sources ?? []).join(', '))}</td><td data-label="Spent">${esc(usd(c))}</td><td data-label="Per item">${a?.items ? esc(usd(c / a.items)) : '—'}</td></tr>`; }).join('') || '<tr><td colspan="5" class="text-secondary">Nothing arrived.</td></tr>'}</tbody></table></div>`);
  const srcList = st.sources ?? [];
  const srcHasRun = srcList.some((s: any) => Boolean(s.last_run));
  const srcHasErr = srcList.some((s: any) => Boolean(s.last_error || s.subscription_error));
  const sources = card('Sources', `<div class="table-responsive"><table class="table table-vcenter card-table mmx-sources-table">
    <thead><tr><th>name</th><th>connector</th><th>state</th><th>external models allowed</th>${srcHasRun ? '<th>last run</th>' : ''}${srcHasErr ? '<th>last error</th>' : ''}</tr></thead>
    <tbody>${srcList.map((s: any) => { const t = srcName(s.name); const errs = [s.last_error, s.subscription_error].filter(Boolean).join(' · '); return `<tr><td data-label="Name" class="fw-medium">${esc(t)}${t !== s.name ? `<div class="text-secondary small">${esc(s.name)}</div>` : ''}</td><td data-label="Connector"><span class="badge bg-azure-lt">${esc(s.connector)}</span></td><td data-label="State">${s.enabled ? 'on' : 'paused'}</td><td data-label="External models allowed">${yesNo(s.external_models)}</td>${srcHasRun ? `<td data-label="Last run" class="text-secondary small">${day(s.last_run)}</td>` : ''}${srcHasErr ? `<td data-label="Last error" class="text-danger small">${esc(errs)}</td>` : ''}</tr>`; }).join('')}</tbody></table></div>`);
  const hasParked = (st.parked ?? []).length > 0;
  const parked = hasParked ? card(
    '<span class="text-danger me-1" aria-hidden="true">⚠</span>Parked jobs',
    `<div class="list-group list-group-flush" id="mmx-parked-jobs">${st.parked.map((j: any) => `<div class="list-group-item d-flex flex-column align-items-start gap-2"><div>${formatParkedJob(j)}</div><div><a href="/confirm" class="btn btn-outline-secondary btn-sm">Review job</a></div></div>`).join('')}</div>`,
    'mb-3 mmx-edge-red',
  ) : '';
  const folders = (st.folders ?? []).length ? card('Folders (FileScan)', `<div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>source</th><th>FileScan</th><th>mode</th><th>tracked</th><th>items here</th><th>drift</th><th>pending</th><th>checked</th></tr></thead>
    <tbody>${st.folders.map((f: any) => `<tr><td class="fw-medium">${esc(srcName(f.source))}</td>
      <td>${f.paused ? `<span class="badge bg-red-lt">paused</span> <span class="small">${esc(f.paused.reason)}</span><div class="form-hint">Deletes are held: check the folder, then run <code>scan confirm:true</code> on ${esc(f.agent)}.</div>`
        : f.answered_at ? '<span class="badge bg-green-lt">running</span>' : '<span class="text-secondary">not checked yet</span>'}${f.error ? `<div class="text-danger small">${esc(f.error)}</div>` : ''}</td>
      <td class="small">${esc(f.effective_mode ?? '—')}</td><td>${esc(f.tracked ?? '—')}</td><td>${esc(f.items)}</td>
      <td>${f.drift === null ? '—' : f.drift === 0 ? '0' : `<span class="text-warning">${esc(f.drift > 0 ? '+' + f.drift : f.drift)}</span>`}</td>
      <td>${esc(f.pending ?? '—')}</td><td class="text-secondary small">${day(f.checked_at)}</td></tr>`).join('')}</tbody></table></div>
    <div class="card-footer text-secondary small">Drift is FileScan's tracked files minus memex's items of that source; files FileScan tracks but memex skips (excluded paths) count in it.</div>`) : '';
  const b = st.last_backup;
  const bkErr = st.backup_error;
  const bkErrHtml = bkErr ? `<div class="text-danger small mt-1">Backup refused/failed${bkErr.at ? ` (${day(bkErr.at)})` : ''}: ${esc(bkErr.error)}</div>` : '';
  const backup = card('Last backup check', `<div class="card-body">${b ? `backup ${day(b.at)} with ${esc(b.items)} items; ${b.checked_at ? `checked ${day(b.checked_at)}: ${b.check_ok ? '<span class="badge bg-green-lt">restore ok</span>' : '<span class="badge bg-red-lt">restore failed</span>'}` : 'not checked yet'}` : '<span class="text-secondary">No backup yet.</span>'}${bkErrHtml}</div>`);
  const other = card('Other', `<div class="card-body"><div class="d-flex flex-wrap gap-3 small">
    <span>held by the secret scan: <strong>${esc(st.held_items ?? 0)}</strong></span><span>could not ingest (24 h): <strong>${esc(st.could_not_ingest_24h ?? 0)}</strong></span>
    <span>estimates waiting: <strong>${esc((st.estimates ?? []).filter(estimateNeedsDecision).length)}</strong></span><span>database schema: <strong>${esc(st.schema ?? '')}</strong></span></div></div>`);
  return top + limit + arrivals + queues + parked + sources + folders + backup + other;
}

/** /groups: groups of principals, members, and shared sources (M28, admin only). */
export function groupsView(
  groups: { name: string; description: string; members: string[]; sources: string[]; item_count: number }[],
  principals: { name: string; role: string }[],
  sources: { name: string; connector: string }[],
  form: () => string,
): string {
  const rows = groups.map(g => {
    const memberBadges = g.members.map(m =>
      `<form method=post action="/groups" class="memex-inline me-1 mb-1">${hidden(form())}<input type=hidden name=action value=removemember><input type=hidden name=name value="${esc(g.name)}"><input type=hidden name=principal value="${esc(m)}"><span class="badge bg-azure-lt">${esc(m)} <button class="btn btn-link btn-sm p-0 ms-1 text-danger" title="Remove member" aria-label="Remove ${esc(m)}">×</button></span></form>`,
    ).join('');
    const availPrincipals = principals.filter(p => !g.members.includes(p.name));
    const addMember = availPrincipals.length
      ? `<form method=post action="/groups" class="d-inline-flex gap-1 mt-1">${hidden(form())}<input type=hidden name=action value=addmember><input type=hidden name=name value="${esc(g.name)}"><select name=principal class="form-select form-select-sm" aria-label="Add member">${availPrincipals.map(p => `<option value="${esc(p.name)}">${esc(p.name)} (${esc(p.role)})</option>`).join('')}</select><button class="btn btn-outline-primary btn-sm">Add</button></form>`
      : '';
    const srcBadges = g.sources.map(s =>
      `<form method=post action="/groups" class="memex-inline me-1 mb-1">${hidden(form())}<input type=hidden name=action value=unsharesource><input type=hidden name=group value="${esc(g.name)}"><input type=hidden name=source value="${esc(s)}"><span class="badge bg-green-lt">${esc(s)} <button class="btn btn-link btn-sm p-0 ms-1 text-danger" title="Unshare source" aria-label="Unshare ${esc(s)}">×</button></span></form>`,
    ).join('');
    const availSources = sources.filter(s => !g.sources.includes(s.name));
    const addSource = availSources.length
      ? `<form method=post action="/groups" class="d-inline-flex gap-1 mt-1">${hidden(form())}<input type=hidden name=action value=sharesource><input type=hidden name=group value="${esc(g.name)}"><select name=source class="form-select form-select-sm" aria-label="Share source">${availSources.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}</select><button class="btn btn-outline-primary btn-sm">Share</button></form>`
      : '';
    const del = `<form method=post action="/groups" class="memex-inline">${hidden(form())}<input type=hidden name=action value=delete><input type=hidden name=name value="${esc(g.name)}"><button class="btn btn-outline-danger btn-sm">Delete</button></form>`;
    return `<tr>
      <td><div class="fw-medium">${esc(g.name)}</div>${g.description ? `<div class="text-secondary small">${esc(g.description)}</div>` : ''}</td>
      <td><div class="d-flex flex-wrap align-items-center">${memberBadges || '<span class="text-secondary small">none</span>'}</div>${addMember}</td>
      <td><div class="d-flex flex-wrap align-items-center">${srcBadges || '<span class="text-secondary small">none</span>'}</div>${addSource}</td>
      <td><span class="badge bg-secondary-lt">${esc(g.item_count)}</span></td>
      <td class="text-end">${del}</td>
    </tr>`;
  }).join('');
  const table = card('Groups', `<div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>group</th><th>members</th><th>shared sources</th><th>shared items</th><th class="w-1"></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="text-secondary">No groups yet.</td></tr>'}</tbody>
  </table></div>`);
  const create = card('Create group', `<div class="card-body"><form method=post action="/groups" class="row g-3 align-items-end">${hidden(form())}<input type=hidden name=action value=create>
    <div class="col-md-4"><label class="form-label" for="g-name">Name</label><input id="g-name" name=name class="form-control" placeholder="e.g. team" pattern="[a-z0-9][a-z0-9_-]{0,49}" required></div>
    <div class="col-md-6"><label class="form-label" for="g-desc">Description</label><input id="g-desc" name=description class="form-control" placeholder="Optional description"></div>
    <div class="col-md-2"><button class="btn btn-primary w-100">Create</button></div>
  </form></div>`);
  return table + create;
}

/** Compact "Shared with groups" card for /item/<id> and /sources/<name> (admin only). */
export function shareCard(
  postPath: string,
  shared: string[],
  allGroups: string[],
  form: () => string,
  warning?: string,
): string {
  const badges = shared.map(g =>
    `<form method=post action="${postPath}" class="memex-inline me-1 mb-1">${hidden(form())}<input type=hidden name=action value=remove><input type=hidden name=group value="${esc(g)}"><span class="badge bg-azure-lt">${esc(g)} <button class="btn btn-link btn-sm p-0 ms-1 text-danger" title="Remove share" aria-label="Unshare ${esc(g)}">×</button></span></form>`,
  ).join('');
  const avail = allGroups.filter(g => !shared.includes(g));
  const addForm = avail.length
    ? `<form method=post action="${postPath}" class="d-inline-flex gap-2 align-items-center mt-2">${hidden(form())}<input type=hidden name=action value=add><select name=group class="form-select form-select-sm" aria-label="Group">${avail.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}</select><button class="btn btn-outline-primary btn-sm">Share</button></form>`
    : '';
  const warnHtml = warning ? `<div class="alert alert-warning mb-2" role="alert">${esc(warning)}</div>` : '';
  return `<div class="card mb-3"><div class="card-header"><h3 class="card-title">Shared with groups</h3></div><div class="card-body">${warnHtml}<div class="d-flex flex-wrap align-items-center">${badges || '<span class="text-secondary small">Not shared with any group.</span>'}</div>${addForm}</div></div>`;
}

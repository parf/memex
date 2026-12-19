// M31 part C (web): Re-categorize controls, run progress card, and category proposals UI.
// All model-generated strings (proposal names, descriptions, renames, dropped reasons) are
// untrusted text and MUST be escaped via esc(). Zero inline styles or inline JS.
import { esc } from './rss.js';
import { icon } from './icons.js';
import { upTo } from '../core/recategorize.js';

const hidden = (f: string) => `<input type=hidden name=_f value="${f}">`;

export interface RecatStatus {
  run: number;
  scope: string;
  state: string;
  items: number;
  cost_usd: number;
  spent_usd: number;
  jobs: Record<string, number>;
  created_at?: string;
  decided_at?: string | null;
}

export interface SuggestSummary {
  mode?: 'new' | 'expand';
  uncategorized: number;
  low: number;
  with_summary: number;
  not_summarized: number;
  selected: number;
  cost_usd: number;
  cost_label?: string;
  not_eligible?: Record<string, number>;
  over_share?: string[];
  instruction?: string;
  state: 'ready' | 'can-suggest' | 'nothing';
}

export interface ProposalItem {
  id: string;
  name: string;
  description: string;
  examples: number[];
  estimated_count: number | null;
  state: 'open' | 'accepted' | 'rejected' | 'applied';
}

export interface RenameItem {
  id: string;
  from: string[];
  to: string;
  kind: 'rename' | 'merge';
  state: 'open' | 'accepted' | 'rejected' | 'applied';
}

export interface SplitItem {
  id: string;
  category: string;
  into: { name: string; description: string; examples?: number[] }[];
  state: 'open' | 'accepted' | 'rejected' | 'applied';
}

export interface ProposalsData {
  key: string;
  at: string;
  model: string;
  cost_usd: number;
  sent: number[];
  proposals: ProposalItem[];
  renames: RenameItem[];
  splits?: SplitItem[];
  dropped: string[];
}

export interface ApplyResult {
  added: string[];
  renamed: string[];
  stopped_run?: number;
  next?: { recategorize: string; items: number; cost_usd: number; cost_label?: string };
  split_offers?: { recategorize: string; into: string[]; items: number; cost_usd: number; cost_label?: string }[];
}

function fmtUsd(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v) || v <= 0) return '$0.00';
  return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

function stateBadge(state: string): string {
  const cls = state === 'confirmed' || state === 'accepted' ? 'bg-blue-lt'
    : state === 'done' || state === 'applied' ? 'bg-green-lt'
    : state === 'waiting' || state === 'capped' ? 'bg-warning-lt'
    : state === 'rejected' || state === 'stopped' ? 'bg-secondary-lt'
    : 'bg-azure-lt';
  return `<span class="badge ${cls}">${esc(state)}</span>`;
}

/** Re-categorize & Suggest actions card shown on /config/categories. */
export function recatActionsCard(
  form: () => string,
  o: { uncategorized: number; costLabel?: string; suggest?: SuggestSummary | null; expandSuggest?: SuggestSummary | null; notice?: string; error?: string },
): string {
  const noticeHtml = o.notice ? `<div class="alert alert-info mb-3" role="alert">${esc(o.notice)}</div>` : '';
  const errHtml = o.error ? `<div class="alert alert-danger mb-3" role="alert">${esc(o.error)}</div>` : '';

  const recatLabel = o.costLabel
    ? `Re-categorize (${o.costLabel})`
    : o.uncategorized > 0
      ? `Re-categorize ${o.uncategorized} item${o.uncategorized === 1 ? '' : 's'}`
      : 'Re-categorize';
  const recatBtn = `<form method=post action="/config/categories/recategorize" class="memex-inline">${hidden(form())}<input type=hidden name=scope value="uncategorized"><button class="btn btn-primary btn-sm"${o.uncategorized === 0 ? ' disabled' : ''}>${esc(recatLabel)}</button></form>`;
  const lowBtn = `<form method=post action="/config/categories/recategorize" class="memex-inline">${hidden(form())}<input type=hidden name=scope value="low"><button class="btn btn-outline-secondary btn-sm">Low confidence${o.suggest && o.suggest.low > 0 ? ` (${o.suggest.low})` : ''}</button></form>`;
  const allBtn = `<form method=post action="/config/categories/recategorize" class="memex-inline">${hidden(form())}<input type=hidden name=scope value="all"><button class="btn btn-outline-secondary btn-sm">All items</button></form>`;

  let suggestRow = '';
  if (o.suggest) {
    const s = o.suggest;
    const costText = s.cost_label || upTo(s.cost_usd);
    const goBtn = `<form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="go"><button class="btn btn-outline-primary btn-sm memex-icon-btn"${s.selected === 0 && s.state !== 'ready' ? ' disabled' : ''}>${icon('flask')}Suggest categories (${esc(costText)})</button></form>`;
    const exp = o.expandSuggest;
    const expandBtn = exp && (exp.over_share?.length || exp.selected > 0)
      ? `<form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="go"><input type=hidden name=mode value="expand"><button class="btn btn-outline-secondary btn-sm memex-icon-btn"${exp.selected === 0 && exp.state !== 'ready' ? ' disabled' : ''}>${icon('flask')}Suggest splits (${esc(exp.cost_label || upTo(exp.cost_usd))})</button></form>`
      : '';
    const viewBtn = s.state === 'ready' || exp?.state === 'ready'
      ? `<a href="/config/categories/suggest" class="btn btn-primary btn-sm">View proposals</a>`
      : '';
    const skipped = s.not_eligible
      ? Object.entries(s.not_eligible).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ')
      : '';
    const detail = s.selected > 0
      ? `${s.selected} summarized item${s.selected === 1 ? '' : 's'} ready${s.not_summarized > 0 ? ` (${s.not_summarized} not summarized yet)` : ''}${skipped ? ` · excluded: ${skipped}` : ''}`
      : `No summarized uncategorized or low-confidence items yet.${skipped ? ` Excluded: ${skipped}.` : ''}`;
    suggestRow = `<div class="border-top pt-3 mt-3 d-flex flex-wrap align-items-center justify-content-between gap-2">
      <div><div class="fw-medium">Suggest new categories</div><div class="text-secondary small">${esc(detail)}</div></div>
      <div class="btn-list">${viewBtn}${goBtn}${expandBtn}</div>
    </div>`;
  }

  return `${noticeHtml}${errHtml}<div class="card mb-3"><div class="card-header"><h3 class="card-title mb-0">Categorize items</h3></div><div class="card-body">
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
      <div><span class="fw-medium">${esc(o.uncategorized)} ${o.uncategorized === 1 ? 'item has' : 'items have'} no category</span><div class="text-secondary small">Runs at once up to $1 (within today's budget); larger runs wait in To confirm.</div></div>
      <div class="btn-list">${recatBtn}${lowBtn}${allBtn}</div>
    </div>
    ${suggestRow}
  </div></div>`;
}

/** Run progress card shown on /config/categories when a re-categorize run exists. */
export function recatProgressCard(st: RecatStatus, form: () => string): string {
  const states = ['held', 'ready', 'running', 'done', 'dropped', 'failed'] as const;
  const counts = states.map(k => `<span class="badge bg-secondary-lt">${k}: ${esc(st.jobs?.[k] ?? 0)}</span>`).join(' ');
  const active = st.state === 'waiting' || st.state === 'confirmed';
  const confirmBtn = st.state === 'waiting'
    ? `<form method=post action="/confirm" class="memex-inline">${hidden(form())}<input type=hidden name=estimate value="${st.run}"><input type=hidden name=yes value="true"><input type=hidden name=back value="/config/categories"><button class="btn btn-primary btn-sm">Confirm ${esc(fmtUsd(st.cost_usd))}</button></form>` +
      `<a href="/confirm" class="btn btn-outline-secondary btn-sm">To confirm</a>`
    : '';
  const stopBtn = active
    ? `<form method=post action="/config/categories/recatstop" class="memex-inline">${hidden(form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-danger btn-sm">Stop</button></form>`
    : '';
  return `<div class="card mb-3"><div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
    <div class="d-flex flex-wrap align-items-center gap-2"><h3 class="card-title mb-0">Re-categorize run #${esc(st.run)}</h3><span class="badge bg-azure-lt">${esc(st.scope)}</span>${stateBadge(st.state)}</div>
    <div class="btn-list"><a href="/config/categories" class="btn btn-outline-secondary btn-sm">Refresh</a>${confirmBtn}${stopBtn}</div>
  </div><div class="card-body">
    <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
      <div class="small text-secondary">${esc(st.items)} item${st.items === 1 ? '' : 's'} · spend <strong>${esc(fmtUsd(st.spent_usd))}</strong> / ceiling <strong>${esc(fmtUsd(st.cost_usd))}</strong></div>
    </div>
    <div class="d-flex flex-wrap gap-1">${counts}</div>
  </div></div>`;
}

/** Category proposals review page (/config/categories/suggest). */
export function proposalsView(
  pr: ProposalsData | null,
  form: () => string,
  o: { suggest?: SuggestSummary | null; expandSuggest?: SuggestSummary | null; apply?: ApplyResult | null; error?: string } = {},
): string {
  const errBanner = o.error ? `<div class="alert alert-danger mb-3" role="alert">${esc(o.error)}</div>` : '';
  const backLink = `<div class="mb-3"><a href="/config/categories" class="btn btn-outline-secondary btn-sm">← Back to categories</a></div>`;

  let applyBanner = '';
  if (o.apply) {
    const a = o.apply;
    const parts: string[] = [];
    if (a.added.length) parts.push(`Added: ${a.added.join(', ')}`);
    if (a.renamed.length) parts.push(`Renamed/merged: ${a.renamed.join(', ')}`);
    const nextCost = a.next?.cost_label || (a.next ? upTo(a.next.cost_usd) : '');
    const nextBtn = a.next && a.next.items > 0
      ? `<form method=post action="/config/categories/recategorize" class="memex-inline">${hidden(form())}<input type=hidden name=scope value="uncategorized"><button class="btn btn-primary btn-sm">Re-categorize ${esc(a.next.items)} uncategorized (${esc(nextCost)})</button></form>`
      : '';
    const splitBtns = (a.split_offers ?? []).filter(so => so.items > 0).map(so => {
      const cat = so.recategorize.replace(/^category:/, '');
      const cost = so.cost_label || upTo(so.cost_usd);
      return `<form method=post action="/config/categories/recategorize" class="memex-inline">${hidden(form())}<input type=hidden name=category value="${esc(cat)}"><button class="btn btn-primary btn-sm">Re-categorize ${esc(so.items)} ${esc(cat)} (${esc(cost)})</button></form>`;
    }).join('');
    const offersWrap = (nextBtn || splitBtns) ? `<div class="btn-list mt-2">${nextBtn}${splitBtns}</div>` : '';
    applyBanner = `<div class="alert alert-success mb-3" role="alert"><h4 class="alert-title">Proposals applied</h4><p class="mb-1">${esc(parts.join(' · ') || 'Updated.')}</p>${offersWrap}</div>`;
  }

  if (!pr) {
    const s = o.suggest;
    const exp = o.expandSuggest;
    const goBtn = s
      ? `<form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="go"><button class="btn btn-primary btn-sm memex-icon-btn"${s.selected === 0 ? ' disabled' : ''}>${icon('flask')}Suggest categories (${esc(s.cost_label || upTo(s.cost_usd))})</button></form>`
      : '';
    const expBtn = exp && (exp.over_share?.length || exp.selected > 0)
      ? `<form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="go"><input type=hidden name=mode value="expand"><button class="btn btn-outline-primary btn-sm memex-icon-btn"${exp.selected === 0 ? ' disabled' : ''}>${icon('flask')}Suggest splits (${esc(exp.cost_label || upTo(exp.cost_usd))})</button></form>`
      : '';
    const info = s
      ? `${s.uncategorized} uncategorized, ${s.low} low-confidence, ${s.selected} summarized item${s.selected === 1 ? '' : 's'} ready.`
      : 'No category proposals yet.';
    return `${backLink}${errBanner}${applyBanner}<div class="card"><div class="card-body"><p class="text-secondary mb-3">${esc(info)}</p><div class="btn-list">${goBtn}${expBtn}</div></div></div>`;
  }

  const droppedHtml = pr.dropped.length
    ? `<div class="alert alert-warning mb-3" role="alert"><h4 class="alert-title">Dropped by validation</h4><ul class="mb-0">${pr.dropped.map(d => `<li>${esc(d)}</li>`).join('')}</ul></div>`
    : '';

  const acceptedCount = [...pr.proposals, ...pr.renames, ...(pr.splits ?? [])].filter(x => x.state === 'accepted').length;
  const applyBar = acceptedCount > 0
    ? `<div class="card mb-3"><div class="card-body d-flex flex-wrap align-items-center justify-content-between gap-2">
        <span><strong>${acceptedCount}</strong> accepted proposal${acceptedCount === 1 ? '' : 's'} ready to apply to the stored category list.</span>
        <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="apply"><button class="btn btn-primary btn-sm">Apply accepted</button></form>
      </div></div>`
    : '';

  const proposalRows = pr.proposals.map(p => {
    const examples = p.examples.length
      ? `<div class="small text-secondary mt-1">Examples: ${p.examples.map(id => `<a href="/item/${esc(id)}">#${esc(id)}</a>`).join(', ')}</div>`
      : '';
    const est = p.estimated_count !== null ? `<span class="badge bg-secondary-lt">~${esc(p.estimated_count)} items</span>` : '';
    const controls = p.state === 'applied' ? '' : `<div class="mt-2 d-flex flex-wrap align-items-end gap-2">
      <form method=post action="/config/categories/suggest" class="d-flex flex-wrap align-items-end gap-2 flex-grow-1">${hidden(form())}
        <input type=hidden name=action value="accept"><input type=hidden name=id value="${esc(p.id)}">
        <div><label class="form-label form-label-sm mb-1" for="pn-${esc(p.id)}">Name</label><input id="pn-${esc(p.id)}" name=name class="form-control form-control-sm" value="${esc(p.name)}" maxlength="40" required></div>
        <div class="flex-grow-1"><label class="form-label form-label-sm mb-1" for="pd-${esc(p.id)}">Description</label><input id="pd-${esc(p.id)}" name=description class="form-control form-control-sm" value="${esc(p.description)}" maxlength="200" required></div>
        <button class="btn btn-success btn-sm">Accept</button>
      </form>
      <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="reject"><input type=hidden name=id value="${esc(p.id)}"><button class="btn btn-outline-secondary btn-sm">Reject</button></form>
    </div>`;
    return `<div class="list-group-item">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div class="d-flex flex-wrap align-items-center gap-2"><strong>${esc(p.name)}</strong>${est}${stateBadge(p.state)}</div>
        <span class="text-secondary small">${esc(p.id)}</span>
      </div>
      <div class="mt-1">${esc(p.description)}</div>
      ${examples}${controls}
    </div>`;
  }).join('');

  const renameRows = pr.renames.length ? `<div class="card mb-3"><div class="card-header"><h3 class="card-title mb-0">Suggested renames &amp; merges</h3></div><div class="list-group list-group-flush">${pr.renames.map(r => {
    const controls = r.state === 'applied' ? '' : `<div class="btn-list">
      <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="accept"><input type=hidden name=id value="${esc(r.id)}"><button class="btn btn-success btn-sm">Accept</button></form>
      <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="reject"><input type=hidden name=id value="${esc(r.id)}"><button class="btn btn-outline-secondary btn-sm">Reject</button></form>
    </div>`;
    return `<div class="list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2">
      <div class="d-flex flex-wrap align-items-center gap-2"><span class="badge bg-azure-lt">${esc(r.kind)}</span><strong>${esc(r.from.join(' + '))}</strong> → <strong>${esc(r.to)}</strong>${stateBadge(r.state)}</div>
      ${controls}
    </div>`;
  }).join('')}</div></div>` : '';

  const splitRows = (pr.splits ?? []).length ? `<div class="card mb-3"><div class="card-header"><h3 class="card-title mb-0">Suggested splits</h3></div><div class="list-group list-group-flush">${(pr.splits ?? []).map(sp => {
    const controls = sp.state === 'applied' ? '' : `<div class="btn-list">
      <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="accept"><input type=hidden name=id value="${esc(sp.id)}"><button class="btn btn-success btn-sm">Accept</button></form>
      <form method=post action="/config/categories/suggest" class="memex-inline">${hidden(form())}<input type=hidden name=action value="reject"><input type=hidden name=id value="${esc(sp.id)}"><button class="btn btn-outline-secondary btn-sm">Reject</button></form>
    </div>`;
    const parts = sp.into.map(p => `<li><strong>${esc(p.name)}</strong>: ${esc(p.description)}</li>`).join('');
    return `<div class="list-group-item">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div class="d-flex flex-wrap align-items-center gap-2"><span class="badge bg-azure-lt">split</span><strong>${esc(sp.category)}</strong> → ${esc(sp.into.map(p => p.name).join(', '))}${stateBadge(sp.state)}</div>
        ${controls}
      </div>
      <ul class="mb-0 mt-2 small">${parts}</ul>
    </div>`;
  }).join('')}</div></div>` : '';

  return `${backLink}${errBanner}${applyBanner}${droppedHtml}${applyBar}
    <div class="card mb-3"><div class="card-header d-flex flex-wrap align-items-center justify-content-between gap-2">
      <h3 class="card-title mb-0">Proposed categories (${pr.proposals.length})</h3>
      <span class="text-secondary small">${esc(pr.sent.length)} items · ${esc(pr.model)} · ${esc(fmtUsd(pr.cost_usd))}</span>
    </div>${proposalRows ? `<div class="list-group list-group-flush">${proposalRows}</div>` : '<div class="card-body text-secondary">No usable proposals.</div>'}</div>
    ${splitRows}${renameRows}`;
}

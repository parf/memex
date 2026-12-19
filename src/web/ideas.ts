// M36 (web): idea chips, + Idea item control, /ideas directory, /ideas/:id detail + edits,
// and /ideas/suggestions ("Suggested documents"). Zero inline styles or scripts (strict CSP).
import { esc } from './rss.js';
import { icon } from './icons.js';
import { TIME_SCOPES, scopeInfo, type TimeScope } from '../core/scope.js';
import { MAX_NAME, MAX_MEANING, MAX_QUOTE } from '../core/ideas.js';
import type { IdeaBrief, IdeaDocument, IdeaOps, IdeaPeriod, IdeaProposal, IdeaRunBusy, IdeaRunStatus, IdeaSuggestion } from '../core/ideas-api.js';

export interface IdeaChipItem { id: number; name: string }
export interface AddIdeaDraft { name?: string; existing_id?: string; quote?: string; meaning?: string }

const hidden = (tok: string) => `<input type=hidden name=_f value="${esc(tok)}">`;

/**
 * Render idea chips (visibly distinct from #tag pills via bulb icon + outline shape, same height as tags).
 * Renders nothing when empty. Feed cards pass max=3 + itemHref for "+N".
 */
export function ideaChips(
  ideas: readonly IdeaChipItem[] | undefined | null,
  opts: { max?: number; itemHref?: string; linkToIdeaPage?: boolean } = {},
): string {
  if (!ideas || !ideas.length) return '';
  const max = opts.max ?? ideas.length;
  const shown = ideas.slice(0, max);
  const rest = ideas.length - shown.length;
  const chips = shown.map(i => {
    const href = opts.linkToIdeaPage ? `/ideas/${i.id}` : `/?idea=${i.id}&since=all`;
    return `<a href="${href}" class="mmx-idea-chip" title="${esc(i.name)}">${icon('bulb')}<span>${esc(i.name)}</span></a>`;
  }).join('');
  const more = rest > 0 && opts.itemHref
    ? `<a href="${esc(opts.itemHref)}" class="mmx-idea-chip mmx-idea-more" aria-label="${rest} more ideas">+${rest}</a>`
    : rest > 0 ? `<span class="mmx-idea-chip mmx-idea-more">+${rest}</span>` : '';
  return chips + more;
}

/** "+ Idea" control on /item/:id: captures browser selection into Quote, creates or attaches an idea. */
export function addIdeaControl(
  itemId: number,
  form: () => string,
  existingIdeas: readonly IdeaBrief[] = [],
  draft?: AddIdeaDraft | null,
): string {
  const selId = draft?.existing_id ?? '';
  const opts = existingIdeas.map(i => `<option value="${i.id}"${selId === String(i.id) ? ' selected' : ''}>${esc(i.name)}</option>`).join('');
  const existingField = existingIdeas.length
    ? `<div><label class="form-label small mb-1" for="mmx-idea-existing">Or add to existing idea</label><select id="mmx-idea-existing" name="existing_id" class="form-select form-select-sm"><option value="">(Create new above)</option>${opts}</select></div>`
    : '';
  return `<details class="mmx-more-menu d-inline-block" data-mmx-idea-add${draft ? ' open' : ''}>` +
    `<summary class="btn btn-outline-secondary btn-sm memex-icon-btn" data-mmx-idea-open>${icon('bulb')}+ Idea</summary>` +
    `<div class="dropdown-menu dropdown-menu-start mmx-more-dropdown mmx-idea-pop p-3">` +
      `<form method=post action="/item/${itemId}/idea" class="d-flex flex-column gap-2">` +
        `${hidden(form())}` +
        `<div><label class="form-label small mb-1" for="mmx-idea-name">New idea name</label><input id="mmx-idea-name" name="name" class="form-control form-control-sm" maxlength="${MAX_NAME}" value="${esc(draft?.name ?? '')}" placeholder="e.g. persistent agent memory"></div>` +
        `${existingField}` +
        `<div><label class="form-label small mb-1" for="mmx-idea-quote">Quote (optional)</label><input id="mmx-idea-quote" name="quote" class="form-control form-control-sm" maxlength="${MAX_QUOTE}" value="${esc(draft?.quote ?? '')}" placeholder="Selected text fills here" data-mmx-idea-quote></div>` +
        `<div><label class="form-label small mb-1" for="mmx-idea-meaning">Meaning (optional)</label><input id="mmx-idea-meaning" name="meaning" class="form-control form-control-sm" maxlength="${MAX_MEANING}" value="${esc(draft?.meaning ?? '')}" placeholder="One-sentence meaning"></div>` +
        `<button class="btn btn-primary btn-sm">Save idea</button>` +
      `</form>` +
    `</div></details>`;
}

function withParams(url: URL, basePath: string, updates: Record<string, string | null>): string {
  const q = new URLSearchParams(url.searchParams);
  q.delete('page');
  for (const [k, v] of Object.entries(updates)) {
    if (v === null) q.delete(k); else q.set(k, v);
  }
  const s = q.toString();
  return s ? `${basePath}?${s}` : basePath;
}

function periodDropdown(url: URL, basePath: string, param: string, active: IdeaPeriod, defaultPeriod: IdeaPeriod, ariaLabel: string): string {
  const info = scopeInfo(active as TimeScope);
  const btnLabel = active === 'all' ? 'All time' : info.label;
  const items = TIME_SCOPES.map(s => {
    const on = s.key === active;
    const href = withParams(url, basePath, { [param]: s.key === defaultPeriod ? null : s.key });
    return `<a href="${esc(href)}" class="dropdown-item d-flex align-items-center justify-content-between${on ? ' active' : ''}"${on ? ' aria-current="true"' : ''}><span>${esc(s.key === 'all' ? 'All time' : s.label)}</span><span class="text-secondary small">${esc(s.tip)}</span></a>`;
  }).join('');
  return `<details class="mmx-more-menu d-inline-block">` +
    `<summary class="btn btn-sm ${active !== defaultPeriod ? 'btn-primary' : 'btn-outline-secondary'} d-inline-flex align-items-center gap-1" aria-label="${esc(ariaLabel)}">${esc(btnLabel)} ▾</summary>` +
    `<div class="dropdown-menu dropdown-menu-end mmx-more-dropdown">${items}</div></details>`;
}

function addedDateCell(iso: string | null): string {
  if (!iso) return '<span class="text-secondary">—</span>';
  const day = String(iso).slice(0, 10);
  return `<time datetime="${esc(iso)}" title="${esc(iso)}">${esc(day)}</time>`;
}

export interface IdeasDirectoryOpts {
  period: IdeaPeriod;
  sort: 'count' | 'name' | 'newest';
  state: 'final' | 'archived';
  tab?: 'ideas' | 'suggested' | 'archived';
  pager: (pos: 'top' | 'bottom') => string;
  pageSize: number;
  suggestionsCount?: number;
  proposalsCount?: number;
  proposalsHtml?: string;
  suggestionsHtml?: string;
  runStatus?: IdeaRunStatus | IdeaRunBusy | null;
  doneRunNotice?: string | null;
  form?: () => string;
}

/** `/ideas` directory page: tabs (Ideas / Suggested / Archived), Waiting for you proposals first, then accepted ideas. */
export function ideasDirectoryView(url: URL, data: IdeaOps['ideas']['answer'], o: IdeasDirectoryOpts): string {
  const tab: 'ideas' | 'suggested' | 'archived' = o.tab ?? (o.state === 'archived' ? 'archived' : 'ideas');
  const sortBtns = (['count', 'name', 'newest'] as const).map(s => {
    const label = s === 'count' ? 'Count' : s === 'name' ? 'Name' : 'Newest';
    const active = o.sort === s;
    const href = withParams(url, '/ideas', { sort: s === 'count' ? null : s, tab: null });
    return `<a href="${esc(href)}" class="btn ${active ? 'btn-primary' : 'btn-outline-secondary'}"${active ? ' aria-current="true"' : ''}>${label}</a>`;
  }).join('');

  const periodCtrl = periodDropdown(url, '/ideas', 'since', o.period, 'all', 'Period for idea counts');
  const hasFilter = o.period !== 'all' || o.sort !== 'count';
  const proposalsCount = o.proposalsCount ?? 0;
  const suggestionsCount = o.suggestionsCount ?? 0;
  const waitingTotal = proposalsCount + suggestionsCount;

  const rs = o.runStatus ?? null;
  const isWaiting = rs?.state === 'waiting';
  const isRunning = rs?.state === 'confirmed';
  const isBusy = rs?.state === 'busy';
  const isFailed = rs?.state === 'failed' && !(rs as IdeaRunStatus).finished_at;
  const isCapped = rs?.state === 'capped' && !(rs as IdeaRunStatus).finished_at;
  const hasStoppedWork = (st: IdeaRunStatus) =>
    Number(st.spent_usd ?? 0) > 0 || (st.documents?.topics?.done ?? 0) > 0 || (st.documents?.checking?.done ?? 0) > 0;
  const isStopped = rs?.state === 'stopped' && !(rs as IdeaRunStatus).finished_at && hasStoppedWork(rs as IdeaRunStatus);
  const findBtn = (primary = false) => o.form && !isWaiting && !isRunning && !isBusy && !isFailed && !isCapped && !isStopped
    ? `<form method=post action="/ideas/suggest" class="memex-inline">${hidden(o.form())}<button class="btn ${primary ? 'btn-primary' : 'btn-outline-secondary'} btn-sm">Find new ideas</button></form>`
    : '';

  const docsLeft = (st: IdeaRunStatus) => {
    const t = st.documents?.topics?.open ?? 0;
    const c = st.documents?.checking?.open ?? 0;
    return st.phase === 'topics' ? t : st.phase === 'checking' ? c : Math.max(t, c);
  };

  let runBanner = '';
  if (o.form && isWaiting && rs) {
    const st = rs as IdeaRunStatus;
    const res = st.resumes ? ' (resumes)' : '';
    runBanner = `<div class="card mb-3"><div class="card-body py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small">
      <div><strong>Suggest ideas${res}:</strong> ${st.items} ${st.items === 1 ? 'document' : 'documents'} · ${esc(st.cost_label)}</div>
      <div class="d-flex align-items-center gap-2">
        <form method=post action="/ideas/suggest/go" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-primary btn-sm">Start</button></form>
        <form method=post action="/ideas/suggest/stop" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-secondary btn-sm">Cancel</button></form>
      </div>
    </div></div>`;
  } else if (o.form && isRunning && rs) {
    const st = rs as IdeaRunStatus;
    const t = st.documents.topics;
    const c = st.documents.checking;
    const tFail = t.failed > 0 ? ` (${t.failed} failed)` : '';
    const cFail = c.failed > 0 ? ` (${c.failed} failed)` : '';
    const spent = Number(st.spent_usd ?? 0).toFixed(4);
    runBanner = `<div class="card mb-3"><div class="card-body py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small">
      <div><strong>Suggesting ideas</strong> (${esc(st.phase ?? 'starting')}) · topics ${t.done}/${t.done + t.open}${tFail} · checking ${c.done}/${c.done + c.open}${cFail} · ${spent} USD</div>
      <div class="d-flex align-items-center gap-2">
        <a href="/ideas" class="btn btn-outline-secondary btn-sm">Refresh</a>
        <form method=post action="/ideas/suggest/stop" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-danger btn-sm">Stop</button></form>
      </div>
    </div></div>`;
  } else if (o.form && isFailed && rs) {
    const st = rs as IdeaRunStatus;
    const detail = st.error ? `: ${esc(st.error)}` : '';
    const where = st.phase ? ` at ${esc(st.phase)}` : '';
    runBanner = `<div class="alert alert-danger py-2 mb-3 small d-flex flex-wrap align-items-center justify-content-between gap-2" role="alert">
      <div><strong>Suggest ideas failed${where}</strong>${detail}</div>
      <div class="d-flex align-items-center gap-2">
        <form method=post action="/ideas/suggest" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-danger btn-sm">Continue</button></form>
        <form method=post action="/ideas/suggest/stop" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-secondary btn-sm">Discard</button></form>
      </div>
    </div>`;
  } else if (o.form && isCapped && rs) {
    const st = rs as IdeaRunStatus;
    const left = docsLeft(st);
    runBanner = `<div class="card mb-3"><div class="card-body py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small">
      <div><strong>Stopped at the limit of ${esc(st.cost_label)}</strong>, ${left} ${left === 1 ? 'document' : 'documents'} left</div>
      <div class="d-flex align-items-center gap-2">
        <form method=post action="/ideas/suggest" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-primary btn-sm">Continue</button></form>
        <form method=post action="/ideas/suggest/stop" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-secondary btn-sm">Discard</button></form>
      </div>
    </div></div>`;
  } else if (o.form && isStopped && rs) {
    const st = rs as IdeaRunStatus;
    const left = docsLeft(st);
    const leftTxt = left > 0 ? `, ${left} ${left === 1 ? 'document' : 'documents'} left` : '';
    runBanner = `<div class="card mb-3"><div class="card-body py-2 d-flex flex-wrap align-items-center justify-content-between gap-2 small">
      <div><strong>Suggest ideas stopped</strong>${leftTxt}</div>
      <div class="d-flex align-items-center gap-2">
        <form method=post action="/ideas/suggest" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-primary btn-sm">Continue</button></form>
        <form method=post action="/ideas/suggest/stop" class="memex-inline">${hidden(o.form())}<input type=hidden name=run value="${st.run}"><button class="btn btn-outline-secondary btn-sm">Discard</button></form>
      </div>
    </div></div>`;
  } else if (isBusy) {
    runBanner = `<div class="alert alert-info py-2 mb-3 small" role="status">Another idea suggestion run is currently in progress.</div>`;
  } else if (o.doneRunNotice) {
    runBanner = `<div class="alert alert-info py-2 mb-3 small" role="status">${esc(o.doneRunNotice)}</div>`;
  }

  const showTabBadge = waitingTotal > 0 && !((tab === 'ideas' || tab === 'suggested') && Boolean(o.proposalsHtml));
  const waitingBadge = showTabBadge ? ` <span class="badge bg-warning-lt text-warning ms-1">${waitingTotal}</span>` : '';
  const tabsNav = `<ul class="nav nav-tabs mb-3" role="tablist">
    <li class="nav-item"><a href="/ideas" class="nav-link${tab === 'ideas' ? ' active' : ''}"${tab === 'ideas' ? ' aria-current="page"' : ''}>Saved</a></li>
    <li class="nav-item"><a href="/ideas?tab=suggested" class="nav-link${tab === 'suggested' ? ' active' : ''}"${tab === 'suggested' ? ' aria-current="page"' : ''}>Suggested${waitingBadge}</a></li>
    <li class="nav-item"><a href="/ideas?state=archived" class="nav-link${tab === 'archived' ? ' active' : ''}"${tab === 'archived' ? ' aria-current="page"' : ''}>Archived</a></li>
  </ul>`;

  if (tab === 'suggested') {
    const sugAction = findBtn(!waitingTotal);
    const sugBar = sugAction ? `<div class="d-flex justify-content-end mb-3">${sugAction}</div>` : '';
    if (!o.proposalsHtml && !o.suggestionsHtml) {
      return `${tabsNav}${runBanner}<div class="d-flex flex-wrap align-items-center gap-3 py-3"><span class="text-secondary">No suggested ideas or documents waiting for review.</span>${findBtn(true)}</div>`;
    }
    return `${tabsNav}${runBanner}${sugBar}${o.proposalsHtml ?? ''}${o.suggestionsHtml ?? ''}`;
  }

  const isPureEmpty = tab === 'ideas' && !data.ideas.length && !data.any_ideas && !proposalsCount && !suggestionsCount;
  if (isPureEmpty) {
    return `${tabsNav}${runBanner}<div class="d-flex flex-wrap align-items-center gap-3 py-3"><span class="text-secondary">No ideas yet.</span>${findBtn(true)}</div>`;
  }

  const controlsBar = `<div class="mmx-ideas-controls d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
    <div class="d-flex flex-wrap align-items-center gap-2">
      <div class="btn-group btn-group-sm" role="group" aria-label="Sort ideas">${sortBtns}</div>
      ${periodCtrl}
      ${hasFilter ? `<a href="${tab === 'archived' ? '/ideas?state=archived' : '/ideas'}" class="btn btn-outline-secondary btn-sm memex-icon-btn">${icon('x')}Reset</a>` : ''}
    </div>
    ${findBtn(false)}
  </div>`;

  const waitingSection = tab === 'ideas' ? `${o.proposalsHtml ?? ''}${!o.proposalsHtml && o.suggestionsHtml ? o.suggestionsHtml : (suggestionsCount > 0 && o.proposalsHtml ? `<div class="mb-3"><a href="/ideas/suggestions" class="btn btn-outline-secondary btn-sm">Suggested documents (${suggestionsCount})</a></div>` : '')}` : '';

  const multiPage = data.total > o.pageSize;
  const topPager = multiPage ? o.pager('top') : '';
  const bottomPager = multiPage ? o.pager('bottom') : '';

  if (!data.ideas.length) {
    const msg = o.state === 'archived'
      ? 'No archived ideas.'
      : o.period !== 'all' && data.any_ideas
        ? `No ideas with items added in ${esc(scopeInfo(o.period as TimeScope).phrase)}.`
        : 'No accepted ideas yet.';
    const back = o.period !== 'all' && data.any_ideas
      ? `<a href="/ideas" class="btn btn-outline-secondary btn-sm">Show all time</a>`
      : '';
    return `${tabsNav}${runBanner}${waitingSection}${controlsBar}<div class="d-flex flex-wrap align-items-center gap-3 py-2"><span class="text-secondary">${msg}</span>${back}</div>`;
  }

  const rows = data.ideas.map((x: IdeaBrief) => {
    const feedHref = `/?idea=${x.id}&since=${encodeURIComponent(o.period)}`;
    const parentTag = x.parent ? ` <a href="/ideas/${x.parent.id}" class="badge bg-secondary-lt text-secondary text-decoration-none ms-1">in ${esc(x.parent.name)}</a>` : '';
    const meaning = x.meaning ? `<div class="text-secondary small mt-1">${esc(x.meaning)}</div>` : '';
    const updatedIso = x.last_added ?? x.first_added;
    const dUpd = updatedIso ? String(updatedIso).slice(0, 10) : null;
    const mobileDates = dUpd
      ? `<div class="d-md-none text-secondary small mt-1">updated ${esc(dUpd)}</div>`
      : '';
    return `<tr>
      <td><div class="d-flex align-items-center flex-wrap gap-1"><a href="/ideas/${x.id}" class="fw-medium text-reset d-inline-flex align-items-center gap-1">${icon('bulb')}<span>${esc(x.name)}</span></a>${parentTag}</div>${meaning}${mobileDates}</td>
      <td class="text-end text-md-start"><a href="${esc(feedHref)}" class="badge bg-secondary-lt text-reset text-decoration-none">${x.count}</a></td>
      <td class="d-none d-md-table-cell small text-nowrap">${addedDateCell(updatedIso)}</td>
    </tr>`;
  }).join('');

  return `${tabsNav}${runBanner}${waitingSection}${controlsBar}${topPager}<div class="card"><div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>Idea</th><th class="text-end text-md-start">Items</th><th class="d-none d-md-table-cell">Updated</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div></div>${bottomPager}`;
}

export interface IdeaDetailOpts {
  period: IdeaPeriod;
  pager: (pos: 'top' | 'bottom') => string;
  pageSize: number;
  kindIcon: (kind: string) => string;
  form: () => string;
  allIdeas: readonly IdeaBrief[];
  suggestionsCount?: number;
}

/** `/ideas/:id` detail page: documents with quotes + collapsible edit forms; joined idea shows only Joined into + Undo join. */
export function ideaDetailView(url: URL, data: IdeaOps['get']['answer'], o: IdeaDetailOpts): string {
  const { idea, documents } = data;

  // Joined idea: show only "Joined into <name>" and "Undo join", no edit forms
  if (idea.merged_into) {
    return `<div class="mb-3"><a href="/ideas" class="text-secondary small text-decoration-none">← All ideas</a></div>
    <div class="card"><div class="card-body">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-3">
        <div>
          <h2 class="h3 mb-1 d-inline-flex align-items-center gap-2">${icon('bulb')}<span>${esc(idea.name)}</span></h2>
          <p class="text-secondary mb-0">Joined into <a href="/ideas/${idea.merged_into.id}" class="fw-medium">${esc(idea.merged_into.name)}</a>.</p>
        </div>
        <form method=post action="/ideas/${idea.id}/unjoin" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-primary btn-sm">Undo join</button></form>
      </div>
    </div></div>`;
  }

  const isArchived = idea.state === 'archived';
  const periodCtrl = periodDropdown(url, `/ideas/${idea.id}`, 'since', o.period, 'all', 'Period for documents');
  const feedHref = `/?idea=${idea.id}&since=${encodeURIComponent(o.period)}`;
  const parentLine = idea.parent ? `<span class="text-secondary small">in <a href="/ideas/${idea.parent.id}">${esc(idea.parent.name)}</a></span>` : '';
  const archBadge = isArchived ? '<span class="badge bg-secondary text-secondary-fg">Archived</span>' : '';
  const meaningHtml = idea.meaning ? `<p class="mb-2">${esc(idea.meaning)}</p>` : '';
  const otherNamesHtml = idea.other_names.length
    ? `<div class="text-secondary small mb-2 d-flex flex-wrap align-items-center gap-1"><span>Also known as:</span>${idea.other_names.map(n =>
        `<span class="badge bg-secondary-lt text-reset">${esc(n)}</span>`,
      ).join('')}</div>`
    : '';
  const childrenHtml = idea.children.length
    ? `<div class="text-secondary small mb-2">Includes: ${idea.children.map(c => `<a href="/ideas/${c.id}" class="mmx-idea-chip me-1">${icon('bulb')}<span>${esc(c.name)}</span></a>`).join('')}</div>`
    : '';
  const joinedHtml = idea.joined.length
    ? `<div class="text-secondary small mb-2 d-flex flex-wrap align-items-center gap-1"><span>Joined:</span>${idea.joined.map(j =>
        `<a href="/ideas/${j.id}" class="badge bg-secondary-lt text-reset text-decoration-none">${esc(j.name)}</a>`,
      ).join('')}</div>`
    : '';

  // Eligible targets for Nest (top-level ideas, not self, only when this idea has no children) and Join (not self/parent/child)
  const childIds = new Set(idea.children.map(c => c.id));
  const nestTargets = idea.children.length === 0
    ? o.allIdeas.filter(x => x.id !== idea.id && !x.parent && x.state === 'final')
    : [];
  const joinTargets = o.allIdeas.filter(x =>
    x.id !== idea.id && x.id !== idea.parent?.id && !childIds.has(x.id) && x.state === 'final' && !(x.parent && idea.children.length > 0),
  );

  const editOtherNamesHtml = idea.other_names.length
    ? `<div class="d-flex flex-wrap align-items-center gap-2 small"><span class="text-secondary">Remove other name:</span>${idea.other_names.map(n =>
        `<form method=post action="/ideas/${idea.id}/remove-name" class="memex-inline d-inline-flex align-items-center">${hidden(o.form())}<input type=hidden name=name value="${esc(n)}"><span class="badge bg-secondary-lt text-reset">${esc(n)} <button class="btn btn-link btn-sm p-0 ms-1 text-danger" title="Remove other name" aria-label="Remove ${esc(n)}">×</button></span></form>`,
      ).join('')}</div>`
    : '';
  const editJoinedHtml = idea.joined.length
    ? `<div class="d-flex flex-wrap align-items-center gap-2 small"><span class="text-secondary">Joined ideas:</span>${idea.joined.map(j =>
        `<span class="d-inline-flex align-items-center gap-1"><span class="badge bg-secondary-lt text-reset">${esc(j.name)}</span><form method=post action="/ideas/${j.id}/unjoin" class="memex-inline">${hidden(o.form())}<input type=hidden name=back value="/ideas/${idea.id}"><button class="btn btn-link btn-sm p-0 text-secondary">undo</button></form></span>`,
      ).join(' ')}</div>`
    : '';

  const editPanel = isArchived
    ? `<div class="mt-2"><form method=post action="/ideas/${idea.id}/unarchive" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-primary btn-sm">Unarchive</button></form></div>`
    : `<details class="mt-2"><summary class="btn btn-outline-secondary btn-sm">Edit idea…</summary>
    <div class="border-top mt-3 pt-3 d-flex flex-column gap-3">
      <form method=post action="/ideas/${idea.id}/rename" class="d-flex flex-wrap align-items-center gap-2">
        ${hidden(o.form())}
        <label class="form-label mb-0 small text-secondary" for="idea-rename">Rename</label>
        <input id="idea-rename" name=name class="form-control form-control-sm w-auto" value="${esc(idea.name)}" required maxlength="${MAX_NAME}">
        <label class="form-check form-check-inline mb-0 small"><input class="form-check-input" type=checkbox name=keep_old value=yes checked><span class="form-check-label">Keep old name</span></label>
        <button class="btn btn-outline-primary btn-sm">Rename</button>
      </form>
      <form method=post action="/ideas/${idea.id}/add-name" class="d-flex flex-wrap align-items-center gap-2">
        ${hidden(o.form())}
        <label class="form-label mb-0 small text-secondary" for="idea-other-name">Other name</label>
        <input id="idea-other-name" name=name class="form-control form-control-sm w-auto" placeholder="Add alias…" required maxlength="${MAX_NAME}">
        <button class="btn btn-outline-primary btn-sm">Add</button>
      </form>
      ${editOtherNamesHtml}
      <form method=post action="/ideas/${idea.id}/meaning" class="d-flex flex-wrap align-items-center gap-2">
        ${hidden(o.form())}
        <label class="form-label mb-0 small text-secondary" for="idea-meaning">Meaning</label>
        <input id="idea-meaning" name=meaning class="form-control form-control-sm flex-grow-1" value="${esc(idea.meaning ?? '')}" placeholder="One-sentence meaning (leave blank to clear)" maxlength="${MAX_MEANING}">
        <button class="btn btn-outline-primary btn-sm">Save</button>
      </form>
      ${idea.children.length === 0 ? `<form method=post action="/ideas/${idea.id}/nest" class="d-flex flex-wrap align-items-center gap-2">
        ${hidden(o.form())}
        <label class="form-label mb-0 small text-secondary" for="idea-nest">Nest under</label>
        <select id="idea-nest" name=parent class="form-select form-select-sm w-auto">
          <option value=""${!idea.parent ? ' selected' : ''}>(Top level)</option>
          ${nestTargets.map(t => `<option value="${t.id}"${idea.parent?.id === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
        </select>
        <button class="btn btn-outline-primary btn-sm">Set</button>
      </form>` : ''}
      ${joinTargets.length ? `<form method=post action="/ideas/${idea.id}/join" class="d-flex flex-wrap align-items-center gap-2">
        ${hidden(o.form())}
        <label class="form-label mb-0 small text-secondary" for="idea-join">Join into</label>
        <select id="idea-join" name=into class="form-select form-select-sm w-auto">
          ${joinTargets.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}
        </select>
        <button class="btn btn-outline-warning btn-sm">Join</button>
      </form>` : ''}
      ${editJoinedHtml}
      <div>
        <form method=post action="/ideas/${idea.id}/archive" class="memex-inline">
          ${hidden(o.form())}
          <button class="btn btn-outline-danger btn-sm">Archive idea</button>
        </form>
      </div>
    </div>
  </details>`;

  const datesLine = (idea.first_added || idea.last_added)
    ? ` · added ${idea.first_added ? esc(String(idea.first_added).slice(0, 10)) : ''}${idea.last_added && String(idea.last_added).slice(0, 10) !== String(idea.first_added ?? '').slice(0, 10) ? `..${esc(String(idea.last_added).slice(0, 10))}` : ''}`
    : '';
  const sugBtn = !isArchived && o.suggestionsCount && o.suggestionsCount > 0
    ? `<a href="/ideas/suggestions?idea=${idea.id}" class="btn btn-outline-primary btn-sm">Suggested documents (${o.suggestionsCount})</a>`
    : '';
  const findBtn = !isArchived
    ? `<form method=post action="/ideas/${idea.id}/match" class="memex-inline">${hidden(o.form())}<button class="btn btn-outline-secondary btn-sm">Find documents</button></form>`
    : '';

  const header = `<div class="mb-2"><a href="/ideas" class="text-secondary small text-decoration-none">← All ideas</a></div>
  <div class="card mb-3"><div class="card-body">
    <div class="d-flex flex-wrap align-items-start justify-content-between gap-2 mb-2">
      <div>
        <div class="d-flex flex-wrap align-items-center gap-2">
          <h2 class="h3 mb-0 d-inline-flex align-items-center gap-2">${icon('bulb')}<span>${esc(idea.name)}</span></h2>
          ${parentLine}${archBadge}
        </div>
        <div class="text-secondary small mt-1">${idea.count} ${idea.count === 1 ? 'document' : 'documents'}${datesLine}</div>
      </div>
      <div class="d-flex flex-wrap align-items-center gap-2">
        ${periodCtrl}
        ${sugBtn}
        ${findBtn}
        <a href="${esc(feedHref)}" class="btn btn-outline-primary btn-sm">View in feed →</a>
      </div>
    </div>
    ${meaningHtml}${otherNamesHtml}${childrenHtml}${joinedHtml}${editPanel}
  </div></div>`;

  const multiPage = idea.count > o.pageSize;
  const topPager = multiPage ? o.pager('top') : '';
  const bottomPager = multiPage ? o.pager('bottom') : '';

  if (!documents.length) {
    const emptyMsg = o.period !== 'all'
      ? `No documents added in ${esc(scopeInfo(o.period as TimeScope).phrase)}.`
      : 'No documents attached yet.';
    const resetLink = o.period !== 'all' ? ` <a href="/ideas/${idea.id}">Show all time</a>` : '';
    return `${header}<div class="card"><div class="card-body text-center text-secondary py-4">${emptyMsg}${resetLink}</div></div>`;
  }

  const docRows = documents.map((d: IdeaDocument) => {
    const titleHtml = d.title !== null
      ? `<a href="/item/${d.item}" class="fw-medium text-reset">${esc(d.title)}</a>`
      : `<span class="text-secondary fst-italic">(held item)</span>`;
    const viaHtml = d.via
      ? `<a href="/ideas/${d.via.id}" class="badge bg-secondary-lt text-secondary text-decoration-none">via ${esc(d.via.name)}</a>`
      : '';
    const quoteHtml = d.quote
      ? `<blockquote class="mmx-idea-quote mb-0 mt-2">${esc(d.quote)}</blockquote>`
      : d.quote_changed
        ? `<div class="text-secondary small fst-italic mt-1">Quote no longer matches current text.</div>`
        : '';
    const removeTargetId = d.via?.kind === 'child' ? d.via.id : idea.id;
    const removeLabel = d.via?.kind === 'child' ? `Remove from ${d.via.name}` : 'Remove';
    const removeBtn = isArchived
      ? ''
      : `<form method=post action="/ideas/${removeTargetId}/remove-item" class="memex-inline">${hidden(o.form())}<input type=hidden name=item value="${d.item}"><input type=hidden name=back value="/ideas/${idea.id}"><button class="btn btn-ghost-secondary btn-sm">${esc(removeLabel)}</button></form>`;
    return `<div class="list-group-item">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div class="d-flex flex-wrap align-items-center gap-2">
          <span class="mmx-kind-icon text-secondary d-inline-flex align-items-center">${o.kindIcon(d.kind)}</span>
          ${titleHtml}
          <span class="text-secondary small">added <time datetime="${esc(d.created_at)}" title="${esc(d.created_at)}">${esc(String(d.created_at).slice(0, 10))}</time></span>
          ${viaHtml}
        </div>
        ${removeBtn}
      </div>
      ${quoteHtml}
    </div>`;
  }).join('');

  return `${header}${topPager}<div class="card"><div class="list-group list-group-flush">${docRows}</div></div>${bottomPager}`;
}

/** `/ideas/suggestions` ("Suggested documents"): best first, checkboxes with NOTHING ticked in advance. */
export function ideaSuggestionsCard(
  data: IdeaOps['suggestions']['answer'] | null | undefined,
  form: () => string,
  backUrl: string,
  filterIdea?: { id: number; name: string } | null,
): string {
  const list = data?.suggestions ?? [];
  const total = data?.total ?? 0;
  const nav = filterIdea
    ? `<div class="mb-2 d-flex flex-wrap align-items-center justify-content-between gap-2"><a href="/ideas/${filterIdea.id}" class="text-secondary small text-decoration-none">← ${esc(filterIdea.name)}</a><a href="/ideas/suggestions" class="text-secondary small text-decoration-none">Show all suggested documents</a></div>`
    : `<div class="mb-2"><a href="/ideas" class="text-secondary small text-decoration-none">← All ideas</a></div>`;
  const heading = filterIdea ? `Suggested documents for ${esc(filterIdea.name)}` : 'Suggested documents';
  if (!list.length) {
    return `${nav}<div class="card mb-3"><div class="card-header"><h3 class="card-title mb-0">${heading}</h3></div><div class="card-body text-secondary">No pending suggested documents.</div></div>`;
  }
  const rows = list.map((s: IdeaSuggestion) => {
    const val = `${s.idea.id}:${s.item}`;
    const titleHtml = s.title !== null
      ? `<a href="/item/${s.item}" class="fw-medium text-reset">${esc(s.title)}</a>`
      : `<span class="text-secondary fst-italic">(held item)</span>`;
    const quoteHtml = s.quote ? `<blockquote class="mmx-idea-quote mb-0 mt-1">${esc(s.quote)}</blockquote>` : '';
    const howLabel = s.how === 'name'
      ? 'has the name'
      : s.how === 'vector'
        ? 'similar'
        : s.how === 'model'
          ? 'read by the model'
          : s.how;
    return `<label class="list-group-item d-flex align-items-start gap-2 mb-0">
      <input class="form-check-input mt-1 flex-none" type=checkbox name=pair value="${esc(val)}">
      <div class="flex-grow-1 min-w-0">
        <div class="d-flex flex-wrap align-items-center gap-2">
          <a href="/ideas/${s.idea.id}" class="mmx-idea-chip">${icon('bulb')}<span>${esc(s.idea.name)}</span></a>
          ${titleHtml}
          <span class="badge bg-secondary-lt text-secondary">${esc(howLabel)}</span>
          <span class="text-secondary small">added ${esc(String(s.created_at).slice(0, 10))}</span>
        </div>
        ${quoteHtml}
      </div>
    </label>`;
  }).join('');

  const selectAllRow = `<label class="list-group-item d-flex align-items-center gap-2 mb-0 mmx-select-all" hidden>
      <input class="form-check-input mt-0 flex-none" type=checkbox data-mmx-select-all="pair">
      <span class="small text-secondary fw-medium">Select all</span>
    </label>`;

  return `${nav}<div class="card mb-3" id="idea-suggestions">
    <div class="card-header d-flex align-items-center justify-content-between">
      <h3 class="card-title mb-0">${heading} (${total})</h3>
    </div>
    <form method=post action="/ideas/suggestions">
      ${hidden(form())}
      <input type=hidden name=back value="${esc(backUrl)}">
      <div class="list-group list-group-flush">${selectAllRow}${rows}</div>
      <div class="card-footer d-flex flex-wrap align-items-center gap-2">
        <button name=action value=accept class="btn btn-primary btn-sm">Accept selected</button>
        <button name=action value=reject class="btn btn-outline-danger btn-sm">Reject selected</button>
      </div>
    </form>
  </div>`;
}

export interface IdeaReviewRowDraft {
  verdict: 'accept' | 'reject' | 'later';
  name: string;
  meaning: string;
  checkedDocs: Set<number>;
  into: string;
  parent: string;
  error?: string;
}

export interface IdeaReviewDraft {
  rows: Record<number, IdeaReviewRowDraft>;
}

/** `/ideas/review` ("Suggested ideas"): dense single-form review list for M37 proposals. */
export function ideaReviewView(
  data: IdeaOps['proposals']['answer'] | null | undefined,
  existingIdeas: readonly IdeaBrief[],
  form: () => string,
  draft?: IdeaReviewDraft | null,
  opts?: { backUrl?: string; pager?: (pos: 'top' | 'bottom') => string; pageSize?: number; embedded?: boolean; heading?: string; edgeCls?: string },
): string {
  const list = data?.proposals ?? [];
  const total = data?.total ?? list.length;
  const nav = opts?.embedded ? '' : `<div class="mb-2"><a href="/ideas" class="text-secondary small text-decoration-none">← All ideas</a></div>`;
  if (!list.length) {
    if (opts?.embedded) return '';
    return `${nav}<div class="card"><div class="card-header"><h3 class="card-title mb-0">Suggested ideas</h3></div><div class="card-body text-secondary">No suggested ideas waiting for review.</div></div>`;
  }

  const finalJoinTargets = existingIdeas.filter(x => x.state === 'final');
  const finalTopTargets = existingIdeas.filter(x => x.state === 'final' && !x.parent);
  const suggestedTopTargets = list.filter(x => !x.parent);

  const rowsHtml = list.map((p: IdeaProposal) => {
    const d = draft?.rows[p.id];
    const verdict = d?.verdict ?? 'later';
    const nameVal = d ? d.name : p.name;
    const meaningVal = d ? d.meaning : p.meaning;
    const checkedDocs = d ? d.checkedDocs : new Set(p.documents.map(doc => doc.item));
    const intoVal = d ? d.into : '';
    const parentVal = d ? d.parent : (p.parent ? String(p.parent.id) : '');
    const rowErr = d?.error;

    const isChild = p.parent?.state === 'suggested';
    const finalParentBadge = p.parent?.state === 'final'
      ? `<span class="badge bg-secondary-lt text-secondary">in ${esc(p.parent.name)}</span>`
      : '';
    const whyBadge = p.why === 'own-note'
      ? `<span class="badge bg-azure-lt text-azure">own note</span>`
      : '';
    const aliasSpan = p.other_names.length
      ? `<span class="text-secondary small">also: ${esc(p.other_names.join(', '))}</span>`
      : '';

    const docRows = p.documents.map(doc => {
      const checked = checkedDocs.has(doc.item);
      const titleHtml = doc.title !== null
        ? `<a href="/item/${doc.item}" class="fw-medium text-reset" target="_blank" rel="noopener">${esc(doc.title)}</a>`
        : `<span class="text-secondary fst-italic">(held item)</span>`;
      const ownTag = doc.own_note ? `<span class="badge bg-azure-lt text-azure">own note</span>` : '';
      const quoteHtml = doc.quote ? `<blockquote class="mmx-idea-quote mb-0 mt-1">${esc(doc.quote)}</blockquote>` : '';
      return `<label class="mmx-prop-doc">
        <input class="form-check-input mt-1 flex-none" type=checkbox name="doc_${p.id}" value="${doc.item}"${checked ? ' checked' : ''}>
        <div class="flex-grow-1 min-w-0">
          <div class="d-flex flex-wrap align-items-center gap-2 small">
            ${titleHtml}
            <span class="text-secondary">${esc(String(doc.created_at).slice(0, 10))}</span>
            ${ownTag}
          </div>
          ${quoteHtml}
        </div>
      </label>`;
    }).join('');

    const joinOpts = finalJoinTargets
      .map(t => `<option value="${t.id}"${intoVal === String(t.id) ? ' selected' : ''}>${esc(t.name)}</option>`)
      .join('');
    const parentOpts = [
      `<option value=""${parentVal === '' ? ' selected' : ''}>(Top level)</option>`,
      ...suggestedTopTargets
        .filter(t => t.id !== p.id)
        .map(t => `<option value="${t.id}"${parentVal === String(t.id) ? ' selected' : ''}>${esc(t.name)} (suggested)</option>`),
      ...finalTopTargets
        .map(t => `<option value="${t.id}"${parentVal === String(t.id) ? ' selected' : ''}>${esc(t.name)}</option>`),
    ].join('');

    const docSelectAll = p.documents.length
      ? `<label class="mmx-prop-doc align-items-center mmx-select-all" hidden>
        <input class="form-check-input mt-0 flex-none" type=checkbox data-mmx-select-all="doc_${p.id}">
        <span class="small text-secondary fw-medium">Select all</span>
      </label>`
      : '';

    const openDocs = Boolean(rowErr);
    const openMore = Boolean(intoVal) || (d !== undefined && parentVal !== (p.parent ? String(p.parent.id) : ''));
    const rowEdgeCls = opts?.edgeCls ? ` ${opts.edgeCls}` : ' mmx-edge-amber';

    return `<div class="mmx-prop-row${isChild ? ' mmx-prop-child' : ''}${rowEdgeCls}" data-proposal-id="${p.id}">
      <input type=hidden name="proposal_id" value="${p.id}">
      <input type=hidden name="orig_docs_${p.id}" value="${p.documents.map(doc => doc.item).join(',')}">
      <input type=hidden name="orig_name_${p.id}" value="${esc(p.name)}">
      <input type=hidden name="orig_meaning_${p.id}" value="${esc(p.meaning)}">
      <input type=hidden name="orig_parent_${p.id}" value="${p.parent ? `${p.parent.state}:${p.parent.id}` : ''}">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div class="flex-grow-1 min-w-0 d-flex flex-wrap align-items-center gap-2">
          <span class="mmx-prop-name-wrap">
            <input type=text name="name_${p.id}" class="mmx-prop-name" value="${esc(nameVal)}" maxlength="${MAX_NAME}" aria-label="Idea name">
          </span>
          ${finalParentBadge}${whyBadge}${aliasSpan}
        </div>
        <div class="d-flex align-items-center gap-2 flex-none">
          <div class="mmx-verdict" role="radiogroup" aria-label="Decision for ${esc(p.name)}">
            <input type=radio id="v-${p.id}-a" name="verdict_${p.id}" value="accept"${verdict === 'accept' ? ' checked' : ''}><label for="v-${p.id}-a">Accept</label>
            <input type=radio id="v-${p.id}-r" name="verdict_${p.id}" value="reject"${verdict === 'reject' ? ' checked' : ''}><label for="v-${p.id}-r">Reject</label>
            <input type=radio id="v-${p.id}-l" name="verdict_${p.id}" value="later"${verdict === 'later' ? ' checked' : ''}><label for="v-${p.id}-l">Later</label>
          </div>
          <button type="button" class="btn btn-outline-secondary btn-sm mmx-prop-overflow mmx-prop-overflow-btn" data-mmx-prop-more="${p.id}" aria-expanded="${openMore ? 'true' : 'false'}" aria-controls="prop-more-${p.id}" aria-label="More actions for ${esc(p.name)}" title="More actions">⋯</button>
        </div>
      </div>
      ${rowErr ? `<div class="text-danger small mt-1" role="alert">${esc(rowErr)}</div>` : ''}
      <div class="d-flex flex-wrap align-items-baseline gap-2 mt-1">
        <textarea name="meaning_${p.id}" class="mmx-prop-meaning" rows="1" maxlength="${MAX_MEANING}" aria-label="Idea meaning">${esc(meaningVal)}</textarea>
        <details class="mmx-prop-toggle"${openDocs ? ' open' : ''}>
          <summary>${p.documents.length} ${p.documents.length === 1 ? 'document' : 'documents'} ▾</summary>
          <div class="mmx-prop-docs-list">${docSelectAll}${docRows}</div>
        </details>
      </div>
      <div id="prop-more-${p.id}" class="mmx-prop-more-box d-flex flex-wrap align-items-center gap-3 small mt-2"${openMore ? '' : ' hidden'}>
        <button type="button" class="btn btn-outline-secondary btn-sm" data-mmx-prop-edit="${p.id}">Edit name &amp; meaning</button>
        ${finalJoinTargets.length ? `<label class="d-inline-flex align-items-center gap-2 mb-0"><span class="text-secondary">Join into</span><select name="into_${p.id}" class="form-select form-select-sm w-auto"><option value="">(Keep as new idea)</option>${joinOpts}</select></label>` : ''}
        <label class="d-inline-flex align-items-center gap-2 mb-0"><span class="text-secondary">Parent</span><select name="parent_${p.id}" class="form-select form-select-sm w-auto">${parentOpts}</select></label>
      </div>
    </div>`;
  }).join('');

  const backUrl = opts?.backUrl ?? '/ideas/review';
  const multiPage = Boolean(opts?.pager && opts.pageSize && total > opts.pageSize);
  const topPager = multiPage ? opts!.pager!('top') : '';
  const bottomPager = multiPage ? opts!.pager!('bottom') : '';

  const heading = opts?.heading ?? `Suggested ideas (${total})`;
  const pageInfo = list.length < total
    ? `<span class="text-secondary small">Showing ${list.length} of ${total}</span>`
    : '';
  return `${nav}${topPager}<form method=post action="/ideas/review" data-mmx-review-form${draft ? ' data-mmx-review-dirty="1"' : ''} class="${opts?.embedded ? 'mb-3' : ''}">
    ${hidden(form())}
    <input type=hidden name=back value="${esc(backUrl)}">
    <div class="card">
      <div class="mmx-review-bar d-flex flex-nowrap align-items-center justify-content-between gap-2">
        <h2 class="h4 mb-0 text-truncate">${esc(heading)}</h2>
        <span class="text-secondary small d-none d-sm-inline flex-none" data-mmx-review-count></span>
      </div>
      <div class="mmx-prop-list">${rowsHtml}</div>
      <div class="card-footer d-flex flex-wrap align-items-center justify-content-start gap-3">
        <button class="btn btn-primary btn-sm mmx-ideas-save d-inline-flex align-items-center gap-2">Save <kbd class="mmx-btn-kbd">Ctrl+Enter</kbd></button>
        ${pageInfo}
      </div>
    </div>
  </form>${bottomPager}`;
}

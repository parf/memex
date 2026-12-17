// M36 (web): idea chips, + Idea item control, /ideas directory, /ideas/:id detail + edits,
// and /ideas/suggestions ("Suggested documents"). Zero inline styles or scripts (strict CSP).
import { esc } from './rss.js';
import { icon } from './icons.js';
import { TIME_SCOPES, scopeInfo, type TimeScope } from '../core/scope.js';
import { MAX_NAME, MAX_MEANING, MAX_QUOTE } from '../core/ideas.js';
import type { IdeaBrief, IdeaDocument, IdeaOps, IdeaPeriod, IdeaSuggestion } from '../core/ideas-api.js';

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
  pager: (pos: 'top' | 'bottom') => string;
  pageSize: number;
  suggestionsCount?: number;
}

/** `/ideas` directory page: every final (or archived) idea with sentence, count, first & last added dates. */
export function ideasDirectoryView(url: URL, data: IdeaOps['ideas']['answer'], o: IdeasDirectoryOpts): string {
  const sortBtns = (['count', 'name', 'newest'] as const).map(s => {
    const label = s === 'count' ? 'Count' : s === 'name' ? 'Name' : 'Newest';
    const active = o.sort === s;
    const href = withParams(url, '/ideas', { sort: s === 'count' ? null : s });
    return `<a href="${esc(href)}" class="btn ${active ? 'btn-primary' : 'btn-outline-secondary'}"${active ? ' aria-current="true"' : ''}>${label}</a>`;
  }).join('');

  const periodCtrl = periodDropdown(url, '/ideas', 'since', o.period, 'all', 'Period for idea counts');
  const archHref = withParams(url, '/ideas', { state: o.state === 'archived' ? null : 'archived' });
  const archBtn = `<a href="${esc(archHref)}" class="btn btn-sm ${o.state === 'archived' ? 'btn-primary' : 'btn-outline-secondary'}"${o.state === 'archived' ? ' aria-current="true"' : ''}>Archived</a>`;
  const hasFilter = o.period !== 'all' || o.sort !== 'count' || o.state === 'archived';
  const sugLink = o.suggestionsCount && o.suggestionsCount > 0
    ? `<a href="/ideas/suggestions" class="btn btn-outline-primary btn-sm">Suggested documents (${o.suggestionsCount})</a>`
    : '';

  const topBar = `<div class="card mb-3"><div class="card-body py-2"><div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
    <div class="d-flex flex-wrap align-items-center gap-2">
      <div class="btn-group btn-group-sm" role="group" aria-label="Sort ideas">${sortBtns}</div>
      ${periodCtrl}
      ${archBtn}
      ${sugLink}
      ${hasFilter ? `<a href="/ideas" class="btn btn-outline-secondary btn-sm memex-icon-btn">${icon('x')}Reset</a>` : ''}
    </div>
    <span class="text-secondary small">${data.total} ${data.total === 1 ? 'idea' : 'ideas'}</span>
  </div></div></div>`;

  const multiPage = data.total > o.pageSize;
  const topPager = multiPage ? o.pager('top') : '';
  const bottomPager = multiPage ? o.pager('bottom') : '';

  if (!data.ideas.length) {
    const msg = o.state === 'archived'
      ? 'No archived ideas.'
      : o.period !== 'all' && data.any_ideas
        ? `No ideas with items added in ${esc(scopeInfo(o.period as TimeScope).phrase)}.`
        : 'No ideas yet.';
    const back = o.period !== 'all' && data.any_ideas
      ? `<a href="/ideas" class="btn btn-primary btn-sm">Show all time</a>`
      : `<a href="/" class="btn btn-outline-secondary btn-sm">Back to Feed</a>`;
    return `${topBar}<div class="card"><div class="card-body text-center py-4"><p class="text-secondary mb-3">${msg}</p>${back}</div></div>`;
  }

  const rows = data.ideas.map((x: IdeaBrief) => {
    const feedHref = `/?idea=${x.id}&since=${encodeURIComponent(o.period)}`;
    const parentTag = x.parent ? ` <a href="/ideas/${x.parent.id}" class="badge bg-secondary-lt text-secondary text-decoration-none ms-1">in ${esc(x.parent.name)}</a>` : '';
    const meaning = x.meaning ? `<div class="text-secondary small mt-1">${esc(x.meaning)}</div>` : '';
    const d1 = x.first_added ? String(x.first_added).slice(0, 10) : null;
    const d2 = x.last_added ? String(x.last_added).slice(0, 10) : null;
    const mobileDates = d1 || d2
      ? `<div class="d-md-none text-secondary small mt-1">added ${esc(d1 ?? d2!)}${d1 && d2 && d1 !== d2 ? `..${esc(d2)}` : ''}</div>`
      : '';
    return `<tr>
      <td><div class="d-flex align-items-center flex-wrap gap-1"><a href="/ideas/${x.id}" class="fw-medium text-reset d-inline-flex align-items-center gap-1">${icon('bulb')}<span>${esc(x.name)}</span></a>${parentTag}</div>${meaning}${mobileDates}</td>
      <td class="text-end text-md-start"><a href="${esc(feedHref)}" class="badge bg-secondary-lt text-reset text-decoration-none">${x.count}</a></td>
      <td class="d-none d-md-table-cell small text-nowrap">${addedDateCell(x.first_added)}</td>
      <td class="d-none d-md-table-cell small text-nowrap">${addedDateCell(x.last_added)}</td>
    </tr>`;
  }).join('');

  return `${topBar}${topPager}<div class="card"><div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>Idea</th><th class="text-end text-md-start">Items</th><th class="d-none d-md-table-cell">First added</th><th class="d-none d-md-table-cell">Last added</th></tr></thead>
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
    const howLabel = s.how === 'name' ? 'has the name' : s.how === 'vector' ? 'similar' : s.how;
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

  return `${nav}<div class="card mb-3" id="idea-suggestions">
    <div class="card-header d-flex align-items-center justify-content-between">
      <h3 class="card-title mb-0">${heading} (${total})</h3>
    </div>
    <form method=post action="/ideas/suggestions">
      ${hidden(form())}
      <input type=hidden name=back value="${esc(backUrl)}">
      <div class="list-group list-group-flush">${rows}</div>
      <div class="card-footer d-flex flex-wrap align-items-center gap-2">
        <button name=action value=accept class="btn btn-primary btn-sm">Accept selected</button>
        <button name=action value=reject class="btn btn-outline-danger btn-sm">Reject selected</button>
      </div>
    </form>
  </div>`;
}

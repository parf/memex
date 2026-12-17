// M36 (web): idea chips, /ideas directory page, and /ideas/:id detail page.
// Zero inline styles or scripts (strict CSP). Distinct from tags by bulb icon and outline shape (no fill).
import { esc } from './rss.js';
import { icon } from './icons.js';
import { TIME_SCOPES, scopeInfo, type TimeScope } from '../core/scope.js';
import type { IdeaBrief, IdeaDocument, IdeaOps, IdeaPeriod } from '../core/ideas-api.js';

export interface IdeaChipItem { id: number; name: string }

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

  const topBar = `<div class="card mb-3"><div class="card-body py-2"><div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
    <div class="d-flex flex-wrap align-items-center gap-2">
      <div class="btn-group btn-group-sm" role="group" aria-label="Sort ideas">${sortBtns}</div>
      ${periodCtrl}
      ${archBtn}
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
}

/** `/ideas/:id` detail page: documents with quotes; for a joined idea, only "Joined into" and Undo join. */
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
        <button type="button" class="btn btn-outline-primary btn-sm" disabled title="Undo join">Undo join</button>
      </div>
    </div></div>`;
  }

  const periodCtrl = periodDropdown(url, `/ideas/${idea.id}`, 'since', o.period, 'all', 'Period for documents');
  const feedHref = `/?idea=${idea.id}&since=${encodeURIComponent(o.period)}`;
  const parentLine = idea.parent ? `<span class="text-secondary small">in <a href="/ideas/${idea.parent.id}">${esc(idea.parent.name)}</a></span>` : '';
  const archBadge = idea.state === 'archived' ? '<span class="badge bg-secondary text-secondary-fg">Archived</span>' : '';
  const meaningHtml = idea.meaning ? `<p class="mb-2">${esc(idea.meaning)}</p>` : '';
  const otherNamesHtml = idea.other_names.length
    ? `<div class="text-secondary small mb-2">Also known as: ${idea.other_names.map(n => `<span class="badge bg-secondary-lt text-reset me-1">${esc(n)}</span>`).join('')}</div>`
    : '';
  const childrenHtml = idea.children.length
    ? `<div class="text-secondary small mb-2">Includes: ${idea.children.map(c => `<a href="/ideas/${c.id}" class="mmx-idea-chip me-1">${icon('bulb')}<span>${esc(c.name)}</span></a>`).join('')}</div>`
    : '';
  const joinedHtml = idea.joined.length
    ? `<div class="text-secondary small mb-2">Joined: ${idea.joined.map(j => `<a href="/ideas/${j.id}" class="badge bg-secondary-lt text-reset text-decoration-none me-1">${esc(j.name)}</a>`).join('')}</div>`
    : '';

  const datesLine = (idea.first_added || idea.last_added)
    ? ` · added ${idea.first_added ? esc(String(idea.first_added).slice(0, 10)) : ''}${idea.last_added && String(idea.last_added).slice(0, 10) !== String(idea.first_added ?? '').slice(0, 10) ? `..${esc(String(idea.last_added).slice(0, 10))}` : ''}`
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
        <a href="${esc(feedHref)}" class="btn btn-outline-primary btn-sm">View in feed →</a>
      </div>
    </div>
    ${meaningHtml}${otherNamesHtml}${childrenHtml}${joinedHtml}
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
    const removeLabel = d.via?.kind === 'child' ? `Remove from ${d.via.name}` : 'Remove';
    return `<div class="list-group-item">
      <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
        <div class="d-flex flex-wrap align-items-center gap-2">
          <span class="mmx-kind-icon text-secondary d-inline-flex align-items-center">${o.kindIcon(d.kind)}</span>
          ${titleHtml}
          <span class="text-secondary small">added <time datetime="${esc(d.created_at)}" title="${esc(d.created_at)}">${esc(String(d.created_at).slice(0, 10))}</time></span>
          ${viaHtml}
        </div>
        <button type="button" class="btn btn-ghost-secondary btn-sm" disabled title="${esc(removeLabel)}">${esc(removeLabel)}</button>
      </div>
      ${quoteHtml}
    </div>`;
  }).join('');

  return `${header}${topPager}<div class="card"><div class="list-group list-group-flush">${docRows}</div></div>${bottomPager}`;
}

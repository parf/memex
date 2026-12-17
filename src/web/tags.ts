// M33 (web): /tags directory page — every visible tag with count, first seen, sort switches,
// prefix search box, and reusable paginationBar. Zero inline styles or JS.
import { esc } from './rss.js';
import { icon } from './icons.js';

export interface TagRow {
  name: string;
  count: number;
  first_seen: string;
}

export interface TagsViewOpts {
  sort: 'count' | 'name' | 'newest';
  prefix: string;
  pager: (pos: 'top' | 'bottom') => string;
  relativeDate: (iso: string) => string;
}

function sortHref(url: URL, sort: 'count' | 'name' | 'newest'): string {
  const q = new URLSearchParams(url.searchParams);
  q.delete('page');
  if (sort === 'count') q.delete('sort'); else q.set('sort', sort);
  const s = q.toString();
  return s ? `/tags?${s}` : '/tags';
}

export function tagsView(url: URL, data: { tags: TagRow[]; total: number }, o: TagsViewOpts): string {
  const hasFilter = Boolean(o.prefix || o.sort !== 'count');
  const sortBtns = (['count', 'name', 'newest'] as const).map(s => {
    const label = s === 'count' ? 'Count' : s === 'name' ? 'Name' : 'Newest';
    const active = o.sort === s;
    return `<a href="${esc(sortHref(url, s))}" class="btn ${active ? 'btn-primary' : 'btn-outline-secondary'}"${active ? ' aria-current="true"' : ''}>${label}</a>`;
  }).join('');

  const topBar = `<div class="card mb-3"><div class="card-body py-2"><div class="d-flex flex-wrap align-items-center gap-2">
    <form action="/tags" role="search" class="d-flex flex-grow-1 mmx-search-form">${o.sort !== 'count' ? `<input type=hidden name=sort value="${esc(o.sort)}">` : ''}<div class="input-group input-group-sm"><input type="search" name=prefix value="${esc(o.prefix)}" class="form-control" placeholder="Filter tags by prefix…" aria-label="Filter tags by prefix"><button class="btn btn-primary memex-icon-btn" aria-label="Filter tags">${icon('search')}</button></div></form>
    <div class="btn-group btn-group-sm" role="group" aria-label="Sort tags">${sortBtns}</div>
    ${hasFilter ? `<a href="/tags" class="btn btn-outline-secondary btn-sm memex-icon-btn">${icon('x')}Clear</a>` : ''}
  </div></div></div>`;

  const topPager = o.pager('top');
  const bottomPager = o.pager('bottom');

  if (!data.tags.length) {
    const msg = o.prefix ? `No tags starting with "${esc(o.prefix)}".` : 'No tags yet.';
    const clear = o.prefix ? `<a href="/tags" class="btn btn-primary btn-sm">Clear filter</a>` : `<a href="/" class="btn btn-outline-secondary btn-sm">Back to Feed</a>`;
    return `${topBar}<div class="card"><div class="card-body text-center py-4"><p class="text-secondary mb-3">${msg}</p>${clear}</div></div>`;
  }

  const rows = data.tags.map(t => `<tr>
    <td><a href="/?tag=${encodeURIComponent(t.name)}" class="fw-medium text-reset">#${esc(t.name)}</a></td>
    <td><span class="badge bg-secondary-lt">${esc(t.count)}</span></td>
    <td class="text-secondary small"><time datetime="${esc(t.first_seen)}" title="${esc(t.first_seen)}">${esc(o.relativeDate(t.first_seen))}</time></td>
  </tr>`).join('');

  return `${topBar}${topPager}<div class="card"><div class="table-responsive"><table class="table table-vcenter card-table">
    <thead><tr><th>Tag</th><th>Items</th><th>First seen</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div></div>${bottomPager}`;
}

// M38-D: Web UI views for Rewrite (item menu, form, pending poll, rewrite/original banners, messy hint)
// and per-user language settings on /me. Markup only; all writes are POST with one-time CSRF token.
import { LENGTHS, MAX_HOW, langName, messyCrawl, type RewriteLength } from '../core/rewrite-rules.js';
import type { RewriteEstimate, RewriteMeta } from '../core/rewrite.js';
import { icon } from './icons.js';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const hidden = (tok: string) => `<input type=hidden name=_f value="${esc(tok)}">`;

export const LENGTH_LABELS: Record<RewriteLength, string> = {
  'very-short': 'Very short',
  shorter: 'Shorter',
  same: 'Same size',
  elaborate: 'Elaborate',
};

export const COMMON_LANG_CODES = [
  'en', 'ru', 'uk', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'cs', 'sv',
  'fi', 'tr', 'he', 'ar', 'zh', 'ja', 'ko', 'el', 'bg', 'be', 'kk', 'hi',
] as const;

export function rewriteMetaOf(extra: Record<string, unknown> | null | undefined): RewriteMeta | null {
  const rw = (extra as { rewrite?: Partial<RewriteMeta> } | null | undefined)?.rewrite;
  if (!rw || !Number.isSafeInteger(Number(rw.of)) || Number(rw.of) <= 0) return null;
  return {
    of: Number(rw.of),
    model: String(rw.model ?? ''),
    instruction: String(rw.instruction ?? ''),
    lang: String(rw.lang ?? 'en'),
    length: (LENGTHS as readonly string[]).includes(String(rw.length)) ? rw.length as RewriteLength : 'same',
    how: typeof rw.how === 'string' && rw.how.trim() ? rw.how : null,
    check: Array.isArray(rw.check) ? rw.check.map(String).filter(Boolean) : [],
    original_hash: String(rw.original_hash ?? ''),
    ...(rw.stale ? { stale: true as const } : {}),
  };
}

/** Original item -> rewrite id (extra.replaced_by when extra.replaced_kind === 'rewrite'). */
export function replacedByRewriteId(extra: Record<string, unknown> | null | undefined): number | null {
  if (!extra) return null;
  const e = extra as { replaced_by?: unknown; replaced_kind?: unknown };
  if (e.replaced_kind !== 'rewrite') return null;
  const v = Number(e.replaced_by);
  return Number.isSafeInteger(v) && v > 0 ? v : null;
}

/** Item action bar "…" menu: only rendered when there is an eligible action (quietest, zero noise). */
export function itemMoreMenu(
  itemId: number,
  est: RewriteEstimate | null,
  idx?: { noindex: string | null; hidden: string } | null,
  share?: { groups: string[]; hidden: string } | null,
  deleteHref?: string | null,
): string {
  // M43: out of the index and back (not for a request: its report is the document)
  const index = !idx || idx.noindex === 'request' ? ''
    : `<form method=post action="/item/${itemId}/${idx.noindex ? 'index' : 'noindex'}" class="m-0">${idx.hidden}<button class="dropdown-item d-flex align-items-center gap-2" data-mmx-noindex>` +
      `${icon(idx.noindex ? 'eye' : 'eye-off')}${idx.noindex ? 'Back in the index' : 'Leave out of the index'}</button></form>`;
  const shareHtml = share && share.groups.length > 0
    ? `<div class="dropdown-divider"></div><form method=post action="/item/${itemId}/share" class="px-2 py-1 d-flex align-items-center gap-1" data-mmx-share-menu>${share.hidden}<input type=hidden name=action value=add><select name=group class="form-select form-select-sm" aria-label="Share with group">${share.groups.map(g => `<option value="${esc(g)}">${esc(g)}</option>`).join('')}</select><button class="btn btn-outline-primary btn-sm text-nowrap">Share</button></form>`
    : '';
  const del = deleteHref
    ? `<a href="${esc(deleteHref)}" class="dropdown-item text-danger d-flex align-items-center gap-2" data-mmx-item-delete>${icon('trash')}Delete</a>`
    : '';
  if (!est?.eligible && !index && !shareHtml && !del) return '';
  const hasAbove = Boolean(est?.eligible || index || shareHtml);
  return `<details class="mmx-more-menu d-inline-block" data-mmx-item-menu>` +
    `<summary class="btn btn-outline-secondary btn-sm btn-icon mmx-tip" aria-label="More actions" data-tip="More actions">…</summary>` +
    `<div class="dropdown-menu dropdown-menu-end mmx-more-dropdown">` +
      (est?.eligible ? `<a href="/item/${itemId}?rewrite=1" class="dropdown-item d-flex align-items-center gap-2" data-mmx-rewrite-open>${icon('pencil')}Rewrite…</a>` : '') +
      index +
      shareHtml +
      (del && hasAbove ? '<div class="dropdown-divider"></div>' : '') +
      del +
    `</div></details>`;
}

/** Quiet one-line hint shown ONLY for an eligible non-rewrite item that looks like a messy crawl. */
export function rewriteHint(itemId: number, body: string, est: RewriteEstimate | null, isRewrite: boolean, formOpen: boolean): string {
  if (isRewrite || formOpen || !est?.eligible) return '';
  if (!messyCrawl(body).messy) return '';
  return `<div class="mmx-rewrite-hint text-secondary small mb-2" data-mmx-rewrite-hint>This page looks messy: <a href="/item/${itemId}?rewrite=1">Rewrite…</a></div>`;
}

export const ADD_TOC_HOW = "Put a short table of contents and a bullet list of the document's main ideas at the top; keep the rest of the text exactly as it is.";

const IMPROVE_PRESETS: readonly { key: string; length: RewriteLength; label: string; tip: string; preset?: string }[] = [
  { key: 'very-short', length: 'very-short', label: 'Much smaller', tip: 'Rewrite much shorter' },
  { key: 'shorter', length: 'shorter', label: 'Smaller', tip: 'Rewrite shorter' },
  { key: 'elaborate', length: 'elaborate', label: 'Elaborate', tip: 'Expand with more detail' },
  { key: 'add-toc', length: 'same', label: 'Add ToC', tip: 'Add a table of contents and main ideas at the top', preset: 'add-toc' },
];

/**
 * Improve buttons for the item toolbar row: one-click M38 rewrite presets + custom Rewrite popover (D74, no
 * estimate/confirm step). Returns empty when est is null (non-admin session). When est.eligible is false,
 * renders disabled buttons with the refusal reason shown beside them (rules 3/5). On a rewrite it improves
 * the current text (a chain of steps).
 */
export function improveRow(itemId: number, est: RewriteEstimate | null, form: () => string): string {
  if (!est) return '';
  const disabled = !est.eligible;
  const reason = est.reason ?? '';
  const presets = IMPROVE_PRESETS.map(p => {
    const tip = disabled ? reason : p.tip;
    return disabled
      ? `<button class="btn btn-outline-secondary btn-sm mmx-tip" title="${esc(tip)}" data-tip="${esc(tip)}" disabled>${esc(p.label)}</button>`
      : `<form method=post action="/item/${itemId}/rewrite" class="memex-inline" data-mmx-improve="${esc(p.key)}">` +
          `${hidden(form())}` +
          `<input type=hidden name=length value="${esc(p.length)}">` +
          `<input type=hidden name=lang value="${esc(est.lang)}">` +
          (p.preset ? `<input type=hidden name=preset value="${esc(p.preset)}">` : '') +
          `<button class="btn btn-outline-secondary btn-sm mmx-tip" title="${esc(tip)}" data-tip="${esc(tip)}">${esc(p.label)}</button>` +
        `</form>`;
  }).join('');
  const customTip = disabled ? reason : 'Rewrite with your own instructions';
  const custom = disabled
    ? `<button class="btn btn-outline-secondary btn-sm mmx-tip" title="${esc(customTip)}" data-tip="${esc(customTip)}" disabled>Rewrite</button>`
    : `<details class="mmx-more-menu d-inline-block" data-mmx-improve="rewrite">` +
        `<summary class="btn btn-outline-secondary btn-sm mmx-tip" title="${esc(customTip)}" data-tip="${esc(customTip)}">Rewrite</summary>` +
        `<div class="dropdown-menu dropdown-menu-start mmx-more-dropdown p-2 mmx-improve-card mmx-improve-card-wide">` +
          `<form method=post action="/item/${itemId}/rewrite" class="m-0">` +
            `${hidden(form())}` +
            `<input type=hidden name=length value="same">` +
            `<input type=hidden name=lang value="${esc(est.lang)}">` +
            `<label class="form-label small mb-1" for="mmx-improve-how-${itemId}">How to rewrite</label>` +
            `<textarea id="mmx-improve-how-${itemId}" name="how" class="form-control form-control-sm mb-2" rows="2" maxlength="${MAX_HOW}" placeholder="Your instructions…"></textarea>` +
            `<div class="d-flex justify-content-end">` +
              `<button class="btn btn-primary btn-sm">Run</button>` +
            `</div>` +
          `</form>` +
        `</div>` +
      `</details>`;
  if (disabled && reason) return `${presets}${custom}<span class="text-secondary small ms-1">${esc(reason)}</span>`;
  return `${presets}${custom}`;
}

function langOptions(selected: string, includeEmpty = false): string {
  const codes: string[] = [...COMMON_LANG_CODES];
  if (selected && !codes.includes(selected)) codes.unshift(selected);
  const emptyOpt = includeEmpty ? `<option value=""${selected === '' ? ' selected' : ''}>— none —</option>` : '';
  return emptyOpt + codes.map(c => `<option value="${esc(c)}"${selected === c ? ' selected' : ''}>${esc(langName(c))} (${esc(c)})</option>`).join('');
}

/** Compact Rewrite form shown when the user opens Rewrite… on an eligible item. */
export function rewriteFormCard(
  itemId: number,
  est: RewriteEstimate,
  form: () => string,
  opts: { length?: RewriteLength; lang?: string; how?: string; error?: string } = {},
): string {
  const curLen: RewriteLength = opts.length && (LENGTHS as readonly string[]).includes(opts.length) ? opts.length : est.length;
  const curLang = opts.lang || est.lang;
  const translatedNote = est.translated && est.source_lang
    ? `<span class="text-secondary small ms-2">translate from ${esc(langName(est.source_lang))}</span>`
    : '';
  const lastErr = !opts.error && est.last ? `Last rewrite ${est.last.state}: ${est.last.reason}` : '';
  const errHtml = (opts.error || lastErr) ? `<div class="alert alert-danger py-2 mb-3 small" role="alert">${esc(opts.error || lastErr)}</div>` : '';
  return `<div class="card mb-3" data-mmx-rewrite-form><div class="card-body py-3">
    <div class="d-flex align-items-center justify-content-between mb-2">
      <h3 class="card-title mb-0">Rewrite into clean text</h3>
      <a href="/item/${itemId}" class="btn-close" aria-label="Close"></a>
    </div>
    ${errHtml}
    <form method=post action="/item/${itemId}/rewrite">
      ${hidden(form())}
      <input type=hidden name=from_form value="1">
      <div class="row g-2 mb-2">
        <div class="col-sm-6">
          <label class="form-label small mb-1" for="mmx-rw-length">Length</label>
          <select id="mmx-rw-length" name="length" class="form-select form-select-sm">
            ${LENGTHS.map(l => `<option value="${esc(l)}"${curLen === l ? ' selected' : ''}>${esc(LENGTH_LABELS[l])}</option>`).join('')}
          </select>
        </div>
        <div class="col-sm-6">
          <label class="form-label small mb-1" for="mmx-rw-lang">Language${translatedNote}</label>
          <select id="mmx-rw-lang" name="lang" class="form-select form-select-sm">${langOptions(curLang)}</select>
        </div>
      </div>
      <div class="mb-3">
        <label class="form-label small mb-1" for="mmx-rw-how">Extra instructions <span class="text-secondary fw-normal">(optional)</span></label>
        <textarea id="mmx-rw-how" name="how" class="form-control form-control-sm" rows="2" maxlength="${MAX_HOW}" placeholder="Optional instructions for this run…">${esc(opts.how ?? '')}</textarea>
      </div>
      <div class="d-flex flex-wrap align-items-center justify-content-end gap-2">
        <div class="btn-list">
          <a href="/item/${itemId}" class="btn btn-outline-secondary btn-sm">Cancel</a>
          <button class="btn btn-primary btn-sm">Rewrite</button>
        </div>
      </div>
    </form>
  </div></div>`;
}

/** Pending banner shown while a rewrite job is queued/running; always polls the original's status URL. */
export function rewritePendingBanner(originalId: number, pending: { job: number; state: string }): string {
  return `<div class="alert alert-info mb-3 d-flex flex-wrap align-items-center justify-content-between gap-2" role="status" data-mmx-rewrite-pending data-mmx-rewrite-poll="/item/${originalId}/rewrite-status">` +
    `<span><span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span><strong>Rewriting…</strong> <span class="text-secondary">(${esc(pending.state)})</span></span>` +
    `<a href="/item/${originalId}?rewriting=1" class="btn btn-outline-secondary btn-sm">Refresh</a>` +
  `</div>`;
}

/** Banners for a rewrite item (source link + quiet detail + Undo, check warning, stale warning) or an archived original. */
export function rewriteBanners(
  itemId: number,
  opts: {
    rw: RewriteMeta | null;
    origTitle: string | null;
    replacedBy: number | null;
    targetTitle: string | null;
    est: RewriteEstimate | null;
    canRewrite: boolean;
    form: () => string;
  },
): string {
  const parts: string[] = [];
  if (opts.rw) {
    const rw = opts.rw;
    const detailBits = [
      LENGTH_LABELS[rw.length] ?? rw.length,
      langName(rw.lang),
      rw.model,
      rw.instruction,
    ].filter(Boolean).map(esc).join(' · ');
    const howHtml = rw.how ? `<div class="text-secondary small mt-1">Instructions: ${esc(rw.how)}</div>` : '';
    const undoHtml = opts.canRewrite
      ? `<details class="mmx-more-menu d-inline-block" data-mmx-rewrite-undo>` +
          `<summary class="btn btn-outline-secondary btn-sm">Undo</summary>` +
          `<div class="dropdown-menu dropdown-menu-end mmx-more-dropdown p-2 mmx-undo-pop">` +
            `<div class="small mb-2">Remove this rewrite and restore the original?</div>` +
            `<form method=post action="/item/${itemId}/rewrite/undo" class="m-0">${hidden(opts.form())}<button class="btn btn-danger btn-sm w-100">Confirm undo</button></form>` +
          `</div></details>`
      : '';
    parts.push(
      `<div class="mmx-rewrite-info d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3" data-mmx-rewrite-info>` +
        `<div>` +
          `<div>Rewritten from: <a href="/item/${rw.of}" class="fw-medium">${esc(opts.origTitle || `#${rw.of}`)}</a> <span class="text-secondary small">(archived)</span></div>` +
          `<div class="text-secondary small">${detailBits}</div>` +
          `${howHtml}` +
        `</div>` +
        `${undoHtml}` +
      `</div>`,
    );
    if (rw.check.length > 0) {
      parts.push(
        `<div class="alert alert-warning mb-3" role="alert" data-mmx-rewrite-check>` +
          `<strong>Check this:</strong> new facts not in the original: ${rw.check.map(c => `<code>${esc(c)}</code>`).join(', ')}` +
        `</div>`,
      );
    }
    if (rw.stale) {
      const runAgainBtn = opts.canRewrite && opts.est?.eligible
        ? `<form method=post action="/item/${itemId}/rewrite" class="memex-inline">${hidden(opts.form())}<input type=hidden name=length value="${esc(rw.length)}"><input type=hidden name=lang value="${esc(rw.lang)}">${rw.how ? `<input type=hidden name=how value="${esc(rw.how)}">` : ''}<button class="btn btn-primary btn-sm">Run again</button></form>`
        : '';
      parts.push(
        `<div class="alert alert-warning mb-3 d-flex flex-wrap align-items-center justify-content-between gap-2" role="alert" data-mmx-rewrite-stale>` +
          `<span><strong>The original changed.</strong> This rewrite may be out of date.</span>` +
          `${runAgainBtn}` +
        `</div>`,
      );
    }
  } else if (opts.replacedBy) {
    parts.push(
      `<div class="alert alert-info mb-3 py-2" role="alert" data-mmx-rewritten-as>` +
        `<strong>Rewritten as:</strong> <a href="/item/${opts.replacedBy}" class="alert-link">${esc(opts.targetTitle || `#${opts.replacedBy}`)}</a>` +
      `</div>`,
    );
  }
  return parts.join('');
}

/** Per-user languages setting card for /me: ordered list of up to 3 languages (first = preferred, empty = English). */
export function languagesCard(
  languages: readonly string[],
  form: () => string,
  opts: { saved?: boolean; error?: string } = {},
): string {
  const [l1 = '', l2 = '', l3 = ''] = languages;
  const savedHtml = opts.saved ? `<div class="alert alert-success py-2 mb-3 small" role="alert">Languages saved.</div>` : '';
  const errHtml = opts.error ? `<div class="alert alert-danger py-2 mb-3 small" role="alert">${esc(opts.error)}</div>` : '';
  return `<div class="card mb-3" data-mmx-languages-card><div class="card-header"><h3 class="card-title">Languages</h3></div><div class="card-body">
    ${savedHtml}${errHtml}
    <form method=post action="/me/languages">
      ${hidden(form())}
      <div class="row g-2 mb-2">
        <div class="col-sm-4">
          <label class="form-label small mb-1" for="mmx-lang-1">1. Preferred</label>
          <select id="mmx-lang-1" name="lang1" class="form-select form-select-sm">${langOptions(l1, true)}</select>
        </div>
        <div class="col-sm-4">
          <label class="form-label small mb-1" for="mmx-lang-2">2. Second</label>
          <select id="mmx-lang-2" name="lang2" class="form-select form-select-sm">${langOptions(l2, true)}</select>
        </div>
        <div class="col-sm-4">
          <label class="form-label small mb-1" for="mmx-lang-3">3. Third</label>
          <select id="mmx-lang-3" name="lang3" class="form-select form-select-sm">${langOptions(l3, true)}</select>
        </div>
      </div>
      <div class="form-hint mb-3">
        <details class="mmx-lang-info" data-mmx-lang-info>
          <summary><span>Choose up to 3 languages. The first is preferred. Leave all blank for English.</span><span class="btn btn-ghost-secondary btn-sm btn-icon p-0 ms-1 mmx-info-btn" aria-label="How language rules work" title="How language rules work">${icon('info-circle')}</span></summary>
          <div class="mmx-lang-info-body">Rewrites keep a listed language and translate others into your preferred language; new research reports use your preferred language.</div>
        </details>
      </div>
      <button class="btn btn-primary btn-sm">Save</button>
    </form>
  </div></div>`;
}

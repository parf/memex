// Local static assets for Memex Web (M26 T1, D50): Tabler CSS/JS from @tabler/core (MIT) plus
// a tiny Memex stylesheet. Served locally with no CDN and no remote fonts.
// Resolution order:
//   1. <module dir>/assets/<file> — populated by `bun run build:web` into packages/memex-web/dist/assets/
//      so the runner package (which only sees its own directory) serves assets without node_modules.
//   2. node_modules/@tabler/core/dist/<subdir>/<file> — used directly in dev and `bun test`.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface AssetSpec {
  contentType: string;
  body: () => string | Uint8Array<ArrayBuffer>;
}

const MEMEX_CSS = `.page-body,
.page-header {
  margin-top: 0.625rem;
}
.memex-body {
  white-space: pre-wrap;
  word-break: break-word;
  font-family: var(--tblr-font-sans-serif);
  font-size: 0.9375rem;
  line-height: 1.6;
  border-left: 3px solid var(--tblr-border-color);
  padding-left: 1rem;
  background: transparent;
}
.memex-pre {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.85rem;
}
.memex-inline {
  display: inline;
}
.page,
.page-center {
  overflow-x: clip;
}
.memex-hero-svg {
  width: 100%;
  max-width: 320px;
  height: auto;
  display: block;
}
.memex-login-cmd {
  display: block;
  padding: 0.5rem 0.75rem;
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
  font-size: 0.8125rem;
  word-break: break-all;
}
.memex-user-menu {
  position: relative;
}
.memex-user-menu > summary {
  list-style: none;
  cursor: pointer;
}
.memex-user-menu > summary::-webkit-details-marker {
  display: none;
}
.memex-user-menu[open] > .memex-user-dropdown,
.memex-user-menu:hover > .memex-user-dropdown,
.memex-user-menu:focus-within > .memex-user-dropdown {
  display: block;
  position: absolute;
  right: 0;
  top: 100%;
  margin-top: 0;
  min-width: 11rem;
  z-index: 1050;
}
.memex-user-menu:not([open]):not(:hover):not(:focus-within) > .memex-user-dropdown {
  display: none;
}
.memex-md {
  font-size: 0.9375rem;
  line-height: 1.65;
  word-break: break-word;
}
.memex-md > :last-child {
  margin-bottom: 0;
}
.memex-md h1, .memex-md h2, .memex-md h3, .memex-md h4, .memex-md h5, .memex-md h6 {
  margin-top: 1.25rem;
  margin-bottom: 0.5rem;
  font-weight: 600;
}
.memex-md > h1:first-child, .memex-md > h2:first-child, .memex-md > h3:first-child {
  margin-top: 0;
}
.memex-md h1 { font-size: 1.4rem; }
.memex-md h2 { font-size: 1.2rem; }
.memex-md h3 { font-size: 1.05rem; }
.memex-md blockquote {
  border-left: 3px solid var(--tblr-border-color);
  padding-left: 1rem;
  margin: 0.75rem 0;
  color: var(--tblr-secondary);
}
.memex-md pre {
  padding: 0.75rem 1rem;
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
  color: var(--tblr-body-color);
  border: 1px solid var(--tblr-border-color);
  overflow-x: auto;
}
.memex-md code {
  font-size: 0.85em;
}
.memex-md :not(pre) > code {
  padding: 0.1rem 0.3rem;
  border-radius: 3px;
  background: var(--tblr-bg-surface-secondary);
  color: var(--tblr-body-color);
}
.memex-md .memex-cite {
  font-size: 0.8em;
  vertical-align: super;
  text-decoration: none;
  font-weight: 600;
}
.memex-brand-mark {
  display: block;
  flex-shrink: 0;
}
.memex-icon {
  display: inline-block;
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  vertical-align: -0.125em;
}
.memex-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
}
.mmx-act-pressed {
  opacity: 1 !important;
}
.memex-card-selected {
  position: relative;
  z-index: 1;
  outline: 2px solid var(--tblr-primary);
  outline-offset: -2px;
  box-shadow: inset 4px 0 0 var(--tblr-primary);
  background-color: var(--tblr-primary-lt);
}
.memex-modal-open {
  display: block;
  background-color: rgba(0, 0, 0, 0.4);
}
.mmx-feed-shell {
  display: flex;
  align-items: flex-start;
  gap: 1.25rem;
}
.mmx-feed-main {
  flex: 1 1 0%;
  min-width: 0;
}
.mmx-search-form {
  min-width: 12rem;
}
.mmx-active-filters {
  padding-top: 0.5rem;
  border-top: 1px solid var(--tblr-border-color-translucent);
}
.mmx-active-filters-label {
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--tblr-secondary);
  white-space: nowrap;
}
.mmx-search-hidden a {
  text-decoration: underline;
  text-underline-offset: 2px;
}
.mmx-search-hidden a:hover {
  color: var(--tblr-body-color);
}
.mmx-hit-mark {
  line-height: 1;
}
.mmx-panel {
  width: 260px;
  flex: 0 0 260px;
}
@media (min-width: 1200px) {
  .mmx-panel.offcanvas-xl {
    position: static;
    z-index: auto;
    visibility: visible;
    transform: none;
    background: transparent;
    border: 0;
    width: 260px;
    flex: 0 0 260px;
  }
  .mmx-panel.offcanvas-xl .offcanvas-header {
    display: none;
  }
  .mmx-panel.offcanvas-xl .offcanvas-body {
    display: block;
    padding: 0;
    overflow: visible;
  }
  .mmx-feed-shell.mmx-panel-collapsed .mmx-panel.offcanvas-xl {
    display: none;
  }
  .mmx-feed-shell.mmx-panel-collapsed .mmx-panel-expand {
    display: inline-flex;
  }
}
.mmx-panel-expand {
  display: none;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  padding: 0;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}
.mmx-panel-collapse {
  position: absolute;
  top: 0.35rem;
  right: 0.35rem;
  z-index: 2;
}
.mmx-panel .mmx-facet-sec:first-of-type > summary {
  padding-right: 2rem;
}
.mmx-panel .card {
  overflow: visible;
}
.mmx-facet-sec {
  border-top: 1px solid var(--tblr-border-color);
  padding: 0.75rem 0;
  margin: 0;
}
.mmx-facet-sec:first-child {
  border-top: 0;
  padding-top: 0;
}
.mmx-facet-sec:last-child {
  padding-bottom: 0;
}
.mmx-facet-sec > summary {
  cursor: pointer;
  list-style: none;
  font-size: 0.8125rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--tblr-body-color);
  padding: 0.25rem 0.5rem 0.25rem calc(0.5rem + 3px);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.mmx-facet-sec > summary::-webkit-details-marker {
  display: none;
}
.mmx-facet-list {
  list-style: none;
  margin: 0;
  padding: 0.25rem 0 0;
}
.mmx-facet-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 30px;
  padding: 0.25rem 0.5rem;
  border-radius: var(--tblr-border-radius);
  border-inline-start: 3px solid transparent;
  color: var(--tblr-body-color);
  text-decoration: none;
  font-size: 0.875rem;
  font-weight: 400;
}
.mmx-facet-link:hover {
  background: var(--tblr-bg-surface-secondary);
  text-decoration: none;
}
.mmx-facet-link.mmx-facet-all {
  color: var(--tblr-secondary);
}
.mmx-facet-link.active {
  background: var(--tblr-active-bg, rgba(var(--tblr-primary-rgb), 0.06));
  color: var(--tblr-primary);
  font-weight: 500;
  border-inline-start-color: var(--tblr-primary);
}
[data-mmx-sec="topTags"] .mmx-facet-link.active,
[data-mmx-sec="newTags"] .mmx-facet-link.active {
  border-inline-start-color: transparent;
}
.mmx-facet-label {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mmx-facet-count {
  font-size: 0.75rem;
  color: var(--tblr-secondary);
  font-variant-numeric: tabular-nums;
  padding: 0.1rem 0.65rem 0.1rem 0.35rem;
  border: 0;
  background: transparent;
  flex-shrink: 0;
  min-width: 2rem;
  text-align: right;
}
[data-mmx-sec="source"] .mmx-facet-link {
  align-items: flex-start;
}
[data-mmx-sec="source"] .mmx-facet-label {
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: break-word;
  word-break: normal;
  line-height: 1.3;
}
[data-mmx-sec="source"] .mmx-src-dot,
[data-mmx-sec="source"] .mmx-src-dot-slot {
  margin-top: 0.35rem;
}
.mmx-src-dot,
.mmx-src-dot-slot {
  display: inline-block;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  flex-shrink: 0;
}
.mmx-day-hdr {
  font-size: 0.8125rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--tblr-secondary);
  margin: 1rem 0 0.5rem;
}
.mmx-day-hdr:first-child {
  margin-top: 0;
}
.mmx-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 0.875rem;
}
@media (min-width: 992px) {
  .mmx-feed-shell.mmx-panel-collapsed .mmx-grid,
  .mmx-related .mmx-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (min-width: 1400px) {
  .mmx-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (min-width: 1800px) {
  body.mmx-wide .mmx-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.mmx-card {
  scroll-margin-top: 4.5rem;
  overflow-wrap: anywhere;
}
.mmx-more-menu {
  position: relative;
}
.mmx-more-menu > summary {
  list-style: none;
  cursor: pointer;
}
.mmx-more-menu > summary::-webkit-details-marker {
  display: none;
}
.mmx-more-menu[open] > .mmx-more-dropdown {
  display: block;
  position: absolute;
  right: 0;
  top: calc(100% + 0.25rem);
  min-width: 11rem;
  z-index: 1050;
}
.mmx-more-menu.mmx-menu-up[open] > .mmx-more-dropdown {
  top: auto;
  bottom: calc(100% + 0.25rem);
}
.mmx-more-menu:not([open]) > .mmx-more-dropdown {
  display: none;
}
.mmx-card.mmx-unread {
  border-inline-start: 3px solid var(--tblr-primary);
}
.mmx-card.mmx-demoted,
.mmx-card.mmx-demoted .mmx-title,
.mmx-card.mmx-demoted .mmx-summary {
  color: var(--tblr-secondary);
}
.mmx-list {
  overflow: visible;
}
.mmx-list-row {
  position: relative;
  padding: 0.28rem 0.65rem;
  border-bottom: 1px solid var(--tblr-border-color-translucent);
  border-inline-start: 3px solid transparent;
  line-height: 1.3;
}
.mmx-list-row.mmx-unread {
  border-inline-start-color: var(--tblr-primary);
}
.mmx-list-row:last-child {
  border-bottom: 0;
}
.mmx-list-row.memex-card-selected {
  background: var(--tblr-active-bg);
  outline: 2px solid var(--tblr-primary);
  outline-offset: -2px;
}
.mmx-list-line1 {
  display: grid;
  grid-template-columns: 1.85rem auto minmax(0, 1fr) auto auto;
  column-gap: 0.35rem;
  align-items: baseline;
}
.mmx-list-toggle {
  all: unset;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  color: var(--tblr-secondary);
  padding: 0.1rem;
}
.mmx-list-toggle:hover,
.mmx-list-toggle:focus-visible {
  color: var(--tblr-body-color);
}
.mmx-list-more {
  position: static;
}
.mmx-list-title-wrap {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mmx-list-rank {
  min-width: 1.85rem;
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-size: 0.85rem;
  flex-shrink: 0;
}
.mmx-list-up-btn {
  flex: none;
}
.mmx-list-up-static {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 0 0.12rem;
}
.mmx-list-title {
  color: var(--mmx-title-read);
  text-decoration: none;
  font-size: 0.92rem;
}
.mmx-list-title:hover {
  text-decoration: underline;
}
.mmx-list-row.mmx-unread .mmx-list-title {
  color: var(--mmx-title-unread);
  font-weight: 500;
}
.mmx-list-row.mmx-demoted,
.mmx-list-row.mmx-demoted .mmx-list-title,
.mmx-list-row.mmx-demoted.mmx-unread .mmx-list-title {
  color: var(--tblr-secondary);
}
.mmx-list-domain {
  font-size: 0.78rem;
}
.mmx-list-domain:hover {
  text-decoration: underline !important;
}
.mmx-list-line2 {
  padding-left: 3.1rem;
  font-size: 0.76rem;
  color: var(--tblr-secondary);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
}
.mmx-card.mmx-archived {
  border-style: dashed;
}
:root {
  --mmx-title-unread: #1a56a8;
  --mmx-title-read: #6b5b95;
}
[data-bs-theme="dark"] {
  --mmx-title-unread: #6ea8fe;
  --mmx-title-read: #a89cc8;
}
[data-bs-theme="dark"] .mmx-tip[data-tip]::after {
  background: #0f172a;
  color: #f8fafc;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
.mmx-toggle {
  border-color: var(--tblr-border-color);
  color: var(--tblr-secondary);
}
.mmx-toggle[aria-pressed="true"].mmx-toggle-up {
  background: var(--tblr-green-lt);
  color: #167528;
  border-color: transparent;
}
[data-bs-theme="dark"] .mmx-toggle[aria-pressed="true"].mmx-toggle-up {
  color: #6dd58c;
}
.mmx-toggle[aria-pressed="true"].mmx-toggle-down {
  background: var(--tblr-secondary-lt);
  color: var(--tblr-body-color);
  border-color: transparent;
}
.mmx-toggle[aria-pressed="true"].mmx-toggle-star {
  background: var(--tblr-yellow-lt);
  color: #9a6700;
  border-color: transparent;
}
[data-bs-theme="dark"] .mmx-toggle[aria-pressed="true"].mmx-toggle-star {
  color: #d4a017;
}
.mmx-toggle[aria-pressed="true"].mmx-toggle-read {
  background: var(--tblr-azure-lt);
  color: var(--tblr-azure);
  border-color: transparent;
}
.mmx-panel-btn[aria-expanded="true"] .mmx-icon-expand,
.mmx-panel-btn[aria-expanded="false"] .mmx-icon-collapse {
  display: none;
}
.mmx-tip {
  position: relative;
}
.mmx-tip[data-tip]::after {
  content: attr(data-tip);
  position: absolute;
  left: 50%;
  bottom: calc(100% + 6px);
  transform: translateX(-50%);
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  background: #182433;
  color: #f8fafc;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
  max-width: 24rem;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  display: none;
  z-index: 1080;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
}
.mmx-panel .mmx-tip[data-tip]::after,
.mmx-kind-icon.mmx-tip[data-tip]::after,
.mmx-panel-btn.mmx-tip[data-tip]::after {
  left: 0;
  transform: none;
}
.navbar-nav.order-md-last .mmx-tip[data-tip]::after {
  left: auto;
  right: 0;
  transform: none;
}
header.navbar .mmx-tip[data-tip]::after,
.mmx-filter-bar .mmx-tip[data-tip]::after,
.mmx-tip-below[data-tip]::after,
.mmx-tip[data-tip-pos="bottom"]::after {
  top: calc(100% + 6px);
  bottom: auto;
}
.mmx-tip[data-tip-pos="top"]::after {
  bottom: calc(100% + 6px);
  top: auto;
}
.mmx-tip[data-tip-pos="right"]::after {
  left: calc(100% + 6px);
  right: auto;
  top: 50%;
  bottom: auto;
  transform: translateY(-50%);
}
.mmx-tip[data-tip-align="left"]::after {
  left: 0;
  right: auto;
  transform: none;
}
.mmx-tip[data-tip-align="right"]::after {
  left: auto;
  right: 0;
  transform: none;
}
.mmx-tip[data-tip]:hover::after,
.mmx-tip[data-tip]:focus-visible::after {
  display: block;
}
.mmx-card-head {
  position: relative;
  padding-right: 2.5rem;
}
.mmx-kind-icon {
  flex-shrink: 0;
  margin-top: 0.2rem;
}
.mmx-title {
  font-size: 1.0625rem;
  line-height: 1.35;
  font-weight: 500;
  color: var(--mmx-title-read);
  margin: 0;
  min-width: 0;
  flex: 1 1 0%;
}
.mmx-title a { color: inherit; }
.mmx-card.mmx-unread .mmx-title,
.mmx-list-row.mmx-unread .mmx-list-title {
  color: var(--mmx-title-unread, var(--tblr-primary));
}
.mmx-summary {
  font-size: 0.9375rem;
  line-height: 1.55;
  color: var(--tblr-body-color);
}
.mmx-summary mark {
  background: var(--tblr-yellow-lt);
  color: inherit;
  padding: 0 0.15em;
  border-radius: 2px;
}
.mmx-clamp-2,
.mmx-clamp-3 {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.mmx-clamp-2 {
  -webkit-line-clamp: 2;
}
.mmx-clamp-3 {
  -webkit-line-clamp: 3;
}
.mmx-card .mmx-act-btn {
  min-inline-size: 36px;
  min-block-size: 36px;
}
.mmx-card-head-acts {
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 0.5rem;
  pointer-events: none;
}
.mmx-card-head-acts .mmx-act-pressed,
.mmx-card-head-acts [data-shortcut-action="star"][aria-pressed="true"] {
  pointer-events: auto;
}
.mmx-card:hover .mmx-card-head-acts,
.mmx-card:focus-within .mmx-card-head-acts,
.mmx-card.memex-card-selected .mmx-card-head-acts {
  pointer-events: auto;
}
.mmx-card .mmx-vote-idle,
.mmx-card [data-shortcut-action="star"][aria-pressed="false"] {
  opacity: 0;
  transition: opacity 0.12s ease-in-out;
}
.mmx-card:hover .mmx-vote-idle,
.mmx-card:focus-within .mmx-vote-idle,
.mmx-card.memex-card-selected .mmx-vote-idle,
.mmx-card:hover [data-shortcut-action="star"][aria-pressed="false"],
.mmx-card:focus-within [data-shortcut-action="star"][aria-pressed="false"],
.mmx-card.memex-card-selected [data-shortcut-action="star"][aria-pressed="false"] {
  opacity: 1;
}
@media (max-width: 575.98px) {
  .mmx-card-head {
    flex-wrap: wrap;
  }
  .mmx-card-head-acts {
    padding-left: 0;
    pointer-events: auto;
    width: 100%;
    margin-top: 0.25rem;
  }
  .mmx-list-toggle {
    justify-content: center;
  }
}
@media (max-width: 575.98px), (hover: none) and (pointer: coarse) {
  .mmx-card .mmx-vote-idle,
  .mmx-card [data-shortcut-action="star"][aria-pressed="false"] {
    opacity: 1;
  }
  .mmx-card-head-acts {
    pointer-events: auto;
  }
  .mmx-list-toggle {
    opacity: 1;
  }
  .btn,
  .btn-sm,
  .btn-icon,
  summary.btn,
  .mmx-toggle,
  .mmx-act-btn,
  .mmx-card .mmx-act-btn,
  .input-group-sm > .btn,
  .mmx-list-toggle,
  .mmx-more-menu > summary,
  .mmx-more-dropdown .dropdown-item,
  .page-link,
  .nav-link,
  .mmx-facet-link,
  .mmx-facet-sec > summary,
  .form-check,
  .form-control,
  .form-select,
  .navbar-toggler,
  .mmx-verdict label {
    min-height: 44px;
    min-width: 44px;
  }
  .form-control,
  .form-select {
    min-width: auto;
  }
  .mmx-more-dropdown .dropdown-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .mmx-info-btn {
    position: relative;
  }
  .mmx-info-btn::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
  .mmx-facet-link {
    min-inline-size: auto;
  }
  .nav-link,
  .page-link,
  .form-check {
    min-inline-size: auto;
    display: inline-flex;
    align-items: center;
  }
  summary:not(.btn) {
    min-height: 44px;
    padding-block: 0.6rem;
  }
  .card-sm a:not(.btn),
  .footer a,
  .mmx-card-meta a,
  .card-body a.badge,
  .table td a.text-reset,
  a.mmx-tap-link {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .mmx-title a,
  .mmx-list-title-wrap a {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .mmx-kind-icon[tabindex] {
    position: relative;
  }
  .mmx-kind-icon[tabindex]::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
  .mmx-list-line1 a,
  .mmx-list-line2 a,
  .mmx-list-line2 span {
    min-height: 44px;
    min-width: 44px;
    display: inline-flex;
    align-items: center;
  }
  .mmx-list-title {
    min-width: auto;
  }
  .mmx-cat-chip-rm {
    margin: -0.5rem -0.25rem -0.5rem 0;
  }
}
/* M30: a category chip's Harvey ball; its share is a class, never an inline style (CSP) */
.cat { display: inline-flex; align-items: center; gap: .3em; }
.hb { display: inline-block; width: .8em; height: .8em; border-radius: 50%; border: 1px solid currentColor;
  background: conic-gradient(currentColor var(--p, 0%), transparent 0); flex: none; }
.hb.p30 { --p: 30%; }
.hb.p35 { --p: 35%; }
.hb.p40 { --p: 40%; }
.hb.p45 { --p: 45%; }
.hb.p50 { --p: 50%; }
.hb.p55 { --p: 55%; }
.hb.p60 { --p: 60%; }
.hb.p65 { --p: 65%; }
.hb.p70 { --p: 70%; }
.hb.p75 { --p: 75%; }
.hb.p80 { --p: 80%; }
.hb.p85 { --p: 85%; }
.hb.p90 { --p: 90%; }
.hb.p95 { --p: 95%; }
.hb.p100 { --p: 100%; }
/* M36: idea chips (distinct from #tag pills by bulb icon and outline shape; same height as tags, no fill) */
.mmx-idea-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  padding: 0.125rem 0.375rem;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.25;
  border-radius: 3px;
  border: 1px solid var(--tblr-border-color);
  background: transparent;
  color: var(--tblr-secondary);
  text-decoration: none;
  max-width: 100%;
}
.mmx-idea-chip:hover {
  border-color: var(--tblr-body-color);
  color: var(--tblr-body-color);
  text-decoration: none;
}
.mmx-idea-chip svg {
  width: 0.85em;
  height: 0.85em;
  flex: none;
}
.mmx-idea-more {
  border-style: dashed;
}
.mmx-more-menu[open] > .mmx-more-dropdown.mmx-idea-pop {
  left: 0;
  right: auto;
  min-width: 20rem;
  max-width: calc(100vw - 2rem);
}
@media (max-width: 575.98px) {
  .mmx-more-menu[open] > .mmx-more-dropdown.mmx-idea-pop {
    position: fixed;
    left: 0.75rem;
    right: 0.75rem;
    top: auto;
    min-width: 0;
    width: auto;
    max-width: none;
    margin-top: 0.25rem;
  }
}
.mmx-idea-quote {
  border-left: 3px solid var(--tblr-border-color);
  padding: 0.25rem 0 0.25rem 0.75rem;
  color: var(--tblr-secondary);
  font-size: 0.875rem;
}
.mmx-review-bar {
  position: sticky;
  top: 0;
  z-index: 1020;
  background: var(--tblr-card-bg, var(--tblr-bg-surface));
  border-bottom: 1px solid var(--tblr-border-color);
  padding: 0.5rem 0.85rem;
}
.mmx-prop-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.65rem 0.85rem;
}
.mmx-prop-row {
  padding: 0.55rem 0.85rem;
  border: 1px solid var(--tblr-border-color-translucent);
  border-radius: var(--tblr-border-radius-sm);
  background: var(--tblr-card-bg, var(--tblr-bg-surface));
}
.mmx-prop-child {
  margin-inline-start: 1.25rem;
  background: color-mix(in srgb, var(--tblr-bg-surface-secondary) 35%, var(--tblr-card-bg, var(--tblr-bg-surface)));
  position: relative;
}
.mmx-prop-name-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
}
.mmx-prop-name {
  font-weight: 600;
  font-size: 0.92rem;
  line-height: 1.3;
  border: 1px solid transparent;
  background: transparent;
  padding: 0.1rem 0.65rem 0.1rem 0.35rem;
  margin-left: -0.35rem;
  border-radius: var(--tblr-border-radius-sm);
  color: var(--tblr-body-color);
  box-sizing: content-box;
  field-sizing: content;
  width: auto;
  min-width: 6ch;
  max-width: 100%;
}
.mmx-prop-name:hover { border-color: var(--tblr-border-color); background: var(--tblr-bg-surface); }
.mmx-prop-name:focus { border-color: var(--mmx-focus-ring); background: var(--tblr-bg-surface); outline: 0; box-shadow: 0 0 0 0.15rem var(--mmx-focus-ring); }
.mmx-prop-overflow {
  flex: none;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.mmx-prop-row:hover .mmx-prop-overflow,
.mmx-prop-row:focus-within .mmx-prop-overflow,
.mmx-prop-overflow[aria-expanded="true"] {
  opacity: 1;
}
.mmx-prop-overflow-btn {
  min-width: 2rem;
  min-height: 2rem;
  padding: 0.25rem 0.45rem;
  line-height: 1;
}
.mmx-prop-more-box[hidden] {
  display: none !important;
}
.mmx-btn-kbd {
  font-size: 0.85em;
  font-weight: 500;
  line-height: 1.25;
  padding: 0.12rem 0.42rem;
  background: rgba(0, 0, 0, 0.28);
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 4px;
}
@media (max-width: 575.98px), (hover: none) and (pointer: coarse) {
  .mmx-prop-overflow { opacity: 1; }
  .mmx-verdict label { padding: 0.5rem 0.75rem; }
  .mmx-ideas-save { padding: 0.5rem 0.9rem; }
}
@media (max-width: 575.98px) {
  .mmx-prop-list { padding: 0.5rem 0.6rem; }
  .mmx-prop-row { padding: 0.5rem 0.7rem; }
  .mmx-prop-child { margin-inline-start: 0.75rem; }
  .mmx-prop-name-wrap { flex: 1 1 100%; }
  .mmx-prop-name { max-width: 100%; }
}
.mmx-prop-meaning {
  font-size: 0.82rem;
  line-height: 1.35;
  color: var(--tblr-secondary);
  border: 1px solid transparent;
  background: transparent;
  padding: 0.08rem 0.35rem;
  margin-left: -0.35rem;
  border-radius: var(--tblr-border-radius-sm);
  flex: 1 1 18rem;
  min-width: 0;
  resize: none;
  field-sizing: content;
  min-height: 1.35rem;
}
.mmx-prop-meaning:hover { border-color: var(--tblr-border-color); background: var(--tblr-bg-surface); }
.mmx-prop-meaning:focus { border-color: var(--mmx-focus-ring); background: var(--tblr-bg-surface); color: var(--tblr-body-color); outline: 0; box-shadow: 0 0 0 0.15rem var(--mmx-focus-ring); }
.mmx-verdict { display: inline-flex; border: 1px solid var(--tblr-border-color); border-radius: var(--tblr-border-radius-sm); overflow: hidden; flex: none; }
.mmx-verdict input { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
.mmx-verdict label {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2rem;
  padding: 0.25rem 0.65rem;
  font-size: 0.8125rem;
  cursor: pointer;
  color: var(--tblr-secondary);
  border-right: 1px solid var(--tblr-border-color);
  margin: 0;
  user-select: none;
  line-height: 1.4285714;
}
.mmx-verdict label:last-of-type { border-right: 0; }
.mmx-verdict label:hover { background: var(--tblr-bg-surface-secondary); color: var(--tblr-body-color); }
.mmx-verdict input:focus-visible + label { outline: 2px solid var(--tblr-primary); outline-offset: -2px; }
.mmx-verdict input:checked + label::before { content: "✓"; font-weight: 700; }
.mmx-verdict input[value="accept"]:checked + label { background: var(--tblr-green); color: #fff; font-weight: 600; box-shadow: inset 0 0 0 2px var(--tblr-green-darken, #1b6e35); }
.mmx-verdict input[value="reject"]:checked + label { background: var(--tblr-red); color: #fff; font-weight: 600; box-shadow: inset 0 0 0 2px var(--tblr-red-darken, #a32020); }
.mmx-verdict input[value="later"]:checked + label { background: var(--tblr-primary-lt); color: var(--tblr-primary); font-weight: 600; box-shadow: inset 0 0 0 2px var(--tblr-primary); }
[data-bs-theme="dark"] .mmx-verdict input[value="later"]:checked + label { background: rgba(96, 165, 250, 0.22); color: #93c5fd; box-shadow: inset 0 0 0 2px #60a5fa; }
.mmx-prop-toggle { display: inline-block; }
.mmx-prop-toggle[open] { flex-basis: 100%; }
.mmx-prop-toggle > summary {
  list-style: none;
  cursor: pointer;
  font-size: 0.78rem;
  color: var(--tblr-secondary);
  padding: 0.05rem 0.25rem;
  border-radius: var(--tblr-border-radius-sm);
  white-space: nowrap;
}
.mmx-prop-toggle > summary:hover { color: var(--tblr-primary); background: var(--tblr-bg-surface-secondary); }
.mmx-prop-toggle > summary::-webkit-details-marker { display: none; }
.mmx-prop-docs-list {
  margin-top: 0.35rem;
  border: 1px solid var(--tblr-border-color-translucent);
  border-radius: var(--tblr-border-radius-sm);
  background: var(--tblr-bg-surface);
}
.mmx-prop-doc {
  padding: 0.4rem 0.65rem;
  border-bottom: 1px solid var(--tblr-border-color-translucent);
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0;
  cursor: pointer;
}
.mmx-prop-doc:last-child { border-bottom: 0; }
.mmx-prop-doc:hover { background: color-mix(in srgb, var(--tblr-bg-surface-secondary) 45%, transparent); }
.mmx-select-all {
  background: var(--tblr-bg-surface-secondary);
  border-bottom: 1px solid var(--tblr-border-color-translucent);
  cursor: pointer;
  user-select: none;
}
.mmx-select-all[hidden] { display: none !important; }
.mmx-prop-more-box {
  margin-top: 0.35rem;
  padding: 0.5rem 0.7rem;
  border: 1px solid var(--tblr-border-color-translucent);
  border-radius: var(--tblr-border-radius-sm);
  background: var(--tblr-bg-surface);
}
.mmx-facet-sec-wrap {
  position: relative;
  border-top: 1px solid var(--tblr-border-color);
  padding: 0.75rem 0;
}
.mmx-facet-sec-wrap > .mmx-facet-sec {
  border-top: 0;
  padding: 0;
}
.mmx-panel .mmx-facet-sec-wrap > .mmx-facet-sec > summary {
  padding-right: 0.5rem;
}
.mmx-panel-period {
  position: absolute;
  top: 0.92rem;
  right: 1.85rem;
  z-index: 2;
}
.mmx-panel-period summary {
  list-style: none;
  cursor: pointer;
  padding: 0 0.3rem;
  border-radius: 3px;
  font-size: 0.7rem;
  line-height: 1.4;
  color: var(--tblr-secondary);
  border: 1px solid var(--tblr-border-color);
  background: var(--tblr-card-bg, var(--tblr-bg-surface));
}
.mmx-panel-period summary::-webkit-details-marker { display: none; }
.mmx-panel-period summary:hover { color: var(--tblr-body-color); border-color: var(--tblr-primary); }
[data-bs-theme="dark"] .mmx-idea-chip {
  border-color: rgba(255, 255, 255, 0.2);
}
[data-bs-theme="dark"] .mmx-idea-chip:hover {
  border-color: rgba(255, 255, 255, 0.45);
}
.mmx-rewrite-info {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--tblr-border-color);
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
}
.mmx-undo-pop {
  min-width: 14rem;
}
.mmx-purge-pop {
  min-width: 17rem;
  max-width: min(22rem, calc(100vw - 1.5rem));
  padding: 0.75rem;
  background: var(--tblr-bg-surface);
  color: var(--tblr-body-color);
  border: 1px solid var(--tblr-border-color);
  border-radius: var(--tblr-border-radius);
  box-shadow: 0 0.5rem 1rem rgba(0, 0, 0, 0.18);
  white-space: normal;
  overflow-wrap: anywhere;
}
.mmx-mobile-confirm {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 44px;
  padding: 0 0.45rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--tblr-body-color);
  white-space: nowrap;
}
.mmx-more-menu[open] > .mmx-more-dropdown.mmx-purge-pop {
  top: auto;
  bottom: calc(100% + 0.35rem);
}
@media (max-width: 575.98px) {
  .list-group-item:has(details[data-mmx-purge-confirm][open]) .btn-list {
    width: 100%;
  }
  details[data-mmx-purge-confirm][open] {
    display: flex !important;
    flex-direction: column-reverse;
    width: 100%;
  }
  details[data-mmx-purge-confirm][open] > summary {
    align-self: flex-start;
    margin-top: 0.5rem;
  }
  .mmx-more-menu[open] > .mmx-more-dropdown.mmx-purge-pop {
    position: static;
    min-width: 0;
    width: 100%;
    max-width: none;
    margin-top: 0.5rem;
    box-shadow: none;
  }
}
/* R7: login hero SVG theme-aware fills */
.mmx-hero-bg { fill: #f1f5f9; stroke: #cbd5e1; }
.mmx-hero-node { fill: #ffffff; stroke: #94a3b8; }
.mmx-hero-line-muted { stroke: #cbd5e1; }
[data-bs-theme="dark"] .mmx-hero-bg {
  fill: var(--tblr-bg-surface-secondary, #1b2434);
  stroke: var(--tblr-border-color, #2c3a4f);
}
[data-bs-theme="dark"] .mmx-hero-node {
  fill: var(--tblr-bg-surface, #151f2c);
  stroke: #475569;
}
[data-bs-theme="dark"] .mmx-hero-line-muted {
  stroke: #475569;
}
/* R16: prevent horizontal overflow at 375px across feed, item, login, and sources */
.page,
.page-center {
  overflow-x: clip;
}
.memex-hero-svg {
  max-width: 100%;
  height: auto;
}
.memex-login-cmd {
  overflow-wrap: normal;
  word-break: normal;
  white-space: normal;
  max-width: 100%;
}
.memex-md code {
  overflow-wrap: anywhere;
  word-break: break-word;
}
.memex-md pre {
  max-width: 100%;
  overflow-x: auto;
}
.memex-md pre code {
  overflow-wrap: normal;
  word-break: normal;
}
.mmx-feed-shell,
.mmx-feed-main,
.mmx-list,
.mmx-card,
.mmx-card .card-body {
  min-width: 0;
  max-width: 100%;
}
.mmx-list-line1,
.mmx-list-line2 {
  overflow-wrap: anywhere;
}
@media (max-width: 575.98px) {
  .mmx-sources-table thead { display: none; }
  .mmx-sources-table,
  .mmx-sources-table tbody,
  .mmx-sources-table tr,
  .mmx-sources-table td {
    display: block;
    width: 100%;
  }
  .mmx-sources-table tr {
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--tblr-border-color);
  }
  .mmx-sources-table tr:last-child { border-bottom: 0; }
  .mmx-sources-table td {
    border: 0;
    padding: 0.15rem 0;
    text-align: left !important;
  }
  .mmx-sources-table td:empty { display: none; }
  .mmx-sources-table td[data-label]::before {
    content: attr(data-label) ": ";
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--tblr-secondary);
    text-transform: uppercase;
    letter-spacing: 0.02em;
  }
  .mmx-sources-table td.mmx-src-acts {
    margin-top: 0.5rem;
    padding-top: 0.4rem;
    border-top: 1px solid var(--tblr-border-color-translucent, rgba(128,128,128,0.15));
  }
  .mmx-sources-table td.mmx-src-acts .btn-list {
    justify-content: flex-start !important;
    flex-wrap: wrap !important;
  }
}
/* M50: Improve row quick-rewrite popovers */
.mmx-improve-pop {
  position: relative;
}
.mmx-improve-pop > summary {
  list-style: none;
  cursor: pointer;
}
.mmx-improve-pop > summary::-webkit-details-marker {
  display: none;
}
.mmx-improve-pop[open] > .dropdown-menu {
  display: block;
}
.mmx-improve-card {
  min-width: 13rem;
  left: 0;
  right: auto;
}
.mmx-improve-card-wide {
  min-width: 18rem;
  max-width: min(24rem, 90vw);
}
.mmx-lang-info > summary {
  list-style: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
}
.mmx-lang-info > summary::-webkit-details-marker {
  display: none;
}
.mmx-lang-info-body {
  margin-top: 0.375rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
  color: var(--tblr-body-color);
  font-size: 0.8125rem;
}
.mmx-info-btn {
  width: 1.25rem;
  height: 1.25rem;
  min-width: 1.25rem;
  min-height: 1.25rem;
  vertical-align: -0.15em;
}
details[data-mmx-item-menu][open] > .mmx-more-dropdown {
  right: 0;
  left: auto;
  top: calc(100% + 0.35rem);
}
.mmx-item-menu-slot[hidden] {
  display: none !important;
}
@media (max-width: 575.98px) {
  .mmx-item-menu-slot > .mmx-more-dropdown {
    display: block;
    position: static;
    width: 100%;
    min-width: 0;
    margin: -0.5rem 0 0.75rem;
    scroll-margin-bottom: 1rem;
    box-shadow: none;
  }
}
.mmx-run-detail summary,
.mmx-cite-passages summary {
  cursor: pointer;
}
.mmx-research-strip {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}
.mmx-research-entry {
  padding: 0.4rem 0.75rem;
  font-size: 0.875rem;
  border: 1px solid var(--tblr-border-color);
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface-secondary);
}
/* M48: source-set category mark + Sources page category chips */
.mmx-cat-src-mark {
  font-size: 0.82em;
  opacity: 0.72;
  font-weight: 400;
}
.cat .mmx-cat-src-mark {
  margin-inline-start: 0.2em;
  padding-inline-start: 0.35em;
  border-inline-start: 1px solid currentColor;
}
.mmx-cat-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.8125rem;
}
.mmx-cat-chip-rm {
  background: none;
  border: 0;
  padding: 0 0.25rem;
  color: var(--tblr-secondary);
  cursor: pointer;
  line-height: 1;
  font-size: 1.1rem;
  font-weight: 600;
  min-width: 44px;
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.mmx-cat-chip-rm:hover,
.mmx-cat-chip-rm:focus-visible {
  color: var(--tblr-danger);
}
.mmx-webmcp-bar {
  padding-top: 0.75rem;
}
.mmx-webmcp-bar:empty {
  display: none;
}
.mmx-webmcp-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
  padding: 0.5rem 0.75rem;
  margin-bottom: 0.5rem;
  font-size: 0.875rem;
  border: 1px solid var(--tblr-border-color);
  border-left: 3px solid var(--tblr-primary);
  border-radius: var(--tblr-border-radius);
  background: var(--tblr-bg-surface);
}
.mmx-webmcp-item:last-child {
  margin-bottom: 0;
}
.mmx-webmcp-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35rem 0.5rem;
  min-width: 0;
  flex: 1 1 16rem;
}
.mmx-webmcp-actions {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex: none;
}
.mmx-more-menu[open] > .mmx-more-dropdown.mmx-chat-pop {
  min-width: min(22rem, calc(100vw - 2rem));
  max-width: min(28rem, calc(100vw - 2rem));
}
@media (max-width: 575.98px) {
  .mmx-more-menu[open] > .mmx-more-dropdown.mmx-chat-pop {
    position: fixed;
    left: 0.75rem;
    right: 0.75rem;
    bottom: 0.75rem;
    top: auto;
    min-width: 0;
    width: auto;
    max-width: none;
    max-height: calc(100dvh - 1.5rem);
    display: flex;
    flex-direction: column;
    margin-top: 0.25rem;
  }
  .mmx-more-menu[open] > .mmx-chat-pop .mmx-chat-history {
    flex: 1 1 auto;
    max-height: none;
    min-height: 0;
  }
}
.mmx-chat-history {
  overflow-y: auto;
  max-height: min(20rem, 50vh);
  margin-bottom: 0.5rem;
}
.mmx-chat-history:empty { display: none; }
.mmx-chat-hint { margin-bottom: 0.5rem; }
.mmx-chat-turn {
  margin-bottom: 0.5rem;
  display: flex;
  gap: 0.375rem;
  align-items: flex-start;
}
.mmx-chat-turn-icon {
  flex-shrink: 0;
  width: 1.25rem;
  height: 1.25rem;
  margin-top: 0.25rem;
  color: var(--tblr-secondary);
}
.mmx-chat-bubble {
  flex: 1;
  min-width: 0;
  max-width: 85%;
  padding: 0.375rem 0.5rem;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
  line-height: 1.4;
}
.mmx-chat-turn-user {
  flex-direction: row-reverse;
}
.mmx-chat-turn-user .mmx-chat-bubble {
  background: var(--mmx-chat-user-bg);
  text-align: left;
  border-radius: 0.375rem 0.375rem 0.125rem 0.375rem;
}
.mmx-chat-turn-assistant .mmx-chat-bubble {
  background: var(--mmx-chat-ai-bg);
  border-radius: 0.375rem 0.375rem 0.375rem 0.125rem;
}
.mmx-chat-turn-assistant .mmx-chat-bubble .memex-md {
  font-size: 0.8125rem;
}
:root {
  --mmx-chat-user-bg: #dbeafe;
  --mmx-chat-ai-bg: #ede9fe;
}
[data-bs-theme="dark"] {
  --mmx-chat-user-bg: #1e3a5f;
  --mmx-chat-ai-bg: #2d2250;
}
.mmx-chat-cost {
  font-size: 0.6875rem;
  color: var(--tblr-secondary);
  margin-top: 0.125rem;
}
.mmx-chat-input-row textarea {
  flex: 1;
  resize: none;
  min-height: 2rem;
  max-height: 5rem;
  font-size: 0.8125rem;
}
.mmx-chat-refused {
  padding: 0.25rem 0;
  color: var(--tblr-secondary);
  font-size: 0.8125rem;
}
.mmx-chat-loading {
  padding: 0.25rem 0;
  color: var(--tblr-secondary);
  font-size: 0.8125rem;
  font-style: italic;
}
.mmx-chat-related a {
  display: block;
  padding: 0.125rem 0;
}
.mmx-chat-turn-actions {
  display: flex;
  gap: 0.25rem;
  margin-top: 0.125rem;
}
/* M51 rule 9: left-edge status classes (shared; w5 will fold into shared components) */
.mmx-edge-red {
  border-left: 3px solid var(--tblr-danger) !important;
}
.mmx-edge-orange {
  border-left: 3px solid var(--tblr-orange) !important;
}
.mmx-edge-amber {
  border-left: 3px solid var(--tblr-warning) !important;
}
/* the pick checkboxes on To confirm and the request's page: outlines at least 3:1 on the card (4.5:1 light, 4.4:1 dark) */
[data-mmx-choose-form] .form-check-input:not(:checked) {
  border-color: #767676;
}
[data-bs-theme="dark"] [data-mmx-choose-form] .form-check-input:not(:checked) {
  border-color: #8a8a8a;
}
.mmx-edge-grey {
  border-left: 3px solid var(--tblr-secondary) !important;
}
.mmx-edge-lightgrey {
  border-left: 3px solid var(--tblr-border-color-dark, var(--tblr-gray-400)) !important;
}
.mmx-edge-green {
  border-left: 3px solid var(--tblr-success) !important;
}
.mmx-edge-blue {
  border-left: 3px solid var(--tblr-primary) !important;
}
/* Accessibility: button contrast ≥ 4.5:1 against #fbfbfb text; solid fills, no gradient */
:root {
  --mmx-btn-primary-bg: #0064c3;
  --mmx-btn-primary-hover: #005ab4;
  --mmx-btn-primary-active: #0055aa;
  --mmx-btn-danger-bg: #c82d2f;
  --mmx-btn-danger-hover: #be2326;
  --mmx-btn-danger-active: #af1e20;
  --mmx-btn-fg: #fbfbfb;
  --mmx-focus-ring: #066fd1;
}
.btn-primary {
  --tblr-btn-bg: var(--mmx-btn-primary-bg);
  --tblr-btn-hover-bg: var(--mmx-btn-primary-hover);
  --tblr-btn-active-bg: var(--mmx-btn-primary-active);
  --tblr-btn-color: var(--mmx-btn-fg);
  --tblr-btn-hover-color: var(--mmx-btn-fg);
  --tblr-btn-active-color: var(--mmx-btn-fg);
  background-image: none;
}
.btn-danger {
  --tblr-btn-bg: var(--mmx-btn-danger-bg);
  --tblr-btn-hover-bg: var(--mmx-btn-danger-hover);
  --tblr-btn-active-bg: var(--mmx-btn-danger-active);
  --tblr-btn-color: var(--mmx-btn-fg);
  --tblr-btn-hover-color: var(--mmx-btn-fg);
  --tblr-btn-active-color: var(--mmx-btn-fg);
  background-image: none;
}
[data-bs-theme="dark"] {
  --mmx-focus-ring: #3585d4;
}
/* Accessibility: focus ring ≥ 3:1 against card surface in both themes */
.form-control:focus,
.form-control:focus-within,
.form-select:focus,
textarea.form-control:focus {
  --tblr-focus-ring-color: var(--mmx-focus-ring);
  --tblr-control-focus-border-color: var(--mmx-focus-ring);
}
`;

const MEMEX_JS = `// Self-hosted progressive enhancement for Memex Web (script-src 'self', no inline handlers).
(function () {
  // 1. Auto-submit selects marked data-autosubmit
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!(t instanceof HTMLElement) || !t.matches('[data-autosubmit]')) return;
    var form = t.closest('form');
    if (!form) return;
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  });

  // 1b. Capture selection into + Idea quote on pointerdown or keyboard open, and close menus on Escape / outside click
  function fillIdeaQuote(trigger) {
    var sel = typeof window.getSelection === 'function' ? String(window.getSelection() || '').trim() : '';
    if (!sel) return;
    var wrap = trigger.closest('[data-mmx-idea-add]');
    var input = wrap && wrap.querySelector('[data-mmx-idea-quote]');
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) input.value = sel.slice(0, 600);
  }
  document.addEventListener('pointerdown', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    var trigger = t.closest('[data-mmx-idea-open]');
    if (trigger) fillIdeaQuote(trigger);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      var t = e.target;
      if (t instanceof Element) {
        var trigger = t.closest('[data-mmx-idea-open]');
        if (trigger) fillIdeaQuote(trigger);
      }
    }
    if (e.key !== 'Escape') return;
    document.querySelectorAll('details.memex-user-menu[open], details.mmx-more-menu[open]').forEach(function (d) { d.removeAttribute('open'); });
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.memex-user-menu, .mmx-more-menu')) {
      document.activeElement.blur();
    }
  });
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (t instanceof Element) {
      var closer = t.closest('[data-mmx-pop-close]');
      if (closer) {
        var det = closer.closest('details');
        if (det) det.removeAttribute('open');
        return;
      }
    }
    document.querySelectorAll('details.memex-user-menu[open], details.mmx-more-menu[open], details.mmx-improve-pop[open]').forEach(function (d) {
      if (d.hasAttribute('data-mmx-item-menu') && t instanceof Node) {
        var slot = document.querySelector('[data-mmx-item-menu-slot]');
        if (slot && slot.contains(t)) return;
      }
      if (!(t instanceof Node) || !d.contains(t)) d.removeAttribute('open');
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('details.mmx-more-menu[open], details.mmx-improve-pop[open]').forEach(function (d) {
      d.removeAttribute('open');
    });
  });
  // R15: global double-submit guard for POST forms (re-enabled on pageshow / bfcache restore)
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (e.defaultPrevented) return;
    if ((form.method || '').toLowerCase() !== 'post') return;
    if (form.hasAttribute('data-mmx-no-submit-guard')) return;
    if (form.dataset.mmxSubmitting === '1') {
      e.preventDefault();
      return;
    }
    form.dataset.mmxSubmitting = '1';
    window.setTimeout(function () {
      var btns = form.querySelectorAll('button:not([type="button"]):not([type="reset"]), input[type="submit"]');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if ((b instanceof HTMLButtonElement || b instanceof HTMLInputElement) && !b.disabled) {
          b.disabled = true;
          b.setAttribute('data-mmx-submit-disabled', '1');
        }
      }
    }, 0);
  });
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[data-mmx-submitting]').forEach(function (f) {
      if (f instanceof HTMLFormElement) delete f.dataset.mmxSubmitting;
    });
    document.querySelectorAll('[data-mmx-submit-disabled]').forEach(function (b) {
      if (b instanceof HTMLButtonElement || b instanceof HTMLInputElement) b.disabled = false;
      b.removeAttribute('data-mmx-submit-disabled');
    });
  });
  document.querySelectorAll('details.mmx-improve-pop').forEach(function (d) {
    d.addEventListener('toggle', function () {
      if (!d.hasAttribute('open')) return;
      document.querySelectorAll('details.mmx-improve-pop[open]').forEach(function (other) {
        if (other !== d) other.removeAttribute('open');
      });
      var ta = d.querySelector('textarea');
      if (ta instanceof HTMLTextAreaElement) ta.focus();
    });
  });

  // 1c-pre. Mobile inline item ⋯ menu (≤575.98px, trigger stays put + scrollIntoView) & desktop R6 flip
  var itemMenuMq = window.matchMedia ? window.matchMedia('(max-width: 575.98px)') : null;
  var undockItemMenu = function () {
    var slot = document.querySelector('[data-mmx-item-menu-slot]');
    var det = document.querySelector('details[data-mmx-item-menu]');
    if (!slot || !det) return;
    var dd = slot.querySelector('.mmx-more-dropdown');
    if (dd) det.appendChild(dd);
    slot.setAttribute('hidden', '');
  };
  if (itemMenuMq && typeof itemMenuMq.addEventListener === 'function') {
    itemMenuMq.addEventListener('change', function (ev) {
      if (!ev.matches) undockItemMenu();
    });
  }
  document.addEventListener('toggle', function (e) {
    var d = e.target;
    if (!(d instanceof HTMLElement) || !d.classList.contains('mmx-more-menu')) return;
    if (d.hasAttribute('data-mmx-item-menu')) {
      if (!d.hasAttribute('open')) {
        d.classList.remove('mmx-menu-up');
        undockItemMenu();
        return;
      }
      if (itemMenuMq && itemMenuMq.matches) {
        var slot = document.querySelector('[data-mmx-item-menu-slot]');
        var ddMob = d.querySelector('.mmx-more-dropdown') || (slot && slot.querySelector('.mmx-more-dropdown'));
        if (slot && ddMob) {
          d.classList.remove('mmx-menu-up');
          slot.appendChild(ddMob);
          slot.removeAttribute('hidden');
          requestAnimationFrame(function () {
            var mb = ddMob.getBoundingClientRect().bottom;
            var vh = window.innerHeight;
            if (mb > vh) window.scrollBy({ top: mb - vh + 16, behavior: 'instant' });
          });
          return;
        }
      }
    }
    if (!d.hasAttribute('open')) { d.classList.remove('mmx-menu-up'); return; }
    var dd = d.querySelector('.mmx-more-dropdown');
    if (!dd) return;
    d.classList.remove('mmx-menu-up');
    var dr = dd.getBoundingClientRect();
    if (dr.bottom > window.innerHeight) {
      d.classList.add('mmx-menu-up');
    }
  }, true);

  // 1c. M37 suggested-ideas review form: warn before leaving with unsaved changes + live decided count
  var reviewForm = document.querySelector('form[data-mmx-review-form]');
  if (reviewForm instanceof HTMLFormElement) {
    var reviewDirty = reviewForm.hasAttribute('data-mmx-review-dirty');
    var countEl = reviewForm.querySelector('[data-mmx-review-count]');
    var updateReviewCount = function () {
      if (!countEl) return;
      var acc = reviewForm.querySelectorAll('input[type="radio"][value="accept"]:checked').length;
      var rej = reviewForm.querySelectorAll('input[type="radio"][value="reject"]:checked').length;
      var parts = [];
      if (acc) parts.push(acc + ' accepted');
      if (rej) parts.push(rej + ' rejected');
      countEl.textContent = parts.join(' · ');
    };
    reviewForm.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        reviewDirty = false;
        if (typeof reviewForm.requestSubmit === 'function') reviewForm.requestSubmit();
        else reviewForm.submit();
        return;
      }
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.classList.contains('mmx-prop-name')) {
        e.preventDefault();
        e.target.blur();
      }
    });
    reviewForm.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t instanceof HTMLElement)) return;
      var moreBtn = t.closest('[data-mmx-prop-more]');
      if (moreBtn instanceof HTMLButtonElement) {
        var pid = moreBtn.getAttribute('data-mmx-prop-more');
        var box = pid ? document.getElementById('prop-more-' + pid) : null;
        if (box) {
          var willOpen = box.hasAttribute('hidden');
          if (willOpen) box.removeAttribute('hidden');
          else box.setAttribute('hidden', '');
          moreBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        }
        return;
      }
      var editBtn = t.closest('[data-mmx-prop-edit]');
      if (!editBtn) return;
      var id = editBtn.getAttribute('data-mmx-prop-edit');
      var inp = id ? reviewForm.querySelector('input[name="name_' + id + '"]') : null;
      if (inp instanceof HTMLInputElement) {
        inp.focus();
        inp.select();
      }
    });
    reviewForm.addEventListener('input', function () { reviewDirty = true; });
    reviewForm.addEventListener('change', function () { reviewDirty = true; updateReviewCount(); });
    reviewForm.addEventListener('submit', function () { reviewDirty = false; });
    window.addEventListener('beforeunload', function (e) {
      if (!reviewDirty) return;
      e.preventDefault();
      e.returnValue = '';
    });
    updateReviewCount();
  }

  // 1d. Progressive "Select all" checkboxes (data-mmx-select-all="<checkbox-name>")
  // Never changes row checkboxes on load; only syncs its own checked/indeterminate state from them.
  var selectAllMasters = document.querySelectorAll('input[type="checkbox"][data-mmx-select-all]');
  if (selectAllMasters.length) {
    var targetsOf = function (master) {
      var name = master.getAttribute('data-mmx-select-all');
      if (!name) return [];
      var scope = master.closest('[data-mmx-select-scope]') || master.closest('form') || document;
      var all = scope.querySelectorAll('input[type="checkbox"]');
      var out = [];
      for (var i = 0; i < all.length; i++) {
        var cb = all[i];
        if (cb === master || cb.getAttribute('name') !== name) continue;
        if (cb.disabled || cb.hidden || cb.closest('[hidden]')) continue;
        out.push(cb);
      }
      return out;
    };
    var syncSelectAll = function (master) {
      var rows = targetsOf(master);
      var checked = 0;
      for (var i = 0; i < rows.length; i++) if (rows[i].checked) checked++;
      master.checked = rows.length > 0 && checked === rows.length;
      master.indeterminate = checked > 0 && checked < rows.length;
    };
    var syncAllInForm = function (form) {
      var root = form || document;
      var list = root.querySelectorAll('input[type="checkbox"][data-mmx-select-all]');
      for (var i = 0; i < list.length; i++) syncSelectAll(list[i]);
    };
    for (var i = 0; i < selectAllMasters.length; i++) {
      var m = selectAllMasters[i];
      var wrap = m.closest('.mmx-select-all');
      if (wrap) wrap.hidden = false;
      syncSelectAll(m);
    }
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!(t instanceof HTMLInputElement) || t.type !== 'checkbox') return;
      var form = t.closest('form');
      if (t.hasAttribute('data-mmx-select-all')) {
        var next = t.checked;
        t.indeterminate = false;
        var rows = targetsOf(t);
        for (var j = 0; j < rows.length; j++) rows[j].checked = next;
        syncAllInForm(form);
        return;
      }
      if (t.name) syncAllInForm(form);
    });
  }

  // 2. Extensible shortcut hook (e.g. for sidebar Ctrl+B / "\\")
  var customHandlers = Object.create(null);
  window.memexShortcuts = {
    register: function (combo, fn) {
      if (typeof combo === 'string' && typeof fn === 'function') {
        customHandlers[combo.toLowerCase()] = fn;
      }
    },
  };

  function isEditable(el) {
    if (!(el instanceof HTMLElement)) return false;
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return Boolean(el.closest('[contenteditable="true"], [contenteditable=""]'));
  }

  function getModal() {
    return document.getElementById('memex-shortcuts-modal');
  }

  function isModalOpen() {
    var m = getModal();
    return Boolean(m && m.classList.contains('memex-modal-open'));
  }

  function openModal() {
    var m = getModal();
    if (!m) return;
    m.classList.add('show', 'memex-modal-open');
    m.setAttribute('aria-hidden', 'false');
    var closeBtn = m.querySelector('[data-shortcuts-close]');
    if (closeBtn instanceof HTMLElement) closeBtn.focus();
  }

  function closeModal() {
    var m = getModal();
    if (!m) return;
    m.classList.remove('show', 'memex-modal-open');
    m.setAttribute('aria-hidden', 'true');
  }

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('[data-shortcuts-open]')) {
      e.preventDefault();
      openModal();
      return;
    }
    if (t.closest('[data-shortcuts-close]')) {
      e.preventDefault();
      closeModal();
      return;
    }
    var m = getModal();
    if (m && t === m && isModalOpen()) {
      closeModal();
    }
  });

  // Feed card selection state
  var selectedIdx = -1;
  function getCards() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-shortcut-card]'));
  }
  function selectCard(idx) {
    var cards = getCards();
    if (!cards.length) return null;
    var next = Math.max(0, Math.min(idx, cards.length - 1));
    if (selectedIdx >= 0 && selectedIdx < cards.length) {
      cards[selectedIdx].classList.remove('memex-card-selected');
    }
    selectedIdx = next;
    var card = cards[selectedIdx];
    card.classList.add('memex-card-selected');
    if (typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest' });
    }
    var target = card.querySelector('[data-shortcut-open]');
    if (!(target instanceof HTMLElement)) {
      if (!card.hasAttribute('tabindex')) card.setAttribute('tabindex', '-1');
      target = card;
    }
    if (typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (_err) { target.focus(); }
    }
    return card;
  }

  function triggerAction(scope, name) {
    if (!scope) return false;
    var btn = scope.querySelector('[data-shortcut-action="' + name + '"]');
    if (!(btn instanceof HTMLElement)) return false;
    btn.click();
    return true;
  }

  var gPending = false;
  var gTimer = 0;
  function clearG() {
    gPending = false;
    if (gTimer) {
      clearTimeout(gTimer);
      gTimer = 0;
    }
  }

  window.addEventListener('keydown', function (e) {
    // Custom modifier combos (e.g. Ctrl+B / Cmd+B hook for sidebar, capture phase so Firefox doesn't open Bookmarks)
    if ((e.ctrlKey || e.metaKey) && !(e.ctrlKey && e.metaKey) && !e.altKey && !e.shiftKey) {
      var modPrefix = e.metaKey ? 'meta+' : 'ctrl+';
      var modKey = modPrefix + String(e.key || '').toLowerCase();
      if (customHandlers[modKey] && !isEditable(e.target)) {
        e.preventDefault();
        customHandlers[modKey](e);
      }
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (isEditable(e.target)) return;

    var key = e.key;
    if (isModalOpen()) {
      if (key === 'Escape' || key === '?') {
        e.preventDefault();
        closeModal();
      }
      return;
    }

    if (customHandlers[String(key || '').toLowerCase()]) {
      e.preventDefault();
      customHandlers[String(key || '').toLowerCase()](e);
      return;
    }

    if (gPending) {
      clearG();
      var dest = key === 'f' ? '/' : key === 'c' ? '/confirm' : key === 's' ? '/sources' : key === 't' ? '/status' : key === ',' ? '/config/categories' : null;
      if (dest) {
        e.preventDefault();
        window.location.assign(dest);
      }
      return;
    }

    if (key === 'g' && !e.shiftKey) {
      gPending = true;
      gTimer = window.setTimeout(clearG, 1000);
      return;
    }

    if (key === '?') {
      e.preventDefault();
      openModal();
      return;
    }
    if (key === '/') {
      var search = document.querySelector('input[name="q"]');
      e.preventDefault();
      if (search instanceof HTMLInputElement) {
        search.focus();
        search.select();
      } else {
        window.location.assign('/');
      }
      return;
    }
    if (key === 'a') {
      e.preventDefault();
      window.location.assign('/add');
      return;
    }
    if (key === 'w') {
      e.preventDefault();
      toggleWide();
      return;
    }
    if (key === 'v') {
      var nextView = document.querySelector('[data-mmx-view-switch] a:not([aria-current="true"])');
      if (nextView instanceof HTMLAnchorElement) {
        e.preventDefault();
        window.location.assign(nextView.href);
      }
      return;
    }
    if (key === 't') {
      var scopeEl = document.querySelector('[data-mmx-scope-switch] a[aria-current="true"], [data-mmx-scope-switch] a, [data-mmx-scope-switch] summary');
      if (scopeEl instanceof HTMLElement) {
        e.preventDefault();
        scopeEl.focus();
      }
      return;
    }

    var cards = getCards();
    if (cards.length) {
      if (key === 'j') {
        e.preventDefault();
        selectCard(selectedIdx < 0 ? 0 : selectedIdx + 1);
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        selectCard(selectedIdx < 0 ? 0 : selectedIdx - 1);
        return;
      }
      if (key === 'x') {
        return;
      }
      var activeCard = selectedIdx >= 0 && selectedIdx < cards.length ? cards[selectedIdx] : null;
      if (!activeCard) return;
      if (key === 'o' || (key === 'Enter' && !(e.target instanceof HTMLElement && e.target.closest('a, button, form')))) {
        var link = activeCard.querySelector('[data-shortcut-open]');
        if (link instanceof HTMLAnchorElement) {
          e.preventDefault();
          window.location.assign(link.href);
        }
        return;
      }
      if (key === 's') { e.preventDefault(); triggerAction(activeCard, 'star'); return; }
      if (key === '+' || key === '=') { e.preventDefault(); triggerAction(activeCard, 'up'); return; }
      if (key === '-' || key === '\\u2212') { e.preventDefault(); triggerAction(activeCard, 'down'); return; }
      if (key === 'r') { e.preventDefault(); triggerAction(activeCard, 'read'); return; }
      if (key === 'e') { e.preventDefault(); triggerAction(activeCard, 'archive'); return; }
      return;
    }

    var itemScope = document.querySelector('[data-shortcut-item]');
    if (itemScope) {
      if (key === 's') { e.preventDefault(); triggerAction(itemScope, 'star'); return; }
      if (key === '+' || key === '=') { e.preventDefault(); triggerAction(itemScope, 'up'); return; }
      if (key === '-' || key === '\\u2212') { e.preventDefault(); triggerAction(itemScope, 'down'); return; }
      if (key === 'r') { e.preventDefault(); triggerAction(itemScope, 'read'); return; }
      if (key === 'e') { e.preventDefault(); triggerAction(itemScope, 'archive'); return; }
      if (key === 'u' || key === 'Escape') {
        e.preventDefault();
        var back = itemScope.getAttribute('data-back-url') || '/';
        window.location.assign(back);
        return;
      }
    }
  }, true);

  // 3. Left facet panel toggle (Ctrl+B, Cmd+B, "\\") and collapsible section cookies
  function togglePanel() {
    var shell = document.querySelector('.mmx-feed-shell');
    if (!shell) return;
    var isXl = typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1200px)').matches
      : window.innerWidth >= 1200;
    if (!isXl) {
      var drawer = document.getElementById('mmx-facets-drawer');
      if (!drawer) return;
      var bs = window.bootstrap && window.bootstrap.Offcanvas;
      if (bs) {
        bs.getOrCreateInstance(drawer).toggle();
      } else {
        var open = drawer.classList.toggle('show');
        drawer.setAttribute('aria-modal', open ? 'true' : 'false');
        document.querySelectorAll('[data-mmx-panel-toggle]').forEach(function (b) {
          b.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
      }
      return;
    }
    var collapsed = shell.classList.toggle('mmx-panel-collapsed');
    document.cookie = 'mx_panel=' + (collapsed ? '0' : '1') + '; Path=/; Max-Age=31536000; SameSite=Lax';
    document.querySelectorAll('[data-mmx-panel-toggle]').forEach(function (b) {
      b.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
  }
  window.memexShortcuts.register('ctrl+b', togglePanel);
  window.memexShortcuts.register('meta+b', togglePanel);
  window.memexShortcuts.register('\\\\', togglePanel);

  function toggleWide() {
    var wide = document.body.classList.toggle('mmx-wide');
    document.cookie = 'mx_wide=' + (wide ? '1' : '0') + '; Path=/; Max-Age=31536000; SameSite=Lax';
    document.querySelectorAll('[data-mmx-container]').forEach(function (el) {
      if (wide) {
        el.classList.remove('container-xl');
        el.classList.add('container-fluid', 'px-3', 'px-xl-4');
      } else {
        el.classList.remove('container-fluid', 'px-3', 'px-xl-4');
        el.classList.add('container-xl');
      }
    });
    document.querySelectorAll('[data-mmx-wide-toggle]').forEach(function (b) {
      b.setAttribute('aria-pressed', wide ? 'true' : 'false');
      b.classList.toggle('btn-primary', wide);
      b.classList.toggle('btn-ghost-secondary', !wide);
    });
  }

  function savePanelSecCookie(mutator) {
    var cur = new Set();
    var m = document.cookie.match(/(?:^|;\s*)mx_panel_sec=([^;]*)/);
    if (m) {
      try { decodeURIComponent(m[1]).split(',').filter(Boolean).forEach(function (t) { cur.add(t); }); } catch (_) {}
    }
    mutator(cur);
    document.cookie = 'mx_panel_sec=' + encodeURIComponent(Array.from(cur).join(',')) + '; Path=/; Max-Age=31536000; SameSite=Lax';
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('[data-mmx-panel-toggle]')) {
      e.preventDefault();
      togglePanel();
      return;
    }
    if (t.closest('[data-mmx-wide-toggle]')) {
      e.preventDefault();
      toggleWide();
      return;
    }
    var copyBtn = t.closest('[data-mmx-copy]');
    if (copyBtn instanceof HTMLElement) {
      e.preventDefault();
      var val = copyBtn.getAttribute('data-mmx-copy') || '';
      if (val && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(val).then(function () {
          var prev = copyBtn.getAttribute('data-tip') || 'Copy URL';
          copyBtn.setAttribute('data-tip', 'Copied');
          window.setTimeout(function () { copyBtn.setAttribute('data-tip', prev); }, 1500);
        }).catch(function () {});
      }
      return;
    }
    var themeBtn = t.closest('[data-mmx-theme-set]');
    if (themeBtn instanceof HTMLElement) {
      e.preventDefault();
      var nextTheme = themeBtn.getAttribute('data-mmx-theme-set') || 'auto';
      if (nextTheme !== 'light' && nextTheme !== 'dark' && nextTheme !== 'auto') nextTheme = 'auto';
      document.cookie = 'mx_theme=' + nextTheme + '; Path=/; Max-Age=31536000; SameSite=Lax';
      var root = document.documentElement;
      root.setAttribute('data-mmx-theme', nextTheme);
      var mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
      var eff = (nextTheme === 'light' || nextTheme === 'dark') ? nextTheme : (mq && mq.matches ? 'dark' : 'light');
      root.setAttribute('data-bs-theme', eff);
      document.querySelectorAll('[data-mmx-theme-set]').forEach(function (btn) {
        var on = btn.getAttribute('data-mmx-theme-set') === nextTheme;
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.classList.toggle('active', on);
        var chk = btn.querySelector('.mmx-theme-check');
        if (chk) chk.classList.toggle('invisible', !on);
      });
      return;
    }
    var moreBtn = t.closest('[data-mmx-more]');
    if (moreBtn instanceof HTMLElement) {
      e.preventDefault();
      var sec = moreBtn.getAttribute('data-mmx-more') || '';
      var count = moreBtn.getAttribute('data-mmx-more-count') || '';
      var extras = document.querySelectorAll('[data-mmx-more-item="' + sec + '"]');
      var willExpand = extras.length > 0 && extras[0].classList.contains('d-none');
      extras.forEach(function (el) { el.classList.toggle('d-none', !willExpand); });
      moreBtn.textContent = willExpand ? 'Show less' : 'Show more (' + count + ')';
      savePanelSecCookie(function (set) {
        if (willExpand) set.add('more:' + sec);
        else set.delete('more:' + sec);
      });
    }
  });

  function positionTip(el) {
    if (!(el instanceof Element)) return;
    var tip = el.closest('.mmx-tip[data-tip]');
    if (!(tip instanceof HTMLElement)) return;
    if (tip.getAttribute('data-tip-pos') === 'right') return;
    var rect = tip.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var defaultBelow = Boolean(tip.closest('header.navbar, .mmx-filter-bar, .mmx-tip-below'));
    var cs = window.getComputedStyle(tip, '::after');
    var tipW = parseFloat(cs.width);
    if (!tipW || !isFinite(tipW)) {
      var txt = tip.getAttribute('data-tip') || '';
      tipW = Math.min(384, Math.max(48, txt.length * 7.2 + 16));
    }
    var tipH = parseFloat(cs.height);
    if (!tipH || !isFinite(tipH)) tipH = 28;
    var pad = 8;
    var needBelow = defaultBelow || rect.top < tipH + pad + 6;
    if (needBelow && rect.bottom + tipH + pad + 6 > vh && rect.top >= tipH + pad + 6) {
      needBelow = false;
    }
    tip.setAttribute('data-tip-pos', needBelow ? 'bottom' : 'top');
    var center = rect.left + rect.width / 2;
    if (center - tipW / 2 < pad) {
      tip.setAttribute('data-tip-align', 'left');
    } else if (center + tipW / 2 > vw - pad) {
      tip.setAttribute('data-tip-align', 'right');
    } else {
      tip.removeAttribute('data-tip-align');
    }
  }
  document.addEventListener('mouseenter', function (e) { positionTip(e.target); }, true);
  document.addEventListener('focusin', function (e) { positionTip(e.target); }, true);

  document.addEventListener('toggle', function (e) {
    var t = e.target;
    if (!(t instanceof HTMLDetailsElement) || !t.hasAttribute('data-mmx-sec')) return;
    var sec = t.getAttribute('data-mmx-sec') || '';
    if (!sec) return;
    savePanelSecCookie(function (set) {
      if (!t.open) set.add(sec);
      else set.delete(sec);
    });
  }, true);

  // M38: poll pending rewrite status until done, then navigate to the new item
  var rwPoll = document.querySelector('[data-mmx-rewrite-poll]');
  if (rwPoll) {
    var pollUrl = rwPoll.getAttribute('data-mmx-rewrite-poll');
    var tries = 0;
    var tick = function () {
      if (!pollUrl || ++tries > 120) return;
      fetch(pollUrl, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return;
          if (d.state === 'done' && d.rewrite_id) {
            window.location.href = '/item/' + d.rewrite_id;
          } else if (d.state === 'pending') {
            window.setTimeout(tick, 2000);
          } else if (d.state === 'idle') {
            window.location.href = window.location.pathname;
          }
        })
        .catch(function () {});
    };
    window.setTimeout(tick, 2000);
  }

  // M48: Sources page category chip editor & folder prefix rules
  var srcCatForm = document.querySelector('[data-mmx-source-categories]');
  if (srcCatForm instanceof HTMLElement) {
    var chipsBox = srcCatForm.querySelector('[data-mmx-cat-chips]');
    var addInput = srcCatForm.querySelector('[data-mmx-cat-input]');
    var addBtn = srcCatForm.querySelector('[data-mmx-cat-add]');
    var createDetails = srcCatForm.querySelector('[data-mmx-cat-create]');
    var createIdInput = srcCatForm.querySelector('[data-mmx-cat-create-id]');
    var createDescInput = srcCatForm.querySelector('[data-mmx-cat-create-desc]');
    var createBtn = srcCatForm.querySelector('[data-mmx-cat-create-btn]');
    var knownList = document.getElementById('mmx-known-cats');
    var knownSet = new Set();
    if (knownList) {
      knownList.querySelectorAll('option').forEach(function (o) {
        var val = (o.value || '').trim();
        if (val) knownSet.add(val);
      });
    }
    var hasChip = function (id) {
      if (!chipsBox) return false;
      var inputs = chipsBox.querySelectorAll('input[name="categories"]');
      for (var i = 0; i < inputs.length; i++) {
        if (inputs[i] instanceof HTMLInputElement && inputs[i].value === id) return true;
      }
      return false;
    };
    var appendChip = function (id, desc) {
      if (!chipsBox || !id || hasChip(id)) return;
      var emptyNote = chipsBox.querySelector('[data-mmx-cat-empty]');
      if (emptyNote) emptyNote.remove();
      var span = document.createElement('span');
      span.className = 'badge bg-secondary-lt mmx-cat-chip';
      span.setAttribute('data-mmx-cat-chip', id);
      var hid = document.createElement('input');
      hid.type = 'hidden';
      hid.name = 'categories';
      hid.value = id;
      span.appendChild(hid);
      if (desc) {
        var did = document.createElement('input');
        did.type = 'hidden';
        did.name = 'cat_desc_id';
        did.value = id;
        var dval = document.createElement('input');
        dval.type = 'hidden';
        dval.name = 'cat_desc_val';
        dval.value = desc;
        span.appendChild(did);
        span.appendChild(dval);
      }
      var txt = document.createElement('span');
      txt.textContent = id;
      span.appendChild(txt);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mmx-cat-chip-rm';
      btn.setAttribute('data-mmx-cat-remove', '');
      btn.setAttribute('aria-label', 'Remove ' + id);
      btn.textContent = '×';
      span.appendChild(btn);
      chipsBox.appendChild(span);
    };
    var handleAdd = function () {
      if (!(addInput instanceof HTMLInputElement)) return;
      var val = addInput.value.trim().toLowerCase().replace(/\s+/g, '-');
      if (!val) return;
      if (knownSet.size && !knownSet.has(val) && createDetails instanceof HTMLDetailsElement && createIdInput instanceof HTMLInputElement) {
        createDetails.open = true;
        createIdInput.value = val;
        if (createDescInput instanceof HTMLInputElement) createDescInput.focus();
        addInput.value = '';
        return;
      }
      appendChip(val, '');
      addInput.value = '';
    };
    if (addBtn) addBtn.addEventListener('click', handleAdd);
    if (addInput instanceof HTMLInputElement) {
      addInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); handleAdd(); }
      });
    }
    if (createBtn) {
      createBtn.addEventListener('click', function () {
        if (!(createIdInput instanceof HTMLInputElement)) return;
        var id = createIdInput.value.trim().toLowerCase().replace(/\s+/g, '-');
        if (!id) return;
        var desc = createDescInput instanceof HTMLInputElement ? createDescInput.value.trim() : '';
        appendChip(id, desc);
        knownSet.add(id);
        createIdInput.value = '';
        if (createDescInput instanceof HTMLInputElement) createDescInput.value = '';
        if (createDetails instanceof HTMLDetailsElement) createDetails.open = false;
      });
    }
    var rulesList = srcCatForm.querySelector('[data-mmx-cat-rules-list]');
    var addRuleBtn = srcCatForm.querySelector('[data-mmx-rule-add]');
    if (addRuleBtn && rulesList) {
      addRuleBtn.addEventListener('click', function () {
        var row = document.createElement('div');
        row.className = 'row g-2 align-items-center mb-2 mmx-cat-rule-row';
        row.setAttribute('data-mmx-rule-row', '');
        var c1 = document.createElement('div');
        c1.className = 'col-sm-5';
        var i1 = document.createElement('input');
        i1.type = 'text';
        i1.name = 'rule_prefix';
        i1.className = 'form-control form-control-sm font-monospace';
        i1.placeholder = 'prefix/ (e.g. contracts/)';
        c1.appendChild(i1);
        var c2 = document.createElement('div');
        c2.className = 'col-sm-6';
        var i2 = document.createElement('input');
        i2.type = 'text';
        i2.name = 'rule_categories';
        i2.className = 'form-control form-control-sm';
        i2.placeholder = 'category ids (comma-separated)';
        c2.appendChild(i2);
        var c3 = document.createElement('div');
        c3.className = 'col-sm-1 text-end';
        var rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-ghost-secondary btn-sm btn-icon';
        rm.setAttribute('data-mmx-rule-remove', '');
        rm.setAttribute('aria-label', 'Remove rule');
        rm.textContent = '×';
        c3.appendChild(rm);
        row.appendChild(c1);
        row.appendChild(c2);
        row.appendChild(c3);
        rulesList.appendChild(row);
        i1.focus();
      });
    }
    srcCatForm.addEventListener('click', function (e) {
      var t = e.target;
      if (!(t instanceof Element)) return;
      var rmChip = t.closest('[data-mmx-cat-remove]');
      if (rmChip) {
        var chip = rmChip.closest('[data-mmx-cat-chip]');
        if (chip) chip.remove();
        return;
      }
      var rmRule = t.closest('[data-mmx-rule-remove]');
      if (rmRule) {
        var rRow = rmRule.closest('[data-mmx-rule-row]');
        if (rRow) rRow.remove();
      }
    });
  }
})();
`;

function loadTablerFile(subdir: 'css' | 'js', filename: string): string {
  const candidates = [
    join(import.meta.dir, 'assets', filename),
    resolve(import.meta.dir, '../../node_modules/@tabler/core/dist', subdir, filename),
    resolve(process.cwd(), 'node_modules/@tabler/core/dist', subdir, filename),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, 'utf8');
  }
  throw new Error(`memex web asset not found: ${filename} (searched ${candidates.join(', ')})`);
}

function loadLocalAsset(filename: string): Uint8Array<ArrayBuffer> {
  const candidates = [
    join(import.meta.dir, 'assets', filename),
    resolve(process.cwd(), 'src/web/assets', filename),
  ];
  for (const p of candidates) {
    if (existsSync(p)) {
      const raw = readFileSync(p);
      const out = new Uint8Array(raw.byteLength);
      out.set(raw);
      return out;
    }
  }
  throw new Error(`memex web asset not found: ${filename} (searched ${candidates.join(', ')})`);
}

type AssetBody = string | Uint8Array<ArrayBuffer>;
const cache = new Map<string, { body: AssetBody; hash: string }>();

const THEME_JS = `(function () {
  var root = document.documentElement;
  var m = document.cookie.match(/(?:^|;\\s*)mx_theme=(light|dark|auto)(?:;|$)/);
  var pref = m ? m[1] : (root.getAttribute('data-mmx-theme') || 'auto');
  var mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function apply() {
    var cur = root.getAttribute('data-mmx-theme') || pref;
    var eff = (cur === 'light' || cur === 'dark') ? cur : (mq && mq.matches ? 'dark' : 'light');
    root.setAttribute('data-bs-theme', eff);
  }
  root.setAttribute('data-mmx-theme', pref);
  apply();
  if (mq) {
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', apply);
    else if (typeof mq.addListener === 'function') mq.addListener(apply);
  }
})();
`;

const WEBMCP_JS = `(function () {
  var ac = new AbortController();
  var signal = ac.signal;
  var pollTimer = null;
  var bc = null;
  var PING_KEY = 'mmx-webmcp-ping';
  try { if (typeof BroadcastChannel === 'function') bc = new BroadcastChannel('mmx-webmcp'); } catch (e) { bc = null; }

  function stopAll() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    ac.abort();
    if (bc) { try { bc.close(); } catch (e) {} bc = null; }
  }
  window.addEventListener('pagehide', stopAll);
  var logoutForm = document.querySelector('form[action="/logout"]');
  if (logoutForm) logoutForm.addEventListener('submit', stopAll);

  var bar = document.getElementById('mmx-webmcp-bar');
  function clearBar() {
    if (!bar) return;
    while (bar.firstChild) bar.removeChild(bar.firstChild);
  }
  function makeHidden(name, value) {
    var inp = document.createElement('input');
    inp.type = 'hidden';
    inp.name = name;
    inp.value = value;
    return inp;
  }
  function renderPending(items) {
    if (!bar) return;
    clearBar();
    var back = bar.getAttribute('data-back') || '/';
    for (var i = 0; i < items.length; i++) {
      var p = items[i];
      var row = document.createElement('div');
      row.className = 'mmx-webmcp-item';
      row.setAttribute('data-webmcp-pending', p.id);

      var meta = document.createElement('div');
      meta.className = 'mmx-webmcp-meta';
      var badge = document.createElement('span');
      badge.className = 'badge bg-primary-lt text-primary text-uppercase';
      badge.textContent = p.op;
      var summary = document.createElement('span');
      summary.className = 'fw-medium';
      summary.textContent = p.summary;
      var est = document.createElement('span');
      est.className = 'text-secondary small';
      est.textContent = p.estimate;
      meta.appendChild(badge);
      meta.appendChild(summary);
      meta.appendChild(est);

      var form = document.createElement('form');
      form.method = 'post';
      form.action = '/webmcp/confirm';
      form.className = 'mmx-webmcp-actions';
      form.appendChild(makeHidden('_f', p._f));
      form.appendChild(makeHidden('pending', p.id));
      form.appendChild(makeHidden('back', back));

      var btnConfirm = document.createElement('button');
      btnConfirm.type = 'submit';
      btnConfirm.name = 'action';
      btnConfirm.value = 'confirm';
      btnConfirm.className = 'btn btn-sm btn-primary';
      btnConfirm.textContent = 'Confirm';

      var btnCancel = document.createElement('button');
      btnCancel.type = 'submit';
      btnCancel.name = 'action';
      btnCancel.value = 'cancel';
      btnCancel.className = 'btn btn-sm btn-outline-secondary';
      btnCancel.textContent = 'Cancel';

      form.appendChild(btnConfirm);
      form.appendChild(btnCancel);
      row.appendChild(meta);
      row.appendChild(form);
      bar.appendChild(row);
    }
  }

  function schedulePoll() {
    if (pollTimer || signal.aborted) return;
    pollTimer = setTimeout(function () {
      pollTimer = null;
      refreshPending();
    }, 2000);
  }
  function stopPoll() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }
  function pingTabs() {
    if (bc) { try { bc.postMessage('pending'); } catch (e) {} }
    try { localStorage.setItem(PING_KEY, String(Date.now())); } catch (e) {}
  }
  function refreshPending() {
    if (!bar || signal.aborted) return;
    fetch('/webmcp/pending', {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'same-origin',
      signal: signal
    }).then(function (r) {
      if (!r.ok) { stopPoll(); return null; }
      return r.json();
    }).then(function (d) {
      if (!d || !d.ok || !Array.isArray(d.pending)) { stopPoll(); return; }
      renderPending(d.pending);
      if (d.pending.length > 0) schedulePoll();
      else stopPoll();
    }).catch(function () { stopPoll(); });
  }
  function notifyPending() {
    pingTabs();
    refreshPending();
  }

  if (bar) {
    bar.addEventListener('submit', function (ev) {
      var form = ev.target;
      if (!form || form.tagName !== 'FORM') return;
      ev.preventDefault();
      var submitter = ev.submitter;
      var action = (submitter && submitter.value === 'cancel') ? 'cancel' : 'confirm';
      var fd = new FormData(form);
      fd.set('action', action);
      var buttons = form.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) buttons[i].disabled = true;
      fetch('/webmcp/confirm', {
        method: 'POST',
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
        signal: signal,
        body: new URLSearchParams(fd)
      }).then(function () {
        pingTabs();
        refreshPending();
      }).catch(function () {
        refreshPending();
      });
    });
    if (bar.children.length > 0) schedulePoll();
    if (bc) bc.addEventListener('message', function () { refreshPending(); });
    window.addEventListener('storage', function (ev) {
      if (ev.key === PING_KEY) refreshPending();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') refreshPending();
    });
  }

  var reg = (document.modelContext && typeof document.modelContext.registerTool === 'function')
    ? function (t, o) { return document.modelContext.registerTool(t, o); }
    : (window.toolManager && typeof window.toolManager.registerTool === 'function')
      ? function (t, o) { return window.toolManager.registerTool(t, o); }
      : null;
  if (!reg) return;

  function post(body) {
    return fetch('/webmcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      signal: signal,
      body: JSON.stringify(body)
    }).then(function (r) { return r.json(); });
  }
  function api(op, args) { return post({ op: op, args: args }); }
  function pendingStatus(op, pending) { return post({ op: op, pending: pending }); }
  function err(r) { return { error: r.message || r.error || 'unknown error' }; }

  var tools = [
    {
      name: 'search',
      naturalLanguageProperties: {
        description: 'Search the user\\'s knowledge base by keyword or meaning.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Search query' }, limit: { type: 'number', description: 'Max results (1-20, default 5)' } }, required: ['query'] },
        annotations: { readOnlyHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        return api('search', { query: input.query, limit: input.limit }).then(function (r) {
          if (!r.ok) return err(r);
          return { results: r.data, total: Array.isArray(r.data) ? r.data.length : 0 };
        });
      }
    },
    {
      name: 'show_item',
      naturalLanguageProperties: {
        description: 'Get the full details of an item by its numeric ID.',
        inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Item ID' } }, required: ['id'] },
        annotations: { readOnlyHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        return api('get', { id: input.id }).then(function (r) {
          return r.ok ? r.data : err(r);
        });
      }
    },
    {
      name: 'save_note',
      naturalLanguageProperties: {
        description: 'Save a text note.',
        inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'Note text' }, title: { type: 'string', description: 'Optional title' } }, required: ['text'] },
        annotations: { consequentialHint: true }
      },
      execute: function (input) {
        return api('add', { text: input.text, title: input.title }).then(function (r) {
          return r.ok ? r.data : err(r);
        });
      }
    },
    {
      name: 'save_link',
      naturalLanguageProperties: {
        description: 'Save a URL. The page will be fetched and stored.',
        inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'URL to save' }, note: { type: 'string', description: 'Optional note' } }, required: ['url'] },
        annotations: { consequentialHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        return api('link', { url: input.url, note: input.note }).then(function (r) {
          return r.ok ? r.data : err(r);
        });
      }
    },
    {
      name: 'ask',
      naturalLanguageProperties: {
        description: 'Ask a question answered from the user\\'s saved items.',
        inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'The question to answer' } }, required: ['question'] },
        annotations: { consequentialHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        return api('ask', { question: input.question }).then(function (r) {
          return r.ok ? r : err(r);
        });
      }
    },
    {
      name: 'research',
      naturalLanguageProperties: {
        description: 'Start research on an item. Standard research runs directly. Deep research may require confirmation in the memex page; call again with pending to check status.',
        inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Item ID' }, deep: { type: 'boolean', description: 'Deep research; may ask to confirm in the page' }, pending: { type: 'string', description: 'Pending ID from deep research to check status' } } },
        annotations: { consequentialHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        if (input && input.pending) return pendingStatus('research', input.pending).then(function (r) {
          return r.ok ? r : err(r);
        });
        return api('research', { id: input.id, deep: !!(input && input.deep) }).then(function (r) {
          if (r.ok && r.state === 'confirm-in-page') notifyPending();
          return r.ok ? r : err(r);
        });
      }
    },
    {
      name: 'rewrite',
      naturalLanguageProperties: {
        description: 'Rewrite an item into clean readable text.',
        inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Item ID' } }, required: ['id'] },
        annotations: { consequentialHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        return api('rewrite', { id: input.id }).then(function (r) {
          return r.ok ? r : err(r);
        });
      }
    },
    {
      name: 'chat_item',
      naturalLanguageProperties: {
        description: 'Send a message or action to an item\\'s document chat.',
        inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Item ID' }, text: { type: 'string', description: 'Free-text message' }, action: { type: 'string', description: 'One-click action: summarize, related, tasks, reply, wiki' } }, required: ['id'] },
        annotations: { consequentialHint: true, untrustedContentHint: true }
      },
      execute: function (input) {
        var args = { id: input.id };
        if (input.text) args.text = input.text;
        if (input.action) args.action = input.action;
        return api('chatitem', args).then(function (r) {
          return r.ok ? r : err(r);
        });
      }
    }
  ];

  var opts = { signal: signal };
  for (var i = 0; i < tools.length; i++) {
    try { reg(tools[i], opts); } catch (e) {
      if (e && e.name === 'NotSupportedError') {
        var t2 = Object.assign({}, tools[i]);
        t2.naturalLanguageProperties = Object.assign({}, t2.naturalLanguageProperties);
        delete t2.naturalLanguageProperties.outputSchema;
        try { reg(t2, opts); } catch (e2) { /* skip */ }
      }
    }
  }
})();
`;

const CHAT_PANEL_JS = `(function () {
  var pop = document.querySelector('[data-mmx-chat-pop]');
  if (!pop) return;
  var panel = pop.querySelector('.mmx-chat-pop');
  if (!panel) return;
  var itemId = Number(panel.getAttribute('data-item-id'));
  if (!itemId) return;
  var history = panel.querySelector('[data-mmx-chat-history]');
  var hint = panel.querySelector('[data-mmx-chat-hint]');
  var input = panel.querySelector('[data-mmx-chat-input]');
  var sendBtn = panel.querySelector('[data-mmx-chat-send]');
  var clearRow = panel.querySelector('[data-mmx-chat-clear-row]');
  var clearBtn = panel.querySelector('[data-mmx-chat-clear]');
  var actionsRow = panel.querySelector('[data-mmx-chat-actions]');
  var loading = false;
  var loaded = false;
  var lastDraft = '';

  var personSvg = '<svg class="mmx-chat-turn-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0"/><path d="M6 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"/></svg>';
  var robotSvg = '<svg class="mmx-chat-turn-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/><path d="M12 2v2"/><path d="M9 12v9"/><path d="M15 12v9"/><path d="M5 16l4 -2"/><path d="M15 14l4 2"/><path d="M9 18h6"/><path d="M10 8v.01"/><path d="M14 8v.01"/></svg>';

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      credentials: 'same-origin',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(function (r) { return r.json(); });
  }

  function updateVisibility() {
    var hasHistory = history && history.children.length > 0;
    if (hint) hint.hidden = hasHistory;
    if (clearRow) {
      clearRow.classList.toggle('d-none', !hasHistory);
      clearRow.classList.toggle('d-flex', hasHistory);
    }
  }

  function renderTurn(t) {
    var div = document.createElement('div');
    div.className = 'mmx-chat-turn mmx-chat-turn-' + (t.role === 'user' ? 'user' : 'assistant');
    div.setAttribute('data-turn-id', String(t.id));
    var iconEl = document.createElement('span');
    iconEl.innerHTML = t.role === 'user' ? personSvg : robotSvg;
    iconEl.setAttribute('aria-label', t.role === 'user' ? 'You' : 'AI');
    div.appendChild(iconEl.firstChild);
    var bubble = document.createElement('div');
    bubble.className = 'mmx-chat-bubble';
    if (t.role === 'user') {
      bubble.textContent = t.text || (t.action ? actionLabel(t.action) : '');
    } else {
      if (t.html) {
        var md = document.createElement('div');
        md.className = 'memex-md';
        md.innerHTML = t.html;
        bubble.appendChild(md);
      } else {
        bubble.textContent = t.text || '';
      }
      if (t.items && t.items.length) {
        var links = document.createElement('div');
        links.className = 'mmx-chat-related mt-1';
        for (var i = 0; i < t.items.length; i++) {
          var a = document.createElement('a');
          a.href = '/item/' + t.items[i].id;
          a.textContent = t.items[i].title || ('#' + t.items[i].id);
          links.appendChild(a);
        }
        bubble.appendChild(links);
      }
      if (t.cost_usd && t.cost_usd > 0) {
        var cost = document.createElement('div');
        cost.className = 'mmx-chat-cost';
        cost.textContent = '$' + Number(t.cost_usd).toFixed(4);
        bubble.appendChild(cost);
      }
      if (t.action !== 'related') {
        var acts = document.createElement('div');
        acts.className = 'mmx-chat-turn-actions';
        var saveBtn = document.createElement('button');
        saveBtn.className = 'btn btn-sm btn-outline-secondary';
        saveBtn.textContent = 'Save as note';
        saveBtn.addEventListener('click', function () { saveTurn(t.id); });
        acts.appendChild(saveBtn);
        bubble.appendChild(acts);
      }
    }
    div.appendChild(bubble);
    return div;
  }

  function actionLabel(a) {
    var labels = { summarize: 'Summarize', related: 'Related', tasks: 'Tasks', reply: 'Reply', wiki: 'Wiki' };
    return labels[a] || a;
  }

  function scrollBottom() {
    if (history) history.scrollTop = history.scrollHeight;
  }

  function showRefused(reason) {
    var messages = {
      external_models_off: "This source doesn't allow external models.",
      not_trusted: 'This item is not trusted for model use.',
      held: 'This item is held back by the secret scan.',
      budget_used_up: 'Daily budget used up.'
    };
    var div = document.createElement('div');
    div.className = 'mmx-chat-refused';
    div.textContent = messages[reason] || reason;
    if (history) history.appendChild(div);
    updateVisibility();
    scrollBottom();
  }

  var loadingEl = null;
  function setLoading(v) {
    loading = v;
    if (sendBtn) sendBtn.disabled = v;
    if (input) input.disabled = v;
    var btns = actionsRow ? actionsRow.querySelectorAll('button') : [];
    for (var i = 0; i < btns.length; i++) btns[i].disabled = v;
    if (v && !loadingEl && history) {
      loadingEl = document.createElement('div');
      loadingEl.className = 'mmx-chat-loading';
      loadingEl.textContent = 'Thinking\\u2026';
      history.appendChild(loadingEl);
      updateVisibility();
      scrollBottom();
    } else if (!v && loadingEl) {
      loadingEl.remove();
      loadingEl = null;
    }
  }

  function sendMessage(text, action) {
    if (loading) return;
    var body = {};
    if (text) body.text = text;
    if (action) body.action = action;
    lastDraft = '';
    if (input) input.value = '';
    setLoading(true);
    post('/api/items/' + itemId + '/chat', body).then(function (r) {
      setLoading(false);
      if (!r.ok) {
        lastDraft = text || '';
        if (input && lastDraft) input.value = lastDraft;
        showRefused(r.message || r.error || 'error');
        return;
      }
      var d = r.data;
      if (d.refused) { showRefused(d.message ? '\u26a0 ' + d.message : d.refused); return; }
      if (d.user_turn && history) history.appendChild(renderTurn(d.user_turn));
      if (d.turn && history) history.appendChild(renderTurn(d.turn));
      updateVisibility();
      scrollBottom();
    }).catch(function () {
      setLoading(false);
      lastDraft = text || '';
      if (input && lastDraft) input.value = lastDraft;
      showRefused('Network error');
    });
  }

  function loadHistory() {
    if (loaded && !loading) return;
    fetch('/api/items/' + itemId + '/chat', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    }).then(function (r) { return r.json(); }).then(function (r) {
      if (!r.ok || !r.data || !r.data.turns) return;
      if (history) history.innerHTML = '';
      for (var i = 0; i < r.data.turns.length; i++) {
        if (history) history.appendChild(renderTurn(r.data.turns[i]));
      }
      loaded = true;
      updateVisibility();
      scrollBottom();
    }).catch(function () {});
  }

  function clearHistory() {
    fetch('/api/items/' + itemId + '/chat', {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    }).then(function (r) { return r.json(); }).then(function (r) {
      if (r.ok && history) {
        history.innerHTML = '';
        updateVisibility();
      }
    }).catch(function () {});
  }

  function saveTurn(turnId) {
    post('/api/items/' + itemId + '/chat/' + turnId + '/save', {}).then(function (r) {
      if (r.ok && r.data && r.data.note_id) {
        var el = history ? history.querySelector('[data-turn-id="' + turnId + '"]') : null;
        if (el) {
          var acts = el.querySelector('.mmx-chat-turn-actions');
          if (acts) acts.innerHTML = '<a href="/item/' + r.data.note_id + '" class="btn btn-sm btn-outline-secondary">Saved as #' + r.data.note_id + '</a>';
        }
      }
    });
  }

  pop.addEventListener('toggle', function () {
    if (pop.hasAttribute('open')) {
      loadHistory();
      panel.style.right = '';
      var rect = panel.getBoundingClientRect();
      if (rect.left < 0 && getComputedStyle(panel).position !== 'fixed') {
        panel.style.right = rect.left + 'px';
      }
      if (input) input.focus();
    }
  });

  if (sendBtn && input) {
    sendBtn.addEventListener('click', function () {
      var text = input.value.trim();
      if (text) sendMessage(text, null);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.ctrlKey) {
        e.preventDefault();
        var text = input.value.trim();
        if (text) sendMessage(text, null);
      }
    });
  }

  if (actionsRow) {
    actionsRow.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-chat-action]');
      if (btn) sendMessage(null, btn.getAttribute('data-chat-action'));
    });
  }

  if (clearBtn) clearBtn.addEventListener('click', clearHistory);
})();
`;

const ASSETS: Record<string, AssetSpec> = {
  'tabler.min.css': {
    contentType: 'text/css; charset=utf-8',
    body: () => loadTablerFile('css', 'tabler.min.css'),
  },
  'tabler.min.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => loadTablerFile('js', 'tabler.min.js'),
  },
  'memex.css': {
    contentType: 'text/css; charset=utf-8',
    body: () => MEMEX_CSS,
  },
  'memex-mark.svg': {
    contentType: 'image/svg+xml; charset=utf-8',
    body: () => loadLocalAsset('memex-mark.svg'),
  },
  'apple-touch-icon.png': {
    contentType: 'image/png',
    body: () => loadLocalAsset('apple-touch-icon.png'),
  },
  'memex.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => MEMEX_JS,
  },
  'theme.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => THEME_JS,
  },
  'webmcp.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => WEBMCP_JS,
  },
  'chat-panel.js': {
    contentType: 'application/javascript; charset=utf-8',
    body: () => CHAT_PANEL_JS,
  },
};

export function contentHash(body: string | Uint8Array): string {
  const h = createHash('sha256');
  if (typeof body === 'string') h.update(body, 'utf8');
  else h.update(body);
  return h.digest('hex').slice(0, 10);
}

function getAsset(name: string): { spec: AssetSpec; body: AssetBody; hash: string } | null {
  const spec = Object.prototype.hasOwnProperty.call(ASSETS, name) ? ASSETS[name] : undefined;
  if (!spec) return null;
  let entry = cache.get(name);
  if (!entry) {
    const body = spec.body();
    entry = { body, hash: contentHash(body) };
    cache.set(name, entry);
  }
  return { spec, ...entry };
}

/** Content-hashed asset URL (`/assets/<name>?v=<10-hex>`) so deploys never serve stale CSS/JS. */
export function assetHash(name: string): string {
  const a = getAsset(name);
  if (!a) throw new Error(`unknown memex web asset: ${name}`);
  return a.hash;
}

export function assetUrl(name: string): string {
  return `/assets/${name}?v=${assetHash(name)}`;
}

export function serveAsset(pathname: string, version?: string | null): Response | null {
  if (!pathname.startsWith('/assets/')) return null;
  const name = pathname.slice('/assets/'.length);
  const a = getAsset(name);
  if (!a) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const cacheControl = version && version === a.hash
    ? 'private, max-age=31536000, immutable'
    : 'no-cache';
  return new Response(a.body, {
    headers: {
      'content-type': a.spec.contentType,
      'cache-control': cacheControl,
    },
  });
}

// Relative time scope tokens for feed/search/facets/IDEAs filtering (web default: 2w; API/CLI/MCP default: all).
// 2y and 5y are marked ideasOnly so the feed's own menu leaves them out, while the feed still accepts them.

export type TimeScope = '1w' | '2w' | '1m' | '2m' | '3m' | '6m' | '9m' | '1y' | '2y' | '5y' | 'all';

export const DEFAULT_WEB_SCOPE: TimeScope = '2w';

export const TIME_SCOPES: readonly {
  key: TimeScope;
  label: string;
  tip: string;
  phrase: string;
  days: number | null;
  primary?: boolean;
  ideasOnly?: boolean;
}[] = [
  { key: '1w', label: '1W', tip: 'Last week', phrase: 'the last week', days: 7, primary: true },
  { key: '2w', label: '2W', tip: 'Last 2 weeks (default)', phrase: 'the last 2 weeks', days: 14, primary: true },
  { key: '1m', label: '1M', tip: 'Last month', phrase: 'the last month', days: 30, primary: true },
  { key: '2m', label: '2M', tip: 'Last 2 months', phrase: 'the last 2 months', days: 60 },
  { key: '3m', label: '3M', tip: 'Last 3 months', phrase: 'the last 3 months', days: 90 },
  { key: '6m', label: '6M', tip: 'Last 6 months', phrase: 'the last 6 months', days: 180 },
  { key: '9m', label: '9M', tip: 'Last 9 months', phrase: 'the last 9 months', days: 270 },
  { key: '1y', label: '1Y', tip: 'Last year', phrase: 'the last year', days: 365 },
  { key: '2y', label: '2Y', tip: 'Last 2 years', phrase: 'the last 2 years', days: 730, ideasOnly: true },
  { key: '5y', label: '5Y', tip: 'Last 5 years', phrase: 'the last 5 years', days: 1825, ideasOnly: true },
  { key: 'all', label: 'All', tip: 'All time', phrase: 'all time', days: null },
];

const BY_KEY = new Map<string, (typeof TIME_SCOPES)[number]>(TIME_SCOPES.map(s => [s.key, s]));

export function parseScope(raw: string | null | undefined): TimeScope | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase();
  return BY_KEY.has(k) ? (k as TimeScope) : null;
}

export function scopeInfo(scope: TimeScope) {
  return BY_KEY.get(scope) ?? BY_KEY.get(DEFAULT_WEB_SCOPE)!;
}

/** Return interval days for a relative scope token (1w..1y), or null if not a relative scope token. */
export function scopeDays(raw: string | null | undefined): number | null {
  const k = parseScope(raw);
  if (!k) return null;
  return BY_KEY.get(k)!.days;
}

// Per-user language settings (M38, D60): up to 3 ISO 639-1 codes, ordered, first = preferred.

const ISO_639_1 = new Set([
  'aa','ab','af','ak','am','an','ar','as','av','ay','az','ba','be','bg','bh','bi','bm','bn','bo',
  'br','bs','ca','ce','ch','co','cr','cs','cu','cv','cy','da','de','dv','dz','ee','el','en','eo',
  'es','et','eu','fa','ff','fi','fj','fo','fr','fy','ga','gd','gl','gn','gu','gv','ha','he','hi',
  'ho','hr','ht','hu','hy','hz','ia','id','ie','ig','ii','ik','io','is','it','iu','ja','jv','ka',
  'kg','ki','kj','kk','kl','km','kn','ko','kr','ks','ku','kv','kw','ky','la','lb','lg','li','ln',
  'lo','lt','lu','lv','mg','mh','mi','mk','ml','mn','mr','ms','mt','my','na','nb','nd','ne','ng',
  'nl','nn','no','nr','nv','ny','oc','oj','om','or','os','pa','pi','pl','ps','pt','qu','rm','rn',
  'ro','ru','rw','sa','sc','sd','se','sg','si','sk','sl','sm','sn','so','sq','sr','ss','st','su',
  'sv','sw','ta','te','tg','th','ti','tk','tl','tn','to','tr','ts','tt','tw','ty','ug','uk','ur',
  'uz','ve','vi','vo','wa','wo','xh','yo','za','zh','zu',
]);

export const MAX_LANGUAGES = 3;

export function isLanguageCode(s: string): boolean {
  return ISO_639_1.has(s);
}

export function validateLanguages(codes: string[]): { ok: true; codes: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(codes)) return { ok: false, reason: 'languages must be an array' };
  if (codes.length > MAX_LANGUAGES) return { ok: false, reason: `at most ${MAX_LANGUAGES} languages` };
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of codes) {
    if (typeof raw !== 'string') return { ok: false, reason: 'each language must be a string' };
    const c = raw.toLowerCase().trim();
    if (!isLanguageCode(c)) return { ok: false, reason: `unknown language code: ${String(raw).slice(0, 20)}` };
    if (seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return { ok: true, codes: out };
}

/** M47 (D70): the Postgres stemming configuration of a language code, where there is one. */
export const TS_CONFIG: Record<string, string> = {
  ar: 'arabic', hy: 'armenian', eu: 'basque', ca: 'catalan', da: 'danish', nl: 'dutch', en: 'english', eo: 'esperanto',
  et: 'estonian', fi: 'finnish', fr: 'french', de: 'german', el: 'greek', hi: 'hindi', hu: 'hungarian', id: 'indonesian',
  ga: 'irish', it: 'italian', lt: 'lithuanian', ne: 'nepali', no: 'norwegian', nb: 'norwegian', nn: 'norwegian',
  pl: 'polish', pt: 'portuguese', ro: 'romanian', ru: 'russian', sr: 'serbian', es: 'spanish', sv: 'swedish',
  ta: 'tamil', tr: 'turkish', yi: 'yiddish',
};
export const DEFAULT_SEARCH_LANGUAGES = ['en', 'ru'];

/**
 * M47: the stemming configurations of the keyword index: the `search_languages` setting (codes or configuration
 * names; `simple` alone for none) when set, else the owner's languages (M38), else English and Russian. A language
 * with no configuration is left out: its words still match as written ('simple' is always in the index).
 */
export function searchConfigs(setting: string, ownerLanguages: string[]): string[] {
  const names = new Set(Object.values(TS_CONFIG));
  const pick = (list: string[]) => [...new Set(list.map(x => x.trim().toLowerCase()).map(x => TS_CONFIG[x] ?? (names.has(x) ? x : '')).filter(Boolean))];
  const own = setting.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  if (own.length) return pick(own);
  const owner = pick(ownerLanguages);
  return owner.length ? owner : pick(DEFAULT_SEARCH_LANGUAGES);
}

/** M47: the entries of `search_languages` with no stemming configuration (they are left out; 'simple' is no loss). */
export function unknownSearchLanguages(setting: string): string[] {
  const names = new Set(Object.values(TS_CONFIG));
  return setting.split(',').map(x => x.trim().toLowerCase()).filter(x => x && x !== 'simple' && !TS_CONFIG[x] && !names.has(x));
}

export function effectiveLanguages(list: string[]): string[] {
  return list.length ? list : ['en'];
}

/**
 * Which language to produce, given the user's ordered list and the source language.
 * A source in a listed language stays; any other becomes the preferred (first) language.
 * Null or unknown source → preferred.
 */
export function pickLanguage(userList: string[], sourceLang: string | null | undefined): string {
  const eff = effectiveLanguages(userList);
  if (sourceLang && eff.includes(sourceLang.toLowerCase())) return sourceLang.toLowerCase();
  return eff[0];
}

/**
 * The principal whose language list applies: an in-person admin (role admin, not #) → owner;
 * agent/#/null/schedule → owner; a client or other role → itself. The API settings op and the
 * research step both call this, so the mapping cannot drift.
 */
export async function languageOwner(
  store: { access: { principal(name: string): Promise<{ role: string } | null> } },
  principalName: string | null | undefined,
  owner: string,
): Promise<string> {
  if (!principalName || principalName.startsWith('#')) return owner;
  const row = await store.access.principal(principalName);
  if (!row || row.role === 'admin') return owner;
  return principalName;
}

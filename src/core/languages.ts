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

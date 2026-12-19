// M33: one spelling per tag. Lowercase, trimmed, a leading '#' dropped, every run of spaces, hyphens or
// underscores one hyphen: "Machine Learning", "machine--learning" and "#machine_learning" are one tag.
// The same function runs at write (enrich), in the start backfill, and on a requested tag filter (W2).

export const TAG_MAX = 30;

export function normTag(s: string): string {
  return String(s ?? '').normalize('NFKC').toLowerCase().trim()
    .replace(/^#+/, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TAG_MAX)
    .replace(/-+$/, '');
}

/** Normalised, without empties and repeats, in their first order. */
export function normTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const n = normTag(t);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// --- M52 (D76): no junk tags ---

/** Tags that fit most items of a source or category and don't tell items apart. */
export const GENERIC_TAGS = new Set([
  'documentation', 'doc', 'docs', 'document', 'readme', 'note', 'notes',
  'file', 'files', 'page', 'pages', 'article', 'articles',
  'misc', 'miscellaneous', 'general', 'other', 'various',
  'information', 'info', 'reference', 'text', 'content',
  'update', 'overview', 'summary', 'description', 'details',
  'data', 'item', 'entry', 'record', 'report',
  'mail', 'email', 'message', 'notification', 'alert',
  'link', 'url', 'web', 'website', 'webpage',
]);

/** Known non-English → English tag map. Covers every live Cyrillic tag (2026-12-19 snapshot). */
export const TAG_TRANSLATIONS: Record<string, string> = {
  // generic (map then drop)
  'документация': 'documentation', 'документ': 'document', 'документы': 'document',
  'заметка': 'note', 'заметки': 'notes', 'файл': 'file', 'файлы': 'files',
  'статья': 'article', 'статьи': 'articles', 'страница': 'page',
  'обзор': 'overview', 'описание': 'description', 'ссылка': 'link',
  'сообщение': 'message', 'уведомление': 'notification', 'уведомления': 'notification',
  'разное': 'miscellaneous', 'общее': 'general', 'информация': 'information',
  'обновление': 'update', 'данные': 'data', 'текст': 'text', 'содержание': 'content',
  // real topics
  'листинги': 'listings', 'недвижимость': 'real-estate', 'деплой': 'deployment',
  'ревью': 'review', 'аналитика': 'analytics', 'дизайн-система': 'design-system',
  'токены': 'tokens', 'админка': 'admin-panel', 'доступность': 'accessibility',
  'извлечение-данных': 'data-extraction', 'иконки': 'icons', 'импорт': 'import',
  'источники': 'sources', 'карточки': 'cards', 'лиды': 'leads', 'парсинг': 'parsing',
  'поиск': 'search', 'релизы': 'releases', 'агенты': 'agents', 'аренда': 'rental',
  'аудит': 'audit', 'база-данных': 'database', 'бенчмарки': 'benchmarks',
  'брокеры': 'brokers', 'веб-разработка': 'web-development',
  'журнал-событий': 'event-log', 'ии': 'ai', 'инфраструктура': 'infrastructure',
  'история': 'history', 'контракт': 'contract', 'координация': 'coordination',
  'листинг-агенты': 'listing-agents', 'локализация': 'localization',
  'модальные-окна': 'modals', 'модели': 'models', 'монетизация': 'monetization',
  'монорепо': 'monorepo', 'настройки': 'settings', 'объявления': 'announcements',
  'откат': 'rollback', 'панель-покупателя': 'buyer-panel', 'посетители': 'visitors',
  'продукт': 'product', 'разработка': 'development', 'рассылка': 'mailing',
  'релиз': 'release', 'репозиторий': 'repository', 'реферальная-программа': 'referral-program',
  'русский': 'russian', 'сети': 'networking', 'таксономия': 'taxonomy',
  'тестирование': 'testing', 'техдолг': 'tech-debt', 'учетные-записи': 'accounts',
  'файловая-система': 'filesystem', 'фреймворк': 'framework', 'функции': 'features',
  'характеристики': 'specifications', 'эксперимент': 'experiment',
};

/** Explicit same-meaning synonym pairs: map to the preferred form. */
export const TAG_SYNONYMS: Record<string, string> = {
  'ai-agents': 'agents',
};

const NON_ASCII_RE = /[^\x00-\x7f]/;
const PATH_RE = /[/]/;
const EXTENSION_RE = /\.(md|txt|pdf|doc|docx|html|htm|xml|json|yaml|yml|csv|tsv|log|cfg|ini|conf|sh|bat|ps1|py|js|ts|rb|go|rs|java|c|cpp|h|hpp|css|scss|less|sql|toml)$/;

/**
 * M52: filter junk tags from a model's output. Pure, deterministic, fixpoint: filterTags(filterTags(x)) === filterTags(x).
 * Called at guard.ts (after model) and enrichers.ts (on apply). Person's tags bypass this.
 * @param tags - normalised tags from the model
 * @param context - optional item kind, source name and category, for filtering kind/source/category name tags
 */
export function filterTags(tags: string[], context?: { kind?: string; source?: string; category?: string }): string[] {
  const out: string[] = [];
  for (let t of tags) {
    // 1. translate known non-English tags
    const mapped = TAG_TRANSLATIONS[t];
    if (mapped) t = normTag(mapped);
    // 2. merge explicit synonyms
    const syn = TAG_SYNONYMS[t];
    if (syn) t = normTag(syn);
    // 3. drop non-ASCII (non-English) tags that weren't in the translation map
    if (NON_ASCII_RE.test(t)) continue;
    // 4. drop path-like tags (contain /)
    if (PATH_RE.test(t)) continue;
    // 5. drop tags that look like file extensions
    if (EXTENSION_RE.test(t)) continue;
    // 6. drop generic tags (after translation, so документация→documentation→dropped)
    if (GENERIC_TAGS.has(t)) continue;
    // 7. drop item kind and source names
    if (context?.kind && t === context.kind) continue;
    if (context?.source && t === normTag(context.source)) continue;
    // 8. drop tag equal to the item's own category name
    if (context?.category && t === normTag(context.category)) continue;
    // 9. drop near-synonyms: a tag already in the output
    if (out.includes(t)) continue;
    out.push(t);
  }
  return out;
}

/** Tags that should be stripped from person-edited summaries too (paths only). */
export function filterPersonTags(tags: string[]): string[] {
  return tags.filter(t => !PATH_RE.test(t));
}

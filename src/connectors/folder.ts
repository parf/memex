// Connectors: folder (Connectors.md). A FileScan instance calls #memex/folder.in with one change per
// message (JSON, topic "filescan"); memex answers {"status":"ok"} only after the item is stored, and
// FileScan calls again until then (T-58). Small text files arrive inline; larger ones as a bigfile
// on FileScan's own record, kept about an hour. The exclude list is checked again here (Secrets.md).
import type { Connector } from './contract.js';
import { excluded, DEFAULT_EXCLUDES } from '../secrets/scan.js';
import { explicitLinks } from '../enrichment/text.js';

export interface FileChange {
  change: 'created' | 'changed' | 'renamed' | 'deleted';
  path: string; old_path?: string; size?: number; mtime_ns?: number; sha256?: string; text?: string; contents?: string;
  bigfile?: { record: string; name: string; size: number; sha256: string; expires: string };
}

const TEXT_EXT = /\.(md|markdown|txt|text|org|rst|adoc|csv|tsv|json|ya?ml|toml|ini|cfg|conf|html?|xml|log|ts|js|py|go|rs|sh|sql)$/i;

/** Markdown front matter: a few plain key: value lines, as data. */
export function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').slice(0, 300);
  }
  return { meta, body: text.slice(m[0].length) };
}

export const folderConnector: Connector = {
  info: {
    name: 'folder', help: 'Files of one directory, sent by a FileScan instance into #memex/folder.in and confirmed after storing.',
    settings: { filescan_agent: 'the #filescan/<name> agent', root: 'a name for the folder in source keys', excludes: 'extra exclude patterns' },
    secrets: [], can: { push: true, catchUp: false, editsRemovals: true },
    defaults: { externalModels: false, acceptsResearch: false, visibility: 'private' }, stateVersion: 1,
  },

  async parse(src, d, io) {
    let ch: FileChange;
    try { ch = JSON.parse(d.body); } catch { return [{ kind: 'skip', reason: 'not a FileScan change' }]; }
    const list = [...DEFAULT_EXCLUDES, ...(((src.settings as any).excludes as string[]) ?? [])];
    const root = String((src.settings as any).root ?? src.name);
    const key = (p: string) => `${root}/${p.replace(/^\/+/, '')}`;
    if (ch.change === 'deleted') return [{ kind: 'removal', key: key(ch.path) }];
    const out: Awaited<ReturnType<Connector['parse']>> = [];
    // the old path goes even when the new one is excluded: a file moved into secrets/ leaves the index (M7)
    if (ch.change === 'renamed' && ch.old_path) out.push({ kind: 'removal', key: key(ch.old_path) });
    if (excluded(ch.path, list)) return [...out, { kind: 'skip', reason: 'excluded path' }];
    let text = ch.text ?? null;
    let bytes: Uint8Array | null = text !== null ? new TextEncoder().encode(text) : null;
    let note: string | null = null;
    if (text === null && ch.bigfile) {
      if (Date.parse(ch.bigfile.expires) < Date.now()) note = 'content unavailable: expired in the FileScan store';
      else if (!io) note = 'content unavailable: no download possible';
      else {
        bytes = await io.bigfileGet(ch.bigfile.record, ch.bigfile.name);
        text = TEXT_EXT.test(ch.path) ? new TextDecoder('utf-8', { fatal: false }).decode(bytes) : null;
        if (text === null) note = 'binary file: content not extracted';
      }
    } else if (text === null) note = ch.contents ?? 'content not sent';
    const isMd = /\.(md|markdown)$/i.test(ch.path);
    const fm = text && isMd ? frontMatter(text) : { meta: {}, body: text ?? '' };
    const name = ch.path.split('/').pop() ?? ch.path;
    const title = fm.meta.title || (isMd ? (fm.body.match(/^#\s+(.+)$/m)?.[1] ?? name.replace(/\.(md|markdown)$/i, '')) : name);
    const links = text ? explicitLinks(text) : { wikilinks: [], urls: [] };
    out.push({ kind: 'candidate', candidate: {
      kind: 'file', source: 'folder', sourceKey: key(ch.path), title: title.slice(0, 300),
      text: note ? `${note}\n${ch.path}` : fm.body, original: bytes ?? new TextEncoder().encode(`${ch.path}\n${note ?? ''}`),
      originalMeta: { path: ch.path, size: ch.size ?? null, mtime_ns: ch.mtime_ns ?? null, sha256: ch.sha256 ?? null, content: note ?? 'inline' },
      sentAt: ch.mtime_ns ? new Date(Number(BigInt(ch.mtime_ns) / 1000000n)).toISOString() : null,
      researchMarker: false,
      extra: { path: ch.path, front_matter: fm.meta, wikilinks: links.wikilinks.slice(0, 100), ...(note ? { content_note: note } : {}) },
    } });
    return out;
  },

  async test(settings, io) {
    const agent = typeof settings.filescan_agent === 'string' ? settings.filescan_agent.trim() : '';
    if (!agent) return { ok: false, message: 'folder source needs filescan_agent', sample: [] };
    if (!io) return { ok: false, message: 'cannot check folder source: no bus connection on this surface', sample: [] };
    try {
      const r = await io.call(agent, 'status', 15000);
      const body = r.body.trim();
      if (!body || /^error:/i.test(body)) return { ok: false, message: `${agent} returned error: ${body.slice(0, 160) || 'empty status'}`, sample: [] };
      let summary = body.slice(0, 120);
      try {
        const j = JSON.parse(body);
        if (j && typeof j === 'object') {
          const bits = [
            j.root ? `root ${j.root}` : '',
            typeof j.files === 'number' ? `${j.files} files` : '',
            j.paused ? 'paused' : '',
          ].filter(Boolean);
          if (bits.length) summary = bits.join(', ');
        }
      } catch {}
      return { ok: true, message: `${agent} answered status (${summary})`, sample: [summary] };
    } catch (e) {
      return { ok: false, message: `${agent} unreachable: ${(e as Error).message.slice(0, 160)}`, sample: [] };
    }
  },
};

/** FileScan's confirmation: the answer to its call, only once every arrival is stored (H29). */
export const FOLDER_OK = '{"status":"ok"}';

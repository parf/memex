// Connectors: the note source (Connectors.md). Text added from any surface; the source key is the
// add's own id from the surface that received it, so an add delivered twice is one item, and the
// same text added again on purpose is a new one.
import type { Connector } from './contract.js';
import type { Surface } from '../core/model.js';
import { hasResearchMarker, hasDeepMarker, researchSubject } from '../research/marker.js';

export interface NoteAdd { text: string; title?: string; note?: string; research?: boolean; deep?: boolean; surface: Surface; addId: string; by: string }

export const noteConnector: Connector = {
  info: {
    name: 'note', help: 'Text added from any surface (bus, CLI, MCP, web, desktop).',
    settings: {}, secrets: [], can: { push: true, catchUp: false, editsRemovals: false },
    defaults: { externalModels: true, acceptsResearch: true, visibility: 'private' }, stateVersion: 1,
  },
  async parse(_src, d) {
    const a = JSON.parse(d.body) as NoteAdd;
    const rawText = a.text.trim();
    if (!rawText) return [{ kind: 'skip', reason: 'empty note' }];
    const note = a.note?.trim() || undefined;
    const text = note ? `${rawText}\n\n${note}` : rawText;
    const typedTitle = a.title?.trim() || '';
    const baseTitle = (typedTitle || rawText.split('\n')[0]).slice(0, 200);
    const marker = Boolean(a.research || a.deep) || hasResearchMarker(baseTitle, rawText);
    // M42: a deep ask is the deep words in the title (ingest holds it behind an estimate)
    const asked = a.deep ? (hasDeepMarker(baseTitle) ? baseTitle : `research deep: ${hasResearchMarker(baseTitle) ? researchSubject(baseTitle) : baseTitle}`)
      : a.research && !hasResearchMarker(baseTitle) ? `research: ${baseTitle}` : baseTitle;
    return [{ kind: 'candidate', candidate: {
      kind: 'note', source: 'note', sourceKey: `${a.surface}:${a.addId}`,
      title: asked,
      text, original: new TextEncoder().encode(text), surface: a.surface, researchMarker: marker,
      extra: { added_by: a.by, ...(note ? { note } : {}), ...(typedTitle ? { title_by_person: true } : {}) },
    } }];
  },

  async test() {
    return { ok: false, message: 'note has no upstream agent to check; it accepts direct adds', sample: [] };
  },
};

// Core tests: settings model, item model, content hash.
import { test, expect } from 'bun:test';
import { loadSettings } from './config';
import { contentHash } from './hash';
import { ITEM_KINDS, isItemKind, isRoute, adminPrincipal } from './model';

test('settings: role and names from the bus name, defaults, int config', () => {
  const s = loadSettings({ AGENT_BUS_NAME: '#memex@example.test', AGENT_BUS_WORK: '/w', AGENT_BUS_CONFIG: '{"daily_cents":250,"workers":"3"}' });
  expect(s.role).toBe('core');
  expect(s.triage).toBe('#memex/triage@example.test');
  expect(s.enrich).toBe('#memex/enrich@example.test');
  expect(s.folderIn).toBe('#memex/folder.in@example.test');
  expect(s.dataDir).toBe('/w/db');
  expect(s.dailyUsd).toBe(2.5);
  expect(s.workers).toBe(3);
  expect(s.owner).toBe('owner');
  expect(loadSettings({ AGENT_BUS_NAME: '#memex/enrich@x' }).role).toBe('enrich');
  expect(() => loadSettings({ AGENT_BUS_NAME: '#other@x' })).toThrow();
  expect(() => loadSettings({ AGENT_BUS_NAME: '#memex@x', AGENT_BUS_CONFIG: '{bad' })).toThrow();
});

test('content hash: XXH3-64, 16 hex, same for string and bytes', () => {
  const h = contentHash('hello');
  expect(h).toMatch(/^[0-9a-f]{16}$/);
  expect(contentHash(new TextEncoder().encode('hello'))).toBe(h);
  expect(contentHash('hello!')).not.toBe(h);
});

test('item model: six kinds, routes, admin principal', () => {
  expect(ITEM_KINDS.length).toBe(6);
  expect(isItemKind('report')).toBe(true);
  expect(isItemKind('research')).toBe(false);
  expect(isRoute('research-suggested')).toBe(true);
  expect(adminPrincipal('u')).toMatchObject({ role: 'admin', seesPrivate: true, mayResearch: true });
});

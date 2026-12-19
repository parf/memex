import { test, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const src = readFileSync(resolve(__dirname, 'assets.ts'), 'utf8');

function parseToken(name: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = src.match(new RegExp(`${esc}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!m) throw new Error(`token ${name} not found`);
  return m[1];
}

function parseScopedToken(name: string, scope: string): string {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pos = 0;
  while (true) {
    const i = src.indexOf(scope, pos);
    if (i === -1) break;
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === '{') depth++;
      if (src[j] === '}') {
        depth--;
        if (depth === 0) {
          const block = src.slice(i, j + 1);
          const m = block.match(new RegExp(`${esc}:\\s*(#[0-9a-fA-F]{6})\\b`));
          if (m) return m[1];
          break;
        }
      }
    }
    pos = i + scope.length;
  }
  throw new Error(`token ${name} not found in any ${scope} block`);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function srgbToLinear(c: number): number {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(hex1: string, hex2: string): number {
  const l1 = luminance(...hexToRgb(hex1));
  const l2 = luminance(...hexToRgb(hex2));
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function blockOf(selector: string): string {
  const i = src.indexOf(selector);
  if (i === -1) throw new Error(`block ${selector} not found`);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1); }
  }
  throw new Error(`unclosed block ${selector}`);
}

const fg = parseToken('--mmx-btn-fg');
const lightRing = parseScopedToken('--mmx-focus-ring', ':root {');
const darkRing = parseScopedToken('--mmx-focus-ring', '[data-bs-theme="dark"] {');
const lightSurface = '#ffffff';
const darkSurface = '#262626';

const BTN_TOKENS: string[] = [
  '--mmx-btn-primary-bg',
  '--mmx-btn-primary-hover',
  '--mmx-btn-primary-active',
  '--mmx-btn-danger-bg',
  '--mmx-btn-danger-hover',
  '--mmx-btn-danger-active',
];

for (const token of BTN_TOKENS) {
  test(`${token} vs button text ≥ 4.5:1`, () => {
    expect(contrastRatio(parseToken(token), fg)).toBeGreaterThanOrEqual(4.5);
  });
}

test('light focus ring vs light card surface ≥ 3:1', () => {
  expect(contrastRatio(lightRing, lightSurface)).toBeGreaterThanOrEqual(3);
});

test('dark focus ring vs dark card surface ≥ 3:1', () => {
  expect(contrastRatio(darkRing, darkSurface)).toBeGreaterThanOrEqual(3);
});

test('.btn-primary references --mmx-btn tokens and removes gradient', () => {
  const block = blockOf('.btn-primary {');
  expect(block).toContain('var(--mmx-btn-primary-bg)');
  expect(block).toContain('var(--mmx-btn-primary-hover)');
  expect(block).toContain('var(--mmx-btn-primary-active)');
  expect(block).toContain('var(--mmx-btn-fg)');
  expect(block).toContain('background-image: none');
});

test('.btn-danger references --mmx-btn tokens and removes gradient', () => {
  const block = blockOf('.btn-danger {');
  expect(block).toContain('var(--mmx-btn-danger-bg)');
  expect(block).toContain('var(--mmx-btn-danger-hover)');
  expect(block).toContain('var(--mmx-btn-danger-active)');
  expect(block).toContain('var(--mmx-btn-fg)');
  expect(block).toContain('background-image: none');
});

for (const sel of ['.mmx-prop-name:focus', '.mmx-prop-meaning:focus']) {
  test(`${sel} uses --mmx-focus-ring`, () => {
    const i = src.indexOf(sel);
    expect(i).not.toBe(-1);
    const line = src.slice(i, src.indexOf('\n', i));
    expect(line).toContain('var(--mmx-focus-ring)');
  });
}

test('form-select:focus gets --mmx-focus-ring override', () => {
  expect(src).toContain('.form-select:focus');
  const block = src.slice(
    src.indexOf('.form-select:focus'),
    src.indexOf('}', src.indexOf('.form-select:focus')) + 1,
  );
  expect(block).toContain('var(--mmx-focus-ring)');
});

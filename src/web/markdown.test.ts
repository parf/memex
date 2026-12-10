import { describe, test, expect } from 'bun:test';
import { renderMarkdown, safeHref, shouldRenderMarkdown } from './markdown';

describe('safeHref', () => {
  test('allows http, https, mailto, and safe relative URLs', () => {
    expect(safeHref('https://example.com/path?a=1#b')).toBe('https://example.com/path?a=1#b');
    expect(safeHref('http://example.com')).toBe('http://example.com');
    expect(safeHref('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(safeHref('/item/42')).toBe('/item/42');
    expect(safeHref('#cite-1')).toBe('#cite-1');
    expect(safeHref('./notes.md')).toBe('./notes.md');
    expect(safeHref('../index.md')).toBe('../index.md');
    expect(safeHref('docs/guide.md')).toBe('docs/guide.md');
  });

  test('drops dangerous schemes, entity obfuscation, control chars, and protocol-relative URLs', () => {
    const bad = [
      '',
      '   ',
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      '&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)',
      '&#x6a;avascript:alert(1)',
      '&#x6A;avascript&colon;alert(1)',
      'java&#x09;script:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/123',
      '//evil.example/phish',
      '/\\evil.example/phish',
      '\\\\evil.example\\share',
      'https://example.com/\u0000evil',
    ];
    for (const u of bad) {
      expect(safeHref(u)).toBeNull();
    }
  });
});

describe('shouldRenderMarkdown', () => {
  test('applies to reports, notes, and .md/.markdown files only', () => {
    expect(shouldRenderMarkdown({ kind: 'report' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'note' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'page', source_key: 'https://example.com' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'link', source_key: 'https://example.com/a' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'file', source_key: 'wiki/tea.md' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'file', source_key: 'wiki/README.MARKDOWN' })).toBe(true);
    expect(shouldRenderMarkdown({ kind: 'file', source_key: 'logs/app.txt', title: 'app.txt' })).toBe(false);
    expect(shouldRenderMarkdown({ kind: 'mail', source_key: 'msg-1' })).toBe(false);
    expect(shouldRenderMarkdown({ kind: 'message', source_key: 'chat-1' })).toBe(false);
  });
});

describe('renderMarkdown', () => {
  test('renders headings, formatting, lists, code blocks, Tabler tables, links, and images-as-links', () => {
    const md = [
      '# Heading One',
      '',
      'A **bold** and *italic* note with [a link](https://example.com "Example") and `code <tag>`.',
      '',
      '![Tea leaf](https://cdn.example/tea.png "Green tea")',
      '',
      '```ts',
      'const x = "<script>alert(1)</script>";',
      '```',
      '',
      '| Name | Score |',
      '| :--- | ---: |',
      '| Sencha | 95 |',
      '',
      '- [x] done',
      '- [ ] todo',
    ].join('\n');

    const html = renderMarkdown(md);
    expect(html).toContain('<h1>Heading One</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<a href="https://example.com" title="Example" rel="noopener noreferrer">a link</a>');
    expect(html).toContain('<code>code &lt;tag&gt;</code>');
    // Images rendered as links, never <img>
    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://cdn.example/tea.png" title="Green tea" rel="noopener noreferrer">[image: Tea leaf]</a>');
    // Preformatted code block with escaped HTML
    expect(html).toContain('<pre class="memex-pre"><code class="language-ts">const x = &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;;</code></pre>');
    // Tabler table with alignment classes
    expect(html).toContain('<div class="table-responsive mb-3"><table class="table table-vcenter table-sm card-table">');
    expect(html).toContain('<th class="text-start">Name</th><th class="text-end">Score</th>');
    expect(html).toContain('<td class="text-start">Sencha</td><td class="text-end">95</td>');
    // Task list checkboxes
    expect(html).toContain('type="checkbox" disabled checked');
    expect(html).toContain('type="checkbox" disabled>');
  });

  test('renders report citations [n] as #cite-n anchors and skips code/links/out-of-range', () => {
    const md = [
      'First claim [1] and second [2], but not [3] or [0].',
      '',
      'Inline code `[1]` stays literal.',
      '',
      '```',
      'fenced [1] stays literal',
      '```',
      '',
      'Inside a link: [[1]](https://example.com/a).',
    ].join('\n');

    const html = renderMarkdown(md, { citationCount: 2 });
    expect(html).toContain('<a href="#cite-1" class="memex-cite">[1]</a>');
    expect(html).toContain('<a href="#cite-2" class="memex-cite">[2]</a>');
    expect(html).not.toContain('#cite-3');
    expect(html).not.toContain('#cite-0');
    expect(html).toContain('<code>[1]</code>');
    expect(html).toContain('fenced [1] stays literal');
    // No nested <a> inside link
    expect(html).toContain('<a href="https://example.com/a" rel="noopener noreferrer">[1]</a>');
    expect(html).not.toMatch(/<a\b[^>]*>[^<]*<a\b/);
  });

  test('nested image inside link emits no <img> and no nested <a>', () => {
    const html = renderMarkdown('[![Tea](https://img.example/t.png)](https://example.com/tea)');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/<a\b[^>]*>[^<]*<a\b/);
    expect(html).toContain('<a href="https://example.com/tea" rel="noopener noreferrer">[image: Tea]</a>');
  });

  test('hostile corpus: all XSS, raw HTML, dangerous URLs, autolinks, entities, and nested tricks are inert', () => {
    const corpus = [
      '<script>alert(1)</script>',
      'Inline <script>alert(2)</script> text',
      '<iframe src="https://evil.example/frame"></iframe>',
      '<img src=x onerror=alert(3)>',
      '<svg onload=alert(4)><script>alert(5)</script></svg>',
      '<style>body{background:url(https://evil.example/x)}</style>',
      '<a href="javascript:alert(6)">raw anchor</a>',
      '[js](javascript:alert(7))',
      '[js-caps](JaVaScRiPt:alert(8))',
      '[js-entity](&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(9))',
      '[js-hex](&#x6a;avascript&colon;alert(10))',
      '[js-tab](java&#x09;script:alert(11))',
      '[data](data:text/html,<script>alert(12)</script>)',
      '[vbs](vbscript:msgbox(13))',
      '[file](file:///etc/passwd)',
      '[proto-rel](//evil.example/phish)',
      '[backslash](/\\evil.example/phish)',
      '<javascript:alert(14)>',
      '<data:text/html,hi>',
      '![bad-img](javascript:alert(15))',
      '![svg-img](data:image/svg+xml,<svg onload=alert(16)>)',
      '[attr-break](https://example.com "x\\" onmouseover=\\"alert(17)")',
      '![alt" onerror="alert(18)](https://example.com/a.png)',
      '&lt;script&gt;alert(19)&lt;/script&gt;',
      '> <script>alert(20)</script>',
      '| <img src=x onerror=alert(21)> | [x](javascript:alert(22)) |\n|---|---|\n| <b>raw</b> | ok |',
      '[**bold** <script>alert(23)</script>](javascript:alert(24))',
      '[![bad](javascript:alert(25))](javascript:alert(26))',
    ].join('\n\n');

    const html = renderMarkdown(corpus);
    // No executable or remote-loading elements
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<iframe\b/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<svg\b/i);
    expect(html).not.toMatch(/<style\b/i);
    // No event handler attributes in any emitted HTML tag; only allowlisted attribute names
    const allowedAttrs = new Set(['href', 'title', 'rel', 'class', 'type', 'disabled', 'checked', 'start']);
    const tags = html.match(/<[^>]+>/g) ?? [];
    for (const tag of tags) {
      const stripped = tag.replace(/"[^"]*"/g, '""');
      expect(stripped).not.toMatch(/\bon[a-z]+\s*=/i);
      const attrNames = [...stripped.matchAll(/\s([a-zA-Z0-9_-]+)(?:=|\s|>)/g)].map(m => m[1].toLowerCase());
      for (const attr of attrNames) expect(allowedAttrs.has(attr)).toBe(true);
      const hrefMatch = /\bhref="([^"]*)"/i.exec(tag);
      if (hrefMatch) {
        const href = hrefMatch[1];
        expect(href).not.toMatch(/^(?:javascript|vbscript|data|file):/i);
        expect(href).not.toMatch(/^\/\//);
        expect(tag).toContain('rel="noopener noreferrer"');
      }
    }
    // Raw HTML was escaped (visible as inert text), not silently executed
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;iframe src=&quot;https://evil.example/frame&quot;&gt;&lt;/iframe&gt;');
  });
});

// M46 / D69 tests: main-content extraction (Step 1 free + Step 2 extract@1 checked in code),
// #fetch main:true vs main:false/absent, send-time gates, chaining before enrich, idempotency,
// research writer budget & ceiling, and `mmx admin extract-pass`.
import { test, expect, afterAll } from 'bun:test';
import { sharedStore, until } from '../test/db';
import { extractMain, extractStep, extractStep1, splitExtractParts, verifyExtract, stripChrome } from './extract';
import { linkConnector, fetchStep } from './link';
import { Connectors } from './contract';
import { Worker, jobIdOf, type JobTransport } from '../enrichment/worker';
import { Budget } from '../models/budget';
import { EXTRACT } from '../models/instructions';
import { handleExecutorMessage, busDoors, type Doors } from '../bus/executor';
import { runRealResearch, type ResearchDoors, type RealPayload } from '../research/work';
import { DEFAULT_DEPTHS } from '../research/rules';
import { ingest } from '../ingest/ingest';
import { Access } from '../access/access';
import { Api } from '../api/api';
import { cliRequest, format } from '../cli/cli';
import { parseCommand } from '../bus/commands';
import type { Principal, SourcePolicy } from '../core/model';

const db = sharedStore();
afterAll(() => db.close());

const admin: Principal = { name: 'owner', user: 'owner', role: 'admin', seesPrivate: true, mayResearch: true };
const OPTS = { maxOriginalBytes: 1_000_000 };

/** Cluttered HTML fixture modeled on item 465 (orange cats page with menus, cookie banner, related list, comments, footer). */
const CLUTTERED_ORANGE_CATS_HTML = `<!doctype html>
<html>
<head><title>Orange Cat Breeds Guide</title><style>.ad{display:block}</style></head>
<body>
  <header class="site-header">
    <nav role="navigation">
      <a href="https://cats.example/home">Home</a>
      <a href="https://cats.example/breeds">Breeds</a>
      <a href="https://cats.example/shop">Shop</a>
      <a href="https://cats.example/login">Sign In</a>
    </nav>
  </header>
  <div class="cookie-banner">We use cookies to personalize ads. Accept all cookies. Cookie settings.</div>
  <main>
    <article>
      <h1>Orange Cat Breeds and Genetics</h1>
      <p>Orange tabby coat color is controlled by the sex-linked O gene on the X chromosome. Roughly 80% of orange cats are male because males need only one copy of the allele.</p>
      <h2>Common Orange Breeds</h2>
      <ul>
        <li>Maine Coon: large heavy-boned breed weighing 5 to 8 kg with tufted ears.</li>
        <li>Abyssinian: ticked red-orange coat and active temperament.</li>
        <li>Persian: long dense coat requiring daily grooming.</li>
        <li>Bengal: spotted or marbled orange coat derived from Asian leopard cat crosses.</li>
      </ul>
      <p>All orange cats display tabby markings because the non-agouti gene does not mask red pigment. See the <a href="https://cats.example/genetics">full genetics table</a> for allele frequencies.</p>
      <div class="share-buttons">Share this post · Tweet · Pin it</div>
      <section class="related-posts">
        <h3>Related Posts</h3>
        <ul>
          <li><a href="https://cats.example/dogs">Top 10 Dog Toys</a></li>
          <li><a href="https://cats.example/litter">Best Litter Boxes 2026</a></li>
        </ul>
      </section>
    </article>
  </main>
  <aside class="sidebar">
    <h3>Newsletter</h3>
    <p>Subscribe to our weekly newsletter for deals!</p>
  </aside>
  <div id="comments">
    <h3>Comments</h3>
    <p>Great post! My cat is orange too.</p>
  </div>
  <footer>
    <p>Copyright 2026 Cats Example. Privacy Policy. Terms of Service. All rights reserved.</p>
  </footer>
</body>
</html>`;

const CLUTTERED_MD = `Home
Sign In
Accept all cookies

# Orange Cat Breeds and Genetics

Orange tabby coat color is controlled by the sex-linked O gene on the X chromosome. Roughly 80% of orange cats are male because males need only one copy of the allele.

## Common Orange Breeds

- Maine Coon: large heavy-boned breed weighing 5 to 8 kg with tufted ears.
- Abyssinian: ticked red-orange coat and active temperament.
- Persian: long dense coat requiring daily grooming.
- Bengal: spotted or marbled orange coat derived from Asian leopard cat crosses.

All orange cats display tabby markings because the non-agouti gene does not mask red pigment.

## Related Posts

- Top 10 Dog Toys
- Best Litter Boxes 2026

## Comments

Great post! My cat is orange too.

Copyright 2026 Cats Example. All rights reserved.`;

const CLEAN_MODEL_EXTRACT = `# Orange Cat Breeds and Genetics

Orange tabby coat color is controlled by the sex-linked O gene on the X chromosome. Roughly 80% of orange cats are male because males need only one copy of the allele.

## Common Orange Breeds

- Maine Coon: large heavy-boned breed weighing 5 to 8 kg with tufted ears.
- Abyssinian: ticked red-orange coat and active temperament.
- Persian: long dense coat requiring daily grooming.
- Bengal: spotted or marbled orange coat derived from Asian leopard cat crosses.

All orange cats display tabby markings because the non-agouti gene does not mask red pigment. See the [full genetics table](https://cats.example/genetics) for allele frequencies.`;

test('M46 Step 1 (free) strips menus, cookie banner, related list, comments and footer while keeping every breed and fact', async () => {
  const s1Html = await extractStep1(CLUTTERED_ORANGE_CATS_HTML, 'https://cats.example/orange', { contentType: 'text/html' });
  expect(s1Html.clear_article).toBe(true);
  expect(s1Html.fetch_main).toBe(false);
  expect(s1Html.markdown).toContain('Orange Cat Breeds and Genetics');
  expect(s1Html.markdown).toContain('80%');
  expect(s1Html.markdown).toContain('Maine Coon');
  expect(s1Html.markdown).toContain('Abyssinian');
  expect(s1Html.markdown).toContain('Persian');
  expect(s1Html.markdown).toContain('Bengal');
  expect(s1Html.markdown).toContain('https://cats.example/genetics');
  expect(s1Html.markdown).not.toContain('Accept all cookies');
  expect(s1Html.markdown).not.toContain('Top 10 Dog Toys');
  expect(s1Html.markdown).not.toContain('Best Litter Boxes');
  expect(s1Html.markdown).not.toContain('Subscribe to our weekly newsletter');
  expect(s1Html.markdown).not.toContain('My cat is orange too');
  expect(s1Html.markdown).not.toContain('Privacy Policy');

  // Markdown input with trailing Related Posts & Comments also stripped
  const s1Md = await extractStep1(CLUTTERED_MD, 'https://cats.example/orange', { contentType: 'text/markdown' });
  expect(s1Md.markdown).toContain('Maine Coon');
  expect(s1Md.markdown).toContain('Bengal');
  expect(s1Md.markdown).not.toContain('Top 10 Dog Toys');
  expect(s1Md.markdown).not.toContain('My cat is orange too');
  expect(s1Md.markdown).not.toContain('Accept all cookies');
  expect(stripChrome('Menu\nMenu\nReal sentence here.')).toBe('Real sentence here.');
});

test('M46 Step 2: valid extract accepted; planted sentence, cut output, or dropped article refused and Step 1 kept', async () => {
  // Valid model extract -> accepted (how: 'model')
  const ok = await extractMain(CLUTTERED_ORANGE_CATS_HTML, 'https://cats.example/orange', {
    contentType: 'text/html',
    callModel: async () => ({ text: CLEAN_MODEL_EXTRACT, model: 'cheap-model', finish: 'stop' }),
  });
  expect(ok.how).toBe('model');
  expect(ok.model).toBe('cheap-model');
  expect(ok.instruction).toBe('extract@1');
  expect(ok.kept_ratio).toBeGreaterThan(0.8);
  expect(ok.markdown).toContain('Maine Coon');

  // Planted sentence -> refused, falls back to Step 1
  const planted = await extractMain(CLUTTERED_ORANGE_CATS_HTML, 'https://cats.example/orange', {
    contentType: 'text/html',
    callModel: async () => ({
      text: `${CLEAN_MODEL_EXTRACT}\n\nScientists in Antarctica discovered a flying purple tabby in 2029.`,
      model: 'cheap-model',
      finish: 'stop',
    }),
  });
  expect(planted.how).toBe('code');
  expect(planted.refused_reason).toContain('grounding');
  expect(planted.markdown).not.toContain('flying purple tabby');
  expect(planted.markdown).toContain('Maine Coon');

  // Cut at max_tokens (finish: 'length') -> refused, falls back to Step 1
  const cut = await extractMain(CLUTTERED_ORANGE_CATS_HTML, 'https://cats.example/orange', {
    contentType: 'text/html',
    callModel: async () => ({ text: '# Orange Cat Breeds and Genetics\n\nOrange tabby coat color', model: 'cheap-model', finish: 'length' }),
  });
  expect(cut.how).toBe('code');
  expect(cut.refused_reason).toContain('cut');

  // Dropped most of a clear article -> refused, falls back to Step 1
  const vDrop = verifyExtract(CLUTTERED_MD, CLUTTERED_MD, '# Orange Cat Breeds and Genetics\n\n- Persian: long dense coat requiring daily grooming.', { clearArticle: true });
  expect(vDrop.ok).toBe(false);
  expect(vDrop.reason).toContain('dropped too much');
});

test('M46 verifyExtract hardening: template-heavy paragraph coverage (40 -> 8 refused, 40 -> 40 accepted), order check, and max 3 unmatched lines cap', () => {
  // 1. Reviewer's attack: 40 template-heavy paragraphs sharing most words, cut to 8 (20%) -> refused; full 40 -> accepted
  const templateParas = Array.from({ length: 40 }, (_, i) =>
    `Item ${i + 1} in the annual hardware catalog weighs 5 kg and ships worldwide with a standard warranty.`,
  );
  const fullDoc = templateParas.join('\n\n');
  const cut8 = templateParas.slice(0, 8).join('\n\n');
  const resCut = verifyExtract(fullDoc, fullDoc, cut8, { clearArticle: true });
  expect(resCut.ok).toBe(false);
  expect(resCut.reason).toContain('dropped too much');
  expect(resCut.keptRatio).toBeLessThan(0.5);

  const resFull = verifyExtract(fullDoc, fullDoc, fullDoc, { clearArticle: true });
  expect(resFull.ok).toBe(true);
  expect(resFull.keptRatio).toBe(1);

  // 2. Reordered extract -> refused (longest non-decreasing run < 0.9 of matched lines)
  const orderedLines = Array.from({ length: 12 }, (_, i) =>
    `Section ${i + 1}: distinct factual statement number ${i + 100} about storage engines and indexing.`,
  );
  const orderedDoc = orderedLines.join('\n\n');
  const reorderedDoc = [...orderedLines.slice(6), ...orderedLines.slice(0, 6)].join('\n\n');
  const resReordered = verifyExtract(orderedDoc, orderedDoc, reorderedDoc, { clearArticle: true });
  expect(resReordered.ok).toBe(false);
  expect(resReordered.reason).toContain('reordered');
  expect(resReordered.orderRatio).toBeLessThan(0.9);

  // 3. Long page (100 lines) with 4 planted lines -> 96/100 = 96% >= 95%, yet refused by absolute cap (> 3 unmatched)
  const longLines = Array.from({ length: 100 }, (_, i) =>
    `Paragraph ${i + 1} explains benchmark measurement ${i + 1000} recorded on the test cluster.`,
  );
  const longDoc = longLines.join('\n\n');
  const planted4 = [
    ...longLines.slice(0, 25),
    'Planted fabricated sentence one about lunar cheese reserves.',
    ...longLines.slice(25, 50),
    'Planted fabricated sentence two about subterranean dolphins.',
    ...longLines.slice(50, 75),
    'Planted fabricated sentence three about time-traveling toasters.',
    ...longLines.slice(75),
    'Planted fabricated sentence four about invisible volcanoes.',
  ].join('\n\n');
  const resPlanted4 = verifyExtract(longDoc, longDoc, planted4, { clearArticle: true });
  expect(resPlanted4.ok).toBe(false);
  expect(resPlanted4.reason).toContain('unmatched line cap');
  expect(resPlanted4.unmatchedSample).toHaveLength(4);
  expect(resPlanted4.unmatchedSample[0].length).toBeLessThanOrEqual(120);

  // 4. Cap scales with 2% of lines: 250-line doc allows up to max(3, 5) = 5 unmatched (4 accepted, 6 refused)
  const doc250Lines = Array.from({ length: 250 }, (_, i) =>
    `Entry ${i + 1} records observation ${i + 5000} from the laboratory logbook.`,
  );
  const doc250 = doc250Lines.join('\n\n');
  const with4Unmatched = [
    ...doc250Lines.slice(0, 50), 'Minor synthetic heading one.',
    ...doc250Lines.slice(50, 100), 'Minor synthetic heading two.',
    ...doc250Lines.slice(100, 150), 'Minor synthetic heading three.',
    ...doc250Lines.slice(150, 200), 'Minor synthetic heading four.',
    ...doc250Lines.slice(200),
  ].join('\n\n');
  expect(verifyExtract(doc250, doc250, with4Unmatched, { clearArticle: true }).ok).toBe(true);
  const with6Unmatched = `${with4Unmatched}\n\nMinor synthetic heading five.\n\nMinor synthetic heading six.`;
  expect(verifyExtract(doc250, doc250, with6Unmatched, { clearArticle: true }).ok).toBe(false);

  // 5. Block-level order: moving a row inside a single table block stays accepted
  const tableSrc = [
    '## Pricing Plan Details',
    'Basic plan costs $10 per month with 50 GB storage and email support.',
    'Pro plan costs $25 per month with 200 GB storage and priority support.',
    'Enterprise plan costs $99 per month with 1 TB storage and dedicated SLA.',
    '## Billing FAQ',
    'Invoices are issued on the first day of every calendar month in USD.',
    '## Cancellation Policy',
    'You can cancel your subscription at any time from the account settings page.',
  ].join('\n\n');
  const tableBlock = [
    '## Pricing Plan Details',
    '| Plan | Details |\n| --- | --- |\n| Pro plan | costs $25 per month with 200 GB storage and priority support. |\n| Basic plan | costs $10 per month with 50 GB storage and email support. |\n| Enterprise plan | costs $99 per month with 1 TB storage and dedicated SLA. |',
    '## Billing FAQ',
    'Invoices are issued on the first day of every calendar month in USD.',
    '## Cancellation Policy',
    'You can cancel your subscription at any time from the account settings page.',
  ].join('\n\n');
  const vTable = verifyExtract(tableSrc, tableSrc, tableBlock, { clearArticle: true });
  expect(vTable.ok).toBe(true);
  expect(vTable.orderRatio).toBe(1);

  // 6. Normaliser: entities (&amp;, &mdash;), bare URL -> [domain/path](url), escaped markdown, bullets, tables
  const noisyInput = [
    'AT&amp;T &mdash; Network Guide',
    'Read https://docs.example.org/setup/guide for full configuration.',
    '• Enable \\_fast\\_mode and \\*caching\\* in config.toml.',
    'Latency\n12 ms',
    'Throughput\n4500 req/s',
  ].join('\n\n');
  const cleanMd = [
    '# AT&T — Network Guide',
    'Read [docs.example.org/setup/guide](https://docs.example.org/setup/guide) for full configuration.',
    '- Enable _fast_mode and *caching* in config.toml.',
    '| Metric | Value |\n| --- | --- |\n| Latency | 12 ms |\n| Throughput | 4500 req/s |',
  ].join('\n\n');
  // Table header "Metric | Value" is 1 synthetic line (within cap); all content lines match cleanly!
  const vNorm = verifyExtract(noisyInput, noisyInput, cleanMd, { clearArticle: false, minLineRatio: 0.8 });
  expect(vNorm.ok).toBe(true);

  // 7. F-A: table row assembled from scattered fragments (>3 lines apart) -> unmatched
  const scatteredDoc = [
    'Line 1 discusses coastal habitat preferences.',
    'Line 2 filler about ocean currents.',
    'Line 3 filler about seasonal migration.',
    'Line 4 filler about acoustic tracking.',
    'Line 5 filler about vessel traffic.',
    'Line 6 mentions survey 5 results from last autumn.',
    'Line 7 filler about water temperature.',
    'Line 8 filler about prey density.',
    'Line 9 filler about tagging methods.',
    'Line 10 filler about satellite relays.',
    'Line 11 cites the marine biology journal archive.',
  ].join('\n');
  const scatteredRowOut = `${scatteredDoc}\n| habitat | survey 5 | marine biology journal |`;
  const vScattered = verifyExtract(scatteredDoc, scatteredDoc, scatteredRowOut, { clearArticle: false, minLineRatio: 0.99 });
  expect(vScattered.ok).toBe(false);
  expect(vScattered.unmatchedSample).toEqual(['| habitat | survey 5 | marine biology journal |']);

  // 8. F-B: colon/dash segment with invented number -> unmatched; real label: value -> matched
  const orcaDoc = [
    'Orcas eat salmon in coastal waters during summer.',
    'Researchers counted 1200 pods across the strait.',
    'Author\nDr. Elena Vance',
  ].join('\n');
  const inventedNumOut = [
    'Orcas eat salmon in coastal waters during summer.',
    'Orcas eat salmon - researchers counted: 42500',
    'Author: Dr. Elena Vance',
  ].join('\n');
  const vInventedNum = verifyExtract(orcaDoc, orcaDoc, inventedNumOut, { clearArticle: false, minLineRatio: 0.99 });
  expect(vInventedNum.ok).toBe(false);
  expect(vInventedNum.unmatchedSample).toEqual(['Orcas eat salmon - researchers counted: 42500']);

  const realLabelValOut = [
    'Orcas eat salmon in coastal waters during summer.',
    'Researchers counted 1200 pods across the strait.',
    'Author: Dr. Elena Vance',
  ].join('\n');
  expect(verifyExtract(orcaDoc, orcaDoc, realLabelValOut, { clearArticle: false, minLineRatio: 1 }).ok).toBe(true);

  // 9. Flattened 1-line page shapes (items 5, 49, 53, 58):
  // (a) Glued metadata labels (items 49/53): "PublishedDec 1, 2026 CategoryReleases Read time14 min AuthorJane Doe"
  const gluedBody = 'Skip to content Home Blog PublishedDec 1, 2026 CategoryReleases Read time14 min AuthorJane Doe Today we are releasing the first beta of the storage engine with full streaming support and zero-copy reads.';
  const gluedExtract = [
    'Published Dec 1, 2026',
    'Category Releases',
    'Read time 14 min',
    'Author Jane Doe',
    '',
    'Today we are releasing the first beta of the storage engine with full streaming support and zero-copy reads.',
  ].join('\n');
  const vGlued = verifyExtract(gluedBody, gluedBody, gluedExtract, { clearArticle: false });
  expect(vGlued.ok).toBe(true);
  expect(vGlued.unmatchedSample).toEqual([]);

  // (b) 1-line flattened page with table rows + colon list (item 5): preserves exact char offsets so block order stays 100%
  const flatTableBody = [
    'Skip to content Docs Search Home',
    'Overview of Model Tiers for local workspaces and command-line tools.',
    'Available on App CLI IDE Extensions.',
    'Model A Small Fast Low Medium High',
    'Model B Large Deep Medium High Extra',
    'Billing resets every Monday at midnight UTC for all active accounts.',
    'Support tickets receive a response within one business day.',
  ].join(' ');
  const flatTableExtract = [
    'Overview of Model Tiers for local workspaces and command-line tools.',
    '',
    'Available on: App, CLI, IDE, Extensions.',
    '',
    '| Model A | Small, Fast, Low, Medium, High |\n| Model B | Large, Deep, Medium, High, Extra |',
    '',
    'Billing resets every Monday at midnight UTC for all active accounts.',
    '',
    'Support tickets receive a response within one business day.',
  ].join('\n');
  const vFlatTable = verifyExtract(flatTableBody, flatTableBody, flatTableExtract, { clearArticle: false });
  expect(vFlatTable.ok).toBe(true);
  expect(vFlatTable.orderRatio).toBe(1);

  // (c) Short 8-line page with bare domain turned into Markdown link (item 58): matches 8/8; invented link still refused
  const shortProfileBody = 'Log in Sign up Alex Rivera 12K posts @alexrivera Builder of local tools Seattle example.dev Joined May 2012 400 Following 90K Followers';
  const shortProfileExtract = [
    'Alex Rivera',
    '12K posts',
    '@alexrivera',
    'Builder of local tools',
    'Seattle',
    '[example.dev](https://example.dev)',
    'Joined May 2012',
    '400 Following 90K Followers',
  ].join('\n');
  expect(verifyExtract(shortProfileBody, shortProfileBody, shortProfileExtract, { clearArticle: false }).ok).toBe(true);
  const shortWithInventedUrl = shortProfileExtract.replace('[example.dev](https://example.dev)', '[example.dev](https://evil.invalid)');
  expect(verifyExtract(shortProfileBody, shortProfileBody, shortWithInventedUrl, { clearArticle: false }).ok).toBe(false);

  // 10. Numeric-token guard (T2d prose & T2c table cell): compact match must never join digits across a space ("120 026" != "120026")
  const numProseSrc = 'Survey recorded 120 026 samples across the northern basin.';
  const numProseBad = 'Survey recorded 120026 samples across the northern basin.';
  const vT2d = verifyExtract(numProseSrc, numProseSrc, numProseBad, { clearArticle: false, minLineRatio: 1 });
  expect(vT2d.ok).toBe(false);
  expect(vT2d.unmatchedSample).toEqual([numProseBad]);

  const numTableSrc = 'Metric\nTotal samples\n120 026';
  const numTableBad = '| Total samples | 120026 |';
  const vT2c = verifyExtract(numTableSrc, numTableSrc, numTableBad, { clearArticle: false, minLineRatio: 1 });
  expect(vT2c.ok).toBe(false);
  expect(vT2c.unmatchedSample).toEqual([numTableBad]);
});

test('M46 long page extracted in parts (split on headings/paragraphs, verified per part, joined)', async () => {
  const sections = Array.from({ length: 12 }, (_, i) =>
    `## Section ${i + 1}\n\n` + Array.from({ length: 15 }, (_, j) =>
      `Paragraph ${i + 1}.${j + 1} documents concrete technical measurement ${i * 100 + j} for distributed storage nodes.`,
    ).join('\n\n'),
  );
  const longMd = sections.join('\n\n');
  expect(longMd.length).toBeGreaterThan(15_000);
  const parts = splitExtractParts(longMd);
  expect(parts.length).toBeGreaterThanOrEqual(2);
  for (const pt of parts) expect(pt.length).toBeLessThanOrEqual(10_000);

  let calls = 0;
  const res = await extractMain(longMd, 'https://docs.example.org/long', {
    contentType: 'text/markdown',
    callModel: async req => {
      calls++;
      // Echo back the part text inside <page>...</page>
      const inner = req.user.replace(/^<page[^>]*>\n/, '').replace(/\n<\/page>$/, '');
      return { text: inner, model: 'cheap-model', finish: 'stop' };
    },
  });
  expect(calls).toBe(parts.length);
  expect(res.how).toBe('model');
  expect(res.markdown).toContain('Section 1');
  expect(res.markdown).toContain('Section 12');
});

test('M46 #fetch main:true vs main:false/absent: busDoors sends main:true+meta:true and Step 1 handles each case', async () => {
  const sentReqs: any[] = [];
  const makeBus = (replyBody: Record<string, unknown>) => ({
    call: async (_to: string, body: string) => {
      sentReqs.push(JSON.parse(body));
      return { kind: 'answer', message: { body: JSON.stringify(replyBody), id: 'fm-1' } };
    },
  }) as any;

  // Case 1: #fetch returns meta.main: true -> Step 1 takes that text directly (fetch_main: true)
  const doorsMain = busDoors(makeBus({ status: 200, url: 'https://cats.example/orange', title: 'Orange Cats', text: CLEAN_MODEL_EXTRACT, content_type: 'text/html', meta: { main: true } }), { ai: '#ai', fetch: '#fetch', tinyfish: '' });
  const rMain = await doorsMain.fetch('https://cats.example/orange');
  expect(sentReqs[0]).toMatchObject({ method: 'get', url: 'https://cats.example/orange', format: 'markdown', main: true, meta: true });
  expect(rMain.page.main).toBe(true);
  const s1True = await extractStep1(rMain.page.text, rMain.page.final_url, { contentType: rMain.page.content_type, fetchMain: rMain.page.main === true });
  expect(s1True.fetch_main).toBe(true);
  expect(s1True.markdown).toContain('Maine Coon');

  // Case 2: #fetch returns meta.main: false -> runs memex's own pick (fetch_main: false)
  const doorsFalse = busDoors(makeBus({ status: 200, url: 'https://cats.example/orange', title: 'Orange Cats', text: CLUTTERED_MD, content_type: 'text/html', meta: { main: false } }), { ai: '#ai', fetch: '#fetch', tinyfish: '' });
  const rFalse = await doorsFalse.fetch('https://cats.example/orange');
  expect(rFalse.page.main).toBe(false);
  const s1False = await extractStep1(rFalse.page.text, rFalse.page.final_url, { contentType: rFalse.page.content_type, fetchMain: rFalse.page.main === true });
  expect(s1False.fetch_main).toBe(false);
  expect(s1False.markdown).toContain('Maine Coon');
  expect(s1False.markdown).not.toContain('Top 10 Dog Toys');

  // Case 3: older #fetch omits `main` -> runs memex's own pick (fetch_main: false)
  const doorsOld = busDoors(makeBus({ status: 200, url: 'https://cats.example/orange', title: 'Orange Cats', text: CLUTTERED_MD, content_type: 'text/html' }), { ai: '#ai', fetch: '#fetch', tinyfish: '' });
  const rOld = await doorsOld.fetch('https://cats.example/orange');
  expect(rOld.page.main).toBeUndefined();
  const s1Old = await extractStep1(rOld.page.text, rOld.page.final_url, { contentType: rOld.page.content_type, fetchMain: rOld.page.main === true });
  expect(s1Old.fetch_main).toBe(false);
  expect(s1Old.markdown).toContain('Maine Coon');
  expect(s1Old.markdown).not.toContain('Top 10 Dog Toys');
});

test('M46 end-to-end link pipeline: fetch -> extract -> enrich, raw only in original, planted refused (no retry), models off -> Step 1, idempotent', async () => {
  const s = await db.open();
  const cs = new Connectors(s, [linkConnector]);
  await cs.ensureSource('link', 'link', 'owner', {}, { external_models: true });

  const sent: { topic: string; body: any }[] = [];
  const transport: JobTransport = { async send(_to, topic, body) { sent.push({ topic, body: JSON.parse(body) }); return { ok: true }; } };
  const w = new Worker(s, new Budget(s, () => 1), transport, { concurrency: 1, maxAttempts: 3, baseDelaySec: 0, log: () => {} }, [
    fetchStep({ researchExecutor: '#r', maxOriginalBytes: 1e6 }),
    extractStep({ enrichExecutor: '#e', model: 'cheap-model', minLineRatio: 0.95 }),
  ]);

  // 1. Add link -> fetch -> Step 1 stored in body, raw HTML only in original, extract queued (NOT enrich yet!)
  const [added] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://cats.example/orange', surface: 'cli', by: 'owner' }), from: '#c', messageId: 'm1' }, OPTS);
  const id = added.id!;
  await w.tick(); await until(() => sent.some(x => x.body.step === 'fetch'));
  const fetchMsg = sent.find(x => x.body.step === 'fetch')!;
  await w.onResult(jobIdOf(fetchMsg.topic)!, JSON.stringify({
    ok: true,
    result: { page: { url: 'https://cats.example/orange', final_url: 'https://cats.example/orange', status: 200, title: 'Orange Cats', text: CLUTTERED_ORANGE_CATS_HTML, fetched_at: '2026-12-18T00:00:00Z', etag: null, last_modified: null, content_type: 'text/html', main: false } },
    usage: [],
  }));
  const afterFetch = (await s.items.internal(id))!;
  expect(afterFetch.body).toContain('Maine Coon');
  expect(afterFetch.body).not.toContain('Top 10 Dog Toys');
  const origBytes = await s.items.originalBytes(admin, id);
  expect(new TextDecoder().decode(origBytes!)).toContain('Top 10 Dog Toys'); // raw stays in original only
  const jobsAfterFetch = (await s.jobs.ofItem(id)).map(j => `${j.step}:${j.state}`);
  expect(jobsAfterFetch).toContain('extract:ready');
  expect(jobsAfterFetch).not.toContain('enrich:ready');

  // 2. Run extract through executor with valid model output -> body updated, extra.extract recorded, enrich queued!
  await w.tick(); await until(() => sent.some(x => x.body.step === 'extract'));
  const extMsg = sent.find(x => x.body.step === 'extract')!;
  const fakeDoors: Doors = {
    decide: async () => { throw new Error('unused'); },
    fetch: async () => { throw new Error('unused'); },
    embed: async () => { throw new Error('unused'); },
    chat: async () => ({ text: CLEAN_MODEL_EXTRACT, citations: [], cost: 0.002, model: 'cheap-model', messageId: 'ai-1', finish: 'stop' }),
  };
  const execReply = await handleExecutorMessage('enrich', '#memex@t', fakeDoors, { from: '#memex@t', body: JSON.stringify(extMsg.body), topic: extMsg.topic, message_id: 'ex-1' }, 'emb');
  await w.onResult(jobIdOf(extMsg.topic)!, execReply!);
  const afterExtract = (await s.items.internal(id))!;
  expect((afterExtract.extra as any).extract).toMatchObject({ how: 'model', model: 'cheap-model', instruction: 'extract@1' });
  expect((afterExtract.extra as any).extract.kept_ratio).toBeGreaterThan(0.8);
  expect((await s.jobs.ofItem(id)).map(j => `${j.step}:${j.state}`)).toContain('enrich:ready');

  // 3. Idempotent on same input_hash: re-queuing extract skips with zero new sends!
  const sendsBefore = sent.length;
  await s.jobs.add(id, 'extract');
  await w.tick();
  await until(async () => (await s.jobs.ofItem(id)).find(j => j.step === 'extract')?.state === 'done');
  expect(sent.length).toBe(sendsBefore);

  // 4. Planted sentence on a new item -> refused (final, 0 retries!), Step 1 kept, enrich STILL queued
  const [added2] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://cats.example/planted', surface: 'cli', by: 'owner' }), from: '#c', messageId: 'm2' }, OPTS);
  const id2 = added2.id!;
  await w.tick(); await until(() => sent.filter(x => x.body.step === 'fetch').length >= 2);
  const f2 = sent.filter(x => x.body.step === 'fetch')[1];
  await w.onResult(jobIdOf(f2.topic)!, JSON.stringify({
    ok: true,
    result: { page: { url: 'https://cats.example/planted', final_url: 'https://cats.example/planted', status: 200, title: 'Orange Cats 2', text: CLUTTERED_ORANGE_CATS_HTML.replace('Orange Cat Breeds and Genetics', 'Orange Cat Breeds and Genetics (Planted Test)'), fetched_at: '2026-12-18T00:00:00Z', etag: null, last_modified: null, content_type: 'text/html' } },
    usage: [],
  }));
  await w.tick(); await until(() => sent.filter(x => x.body.step === 'extract').length >= 2);
  const e2 = sent.filter(x => x.body.step === 'extract')[1];
  await w.onResult(jobIdOf(e2.topic)!, JSON.stringify({
    ok: true,
    result: { text: `${CLEAN_MODEL_EXTRACT}\n\nInvented sentence about Martian kittens.`, model: 'cheap-model', raw_hash: e2.body.payload.raw_hash },
    usage: [{ purpose: 'extract', model: 'cheap-model', cost: 0.002 }],
  }));
  const job2 = (await s.jobs.ofItem(id2)).find(j => j.step === 'extract')!;
  expect(job2.state).toBe('done'); // refusal is NOT a failure: finishes done, no park, no alert, no paid retry
  expect((await s.jobs.parked()).some(j => j.item_id === id2)).toBe(false);
  const item2 = (await s.items.internal(id2))!;
  expect(item2.body).not.toContain('Martian kittens');
  expect(item2.body).toContain('Maine Coon');
  expect((item2.extra as any).extract.how).toBe('code');
  expect((item2.extra as any).extract.refused).toContain('grounding');
  expect((item2.extra as any).extract.unmatched_sample).toEqual(['Invented sentence about Martian kittens.']);
  expect((await s.jobs.ofItem(id2)).map(j => `${j.step}:${j.state}`)).toContain('enrich:ready');

  // 4b. Pre-M46 stored page (old cluttered body) refused on extract-pass -> body replaced with Step 1 (NOT old body!), job finishes done, enrich queued
  const prePol: SourcePolicy = { name: 'link', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
  const preHtml = CLUTTERED_ORANGE_CATS_HTML.replace('Orange Cat Breeds and Genetics', 'Orange Cat Breeds (Pre-M46 Pass)');
  const preId = (await ingest(s, {
    kind: 'page', source: 'link', sourceKey: 'https://cats.example/pre-m46', title: 'Pre-M46',
    text: 'Home\nSign In\nAccept all cookies\nTop 10 Dog Toys\nOld cluttered pre-M46 body',
    url: 'https://cats.example/pre-m46',
    original: new TextEncoder().encode(preHtml),
    originalMeta: { content_type: 'text/html' },
  }, prePol, OPTS)).id!;
  await s.jobs.add(preId, 'extract');
  await w.tick(); await until(() => sent.filter(x => x.body.step === 'extract').length >= 3);
  const ePre = sent.filter(x => x.body.step === 'extract')[2];
  // Simulate cut output via executor (runExtract returns { cut: true }, not an error)
  const cutDoors: Doors = {
    decide: async () => { throw new Error('unused'); },
    fetch: async () => { throw new Error('unused'); },
    embed: async () => { throw new Error('unused'); },
    chat: async () => ({ text: '# Orange Cat Breeds', citations: [], cost: 0.002, model: 'cheap-model', messageId: 'ai-cut', finish: 'length' }),
  };
  const cutReply = await handleExecutorMessage('enrich', '#memex@t', cutDoors, { from: '#memex@t', body: JSON.stringify(ePre.body), topic: ePre.topic, message_id: 'ex-cut' }, 'emb');
  await w.onResult(jobIdOf(ePre.topic)!, cutReply!);
  const preAfter = (await s.items.internal(preId))!;
  expect(preAfter.body).toContain('Maine Coon');
  expect(preAfter.body).not.toContain('Old cluttered pre-M46 body');
  expect(preAfter.body).not.toContain('Top 10 Dog Toys');
  expect((preAfter.extra as any).extract).toMatchObject({ how: 'code', refused: 'the extract was cut at the output limit' });
  expect((await s.jobs.ofItem(preId)).find(j => j.step === 'extract')!.state).toBe('done');
  expect((await s.jobs.parked()).some(j => j.item_id === preId)).toBe(false);
  expect((await s.jobs.ofItem(preId)).map(j => `${j.step}:${j.state}`)).toContain('enrich:ready');

  // 5. External models off at send time -> extract skipped, Step 1 kept, no model call
  const [added3] = await cs.deliver('link', { body: JSON.stringify({ url: 'https://cats.example/nomodel', surface: 'cli', by: 'owner' }), from: '#c', messageId: 'm3' }, OPTS);
  const id3 = added3.id!;
  await w.tick(); await until(() => sent.filter(x => x.body.step === 'fetch').length >= 3);
  const f3 = sent.filter(x => x.body.step === 'fetch')[2];
  await s.sources.update('link', { external_models: false });
  await w.onResult(jobIdOf(f3.topic)!, JSON.stringify({
    ok: true,
    result: { page: { url: 'https://cats.example/nomodel', final_url: 'https://cats.example/nomodel', status: 200, title: 'Orange Cats 3', text: CLUTTERED_ORANGE_CATS_HTML.replace('Orange Cat Breeds and Genetics', 'Orange Cat Breeds and Genetics (No Model Test)'), fetched_at: '2026-12-18T00:00:00Z', etag: null, last_modified: null, content_type: 'text/html' } },
    usage: [],
  }));
  const item3 = (await s.items.internal(id3))!;
  expect(item3.body).toContain('Maine Coon');
  expect(item3.body).not.toContain('Top 10 Dog Toys');
  expect((item3.extra as any).extract.how).toBe('code');
  expect((await s.jobs.ofItem(id3)).some(j => j.step === 'extract')).toBe(false);
});

test('M46 research writer gets extracted text and extract calls stay inside depth ceiling and writer reserve', async () => {
  const writerInputs: string[] = [];
  let extractCalls = 0;
  const doors: ResearchDoors = {
    decide: async () => { throw new Error('unused'); },
    fetch: async url => ({
      page: { url, final_url: url, status: 200, title: 'Orange Cats', text: CLUTTERED_ORANGE_CATS_HTML, fetched_at: '2026-12-18T00:00:00Z', etag: null, last_modified: null, content_type: 'text/html', main: false },
      messageId: 'fm',
    }),
    chat: async (model, sys, user) => {
      if (sys.includes('Extract ONLY the main document content')) {
        extractCalls++;
        return { text: CLEAN_MODEL_EXTRACT, citations: [], cost: 0.004, model, messageId: 'm-ex', finish: 'stop' };
      }
      if (sys.includes('queries')) {
        return { text: JSON.stringify({ questions: ['What breeds?'], needs: [], outline: ['Breeds'], queries: ['orange cats'] }), citations: [], cost: 0.002, model, messageId: 'm-pl', finish: 'stop' };
      }
      if (sys === 'search') {
        return { text: 'Search notes.', citations: [], cost: 0.005, model, messageId: 'm-sr', finish: 'stop' };
      }
      writerInputs.push(user);
      return { text: 'Orange cats include Maine Coon and Bengal [1].', citations: [], cost: 0.02, model, messageId: 'm-wr', finish: 'stop' };
    },
  };
  const basePayload: RealPayload = {
    run: 1, subject: 'orange cats', body: '', mode: 'link', depth: 'standard',
    cfg: { ...DEFAULT_DEPTHS.standard, rounds: 1, ceilingUsd: 0.15, writeReserveUsd: 0.07 },
    budgetUsd: 0.15, timeBudgetMs: 60_000,
    links: ['https://cats.example/orange'],
    have: [], known: [],
    instructions: {
      plan: { name: 'research-plan', version: 1, text: 'plan queries' },
      search: { name: 'research-search', version: 1, text: 'search' },
      gap: { name: 'research-gap', version: 1, text: 'gap' },
      write: { name: 'research-write', version: 1, text: 'write report' },
    },
    extract: { model: 'cheap-model', instruction: EXTRACT, minLineRatio: 0.95, estimateUsd: 0.003 },
  };

  // With room above writeReserveUsd -> Step 2 extract runs and writer gets clean extracted text
  const r1 = await runRealResearch(doors, basePayload);
  expect(extractCalls).toBe(1);
  expect(r1.usage.some(u => u.purpose === 'extract')).toBe(true);
  expect(writerInputs[0]).toContain('Maine Coon');
  expect(writerInputs[0]).not.toContain('Top 10 Dog Toys');
  expect(writerInputs[0]).not.toContain('Accept all cookies');

  // Tight budget (only enough for writer reserve, no room for extract) -> skips Step 2, uses Step 1!
  extractCalls = 0;
  writerInputs.length = 0;
  const r2 = await runRealResearch(doors, { ...basePayload, budgetUsd: 0.07 });
  expect(extractCalls).toBe(0);
  expect(r2.usage.some(u => u.purpose === 'extract')).toBe(false);
  expect(writerInputs[0]).toContain('Maine Coon');
  expect(writerInputs[0]).not.toContain('Top 10 Dog Toys');
});

test('M46 mmx admin extract-pass: dry-run counts eligible page documents, skips M42 references & M43 flagged, --yes queues once', async () => {
  const s = await db.open();
  const access = new Access(s, 'owner');
  const api = new Api({ store: s, owner: 'owner', access, connectors: new Connectors(s, [linkConnector]), budget: new Budget(s, () => 1), maxOriginalBytes: 1e6 });

  const linkPol: SourcePolicy = { name: 'link', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: true };
  const refPol: SourcePolicy = { name: 'research', owner: 'owner', visibility: 'private', externalModels: true, acceptsResearch: false };
  const offPol: SourcePolicy = { name: 'offsrc', owner: 'owner', visibility: 'private', externalModels: false, acceptsResearch: false };

  // Eligible page document
  const doc1 = (await ingest(s, { kind: 'page', source: 'link', sourceKey: 'https://a.example/1', title: 'Doc 1', text: 'Body 1', url: 'https://a.example/1', original: new TextEncoder().encode('Body 1') }, linkPol, OPTS)).id!;
  // Already extracted with model -> skipped
  const docDone = (await ingest(s, { kind: 'page', source: 'link', sourceKey: 'https://a.example/2', title: 'Doc 2', text: 'Body 2', url: 'https://a.example/2', original: new TextEncoder().encode('Body 2'), extra: { extract: { how: 'model' } } }, linkPol, OPTS)).id!;
  // M42 research reference -> skipped
  await ingest(s, { kind: 'page', source: 'research', sourceKey: 'https://a.example/ref', title: 'Ref', text: 'Ref body', url: 'https://a.example/ref', original: new TextEncoder().encode('Ref body') }, refPol, OPTS);
  // M43 flagged item -> skipped
  await ingest(s, { kind: 'page', source: 'link', sourceKey: 'https://a.example/m43', title: 'M43', text: 'Unclear', url: 'https://a.example/m43', original: new TextEncoder().encode('Unclear'), extra: { research: { state: 'deciding' } } }, linkPol, OPTS);
  // External models off -> skipped
  await ingest(s, { kind: 'page', source: 'offsrc', sourceKey: 'https://a.example/off', title: 'Off', text: 'Private', url: 'https://a.example/off', original: new TextEncoder().encode('Private') }, offPol, OPTS);
  expect(docDone).toBeGreaterThan(0);

  // Dry-run by default
  const dry: any = await api.call(admin, 'extractpass', {});
  expect(dry.ok).toBe(true);
  expect(dry.data.items).toBe(1);
  expect(dry.data.ids).toEqual([doc1]);
  expect(dry.data.queued_now).toBeUndefined();
  expect(dry.data.cost_usd).toBeGreaterThan(0);
  expect(format('extractpass', dry.data)).toContain('mmx admin extract-pass --yes');

  // --yes queues once; second --yes queues 0
  const go1: any = await api.call(admin, 'extractpass', { yes: true });
  expect(go1.ok).toBe(true);
  expect(go1.data.queued_now).toBe(1);
  expect((await s.jobs.ofItem(doc1)).some(j => j.step === 'extract' && j.state === 'ready')).toBe(true);
  const go2: any = await api.call(admin, 'extractpass', { yes: true });
  expect(go2.data.queued_now).toBe(0);

  // Admin only + CLI / bus command parsing
  expect(await api.call({ ...admin, role: 'client' } as any, 'extractpass', {})).toMatchObject({ ok: false, error: 'denied' });
  expect(cliRequest(['admin', 'extract-pass']).cmd).toEqual({ op: 'extractpass', args: {} });
  expect(cliRequest(['admin', 'extract-pass', '--yes']).cmd).toEqual({ op: 'extractpass', args: { yes: true } });
  expect(() => cliRequest(['admin', 'extract-pass', '--go'])).toThrow('--go is for golden items|search and rewrite');
  expect(() => cliRequest(['status', '--yes'])).toThrow('--yes is for the admin passes');
  expect(parseCommand('admin extract-pass')).toEqual({ op: 'extractpass', args: {} });
  expect(parseCommand('admin extract-pass --yes')).toEqual({ op: 'extractpass', args: { yes: true } });
});

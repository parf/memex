import { test, expect } from 'bun:test';
import { parseChatCommand, helpText, statusText, searchResultText, recentText, runsText, notSavedCommandText, needsPrivateChat, needsAuth, privateChatText, askAnswerText } from './chat-commands';
import { isOwnReply } from './replies';

// ---- parser ----

test('search with various prefixes', () => {
  expect(parseChatCommand('search orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('find orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('/find orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('s orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('найди orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('поиск orca')).toEqual({ kind: 'search', args: 'orca' });
  expect(parseChatCommand('SEARCH green tea')).toEqual({ kind: 'search', args: 'green tea' });
});

test('search strips Telegram bot suffix', () => {
  expect(parseChatCommand('/find@memex_bot orca')).toEqual({ kind: 'search', args: 'orca' });
});

test('search with no query', () => {
  expect(parseChatCommand('search')).toEqual({ kind: 'search', args: '' });
});

test('ask', () => {
  expect(parseChatCommand('ask what is kTLS')).toEqual({ kind: 'ask', args: 'what is kTLS' });
  expect(parseChatCommand('? what is kTLS')).toEqual({ kind: 'ask', args: 'what is kTLS' });
  expect(parseChatCommand('/ask what is it')).toEqual({ kind: 'ask', args: 'what is it' });
});

test('note', () => {
  expect(parseChatCommand('note: remember this')).toEqual({ kind: 'note', args: 'remember this' });
  expect(parseChatCommand('+ quick thought')).toEqual({ kind: 'note', args: 'quick thought' });
  expect(parseChatCommand('/note: test')).toEqual({ kind: 'note', args: 'test' });
});

test('help', () => {
  expect(parseChatCommand('help')).toEqual({ kind: 'help', args: '' });
  expect(parseChatCommand('/help')).toEqual({ kind: 'help', args: '' });
  expect(parseChatCommand('/help@bot')).toEqual({ kind: 'help', args: '' });
});

test('status and today', () => {
  expect(parseChatCommand('status')).toEqual({ kind: 'status', args: '' });
  expect(parseChatCommand('today')).toEqual({ kind: 'status', args: '' });
});

test('recent', () => {
  expect(parseChatCommand('recent')).toEqual({ kind: 'recent', args: '' });
  expect(parseChatCommand('recent 10')).toEqual({ kind: 'recent', args: '10' });
});

test('more', () => {
  expect(parseChatCommand('more')).toEqual({ kind: 'more', args: '' });
});

test('reply commands', () => {
  expect(parseChatCommand('deep')).toEqual({ kind: 'deep', args: '' });
  expect(parseChatCommand('again')).toEqual({ kind: 'again', args: '' });
  expect(parseChatCommand('archive')).toEqual({ kind: 'archive', args: '' });
  expect(parseChatCommand('undo')).toEqual({ kind: 'undo', args: '' });
  expect(parseChatCommand('star')).toEqual({ kind: 'star', args: '' });
  expect(parseChatCommand('rewrite')).toEqual({ kind: 'rewrite', args: '' });
  expect(parseChatCommand('yes')).toEqual({ kind: 'yes', args: '' });
});

test('not a command → null', () => {
  expect(parseChatCommand('hello world')).toBeNull();
  expect(parseChatCommand('research: green tea benefits')).toBeNull();
  expect(parseChatCommand('https://example.com')).toBeNull();
  expect(parseChatCommand('a long note about something important that is definitely not a command')).toBeNull();
});

test('"orca" (short text) is not a command', () => {
  expect(parseChatCommand('orca')).toBeNull();
});

// ---- access checks ----

test('needsPrivateChat', () => {
  expect(needsPrivateChat('search')).toBe(true);
  expect(needsPrivateChat('ask')).toBe(true);
  expect(needsPrivateChat('status')).toBe(true);
  expect(needsPrivateChat('recent')).toBe(true);
  expect(needsPrivateChat('more')).toBe(true);
  expect(needsPrivateChat('help')).toBe(false);
  expect(needsPrivateChat('note')).toBe(false);
});

test('needsAuth', () => {
  expect(needsAuth('deep')).toBe(true);
  expect(needsAuth('undo')).toBe(true);
  expect(needsAuth('star')).toBe(true);
  expect(needsAuth('search')).toBe(false);
  expect(needsAuth('help')).toBe(false);
});

// ---- texts ----

test('helpText includes commands and URL without cent prices', () => {
  const h = helpText('https://memex.example/chat-commands');
  expect(h).toContain('search');
  expect(h).toContain('ask');
  expect(h).toContain('note');
  expect(h).toContain('https://memex.example/chat-commands');
  expect(h).not.toContain('~$');
});

test('statusText', () => {
  const t = statusText({ spent: 0.123, limit: 1.0, left: 0.877, running: 2, savedToday: 15 });
  expect(t).toContain('$0.123');
  expect(t).toContain('$1.00');
  expect(t).toContain('Research running: 2');
  expect(t).toContain('Items saved today: 15');
  const zero = statusText({ spent: 0, limit: 1.0, left: 1.0, running: 0, savedToday: 0 });
  expect(zero).not.toContain('Research running');
  expect(zero).not.toContain('Items saved today');
});

test('searchResultText with hits', () => {
  const hits = [
    { id: 1, title: 'Orca', summary: 'A marine mammal', starred: true, vote: 0 },
    { id: 2, title: 'Whale', summary: 'Big fish (not really)', starred: false, vote: 1 },
  ];
  const t = searchResultText(hits, 0, 10, 'http://localhost:7377', 'orca');
  expect(t).toContain('★ Orca');
  expect(t).toContain('👍 Whale');
  expect(t).toContain('/item/1');
  expect(t).toContain('8 more:');
  expect(t).toContain('/?q=orca');
  expect(t).not.toContain('/search?q=');
});

test('searchResultText empty', () => {
  expect(searchResultText([], 0, 0, 'http://localhost:7377', 'xyz')).toBe('Nothing found.');
});

test('recentText', () => {
  const t = recentText([{ id: 5, title: 'Note A' }], 'http://localhost:7377');
  expect(t).toContain('Note A');
  expect(t).toContain('/item/5');
});

test('notSavedCommandText', () => {
  const t = notSavedCommandText('small talk', 'https://memex.example/chat-commands');
  expect(t).toContain('Not saved: small talk');
  expect(t).toContain('Commands:');
});

test('privateChatText', () => {
  expect(privateChatText()).toContain('private chat');
});

// ---- echo prevention: every command reply is caught by isOwnReply ----

test('helpText is caught by isOwnReply', () => {
  expect(isOwnReply(helpText('https://example.com'))).toBe(true);
});

test('statusText is caught by isOwnReply', () => {
  expect(isOwnReply(statusText({ spent: 0, limit: 1, left: 1, running: 0, savedToday: 0 }))).toBe(true);
});

test('searchResultText with hits is caught by isOwnReply', () => {
  const t = searchResultText([{ id: 1, title: 'A', summary: 'B', starred: false, vote: 0 }], 0, 1, 'http://localhost:7377', 'q');
  expect(isOwnReply(t)).toBe(true);
});

test('searchResultText empty is caught by isOwnReply', () => {
  expect(isOwnReply(searchResultText([], 0, 0, 'http://localhost:7377', 'q'))).toBe(true);
});

test('recentText is caught by isOwnReply', () => {
  expect(isOwnReply(recentText([], 'http://localhost:7377'))).toBe(true);
});

test('runsText (research list, item 479) is caught by isOwnReply, in every state it prints; a real note is not', () => {
  expect(isOwnReply(runsText([], 'http://localhost:7377'))).toBe(true);
  for (const state of ['queued', 'running', 'suggested', 'failed', 'capped', 'choose', 'narrow']) {
    for (const reason of [null, 'Daily limit: 0.20 of 0.20 USD used']) {
      const t = runsText([{ id: 5, title: 'research "list"', state, reason }, { id: 6, title: 'research: orca', state: 'queued', reason: null }], 'https://memex.example');
      expect(isOwnReply(t)).toBe(true);
    }
  }
  for (const note of ['queued: buy milk', 'failed: the exam — retake in May', 'running: 5k this morning', 'No open research requests at work, sadly'])
    expect(isOwnReply(note)).toBe(false);
});

test('every list reply is caught by isOwnReply (recent, search pages, ask without sources); a pasted memex link is a note', () => {
  const u = 'https://memex.example';
  expect(recentText([{ id: 3, title: 'Green tea' }, { id: 4, title: 'Orca' }], u)).toBe(`Recent:\nGreen tea — ${u}/item/3\nOrca — ${u}/item/4`);
  expect(isOwnReply(recentText([{ id: 3, title: 'Green tea' }], u))).toBe(true);
  expect(searchResultText([], 5, 5, u, 'q')).toBe('No more results.');
  expect(isOwnReply(searchResultText([], 5, 5, u, 'q'))).toBe(true);
  expect(isOwnReply(searchResultText([{ id: 1, title: 'A', summary: 'B', starred: false, vote: 1 }], 5, 9, u, 'q'))).toBe(true);
  for (const cost of [0, 0.01]) {
    const t = askAnswerText('Tea is good.', [], u, cost);
    expect(t).toContain('\n\nSources: none');
    expect(isOwnReply(t)).toBe(true);
  }
  for (const note of [`Green tea — ${u}/item/3`, `look at this — ${u}/item/3\nand this — ${u}/item/4`, 'Recent: a trip to Oslo', 'No more results from the lab', 'Sources: none of them agree'])
    expect(isOwnReply(note)).toBe(false);
});

test('notSavedCommandText is caught by isOwnReply', () => {
  expect(isOwnReply(notSavedCommandText('junk', 'https://example.com'))).toBe(true);
});

test('privateChatText is caught by isOwnReply', () => {
  expect(isOwnReply(privateChatText())).toBe(true);
});

test('askAnswerText is caught by isOwnReply', () => {
  const t = askAnswerText('Green tea is healthy.', [{ id: 1, title: 'Tea' }], 'http://localhost:7377', 0.01);
  expect(isOwnReply(t)).toBe(true);
});

test('askAnswerText format', () => {
  const t = askAnswerText('Answer here.', [{ id: 1, title: 'A' }, { id: 2, title: 'B' }], 'http://l', 0.015);
  expect(t).toContain('Answer here.');
  expect(t).toContain('Sources:');
  expect(t).toContain('/item/1');
  expect(t).toContain('/item/2');
  expect(t).toContain('$0.015');
});

test('ask estimate text is caught by isOwnReply', () => {
  expect(isOwnReply('Found 3 item(s). Answering will use budget. Left: $1.23. Reply yes to confirm.')).toBe(true);
});

test('no items found text is caught by isOwnReply', () => {
  expect(isOwnReply('No items found that can answer this question.')).toBe(true);
});

test('undo texts are caught by isOwnReply', () => {
  expect(isOwnReply('Undone: archived, 2 queued job(s) dropped — http://localhost/item/1')).toBe(true);
  expect(isOwnReply('Undone: research stopped — http://localhost/item/1')).toBe(true);
  expect(isOwnReply('Too late to undo; use archive.')).toBe(true);
  expect(isOwnReply('Research already started; it will report.')).toBe(true);
});

test('item 479: "list" and "research list" are commands; a quoted word or a longer topic is not', () => {
  expect(parseChatCommand('list')).toEqual({ kind: 'recent', args: '' });
  expect(parseChatCommand('ls 5')).toEqual({ kind: 'recent', args: '5' });
  for (const t of ['research list', 'Research LIST', 'research: list', 'research ls', 'research runs', 'research queue', 'research history', 'research status', '/research list', 'runs'])
    expect(parseChatCommand(t)).toEqual({ kind: 'runs', args: '' });
  for (const t of ['research "list"', 'research list of terminals', 'research: orca', 'list of terminals'])
    expect(parseChatCommand(t)).toBeNull();
  expect(needsPrivateChat('runs')).toBe(true);
});

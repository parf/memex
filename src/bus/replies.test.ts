import { test, expect, describe } from 'bun:test';
import { shouldReplyIngest, shouldReplySaved, shouldReplyResearch, savedText, alreadySavedText, researchingText, reportText, researchFailedText, notSavedText, replyBody, replyCount, itemLink, isOwnReply, messageKey, type ReplyState, type ReplyMode } from './replies.js';

describe('reply texts', () => {
  test('savedText', () => expect(savedText('My Title', 'http://x/item/1')).toBe('Saved: My Title http://x/item/1'));
  test('alreadySavedText', () => expect(alreadySavedText('T', 'http://x/item/2')).toBe('Already saved: T http://x/item/2'));
  test('researchingText', () => expect(researchingText('topic')).toBe('Researching: topic'));
  test('reportText with cost', () => expect(reportText('Report: X', 'http://x/item/3', 0.1234)).toBe('Report: Report: X http://x/item/3 (0.1234 USD)'));
  test('reportText zero cost', () => expect(reportText('R', 'http://x/item/3', 0)).toBe('Report: R http://x/item/3'));
  test('researchFailedText', () => expect(researchFailedText('timeout')).toBe('⚠ Research failed: timeout — reply again to retry.'));
  test('notSavedText', () => expect(notSavedText('held for review')).toBe('Not saved: held for review'));
  test('long title is truncated', () => {
    const long = 'a'.repeat(200);
    expect(savedText(long, 'http://x/item/1').length).toBeLessThan(200);
  });
});

describe('itemLink', () => {
  test('strips trailing slash', () => expect(itemLink('http://x/', 42)).toBe('http://x/item/42'));
  test('no trailing slash', () => expect(itemLink('http://x', 42)).toBe('http://x/item/42'));
});

describe('messageKey', () => {
  test('telegram', () => expect(messageKey({ network: 'telegram', id: '123', name: 'Chat', message: '456', thread: null })).toBe('telegram:123:456'));
  test('slack', () => expect(messageKey({ network: 'slack', id: 'C1', name: '#chan', message: '1700000.000', thread: '1699999.000' })).toBe('slack:C1:1700000.000'));
});

describe('replyCount', () => {
  test('undefined is 0', () => expect(replyCount(undefined)).toBe(0));
  test('empty is 0', () => expect(replyCount({})).toBe(0));
  test('saved is 1', () => expect(replyCount({ saved: true })).toBe(1));
  test('saved+report is 2', () => expect(replyCount({ saved: true, report: true })).toBe(2));
  test('researching+report is 2', () => expect(replyCount({ researching: true, report: true })).toBe(2));
});

describe('shouldReplyIngest', () => {
  const base = { mode: 'all' as ReplyMode, status: 'stored', held: false, research: null, replyState: undefined, hasEnrich: false };

  test('stored + all + no enrich → saved', () => expect(shouldReplyIngest(base).kind).toBe('saved'));
  test('stored + all + has enrich → none (waits)', () => expect(shouldReplyIngest({ ...base, hasEnrich: true }).kind).toBe('none'));
  test('stored + requests → none', () => expect(shouldReplyIngest({ ...base, mode: 'requests' }).kind).toBe('none'));
  test('stored + off → none', () => expect(shouldReplyIngest({ ...base, mode: 'off' }).kind).toBe('none'));
  test('duplicate + all → already-saved', () => expect(shouldReplyIngest({ ...base, status: 'duplicate' }).kind).toBe('already-saved'));
  test('unchanged → none (replay)', () => expect(shouldReplyIngest({ ...base, status: 'unchanged' }).kind).toBe('none'));
  test('held + all → not-saved', () => expect(shouldReplyIngest({ ...base, held: true }).kind).toBe('not-saved'));
  test('held + requests → none', () => expect(shouldReplyIngest({ ...base, held: true, mode: 'requests' }).kind).toBe('none'));
  test('research queued → researching', () => expect(shouldReplyIngest({ ...base, research: 'queued' }).kind).toBe('researching'));
  test('research queued + requests → researching', () => expect(shouldReplyIngest({ ...base, research: 'queued', mode: 'requests' }).kind).toBe('researching'));
  test('already replied saved → no double', () => expect(shouldReplyIngest({ ...base, replyState: { saved: true } }).kind).toBe('none'));
  test('at cap → none', () => expect(shouldReplyIngest({ ...base, replyState: { saved: true, researching: true } }).kind).toBe('none'));
});

describe('shouldReplySaved', () => {
  test('all mode, no prior → true', () => expect(shouldReplySaved({ mode: 'all', replyState: undefined })).toBe(true));
  test('requests mode → false', () => expect(shouldReplySaved({ mode: 'requests', replyState: undefined })).toBe(false));
  test('already saved → false', () => expect(shouldReplySaved({ mode: 'all', replyState: { saved: true } })).toBe(false));
  test('at cap → false', () => expect(shouldReplySaved({ mode: 'all', replyState: { researching: true, report: true } })).toBe(false));
});

describe('shouldReplyResearch', () => {
  const base = { mode: 'all' as ReplyMode, state: 'done' as const, replyState: undefined };

  test('done → report', () => expect(shouldReplyResearch(base).kind).toBe('report'));
  test('failed → failed', () => expect(shouldReplyResearch({ ...base, state: 'failed' }).kind).toBe('failed'));
  test('off → none', () => expect(shouldReplyResearch({ ...base, mode: 'off' }).kind).toBe('none'));
  test('already reported → none', () => expect(shouldReplyResearch({ ...base, replyState: { report: true } }).kind).toBe('none'));
  test('at cap → none', () => expect(shouldReplyResearch({ ...base, replyState: { saved: true, researching: true } }).kind).toBe('none'));
  test('requests mode + done → report', () => expect(shouldReplyResearch({ ...base, mode: 'requests' }).kind).toBe('report'));
});

describe('isOwnReply', () => {
  test('detects Saved: with link', () => expect(isOwnReply('Saved: Title http://x/item/1')).toBe(true));
  test('detects Already saved: with link', () => expect(isOwnReply('Already saved: Title http://x/item/2')).toBe(true));
  test('detects Report: with link', () => expect(isOwnReply('Report: Title http://x/item/1 (0.0100 USD)')).toBe(true));
  test('detects Research failed:', () => expect(isOwnReply('⚠ Research failed: timeout — reply again to retry.')).toBe(true));
  test('detects all ⚠ chat errors', () => {
    for (const msg of [
      '⚠ Research failed: timeout — reply again to retry.',
      '⚠ Search failed: db error. Try again.',
      '⚠ Daily limit: spent $1.00 of $1.00, nothing is left today. Raise the limit in Settings or retry tomorrow.',
      '⚠ Daily limit is $0: paid AI and data requests are stopped. Raise the limit in Settings.',
      '⚠ Could not answer: model down. Try asking again.',
      '⚠ Could not save note: denied. Try again.',
      '⚠ Could not check status: err. Try again.',
      '⚠ Could not list recent items: err. Try again.',
      '⚠ Could not star item: err. Try again.',
      '⚠ Could not archive item: err. Try again.',
      '⚠ Could not restart research: err. Try again.',
      '⚠ Could not start deep research: err. Try again.',
      '⚠ Could not rewrite: err. Try again.',
      '⚠ Too late to undo; reply archive to archive it.',
      '⚠ Research already started; wait for the report or check Status.',
      '⚠ Could not undo: err. Try again.',
      '⚠ Confirmation expired. Send the command again.',
      '⚠ Could not confirm: err. Try again.',
      '⚠ Nothing to confirm. Send a command first.',
      '⚠ Could not run command: err. Try again.',
    ]) {
      expect(isOwnReply(msg), msg).toBe(true);
    }
  });
  test('detects Researching:', () => expect(isOwnReply('Researching: green tea')).toBe(true));
  test('detects Not saved:', () => expect(isOwnReply('Not saved: held for review')).toBe(true));
  test('regular text is not own', () => expect(isOwnReply('hello world')).toBe(false));
  test('research: prefix is not own', () => expect(isOwnReply('research: green tea')).toBe(false));
  test('Saved: without link is not own', () => expect(isOwnReply('Saved: some text without a link')).toBe(false));
});

describe('replyBody', () => {
  const telegram = { network: 'telegram' as const, id: '123', name: 'Chat', message: '456', thread: null };
  const slack = { network: 'slack' as const, id: 'C1', name: '#chan', message: '1700000.000', thread: '1699999.000' };

  test('telegram reply_to', () => {
    const j = JSON.parse(replyBody(telegram, 'hi'));
    expect(j).toEqual({ method: 'post', channel: '123', reply_to: '456', text: 'hi' });
  });
  test('telegram with thread → still reply_to message', () => {
    const j = JSON.parse(replyBody({ ...telegram, thread: '789' }, 'hi'));
    expect(j.reply_to).toBe('456');
  });
  test('slack thread_ts', () => {
    const j = JSON.parse(replyBody(slack, 'hi'));
    expect(j).toEqual({ method: 'post', channel: 'C1', thread_ts: '1699999.000', text: 'hi' });
  });
  test('slack no thread → message as thread_ts', () => {
    const j = JSON.parse(replyBody({ ...slack, thread: null }, 'hi'));
    expect(j.thread_ts).toBe('1700000.000');
  });
});

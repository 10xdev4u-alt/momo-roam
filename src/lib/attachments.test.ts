// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  composeOutgoing,
  fenceFor,
  isTextAttachment,
  outgoingTitle,
  readAttachment,
} from './attachments';

describe('attachment rules', () => {
  it('accepts text files and rejects binaries', () => {
    expect(isTextAttachment('notes.md', '')).toBe(true);
    expect(isTextAttachment('data.json', 'application/json')).toBe(true);
    expect(isTextAttachment('photo.png', 'image/png')).toBe(false);
    expect(isTextAttachment('archive.zip', 'application/zip')).toBe(false);
  });

  it('uses a longer fence when the content contains backticks', () => {
    expect(fenceFor('plain text')).toBe('```');
    expect(fenceFor('look ``` here')).toBe('````');
  });
});

describe('composeOutgoing', () => {
  it('returns plain text when there are no attachments', () => {
    expect(composeOutgoing('  hello  ', [])).toBe('hello');
  });

  it('inlines attachments as fenced blocks after the message', () => {
    const outgoing = composeOutgoing('please review', [
      { id: 'a1', name: 'notes.md', size: 5, mime: 'text/markdown', text: 'hello' },
    ]);
    expect(outgoing).toBe('please review\n\n[file: notes.md]\n```md\nhello\n```');
  });

  it('uses the attachments as the content when the message is empty', () => {
    const outgoing = composeOutgoing('', [
      { id: 'a1', name: 'a.txt', size: 2, mime: 'text/plain', text: 'ok' },
    ]);
    expect(outgoing.startsWith('[file: a.txt]')).toBe(true);
    expect(outgoingTitle('', [{ id: 'a1', name: 'a.txt', size: 2, mime: 'text/plain', text: 'ok' }])).toBe(
      'Attached a.txt',
    );
  });
});

describe('readAttachment', () => {
  it('reads a text file', async () => {
    const file = new File(['hello momo'], 'notes.txt', { type: 'text/plain' });
    const attachment = await readAttachment(file, 1, 0);
    expect(attachment).toMatchObject({ name: 'notes.txt', size: 10, text: 'hello momo' });
  });

  it('rejects non-text files and oversize files', async () => {
    await expect(readAttachment(new File(['x'], 'photo.png', { type: 'image/png' }), 1, 0)).rejects.toThrow(
      /not a text file/,
    );
    const huge = new File(['x'.repeat(MAX_ATTACHMENT_BYTES + 1)], 'big.txt', { type: 'text/plain' });
    await expect(readAttachment(huge, 1, 0)).rejects.toThrow(/limit/);
  });
});

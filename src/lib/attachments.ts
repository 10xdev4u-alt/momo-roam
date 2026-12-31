import type { Attachment } from '../store/types';

export const MAX_ATTACHMENT_BYTES = 64 * 1024;
export const MAX_ATTACHMENTS = 4;

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml', 'ini', 'conf',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'html', 'htm', 'xml', 'svg', 'zig', 'rs', 'go', 'py',
  'sh', 'bash', 'sql', 'zig.zon', 'env', 'diff', 'patch',
]);

const TEXT_MIME = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-sh',
  'image/svg+xml',
]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isTextAttachment(name: string, mime: string): boolean {
  if (mime.startsWith('text/')) return true;
  if (TEXT_MIME.has(mime)) return true;
  return TEXT_EXTENSIONS.has(extensionOf(name));
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function fenceFor(content: string): string {
  const runs = content.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

const LANG_BY_EXTENSION: Record<string, string> = {
  ts: 'ts', tsx: 'tsx', js: 'js', jsx: 'jsx', mjs: 'js', cjs: 'js', json: 'json', jsonl: 'json',
  md: 'md', markdown: 'md', css: 'css', html: 'html', htm: 'html', xml: 'xml', svg: 'xml',
  zig: 'zig', rs: 'rust', go: 'go', py: 'python', sh: 'bash', bash: 'bash', sql: 'sql',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', csv: 'csv', diff: 'diff', patch: 'diff', txt: 'text',
};

/** One attachment as a fenced block the model reads as plain message text. */
export function attachmentBlock(attachment: Attachment): string {
  const fence = fenceFor(attachment.text);
  const language = LANG_BY_EXTENSION[extensionOf(attachment.name)] ?? '';
  return `[file: ${attachment.name}]\n${fence}${language}\n${attachment.text}\n${fence}`;
}

/**
 * The wire `user_message` carries a single `content` string (no attachment field in
 * `spec/webchannel_v1.json`), so attachments travel inline as fenced blocks.
 */
export function composeOutgoing(text: string, attachments: Attachment[]): string {
  const body = text.trim();
  if (attachments.length === 0) return body;
  const blocks = attachments.map(attachmentBlock).join('\n\n');
  return body ? `${body}\n\n${blocks}` : blocks;
}

export function outgoingTitle(text: string, attachments: Attachment[]): string {
  const body = text.trim();
  if (body) return body;
  if (attachments.length === 1) return `Attached ${attachments[0].name}`;
  return `Attached ${attachments.length} files`;
}

export async function readAttachment(file: File, now: number, index: number): Promise<Attachment> {
  if (!isTextAttachment(file.name, file.type)) {
    throw new Error(`${file.name} is not a text file — only text attachments are sent`);
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`${file.name} is ${formatBytes(file.size)} — the limit is ${formatBytes(MAX_ATTACHMENT_BYTES)}`);
  }
  const text = await file.text();
  return {
    id: `att-${now}-${index}-${Math.random().toString(36).slice(2, 8)}`,
    name: file.name,
    size: file.size,
    mime: file.type || 'text/plain',
    text,
  };
}

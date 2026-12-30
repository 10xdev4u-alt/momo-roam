import { highlighterEngine, katexMath } from '@earendil-works/elanor-markdown/engines';
import type { MarkdownEngines } from '@earendil-works/elanor-markdown/react';
import { shikiHighlighter, type Shiki } from '@earendil-works/elanor-code-themes/shiki';

const LANGUAGES = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'bash',
  'sh',
  'html',
  'css',
  'md',
  'python',
  'yaml',
  'sql',
  'rust',
  'go',
  'diff',
] as const;

// shiki 4.4.3's own loadLanguage type is wider than the narrow interface
// elanor-code-themes@0.1.1 declares; the runtime call is the same one its README uses.
const loadShiki = (() => import('shiki/bundle/web')) as unknown as () => Promise<Shiki<string>>;

/** One engine set per app: Shiki (lazy, Pi code tokens) and KaTeX (lazy). */
export const engines: MarkdownEngines = {
  highlighter: highlighterEngine(shikiHighlighter(loadShiki, [...LANGUAGES])),
  math: katexMath(() => import('katex').then((module) => module.default)),
};

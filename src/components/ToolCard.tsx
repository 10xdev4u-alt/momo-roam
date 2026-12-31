import { useState } from 'react';
import { CodeIcon } from '@earendil-works/elanor-icons-react/code';
import { EditIcon } from '@earendil-works/elanor-icons-react/edit';
import { TerminalIcon } from '@earendil-works/elanor-icons-react/terminal';
import { diffFromTool, toolPathOf } from '../lib/diff';
import { formatDuration } from '../lib/format';
import type { ToolRow } from '../store/types';
import { DiffView } from './DiffView';

const SHELL_NAMES = new Set(['shell', 'bash', 'sh', 'exec', 'run', 'terminal', 'command']);
const EDIT_NAMES = new Set(['write', 'edit', 'apply_patch', 'patch', 'str_replace', 'create', 'file_write', 'file_edit']);

function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function summarizeArgs(row: ToolRow): string {
  const path = toolPathOf(row.arguments);
  if (path) return path;
  const keys = Object.keys(row.arguments);
  if (keys.length === 0) return '';
  const compact = stringify(row.arguments).replace(/\s+/g, ' ');
  return compact.length > 64 ? `${compact.slice(0, 63)}…` : compact;
}

function ToolIcon({ name }: { name: string }) {
  if (SHELL_NAMES.has(name)) return <TerminalIcon aria-hidden="true" />;
  if (EDIT_NAMES.has(name)) return <EditIcon aria-hidden="true" />;
  return <CodeIcon aria-hidden="true" />;
}

export function ToolCard({ row }: { row: ToolRow }) {
  const hasBody = Object.keys(row.arguments).length > 0 || row.result !== undefined || Boolean(row.error);
  const [open, setOpen] = useState(row.status === 'error');
  const diff = diffFromTool(row.arguments, row.result);
  const path = toolPathOf(row.arguments);
  const summary = summarizeArgs(row);
  const duration = row.durationMs !== undefined ? formatDuration(row.durationMs) : '';

  return (
    <article
      className="tool-card"
      data-testid="row-tool"
      data-tool={row.name}
      data-status={row.status}
    >
      <button
        type="button"
        className="tool-head"
        aria-expanded={open}
        data-testid="tool-toggle"
        disabled={!hasBody}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="tool-icon">
          <ToolIcon name={row.name} />
        </span>
        <span className="tool-name">{row.name}</span>
        {summary && <span className="tool-summary">{summary}</span>}
        <span className="tool-meta">
          {duration && <span className="tool-duration">{duration}</span>}
          <span className="tool-status" data-status={row.status}>
            {row.status === 'running' ? 'running…' : row.status === 'ok' ? 'done' : 'failed'}
          </span>
        </span>
      </button>
      {open && hasBody && (
        <div className="tool-body">
          {diff ? (
            <DiffView diff={diff} path={path} />
          ) : (
            Object.keys(row.arguments).length > 0 && (
              <pre className="tool-pre" data-testid="tool-args">
                {stringify(row.arguments)}
              </pre>
            )
          )}
          {row.error && (
            <pre className="tool-pre tool-pre-error" data-testid="tool-error">
              {row.error}
            </pre>
          )}
          {row.result !== undefined && (
            <pre className="tool-pre" data-testid="tool-result">
              {stringify(row.result)}
            </pre>
          )}
        </div>
      )}
    </article>
  );
}

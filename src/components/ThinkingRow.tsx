import { useState } from 'react';
import { ExpandLessIcon } from '@earendil-works/elanor-icons-react/expand-less';
import { ExpandMoreIcon } from '@earendil-works/elanor-icons-react/expand-more';
import { PsychologyIcon } from '@earendil-works/elanor-icons-react/psychology';
import type { ThinkingRow as ThinkingRowState } from '../store/types';

/** Model reasoning, collapsed by default; only rendered when the wire sends it. */
export function ThinkingRow({ row }: { row: ThinkingRowState }) {
  const [open, setOpen] = useState(false);
  const streaming = row.status === 'streaming';
  return (
    <article className="thinking-row" data-testid="row-thinking" data-status={row.status}>
      <button
        type="button"
        className="thinking-head"
        aria-expanded={open}
        data-testid="thinking-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="thinking-icon">
          <PsychologyIcon aria-hidden="true" />
        </span>
        <span className="thinking-label">{streaming ? 'Thinking…' : 'Thought'}</span>
        <span className="thinking-lines">{row.text.trim().split(/\r?\n/).length} lines</span>
        <span className="thinking-chevron" aria-hidden="true">
          {open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
        </span>
      </button>
      {open && (
        <div className="thinking-body" data-testid="thinking-body">
          {row.text}
        </div>
      )}
    </article>
  );
}

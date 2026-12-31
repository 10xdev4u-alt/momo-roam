import { Fragment } from 'react';
import type { ParsedDiff } from '../lib/diff';

export function DiffView({ diff, path }: { diff: ParsedDiff; path?: string }) {
  return (
    <div className="diff" data-testid="diff-view">
      <div className="diff-head">
        {path && <span className="diff-path">{path}</span>}
        <span className="diff-added">+{diff.added}</span>
        <span className="diff-removed">−{diff.removed}</span>
      </div>
      <div className="diff-body" role="group" aria-label={`Changes${path ? ` in ${path}` : ''}`}>
        {diff.hunks.map((hunk, hunkIndex) => (
          <Fragment key={hunkIndex}>
            <div className="diff-hunk">{hunk.header}</div>
            {hunk.lines.map((line, lineIndex) => (
              <div key={lineIndex} className="diff-line" data-type={line.type}>
                <span className="diff-no" aria-hidden="true">
                  {line.oldNo ?? ''}
                </span>
                <span className="diff-no" aria-hidden="true">
                  {line.newNo ?? ''}
                </span>
                <span className="diff-sign" aria-hidden="true">
                  {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}
                </span>
                <span className="diff-text">{line.text || ' '}</span>
              </div>
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

import { Button } from '@earendil-works/elanor-react';
import { store } from '../store/store';
import { transport } from '../transport/instance';
import type { ApprovalRow } from '../store/types';

const STATUS_TEXT: Record<ApprovalRow['status'], string> = {
  pending: 'Waiting for your decision',
  sent: 'Reply sent',
  approved: 'Approved',
  denied: 'Denied',
  failed: 'Could not send the reply',
};

/** Inline approval request straight from `approval_request` on the wire. */
export function ApprovalCard({ row, sessionId }: { row: ApprovalRow; sessionId: string }) {
  const pending = row.status === 'pending';

  const respond = (approved: boolean) => {
    store.dispatch({
      type: 'message/approval-status',
      sessionId,
      rowId: row.id,
      status: 'sent',
    });
    transport.respondApproval(sessionId, row.id, row.approvalId, approved);
  };

  return (
    <article className="approval-card" data-testid="row-approval" data-status={row.status}>
      <div className="approval-head">
        <span className="approval-title">Approval needed</span>
        <span className="approval-status" data-status={row.status}>
          {STATUS_TEXT[row.status]}
        </span>
      </div>
      <p className="approval-action">{row.action}</p>
      {row.reason && <p className="approval-reason">{row.reason}</p>}
      {row.status === 'failed' && row.error && (
        <p className="approval-reason approval-error" role="alert">
          {row.error}
        </p>
      )}
      {pending && (
        <div className="approval-actions">
          <Button
            hierarchy="primary"
            density="compact"
            data-testid="approval-approve"
            onClick={() => respond(true)}
          >
            Approve
          </Button>
          <Button
            hierarchy="secondary"
            density="compact"
            data-testid="approval-deny"
            onClick={() => respond(false)}
          >
            Deny
          </Button>
        </div>
      )}
    </article>
  );
}

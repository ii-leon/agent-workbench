import { hub } from '../events.js';
import { currentUserId } from '../context.js';
import type { ApprovalDecision, ApprovalPayload } from '../types.js';

interface PendingApproval {
  sessionId: string;
  messageId: string;
  userId?: string;
  resolve: (decision: ApprovalDecision) => void;
  timer: NodeJS.Timeout;
}

class ApprovalManager {
  private pending = new Map<string, PendingApproval>();

  async request(id: string, payload: ApprovalPayload, messageId: string): Promise<ApprovalDecision> {
    const userId = currentUserId();
    hub.emit({
      type: 'approval_request',
      sessionId: payload.sessionId,
      approvalId: id,
      messageId,
      payload,
    }, userId);
    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        hub.emit({ type: 'notice', sessionId: pending?.sessionId || '', text: 'Approval timed out after 5 minutes; continuing without this action.' }, pending?.userId);
        this.resolve(id, 'reject');
      }, 5 * 60 * 1000);
      this.pending.set(id, { sessionId: payload.sessionId, messageId, userId, resolve, timer });
    });
  }

  resolve(id: string, decision: ApprovalDecision, userId?: string): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    if (userId && pending.userId && userId !== pending.userId) return false;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    hub.emit({
      type: 'approval_resolved',
      sessionId: pending.sessionId,
      approvalId: id,
      messageId: pending.messageId,
      decision,
    }, pending.userId);
    pending.resolve(decision);
    return true;
  }

  cancelSession(sessionId: string, userId?: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      if (userId && pending.userId && userId !== pending.userId) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      hub.emit({
        type: 'approval_resolved',
        sessionId: pending.sessionId,
        approvalId: id,
        messageId: pending.messageId,
        decision: 'reject',
      }, pending.userId);
      pending.resolve('reject');
    }
  }

  has(sessionId: string): boolean {
    for (const pending of this.pending.values()) {
      if (pending.sessionId === sessionId) return true;
    }
    return false;
  }
}

export const approvals = new ApprovalManager();

import { hub } from '../events.js';
import { currentUserId } from '../context.js';
import type { QuestionAnswers, QuestionPayload } from '../types.js';

interface PendingQuestion {
  sessionId: string;
  messageId: string;
  userId?: string;
  resolve: (answers: QuestionAnswers) => void;
  timer: NodeJS.Timeout;
}

class QuestionManager {
  private pending = new Map<string, PendingQuestion>();

  request(id: string, payload: QuestionPayload, messageId: string): Promise<QuestionAnswers> {
    const userId = currentUserId();
    hub.emit({
      type: 'question_request',
      sessionId: payload.sessionId,
      questionId: id,
      messageId,
      payload,
    }, userId);
    return new Promise<QuestionAnswers>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        hub.emit({ type: 'notice', sessionId: pending?.sessionId || '', text: 'Question timed out after 10 minutes; continuing with the default answers.' }, pending?.userId);
        this.resolve(id, {});
      }, 10 * 60 * 1000);
      this.pending.set(id, { sessionId: payload.sessionId, messageId, userId, resolve, timer });
    });
  }

  resolve(id: string, answers: QuestionAnswers, userId?: string): boolean {
    const pending = this.pending.get(id);
    if (!pending) return false;
    if (userId && pending.userId && userId !== pending.userId) return false;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    hub.emit({
      type: 'question_resolved',
      sessionId: pending.sessionId,
      questionId: id,
      messageId: pending.messageId,
      answers,
    }, pending.userId);
    pending.resolve(answers);
    return true;
  }

  cancelSession(sessionId: string, userId?: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.sessionId !== sessionId) continue;
      if (userId && pending.userId && userId !== pending.userId) continue;
      clearTimeout(pending.timer);
      this.pending.delete(id);
      hub.emit({
        type: 'question_resolved',
        sessionId: pending.sessionId,
        questionId: id,
        messageId: pending.messageId,
        answers: {},
      }, pending.userId);
      pending.resolve({});
    }
  }
}

export const questions = new QuestionManager();

import type { Response } from 'express';
import type { AgentEvent } from './types.js';
import { currentUserId } from './context.js';

class EventHub {
  private clients = new Map<Response, string>();

  add(res: Response, userId: string): void {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(': connected\n\n');
    this.clients.set(res, userId);
  }

  remove(res: Response): void {
    this.clients.delete(res);
  }

  emit(event: AgentEvent, userId: string | undefined = currentUserId()): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const [res, owner] of this.clients) {
      if (userId && owner !== userId) continue;
      try {
        if (!res.write(payload)) this.clients.delete(res);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  heartbeat(): void {
    for (const res of this.clients.keys()) {
      try {
        if (!res.write(': ping\n\n')) this.clients.delete(res);
      } catch {
        this.clients.delete(res);
      }
    }
  }
}

export const hub = new EventHub();

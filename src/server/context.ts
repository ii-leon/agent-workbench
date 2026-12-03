import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  userId?: string;
  projectId?: string;
  role?: 'admin' | 'user';
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function getContext(): RequestContext {
  return storage.getStore() || {};
}

export function currentUserId(): string | undefined {
  return getContext().userId;
}

export function currentProjectId(): string | undefined {
  return getContext().projectId;
}

export function currentUserRole(): 'admin' | 'user' | undefined {
  return getContext().role;
}

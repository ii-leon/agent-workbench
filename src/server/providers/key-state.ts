const exhausted = new Map<string, number>();
const active = new Map<string, string>();
const KEY_COOLDOWN_MS = 60_000;

function providerKeyId(providerId: string, keyId: string): string {
  return `${providerId}:${keyId}`;
}

function expired(key: string): boolean {
  const at = exhausted.get(key);
  if (at === undefined) return false;
  if (Date.now() - at >= KEY_COOLDOWN_MS) {
    exhausted.delete(key);
    return true;
  }
  return false;
}

export function markKeyExhausted(providerId: string, keyId: string): void {
  exhausted.set(providerKeyId(providerId, keyId), Date.now());
}

export function resetKeyExhaustion(providerId: string, keyId: string): void {
  exhausted.delete(providerKeyId(providerId, keyId));
}

export function resetProviderExhaustion(providerId: string): void {
  for (const id of exhausted.keys()) {
    if (id.startsWith(`${providerId}:`)) exhausted.delete(id);
  }
}

export function isKeyExhausted(providerId: string, keyId: string): boolean {
  const key = providerKeyId(providerId, keyId);
  return exhausted.has(key) && !expired(key);
}

export function exhaustedKeyIds(providerId: string, keyIds: string[]): string[] {
  return keyIds.filter((keyId) => isKeyExhausted(providerId, keyId));
}

export function setActiveKey(providerId: string, keyId: string): void {
  active.set(providerId, keyId);
}

export function activeKeyId(providerId: string, keyIds: string[]): string {
  const current = active.get(providerId);
  if (current && keyIds.includes(current) && !isKeyExhausted(providerId, current)) return current;
  return keyIds.find((keyId) => !isKeyExhausted(providerId, keyId)) || keyIds[0] || '';
}

export function allKeysExhausted(providerId: string, keyIds: string[]): boolean {
  return keyIds.length > 0 && keyIds.every((keyId) => isKeyExhausted(providerId, keyId));
}

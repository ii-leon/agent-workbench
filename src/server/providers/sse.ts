export function errorMessage(detail: string): string {
  try {
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    const candidate = (parsed.error ?? parsed) as Record<string, unknown>;
    if (candidate && typeof candidate.message === 'string') return candidate.message;
  } catch {
    // Response was not JSON.
  }
  return detail;
}

export async function* parseSSE(
  response: Response,
  onActivity?: () => void,
): AsyncGenerator<{ event: string; data: string }> {
  if (!response.body) throw new Error('The provider returned an empty response body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = 'message';
  let dataLines: string[] = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    onActivity?.();
    buffer += decoder.decode(value, { stream: true });

    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);

      if (raw === '') {
        if (dataLines.length) yield { event, data: dataLines.join('\n') };
        event = 'message';
        dataLines = [];
        continue;
      }
      if (raw.startsWith(':')) continue;

      const colon = raw.indexOf(':');
      const field = colon === -1 ? raw : raw.slice(0, colon);
      let val = colon === -1 ? '' : raw.slice(colon + 1);
      if (val.startsWith(' ')) val = val.slice(1);
      if (field === 'event') event = val;
      else if (field === 'data') dataLines.push(val);
    }
  }
  if (dataLines.length) yield { event, data: dataLines.join('\n') };
}

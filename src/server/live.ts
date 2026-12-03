import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';

const LIVE_PATH = '/api/live/voice';
const LIVE_ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const LIVE_MODEL = String(process.env.GEMINI_LIVE_MODEL || 'gemini-3.8-live').trim() || 'gemini-3.8-live';
export const LIVE_API_KEY = String(process.env.GEMINI_LIVE_API_KEY || '').trim();

export interface LiveVoiceServerOptions {
  apiKey: string;
  model: string;
  authorized: (req: IncomingMessage) => boolean;
  allowedOrigin: (origin: string | undefined) => boolean;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function redact(value: unknown, secret: string): string {
  const raw = value instanceof Error ? value.message : String(value ?? '');
  return raw.split(secret).join('[redacted]').slice(0, 300);
}

function setupMessage(model: string): string {
  return JSON.stringify({
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        temperature: 0.8,
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: 'Aoede',
            },
          },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: {
          parts: [{
            text: 'You are Orb, a warm, concise voice assistant inside Agent Workbench. Reply in the language the user speaks. Keep spoken answers short and useful.',
          }],
        },

    },
  });
}

export function attachLiveVoiceServer(server: Server, options: LiveVoiceServerOptions): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== LIVE_PATH) return;
    if (!options.allowedOrigin(req.headers.origin)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    if (!options.authorized(req)) {
      rejectUpgrade(socket, 401, 'Unauthorized');
      return;
    }
    if (!options.apiKey) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => {
      wss.emit('connection', client, req);
    });
  });

  wss.on('connection', (client) => {
    let upstream: WebSocket | null = null;
    let closing = false;
    let setupReady = false;

    const sendClient = (payload: Record<string, unknown>): void => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
    };

    const closeAll = (): void => {
      if (closing) return;
      closing = true;
      if (upstream && (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING)) {
        upstream.close();
      }
      if (client.readyState === WebSocket.OPEN) client.close();
    };

    upstream = new WebSocket(`${LIVE_ENDPOINT}?key=${encodeURIComponent(options.apiKey)}`);

    upstream.on('open', () => {
      if (closing) return;
      upstream?.send(setupMessage(options.model));
    });

    upstream.on('message', (raw) => {
      if (closing) return;
      try {
        const message = JSON.parse(raw.toString()) as unknown;
        if (!setupReady && Boolean((message as { setupComplete?: unknown })?.setupComplete)) {
          setupReady = true;
          sendClient({ type: 'ready', model: options.model });
        }
        sendClient({ type: 'gemini', message });
      } catch {
        sendClient({ type: 'error', message: 'Orb could not read a voice response.' });
      }
    });

    upstream.on('error', (error) => {
      if (closing) return;
      sendClient({ type: 'error', message: redact(error, options.apiKey) || 'Gemini Live connection failed.' });
      closeAll();
    });

    upstream.on('close', () => {
      if (closing) return;
      sendClient({ type: 'closed' });
      closeAll();
    });

    client.on('message', (raw) => {
      if (closing || !setupReady || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (payload.type === 'audio') {
        const data = String(payload.data || '');
        if (!data || data.length > 350000 || !/^[A-Za-z0-9+/=]+$/.test(data)) return;
        upstream.send(JSON.stringify({
          realtimeInput: {
            audio: { data, mimeType: 'audio/pcm;rate=16000' },
          },
        }));
        return;
      }

      if (payload.type === 'text') {
        const text = String(payload.text || '').trim().slice(0, 4000);
        if (!text) return;
        upstream.send(JSON.stringify({ realtimeInput: { text } }));
        return;
      }

      if (payload.type === 'turnComplete') {
        upstream.send(JSON.stringify({ clientContent: { turnComplete: true } }));
      }
    });

    client.on('close', closeAll);
    client.on('error', closeAll);
  });

  return wss;
}

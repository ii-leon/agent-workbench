import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle, Mic, MicOff } from 'lucide-react';
import { api } from '../api';

export interface StudioVoiceControlProps {
  enabled: boolean;
  onSpeech: (text: string) => void;
  onTranscript?: (text: string) => void;
  onActive?: (active: boolean) => void;
  onToast: (message: string) => void;
}

type VoicePhase = 'idle' | 'connecting' | 'connected' | 'error';

interface GeminiPart {
  text?: string;
  inlineData?: { data?: string; mimeType?: string };
}

function base64ToArrayBuffer(data: string): ArrayBuffer {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function floatToPcm16Base64(input: Float32Array): string {
  const buffer = new ArrayBuffer(input.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i] || 0));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export function StudioVoiceControl({ enabled, onSpeech, onTranscript, onActive, onToast }: StudioVoiceControlProps) {
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [muted, setMuted] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);

  const phaseRef = useRef<VoicePhase>('idle');
  const mutedRef = useRef(false);
  const autoStartedRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const outputContextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputGainRef = useRef<GainNode | null>(null);
  const nextPlaybackRef = useRef(0);
  const onSpeechRef = useRef(onSpeech);
  const onTranscriptRef = useRef(onTranscript);
  const onActiveRef = useRef(onActive);
  const onToastRef = useRef(onToast);

  onSpeechRef.current = onSpeech;
  onTranscriptRef.current = onTranscript;
  onActiveRef.current = onActive;
  onToastRef.current = onToast;

  const setVoicePhase = useCallback((next: VoicePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const cleanup = useCallback(() => {
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
    }

    const processor = processorRef.current;
    processorRef.current = null;
    if (processor) {
      processor.onaudioprocess = null;
      try { processor.disconnect(); } catch { undefined }
    }

    const source = sourceRef.current;
    sourceRef.current = null;
    if (source) {
      try { source.disconnect(); } catch { undefined }
    }

    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());

    const inputContext = inputContextRef.current;
    inputContextRef.current = null;
    if (inputContext && inputContext.state !== 'closed') void inputContext.close().catch(() => undefined);

    const outputContext = outputContextRef.current;
    outputContextRef.current = null;
    if (outputContext && outputContext.state !== 'closed') void outputContext.close().catch(() => undefined);

    outputGainRef.current = null;
    nextPlaybackRef.current = 0;
  }, []);

  const stop = useCallback(() => {
    cleanup();
    mutedRef.current = false;
    setMuted(false);
    setVoicePhase('idle');
  }, [cleanup, setVoicePhase]);

  const playPcm = useCallback((data: string) => {
    const context = outputContextRef.current;
    const gain = outputGainRef.current;
    if (!context || !gain) return;
    try {
      const bytes = new Uint8Array(base64ToArrayBuffer(data));
      const frames = Math.floor(bytes.length / 2);
      if (!frames) return;
      const buffer = context.createBuffer(1, frames, context.sampleRate);
      const channel = buffer.getChannelData(0);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < frames; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      const startAt = Math.max(context.currentTime, nextPlaybackRef.current);
      source.start(startAt);
      nextPlaybackRef.current = startAt + buffer.duration;
      source.onended = () => source.disconnect();
    } catch {
      onToastRef.current('Orb could not play a voice response.');
    }
  }, []);

  const handleGemini = useCallback((message: unknown) => {
    const payload = message as {
      serverContent?: {
        inputTranscript?: unknown;
        inputTranscription?: { text?: unknown };
        outputTranscription?: { text?: unknown };
        modelTurn?: { parts?: GeminiPart[] };
      };
    };
    const rawTranscript = payload?.serverContent?.inputTranscription?.text ?? payload?.serverContent?.inputTranscript;
    const transcript = typeof rawTranscript === 'string' ? rawTranscript : '';
    if (transcript.trim()) onTranscriptRef.current?.(transcript.trim());
    const outputText = payload?.serverContent?.outputTranscription?.text;
    if (typeof outputText === 'string' && outputText.trim()) onSpeechRef.current?.(outputText.trim());
    const parts = payload?.serverContent?.modelTurn?.parts || [];
    for (const part of parts) {
      if (typeof part.text === 'string' && part.text.trim()) onSpeechRef.current(part.text.trim());
      if (part.inlineData?.data && String(part.inlineData.mimeType || '').includes('audio')) {
        playPcm(part.inlineData.data);
      }
    }
  }, [playPcm]);

  const start = useCallback(async () => {
    if (phaseRef.current === 'connecting' || phaseRef.current === 'connected') return;
    setVoicePhase('connecting');
    try {
      const config = available === null ? await api.liveConfig() : { available };
      if (!config.available) {
        setVoicePhase('error');
        onToastRef.current('Gemini Live is not configured on the server.');
        return;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone unavailable.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: 16000,
        },
      });
      streamRef.current = stream;

      const inputContext = new AudioContext({ sampleRate: 16000 });
      await inputContext.resume();
      inputContextRef.current = inputContext;
      const source = inputContext.createMediaStreamSource(stream);
      sourceRef.current = source;
      const processor = inputContext.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      processor.onaudioprocess = (event) => {
        const socket = socketRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN || mutedRef.current) return;
        const data = floatToPcm16Base64(event.inputBuffer.getChannelData(0));
        if (!data) return;
        socket.send(JSON.stringify({ type: 'audio', data, mimeType: 'audio/pcm;rate=16000' }));
      };
      source.connect(processor);
      processor.connect(inputContext.destination);

      let outputContext: AudioContext;
      try {
        outputContext = new AudioContext({ sampleRate: 24000 });
      } catch {
        outputContext = new AudioContext();
      }
      await outputContext.resume();
      outputContextRef.current = outputContext;
      const gain = outputContext.createGain();
      gain.gain.value = mutedRef.current ? 0 : 1;
      gain.connect(outputContext.destination);
      outputGainRef.current = gain;
      nextPlaybackRef.current = 0;

      const socket = new WebSocket(api.liveVoiceUrl());
      socketRef.current = socket;
      socket.onopen = () => {
        setVoicePhase('connected');
      };
      socket.onmessage = (event) => {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (message.type === 'gemini') {
          handleGemini(message.message);
          return;
        }
        if (message.type === 'ready') return;
        if (message.type === 'error') {
          onToastRef.current(String(message.message || 'Orb voice connection failed.'));
          setVoicePhase('error');
          return;
        }
        if (message.type === 'closed') {
          cleanup();
          setVoicePhase('idle');
        }
      };
      socket.onerror = () => {
        onToastRef.current('Orb voice connection failed.');
        setVoicePhase('error');
      };
      socket.onclose = () => {
        if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') setVoicePhase('idle');
      };
    } catch (error) {
      cleanup();
      setVoicePhase('error');
      const name = error instanceof Error ? error.name : '';
      onToastRef.current(name === 'NotAllowedError' ? 'Microphone permission is needed for Orb voice.' : 'Could not start Orb voice.');
    }
  }, [available, cleanup, handleGemini, setVoicePhase]);

  useEffect(() => {
    let cancelled = false;
    api.liveConfig()
      .then((config) => {
        if (cancelled) return;
        setAvailable(config.available);
      })
      .catch(() => {
        if (!cancelled) setAvailable(false);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!enabled) {
      autoStartedRef.current = false;
      stop();
      return;
    }
    if (available === true && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void start();
    }
  }, [enabled, available, start, stop]);

  useEffect(() => () => cleanup(), [cleanup]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    const gain = outputGainRef.current;
    if (gain) gain.gain.value = next ? 0 : 1;
  }, []);

  const active = phase === 'connected' || phase === 'connecting';

  useEffect(() => {
    onActiveRef.current?.(active);
  }, [active]);

  const label = phase === 'connected'
    ? (muted ? 'Voice muted' : 'Voice live')
    : phase === 'connecting'
      ? 'Connecting voice'
      : available === false
        ? 'Voice unavailable'
        : 'Start voice';

  return (
    <div className={`orb-voice-control is-${phase}${muted ? ' is-muted' : ''}`}>
      <button
        type="button"
        onClick={active ? toggleMute : () => void start()}
        aria-label={active ? (muted ? 'Unmute Orb voice' : 'Mute Orb voice') : 'Start Orb voice'}
      >
        {phase === 'connecting' ? <LoaderCircle size={14} className="orb-voice-spin" /> : null}
        {phase !== 'connecting' && muted ? <MicOff size={14} /> : null}
        {phase !== 'connecting' && !muted ? <Mic size={14} /> : null}
      </button>
      <span>{label}</span>
    </div>
  );
}

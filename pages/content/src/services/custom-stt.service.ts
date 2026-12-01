/**
 * CustomSttService
 *
 * Replaces Google AI Studio's native "Speech to text" microphone button with a
 * custom real-time WebSocket STT backend (compatible with `ai-web-client`'s
 * `/ws/transcribe?api_key=...` protocol).
 *
 * - Only intercepts the mic button when `useUIStore.customSttEnabled` is `true`.
 * - Resamples browser microphone audio to 16 kHz mono 16-bit PCM via AudioWorklet
 *   (with a CSP-safe ScriptProcessorNode fallback) and streams ~250 ms chunks.
 * - Streams `partial` and `committed` transcript updates directly into
 *   `composerBridge`'s isolated user composer textarea.
 * - Gracefully flushes trailing audio, sends `{ action: 'commit' }`, and drains
 *   final transcripts on stop or before submitting a prompt while recording.
 */

import { createLogger } from '@extension/shared/lib/logger';
import { useUIStore } from '../stores/ui.store';
import { composerBridge } from './composer-bridge';

const logger = createLogger('CustomSttService');

const STYLE_ID = 'ase-custom-stt-styles';
const CONTROLS_ID = 'ase-stt-controls';
const TOAST_ID = 'ase-stt-error-toast';
const HOST_HIDDEN_CLASS = 'ase-stt-host-hidden';
const CHUNK_BYTE_THRESHOLD = 8000; // 16000 Hz * 2 bytes * 0.25 s
const DRAIN_TIMEOUT_MS = 2000;

const PCM_WORKLET_CODE = `
class AsePcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.inSampleRate = options.processorOptions.sampleRate || 48000;
    this.outSampleRate = 16000;
    this.nextInOffset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const channelData = input[0];
      const ratio = this.inSampleRate / this.outSampleRate;
      const outBuf = new Int16Array(Math.ceil(channelData.length / ratio) + 1);
      let outIdx = 0;
      let sum = 0;

      while (this.nextInOffset < channelData.length) {
        const inIdx = Math.floor(this.nextInOffset);
        const fraction = this.nextInOffset - inIdx;
        let s = channelData[inIdx];
        if (fraction > 0 && inIdx + 1 < channelData.length) {
          s = s + fraction * (channelData[inIdx + 1] - s);
        }
        s = Math.max(-1, Math.min(1, s));
        const val = s < 0 ? s * 0x8000 : s * 0x7FFF;
        outBuf[outIdx++] = val;
        sum += Math.abs(val);
        this.nextInOffset += ratio;
      }
      this.nextInOffset -= channelData.length;

      if (outIdx > 0) {
        const finalBuf = outBuf.slice(0, outIdx);
        this.port.postMessage(
          { buffer: finalBuf.buffer, volume: sum / outIdx / 32768 },
          [finalBuf.buffer]
        );
      }
    }
    return true;
  }
}
registerProcessor('ase-pcm-processor', AsePcmProcessor);
`;

export function buildSttWebSocketUrl(rawServerUrl: string, rawApiKey: string): string | null {
  const trimmed = rawServerUrl.trim();
  if (!trimmed) return null;

  let normalized = trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(normalized)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(normalized);
    normalized = `${isLocal ? 'http' : 'https'}://${normalized}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }

  if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    return null;
  }

  if (!parsed.pathname || parsed.pathname === '/') {
    parsed.pathname = '/ws/transcribe';
  }

  const key = rawApiKey.trim();
  if (key) {
    parsed.searchParams.set('api_key', key);
  }

  return parsed.toString();
}

function isAiStudioMicButton(el: Element | null): el is HTMLButtonElement {
  if (!el || !(el instanceof HTMLButtonElement)) return false;
  if (el.id === CONTROLS_ID || el.closest(`#${CONTROLS_ID}`)) return false;
  if (!el.closest('.prompt-box-container, ms-prompt-box, footer')) return false;

  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  if (aria === 'speech to text' || aria.includes('speech to text')) return true;

  const jslog = el.getAttribute('jslog') || '';
  if (jslog.includes('282217')) return true;

  const icon = el.querySelector('.material-symbols-outlined');
  const iconText = icon?.textContent?.trim();
  if ((iconText === 'mic' || iconText === 'mic_none') && el.querySelector('canvas')) {
    return true;
  }

  return false;
}

class CustomSttService {
  private static instance: CustomSttService | null = null;

  private isInitialized = false;
  private status: 'idle' | 'connecting' | 'recording' = 'idle';
  private volume = 0;
  private partialText = '';
  private sessionReady = false;
  private cleanupPromise: Promise<void> | null = null;

  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private silentGainNode: GainNode | null = null;
  private ws: WebSocket | null = null;

  private accumulatedBuffers: ArrayBuffer[] = [];
  private accumulatedLength = 0;

  // UI elements
  private activeMicButton: HTMLButtonElement | null = null;
  private controlsEl: HTMLDivElement | null = null;
  private waveformCanvas: HTMLCanvasElement | null = null;
  private stopSquareEl: SVGRectElement | null = null;
  private animFrameId: number | null = null;
  private volumeHistory: number[] = [];
  private scrollOffset = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  // Listeners & callbacks
  private captureClickHandler: ((e: MouseEvent) => void) | null = null;
  private captureMouseDownHandler: ((e: MouseEvent) => void) | null = null;
  private unsubscribeUI: (() => void) | null = null;
  private onRequestConfigModal: (() => void) | null = null;

  static getInstance(): CustomSttService {
    if (!CustomSttService.instance) {
      CustomSttService.instance = new CustomSttService();
    }
    return CustomSttService.instance;
  }

  public setConfigModalRequester(fn: (() => void) | null): void {
    this.onRequestConfigModal = fn;
  }

  public isActive(): boolean {
    return this.status === 'connecting' || this.status === 'recording';
  }

  public getStatus(): 'idle' | 'connecting' | 'recording' {
    return this.status;
  }

  public initialize(): void {
    if (this.isInitialized) return;
    this.isInitialized = true;

    this.injectStyles();
    this.setupInterceptors();

    composerBridge.setIsDictatingProvider(() => this.status === 'recording');
    composerBridge.setBeforeUserSubmitHook(async () => {
      if (this.isActive()) {
        await this.stopRecording();
      }
    });

    this.unsubscribeUI = useUIStore.subscribe((state, prevState) => {
      if (prevState.customSttEnabled && !state.customSttEnabled && this.isActive()) {
        void this.stopRecording();
      }
    });

    logger.debug('CustomSttService initialized');
  }

  public cleanup(): void {
    if (!this.isInitialized) return;
    this.isInitialized = false;

    void this.teardownSession();

    if (this.captureClickHandler) {
      document.removeEventListener('click', this.captureClickHandler, true);
      this.captureClickHandler = null;
    }
    if (this.captureMouseDownHandler) {
      document.removeEventListener('mousedown', this.captureMouseDownHandler, true);
      this.captureMouseDownHandler = null;
    }
    this.unsubscribeUI?.();
    this.unsubscribeUI = null;

    composerBridge.setIsDictatingProvider(() => false);
    composerBridge.setBeforeUserSubmitHook(null);

    this.restoreMicButton();
    document.getElementById(TOAST_ID)?.remove();
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    document.getElementById(STYLE_ID)?.remove();
  }

  private injectStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${HOST_HIDDEN_CLASS} {
        display: none !important;
      }

      #${CONTROLS_ID} {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        vertical-align: middle;
        box-sizing: border-box;
      }

      .ase-stt-waveform-wrap {
        display: inline-flex;
        align-items: center;
        height: 28px;
        width: 78px;
        padding: 0 6px;
        border-radius: 14px;
        background-color: var(--color-v3-surface-container-high, light-dark(#f3f3f3, #282828));
        border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.08), #333));
        overflow: hidden;
        box-sizing: border-box;
      }

      .ase-stt-waveform-canvas {
        display: block;
        width: 100%;
        height: 22px;
      }

      .ase-stt-action-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        padding: 0;
        margin: 0;
        border-radius: 9999px;
        border: 1px solid var(--color-v3-outline-var, light-dark(rgba(28, 28, 28, 0.1), #333));
        background-color: var(--color-v3-surface-container, light-dark(#ffffff, #252525));
        color: var(--color-v3-text, light-dark(#1c1c1c, #e3e3e3));
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
      }

      .ase-stt-action-btn:hover {
        background-color: var(--color-v3-hover, light-dark(rgba(28, 28, 28, 0.06), #323232));
      }

      .ase-stt-action-btn--recording {
        color: var(--color-error, light-dark(#d93025, #f28b82));
        border-color: light-dark(rgba(217, 48, 37, 0.3), rgba(242, 139, 130, 0.35));
        background-color: light-dark(rgba(217, 48, 37, 0.08), rgba(242, 139, 130, 0.12));
      }

      .ase-stt-action-btn--recording:hover {
        background-color: light-dark(rgba(217, 48, 37, 0.14), rgba(242, 139, 130, 0.2));
      }

      .ase-stt-spinner {
        font-size: 18px !important;
        line-height: 18px !important;
        width: 18px;
        height: 18px;
        animation: ase-stt-spin 0.9s linear infinite;
      }

      @keyframes ase-stt-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }

      #${TOAST_ID} {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 2500;
        max-width: min(460px, calc(100vw - 32px));
        padding: 10px 16px;
        border-radius: 12px;
        background-color: var(--color-v3-surface-container, light-dark(#1c1c1c, #2b2b2b));
        color: var(--color-v3-surface, light-dark(#ffffff, #f0f0f0));
        border: 1px solid var(--color-v3-outline, light-dark(rgba(255, 255, 255, 0.12), #3f3f3f));
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
        font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.4;
        display: flex;
        align-items: center;
        gap: 8px;
      }

      #${TOAST_ID} .material-symbols-outlined {
        font-size: 18px;
        color: var(--color-error, #f28b82);
        flex-shrink: 0;
      }
    `;
    document.head.appendChild(style);
  }

  private setupInterceptors(): void {
    this.captureMouseDownHandler = (e: MouseEvent) => {
      if (!useUIStore.getState().customSttEnabled) return;
      const btn = (e.target as Element | null)?.closest('button') ?? null;
      if (!isAiStudioMicButton(btn)) return;
      // Keep focus in the prompt textarea when clicking the mic button
      e.preventDefault();
      e.stopPropagation();
    };

    this.captureClickHandler = (e: MouseEvent) => {
      if (!useUIStore.getState().customSttEnabled) return;
      const btn = (e.target as Element | null)?.closest('button') ?? null;
      if (!isAiStudioMicButton(btn)) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      this.activeMicButton = btn;
      void this.handleMicToggle();
    };

    document.addEventListener('mousedown', this.captureMouseDownHandler, true);
    document.addEventListener('click', this.captureClickHandler, true);
  }

  private async handleMicToggle(): Promise<void> {
    if (this.isActive()) {
      await this.stopRecording();
      composerBridge.focusUserComposerAtEnd();
      return;
    }

    const { customSttServerUrl, customSttApiKey } = useUIStore.getState();
    const wsUrl = buildSttWebSocketUrl(customSttServerUrl, customSttApiKey);
    if (!wsUrl) {
      this.showError('Configure a Custom STT server URL first.');
      this.onRequestConfigModal?.();
      return;
    }

    composerBridge.prepareDictationLeadingSpace();
    await this.startRecording(wsUrl);
  }

  private async startRecording(wsUrl: string): Promise<void> {
    await this.teardownSession();

    this.partialText = '';
    this.volume = 0;
    this.accumulatedBuffers = [];
    this.accumulatedLength = 0;
    this.sessionReady = false;
    this.setStatus('connecting');

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });

      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        // Keep spinner until backend sends `session_started`
      };

      socket.onmessage = async (event: MessageEvent) => {
        if (this.ws !== socket) return;
        try {
          const data = JSON.parse(String(event.data));
          if (data.type === 'session_started') {
            this.sessionReady = true;
            this.setStatus('recording');
            await this.setupAudioPipeline();
          } else if (data.type === 'partial') {
            const text = typeof data.text === 'string' ? data.text : '';
            this.partialText = text;
            composerBridge.applySttPartial(text);
          } else if (data.type === 'committed') {
            const text = typeof data.text === 'string' ? data.text : '';
            this.partialText = '';
            if (text) {
              composerBridge.commitSttText(`${text} `);
            } else {
              composerBridge.applySttPartial('');
            }
          } else if (data.type === 'error') {
            const msg = typeof data.error === 'string' ? data.error : 'Speech-to-text error';
            logger.error('Custom STT server error:', msg);
            this.showError(`Speech-to-text error: ${msg}`);
          } else if (data.type === 'closed') {
            void this.teardownSession();
          }
        } catch (err) {
          logger.error('Failed to parse Custom STT WS message:', err);
        }
      };

      socket.onerror = () => {
        if (this.ws !== socket) return;
        logger.error('Custom STT WebSocket error');
        this.showError('Custom STT connection failed. Check server URL and API key.');
        void this.teardownSession();
      };

      socket.onclose = () => {
        if (this.ws !== socket) return;
        void this.teardownSession();
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Microphone access denied.';
      logger.error('Custom STT start error:', err);
      this.showError(msg || 'Microphone access denied.');
      await this.teardownSession();
    }
  }

  public async stopRecording(): Promise<void> {
    await this.teardownSession();
  }

  private handlePcmChunk(buffer: ArrayBuffer, vol: number): void {
    this.volume = vol;
    if (this.stopSquareEl) {
      const scale = 1 + Math.min(vol * 0.5, 0.35);
      this.stopSquareEl.style.transform = `scale(${scale.toFixed(3)})`;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.sessionReady) {
      this.accumulatedBuffers.push(buffer);
      this.accumulatedLength += buffer.byteLength;
      if (this.accumulatedLength >= CHUNK_BYTE_THRESHOLD) {
        this.flushAccumulatedAudio(this.ws);
      }
    }
  }

  private flushAccumulatedAudio(targetWs: WebSocket | null): void {
    if (!targetWs || targetWs.readyState !== WebSocket.OPEN || this.accumulatedLength <= 0) return;

    const combined = new Uint8Array(this.accumulatedLength);
    let offset = 0;
    for (const buf of this.accumulatedBuffers) {
      combined.set(new Uint8Array(buf), offset);
      offset += buf.byteLength;
    }
    try {
      targetWs.send(combined.buffer);
    } catch (err) {
      logger.debug('Failed to send audio chunk:', err);
    }
    this.accumulatedBuffers = [];
    this.accumulatedLength = 0;
  }

  private async setupAudioPipeline(): Promise<void> {
    if (!this.stream || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // Do not force sampleRate to avoid Firefox hardware mismatch errors
    const ctx = new AudioCtx();
    this.audioContext = ctx;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch (err) {
        logger.debug('AudioContext resume failed:', err);
      }
    }
    if (this.audioContext !== ctx) return;

    const source = ctx.createMediaStreamSource(this.stream);
    this.sourceNode = source;

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    this.silentGainNode = silentGain;

    // Try AudioWorklet first; fall back seamlessly to ScriptProcessorNode if CSP / Trusted Types blocks blob worklets.
    try {
      const blob = new Blob([PCM_WORKLET_CODE], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(workletUrl);
      } finally {
        URL.revokeObjectURL(workletUrl);
      }

      if (this.audioContext !== ctx) return;

      const worklet = new AudioWorkletNode(ctx, 'ase-pcm-processor', {
        processorOptions: { sampleRate: ctx.sampleRate },
      });
      worklet.port.onmessage = (event: MessageEvent) => {
        const { buffer, volume } = event.data as { buffer: ArrayBuffer; volume: number };
        this.handlePcmChunk(buffer, volume);
      };
      this.workletNode = worklet;

      source.connect(worklet);
      worklet.connect(silentGain);
      silentGain.connect(ctx.destination);
      logger.debug(`Custom STT audio pipeline active via AudioWorklet (${ctx.sampleRate} Hz -> 16000 Hz)`);
      return;
    } catch (err) {
      logger.debug('AudioWorklet unavailable (falling back to ScriptProcessorNode):', err);
    }

    if (this.audioContext !== ctx) return;

    // CSP-safe ScriptProcessorNode fallback with identical linear-interpolation 16 kHz Int16 PCM resampler
    const inSampleRate = ctx.sampleRate || 48000;
    const outSampleRate = 16000;
    const ratio = inSampleRate / outSampleRate;
    let nextInOffset = 0;

    const processor = ctx.createScriptProcessor(4096, 1, 1);
    processor.onaudioprocess = (ev: AudioProcessingEvent) => {
      const channelData = ev.inputBuffer.getChannelData(0);
      if (!channelData || channelData.length === 0) return;

      const outBuf = new Int16Array(Math.ceil(channelData.length / ratio) + 1);
      let outIdx = 0;
      let sum = 0;

      while (nextInOffset < channelData.length) {
        const inIdx = Math.floor(nextInOffset);
        const fraction = nextInOffset - inIdx;
        let s = channelData[inIdx];
        if (fraction > 0 && inIdx + 1 < channelData.length) {
          s = s + fraction * (channelData[inIdx + 1] - s);
        }
        s = Math.max(-1, Math.min(1, s));
        const val = s < 0 ? s * 0x8000 : s * 0x7fff;
        outBuf[outIdx++] = val;
        sum += Math.abs(val);
        nextInOffset += ratio;
      }
      nextInOffset -= channelData.length;

      if (outIdx > 0) {
        const finalBuf = outBuf.slice(0, outIdx);
        this.handlePcmChunk(finalBuf.buffer, sum / outIdx / 32768);
      }
    };
    this.scriptNode = processor;

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
    logger.debug(`Custom STT audio pipeline active via ScriptProcessorNode (${inSampleRate} Hz -> 16000 Hz)`);
  }

  private teardownSession(): Promise<void> {
    if (this.cleanupPromise) return this.cleanupPromise;
    const run = this.performTeardown().finally(() => {
      if (this.cleanupPromise === run) {
        this.cleanupPromise = null;
      }
    });
    this.cleanupPromise = run;
    return run;
  }

  private async performTeardown(): Promise<void> {
    this.sessionReady = false;
    this.volume = 0;
    this.setStatus('idle');

    // Stop audio graph first so no more PCM chunks are produced
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    if (this.scriptNode) {
      this.scriptNode.onaudioprocess = null;
      try {
        this.scriptNode.disconnect();
      } catch {
        // ignore
      }
      this.scriptNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {
        // ignore
      }
      this.silentGainNode = null;
    }
    if (this.audioContext) {
      try {
        await this.audioContext.close();
      } catch {
        // already closed
      }
      this.audioContext = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }

    // Flush remaining audio + send commit + drain final transcripts
    const wsRef = this.ws;
    this.ws = null;
    if (wsRef) {
      if (wsRef.readyState === WebSocket.OPEN) {
        this.flushAccumulatedAudio(wsRef);
        try {
          wsRef.send(JSON.stringify({ action: 'commit' }));
        } catch {
          // ignore if closing
        }

        await new Promise<void>(resolve => {
          let drainTimeout: ReturnType<typeof setTimeout>;
          const finishDrain = () => {
            clearTimeout(drainTimeout);
            wsRef.onmessage = null;
            wsRef.onerror = null;
            wsRef.onclose = null;
            if (wsRef.readyState === WebSocket.OPEN || wsRef.readyState === WebSocket.CONNECTING) {
              wsRef.close();
            }
            resolve();
          };

          wsRef.onmessage = (event: MessageEvent) => {
            try {
              const data = JSON.parse(String(event.data));
              if (data.type === 'committed') {
                const text = typeof data.text === 'string' ? data.text : '';
                this.partialText = '';
                if (text) composerBridge.commitSttText(`${text} `);
                else composerBridge.applySttPartial('');
              } else if (data.type === 'partial') {
                const text = typeof data.text === 'string' ? data.text : '';
                this.partialText = text;
                composerBridge.applySttPartial(text);
              } else if (data.type === 'closed' || data.type === 'error') {
                finishDrain();
              }
            } catch {
              // ignore malformed drain message
            }
          };

          wsRef.onerror = () => finishDrain();
          wsRef.onclose = () => {
            clearTimeout(drainTimeout);
            resolve();
          };
          drainTimeout = setTimeout(finishDrain, DRAIN_TIMEOUT_MS);
        });
      } else {
        wsRef.onopen = null;
        wsRef.onmessage = null;
        wsRef.onerror = null;
        wsRef.onclose = null;
        if (wsRef.readyState === WebSocket.CONNECTING) {
          wsRef.close();
        }
      }
    }

    // Auto-commit any remaining provisional partial text
    if (this.partialText) {
      const leftover = this.partialText;
      this.partialText = '';
      composerBridge.commitSttText(`${leftover} `);
    } else {
      composerBridge.resetSttPartial();
    }

    this.accumulatedBuffers = [];
    this.accumulatedLength = 0;
  }

  private setStatus(next: 'idle' | 'connecting' | 'recording'): void {
    this.status = next;
    this.renderMicControls();
    composerBridge.syncCanSendState();
  }

  private findMicButton(): HTMLButtonElement | null {
    if (this.activeMicButton && document.contains(this.activeMicButton)) {
      return this.activeMicButton;
    }
    const candidates = document.querySelectorAll<HTMLButtonElement>('.prompt-box-container button, ms-prompt-box button');
    for (const btn of candidates) {
      if (isAiStudioMicButton(btn)) {
        this.activeMicButton = btn;
        return btn;
      }
    }
    return null;
  }

  private renderMicControls(): void {
    if (this.status === 'idle') {
      this.stopVisualizer();
      this.restoreMicButton();
      return;
    }

    const micBtn = this.findMicButton();
    if (!micBtn || !micBtn.parentElement) return;

    if (!micBtn.classList.contains(HOST_HIDDEN_CLASS)) {
      micBtn.classList.add(HOST_HIDDEN_CLASS);
    }

    if (!this.controlsEl || !document.contains(this.controlsEl) || this.controlsEl.parentElement !== micBtn.parentElement) {
      document.getElementById(CONTROLS_ID)?.remove();
      const wrap = document.createElement('div');
      wrap.id = CONTROLS_ID;
      micBtn.insertAdjacentElement('afterend', wrap);
      this.controlsEl = wrap;
    }

    this.controlsEl.replaceChildren();
    this.waveformCanvas = null;
    this.stopSquareEl = null;

    if (this.status === 'connecting') {
      this.stopVisualizer();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ase-stt-action-btn';
      btn.setAttribute('aria-label', 'Connecting speech to text...');
      btn.title = 'Connecting... (click to cancel)';
      const spinner = document.createElement('span');
      spinner.className = 'material-symbols-outlined notranslate ase-stt-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      spinner.textContent = 'progress_activity';
      btn.appendChild(spinner);
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        void this.stopRecording();
      });
      this.controlsEl.appendChild(btn);
      return;
    }

    // Recording state: compact live waveform + stop button
    const waveWrap = document.createElement('div');
    waveWrap.className = 'ase-stt-waveform-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'ase-stt-waveform-canvas';
    waveWrap.appendChild(canvas);
    this.controlsEl.appendChild(waveWrap);
    this.waveformCanvas = canvas;

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'ase-stt-action-btn ase-stt-action-btn--recording';
    stopBtn.setAttribute('aria-label', 'Stop speech to text');
    stopBtn.title = 'Stop recording';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const rect = document.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', '6');
    rect.setAttribute('y', '6');
    rect.setAttribute('width', '12');
    rect.setAttribute('height', '12');
    rect.setAttribute('rx', '2.5');
    rect.style.transformBox = 'fill-box';
    rect.style.transformOrigin = 'center';
    svg.appendChild(rect);
    stopBtn.appendChild(svg);
    this.stopSquareEl = rect;

    stopBtn.addEventListener('mousedown', e => e.preventDefault());
    stopBtn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      await this.stopRecording();
      composerBridge.focusUserComposerAtEnd();
    });
    this.controlsEl.appendChild(stopBtn);

    this.startVisualizer();
  }

  private restoreMicButton(): void {
    document.querySelectorAll<HTMLElement>(`.${HOST_HIDDEN_CLASS}`).forEach(el => {
      el.classList.remove(HOST_HIDDEN_CLASS);
    });
    if (this.controlsEl) {
      this.controlsEl.remove();
      this.controlsEl = null;
    }
    this.waveformCanvas = null;
    this.stopSquareEl = null;
  }

  private startVisualizer(): void {
    this.stopVisualizer();
    const canvas = this.waveformCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const barWidth = 3;
    const barGap = 2;
    const stepDistance = barWidth + barGap;
    const scrollSpeed = 1.4;

    const rect = canvas.getBoundingClientRect();
    const width = rect.width || 66;
    const height = rect.height || 22;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    const numBars = Math.ceil(width / stepDistance) + 1;
    this.volumeHistory = Array(numBars).fill(0.005);
    this.scrollOffset = 0;

    const draw = () => {
      if (this.status !== 'recording' || !this.waveformCanvas) return;

      ctx.clearRect(0, 0, width, height);
      this.scrollOffset += scrollSpeed;
      if (this.scrollOffset >= stepDistance) {
        this.scrollOffset -= stepDistance;
        this.volumeHistory.shift();
        this.volumeHistory.push(this.volume);
      }

      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, '#f43f5e');
      grad.addColorStop(0.5, '#d93025');
      grad.addColorStop(1, '#9333ea');
      ctx.fillStyle = grad;

      const now = Date.now();
      for (let i = 0; i < this.volumeHistory.length; i++) {
        const x = i * stepDistance - this.scrollOffset;
        if (x + barWidth < 0 || x > width) continue;
        const baseH = Math.sqrt(this.volumeHistory[i]) * height * 0.92;
        const idleH = 2.5 + Math.sin(now * 0.005 + i * 0.35) * 0.5;
        const h = Math.max(baseH, idleH);
        const y = (height - h) / 2;

        ctx.beginPath();
        if (ctx.roundRect) {
          ctx.roundRect(x, y, barWidth, h, barWidth / 2);
        } else {
          ctx.rect(x, y, barWidth, h);
        }
        ctx.fill();
      }

      this.animFrameId = requestAnimationFrame(draw);
    };

    this.animFrameId = requestAnimationFrame(draw);
  }

  private stopVisualizer(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  private showError(message: string): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    document.getElementById(TOAST_ID)?.remove();

    const toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.setAttribute('role', 'alert');
    const iconSpan = document.createElement('span');
    iconSpan.className = 'material-symbols-outlined notranslate';
    iconSpan.setAttribute('aria-hidden', 'true');
    iconSpan.textContent = 'error';
    toast.appendChild(iconSpan);
    const textSpan = document.createElement('span');
    textSpan.textContent = message;
    toast.appendChild(textSpan);
    document.body.appendChild(toast);

    this.toastTimer = setTimeout(() => {
      toast.remove();
      this.toastTimer = null;
    }, 4500);
  }
}

export const customSttService = CustomSttService.getInstance();

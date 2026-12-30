import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { config } from '../config';
import { SupportedLanguage, TTSResult } from '../types';

export interface ITTSProvider {
  name: string;
  synthesize(text: string, language: SupportedLanguage): Promise<TTSResult>;
}

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`~\[\](){}<>|\\]/g, '')
    .replace(/[•–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Wraps raw 16-bit mono PCM bytes into a standard RIFF/WAV container
 * so mobile players (expo-audio / ExoPlayer / AVPlayer) can play it directly.
 */
function wrapPcm16InWav(pcmBuffer: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Primary Gemini TTS Provider (`gemini-3.8-flash-lite-tts` by default)
 * Supports English (en-IN), Kannada (kn-IN), and Hindi (hi-IN) with native WAV output.
 */
export class GeminiTTSProvider implements ITTSProvider {
  name = `Gemini-TTS-${config.geminiTtsModel}`;
  private static ttsCache = new Map<string, { audioBase64: string; mimeType: string }>();
  private static readonly MAX_CACHE_ENTRIES = 64;

  private voiceMap: Record<string, string> = {
    'kn-IN': 'Charon',
    kn: 'Charon',
    'hi-IN': 'Charon',
    hi: 'Charon',
    'en-IN': 'Charon',
    en: 'Charon',
  };

  async synthesize(text: string, language: SupportedLanguage): Promise<TTSResult> {
    if (!config.geminiApiKey) {
      throw new Error('GEMINI_API_KEY not configured for Gemini TTS.');
    }

    const spokenText = cleanTextForSpeech(text);
    if (!spokenText) {
      return {
        audioBase64: '',
        mimeType: 'audio/wav',
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: true,
      };
    }

    const voiceName = this.voiceMap[language] || 'Kore';
    const cacheKey = `${config.geminiTtsModel}::${language}::${voiceName}::${spokenText}`;
    const cached = GeminiTTSProvider.ttsCache.get(cacheKey);
    if (cached) {
      return {
        audioBase64: cached.audioBase64,
        mimeType: cached.mimeType,
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: false,
        isMock: false,
      };
    }

    const t0 = Date.now();
    const controller = new AbortController();
    const timeoutMs = 10000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        config.geminiTtsModel
      )}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: spokenText }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Gemini TTS HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }

      const data = (await res.json()) as any;
      const inlineData = data?.candidates?.[0]?.content?.parts?.find(
        (p: any) => p?.inlineData?.data
      )?.inlineData;

      if (!inlineData?.data) {
        throw new Error('Gemini TTS returned no inline audio data.');
      }

      const firstAudioMs = Date.now() - t0;
      const rawMime = String(inlineData.mimeType || 'audio/wav').toLowerCase();
      let finalBase64 = String(inlineData.data);
      let finalMime = 'audio/wav';

      if (rawMime.includes('l16') || rawMime.includes('pcm')) {
        const rateMatch = rawMime.match(/rate=(\d+)/);
        const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
        const pcmBuf = Buffer.from(finalBase64, 'base64');
        finalBase64 = wrapPcm16InWav(pcmBuf, sampleRate, 1).toString('base64');
      } else if (rawMime.includes('mpeg') || rawMime.includes('mp3')) {
        finalMime = 'audio/mpeg';
      }

      if (GeminiTTSProvider.ttsCache.size >= GeminiTTSProvider.MAX_CACHE_ENTRIES) {
        const oldestKey = GeminiTTSProvider.ttsCache.keys().next().value;
        if (oldestKey !== undefined) GeminiTTSProvider.ttsCache.delete(oldestKey);
      }
      GeminiTTSProvider.ttsCache.set(cacheKey, { audioBase64: finalBase64, mimeType: finalMime });

      return {
        audioBase64: finalBase64,
        mimeType: finalMime,
        provider: this.name,
        firstAudioMs,
        onDeviceFallback: false,
        isMock: false,
      };
    } catch (err: any) {
      clearTimeout(timer);
      throw err;
    }
  }
}

/**
 * Microsoft Edge TTS Provider (Fallback when Gemini TTS is unavailable/errors)
 */
export class EdgeTTSProvider implements ITTSProvider {
  name = 'Microsoft-Edge-TTS';
  private static ttsCache = new Map<string, string>();
  private static readonly MAX_CACHE_ENTRIES = 64;

  private voiceMap: Record<string, string> = {
    'kn-IN': 'kn-IN-GaganNeural',
    kn: 'kn-IN-GaganNeural',
    'hi-IN': 'hi-IN-MadhurNeural',
    hi: 'hi-IN-MadhurNeural',
    'en-IN': 'en-IN-PrabhatNeural',
    en: 'en-IN-PrabhatNeural',
  };

  async synthesize(text: string, language: SupportedLanguage): Promise<TTSResult> {
    const voice = this.voiceMap[language] || 'en-IN-PrabhatNeural';
    const spokenText = cleanTextForSpeech(text);
    if (!spokenText) {
      return {
        audioBase64: '',
        mimeType: 'audio/mpeg',
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: true,
      };
    }

    const cacheKey = `${voice}::${spokenText}`;
    const cachedAudio = EdgeTTSProvider.ttsCache.get(cacheKey);
    if (cachedAudio) {
      return {
        audioBase64: cachedAudio,
        mimeType: 'audio/mpeg',
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: false,
        isMock: false,
      };
    }

    const t0 = Date.now();
    try {
      console.log(`[TTS] Synthesizing fallback speech with ${voice} (${spokenText.length} chars)...`);
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

      const audioBuffer = await this.synthesizeToBuffer(tts, spokenText, 6000);
      const firstAudioMs = Date.now() - t0;

      if (audioBuffer && audioBuffer.length > 200) {
        const audioBase64 = audioBuffer.toString('base64');
        if (EdgeTTSProvider.ttsCache.size >= EdgeTTSProvider.MAX_CACHE_ENTRIES) {
          const oldestKey = EdgeTTSProvider.ttsCache.keys().next().value;
          if (oldestKey !== undefined) EdgeTTSProvider.ttsCache.delete(oldestKey);
        }
        EdgeTTSProvider.ttsCache.set(cacheKey, audioBase64);

        return {
          audioBase64,
          mimeType: 'audio/mpeg',
          provider: this.name,
          firstAudioMs,
          onDeviceFallback: false,
          isMock: false,
        };
      }
      throw new Error('Received empty audio stream from Edge TTS.');
    } catch (err: any) {
      console.warn(`[TTS] Edge TTS notice (${err?.message || err}). Falling back to on-device speech.`);
      return {
        audioBase64: '',
        mimeType: 'audio/mpeg',
        provider: this.name,
        onDeviceFallback: true,
        isMock: false,
      };
    }
  }

  private synthesizeToBuffer(tts: MsEdgeTTS, text: string, timeoutMs: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let isSettled = false;
      const chunks: Buffer[] = [];

      const timer = setTimeout(() => {
        if (!isSettled) {
          isSettled = true;
          reject(new Error(`Edge TTS timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      try {
        const { audioStream } = tts.toStream(text);
        audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        audioStream.on('end', () => {
          if (!isSettled) {
            isSettled = true;
            clearTimeout(timer);
            resolve(Buffer.concat(chunks));
          }
        });
        audioStream.on('error', (err: any) => {
          if (!isSettled) {
            isSettled = true;
            clearTimeout(timer);
            reject(err);
          }
        });
      } catch (err) {
        if (!isSettled) {
          isSettled = true;
          clearTimeout(timer);
          reject(err);
        }
      }
    });
  }
}

/**
 * Sarvam AI Bulbul v3 TTS Provider (Primary Warm Indian Voice)
 * Uses speaker 'shubh' by default for a warm, natural voice in Kannada, Hindi, and Indian English.
 */
export class SarvamTTSProvider implements ITTSProvider {
  name = `Sarvam-TTS-${config.sarvamTtsModel}`;
  private static ttsCache = new Map<string, string>();
  private static readonly MAX_CACHE_ENTRIES = 64;

  private mapLang(language: SupportedLanguage): string {
    if (language.startsWith('kn')) return 'kn-IN';
    if (language.startsWith('hi')) return 'hi-IN';
    return 'en-IN';
  }

  async synthesize(text: string, language: SupportedLanguage): Promise<TTSResult> {
    if (!config.sarvamApiKey) {
      throw new Error('SARVAM_API_KEY not configured for Sarvam TTS.');
    }

    const spokenText = cleanTextForSpeech(text);
    if (!spokenText) {
      return {
        audioBase64: '',
        mimeType: 'audio/mpeg',
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: true,
      };
    }

    const targetLang = this.mapLang(language);
    const speaker = config.sarvamTtsSpeaker || 'shubh';
    const cacheKey = `${config.sarvamTtsModel}::${targetLang}::${speaker}::${spokenText}`;
    const cached = SarvamTTSProvider.ttsCache.get(cacheKey);
    if (cached) {
      return {
        audioBase64: cached,
        mimeType: 'audio/mpeg',
        provider: this.name,
        firstAudioMs: 0,
        onDeviceFallback: false,
        isMock: false,
      };
    }

    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': config.sarvamApiKey,
        },
        body: JSON.stringify({
          text: spokenText,
          target_language_code: targetLang,
          model: config.sarvamTtsModel || 'bulbul:v3',
          speaker,
          pace: 1.0,
          speech_sample_rate: 24000,
          output_audio_codec: 'mp3',
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new Error(`Sarvam TTS HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      }

      const data = (await res.json()) as any;
      const audioBase64 = Array.isArray(data?.audios) ? String(data.audios[0] || '') : '';
      if (!audioBase64) {
        throw new Error('Sarvam TTS returned no audio.');
      }

      if (SarvamTTSProvider.ttsCache.size >= SarvamTTSProvider.MAX_CACHE_ENTRIES) {
        const oldestKey = SarvamTTSProvider.ttsCache.keys().next().value;
        if (oldestKey !== undefined) SarvamTTSProvider.ttsCache.delete(oldestKey);
      }
      SarvamTTSProvider.ttsCache.set(cacheKey, audioBase64);

      return {
        audioBase64,
        mimeType: 'audio/mpeg',
        provider: this.name,
        firstAudioMs: Date.now() - t0,
        onDeviceFallback: false,
        isMock: false,
      };
    } catch (err: any) {
      clearTimeout(timer);
      throw err;
    }
  }
}

/**
 * Resilient TTS Provider:
 * - Default (TTS_PROVIDER=sarvam): Sarvam Bulbul v3 warm voice (shubh) -> Edge TTS warm male -> Gemini Charon -> on-device
 * - When TTS_PROVIDER=edge: Edge TTS -> Sarvam TTS -> Gemini TTS -> on-device
 * - When TTS_PROVIDER=gemini: Gemini TTS -> Sarvam TTS -> Edge TTS -> on-device
 */
export class ResilientTTSProvider implements ITTSProvider {
  name = 'Resilient-TTS';
  private sarvam = new SarvamTTSProvider();
  private gemini = new GeminiTTSProvider();
  private edge = new EdgeTTSProvider();

  constructor() {
    if (config.ttsProvider === 'gemini' && config.geminiApiKey) {
      this.name = this.gemini.name;
    } else if (config.ttsProvider === 'edge') {
      this.name = this.edge.name;
    } else if (config.sarvamApiKey) {
      this.name = this.sarvam.name;
    } else {
      this.name = this.edge.name;
    }
  }

  async synthesize(text: string, language: SupportedLanguage): Promise<TTSResult> {
    if (config.ttsProvider === 'gemini' && config.geminiApiKey) {
      try {
        return await this.gemini.synthesize(text, language);
      } catch (err: any) {
        console.warn(`[TTS] Gemini TTS failed (${err?.message || err}). Falling back to Sarvam/Edge TTS.`);
      }
    }

    if (config.ttsProvider !== 'edge' && config.sarvamApiKey) {
      try {
        return await this.sarvam.synthesize(text, language);
      } catch (err: any) {
        console.warn(`[TTS] Sarvam TTS failed (${err?.message || err}). Falling back to Edge TTS.`);
      }
    }

    const edgeRes = await this.edge.synthesize(text, language);
    if (!edgeRes.onDeviceFallback && edgeRes.audioBase64) {
      return edgeRes;
    }

    if (config.geminiApiKey) {
      try {
        return await this.gemini.synthesize(text, language);
      } catch (err: any) {
        console.warn(`[TTS] Gemini TTS fallback failed (${err?.message || err}).`);
      }
    }
    return edgeRes;
  }
}

let cachedTTSProvider: ITTSProvider | null = null;

export function createTTSProvider(): ITTSProvider {
  if (!cachedTTSProvider) {
    cachedTTSProvider = new ResilientTTSProvider();
  }
  return cachedTTSProvider;
}

import { config } from '../config';
import { STTResult, SupportedLanguage } from '../types';

const SARVAM_STT_ENDPOINT = 'https://api.sarvam.ai/speech-to-text';
const SARVAM_MAX_REST_SECONDS = 30;
const SARVAM_CHUNK_SECONDS = 28;

export const HONEYCHAIN_KEYTERMS: string[] = [
  'HoneyChain',
  'apiary',
  'brood',
  'queen bee',
  'honey super',
  'varroa',
  'moisture',
  'DS18B20',
  'HX711',
  'batch code',
  'harvest',
  'Apis cerana',
  'Apis mellifera',
  'Karnataka',
  'Coorg',
  'ಜೇನು',
  'ಪೆಟ್ಟಿಗೆ',
  'ಮಧುಮಕ್ಷಿಕಾ',
  'मधुमक्खी',
  'शहद',
];

const SUPPORTED_AUDIO_MIME_MAP: Record<string, string> = {
  'audio/wav': 'audio.wav',
  'audio/x-wav': 'audio.wav',
  'audio/wave': 'audio.wav',
  'audio/mp3': 'audio.mp3',
  'audio/mpeg': 'audio.mp3',
  'audio/m4a': 'audio.m4a',
  'audio/x-m4a': 'audio.m4a',
  'audio/mp4': 'audio.m4a',
  'audio/aac': 'audio.aac',
  'audio/ogg': 'audio.ogg',
  'audio/opus': 'audio.opus',
  'audio/flac': 'audio.flac',
  'audio/webm': 'audio.webm',
};

export class UnsupportedAudioFormatError extends Error {
  constructor(mimeType: string) {
    super(`Unsupported audio format for Sarvam STT: "${mimeType}". Supported: wav, mp3, m4a, aac, ogg, opus, flac, webm.`);
    this.name = 'UnsupportedAudioFormatError';
  }
}

export class SarvamTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Sarvam STT request timed out after ${timeoutMs}ms.`);
    this.name = 'SarvamTimeoutError';
  }
}

export class SarvamAuthError extends Error {
  constructor(status: number) {
    super(`Sarvam STT authentication failed (HTTP ${status}). Verify SARVAM_API_KEY.`);
    this.name = 'SarvamAuthError';
  }
}

export function normalizeAudioMime(mimeType?: string): { mime: string; filename: string } {
  let clean = String(mimeType || 'audio/m4a').trim().toLowerCase();
  if (clean.includes(';')) {
    clean = clean.split(';')[0].trim();
  }
  const filename = SUPPORTED_AUDIO_MIME_MAP[clean];
  if (!filename) {
    throw new UnsupportedAudioFormatError(clean || 'unknown');
  }
  const normalizedMime = clean === 'audio/x-m4a' ? 'audio/m4a' : clean;
  return { mime: normalizedMime, filename };
}

export function mapLanguageToSarvamBcp47(languageHint?: SupportedLanguage | 'auto' | 'unknown'): string {
  if (!languageHint || languageHint === 'auto' || languageHint === 'unknown') {
    return 'unknown';
  }
  if (languageHint.startsWith('kn')) return 'kn-IN';
  if (languageHint.startsWith('hi')) return 'hi-IN';
  if (languageHint.startsWith('en')) return 'en-IN';
  return 'unknown';
}

export function mapSarvamBcp47ToSupported(
  detectedCode?: string | null,
  fallback?: SupportedLanguage
): SupportedLanguage {
  const code = String(detectedCode || '').trim().toLowerCase();
  if (code.startsWith('kn')) return 'kn-IN';
  if (code.startsWith('hi')) return 'hi-IN';
  if (code.startsWith('en')) return 'en-IN';
  if (fallback && (fallback.startsWith('kn') || fallback.startsWith('hi') || fallback.startsWith('en'))) {
    return fallback;
  }
  return 'en-IN';
}

/**
 * Splits a PCM WAV buffer into <=28s WAV chunks when duration exceeds Sarvam REST's 30s limit.
 * Returns null if the buffer is not a standard PCM WAV with a readable data chunk.
 */
export function splitWavBufferIfNeeded(
  wavBuffer: Buffer,
  maxSeconds: number = SARVAM_MAX_REST_SECONDS,
  chunkSeconds: number = SARVAM_CHUNK_SECONDS
): Buffer[] | null {
  if (wavBuffer.length < 44) return null;
  if (wavBuffer.toString('ascii', 0, 4) !== 'RIFF' || wavBuffer.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  // Locate fmt and data chunks safely
  let offset = 12;
  let byteRate = 0;
  let blockAlign = 0;
  let fmtChunk: Buffer | null = null;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= wavBuffer.length) {
      fmtChunk = wavBuffer.subarray(offset, bodyStart + chunkSize);
      byteRate = wavBuffer.readUInt32LE(bodyStart + 8);
      blockAlign = wavBuffer.readUInt16LE(bodyStart + 12);
    } else if (chunkId === 'data') {
      dataStart = bodyStart;
      dataSize = Math.min(chunkSize, wavBuffer.length - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (!fmtChunk || byteRate <= 0 || blockAlign <= 0 || dataStart < 0 || dataSize <= 0) {
    return null;
  }

  const durationSec = dataSize / byteRate;
  if (durationSec <= maxSeconds) {
    return [wavBuffer];
  }

  const rawChunkBytes = Math.floor(chunkSeconds * byteRate);
  const alignedChunkBytes = Math.max(blockAlign, rawChunkBytes - (rawChunkBytes % blockAlign));
  const chunks: Buffer[] = [];

  for (let pos = 0; pos < dataSize; pos += alignedChunkBytes) {
    const slice = wavBuffer.subarray(dataStart + pos, Math.min(dataStart + dataSize, dataStart + pos + alignedChunkBytes));
    const totalRiffSize = 4 + fmtChunk.length + 8 + slice.length;
    const header = Buffer.alloc(12);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(totalRiffSize, 4);
    header.write('WAVE', 8, 'ascii');

    const dataHeader = Buffer.alloc(8);
    dataHeader.write('data', 0, 'ascii');
    dataHeader.writeUInt32LE(slice.length, 4);

    chunks.push(Buffer.concat([header, fmtChunk, dataHeader, slice]));
  }

  return chunks;
}

export interface SarvamSTTCallOptions {
  apiKey?: string;
  model?: string;
  mode?: 'transcribe' | 'codemix';
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Sarvam AI Speech-to-Text Provider (saaras:v4)
 * Uses POST https://api.sarvam.ai/speech-to-text with multipart/form-data.
 */
export class SarvamSTTProvider {
  name = 'Sarvam-Saaras-v4';
  private apiKey: string;
  private model: string;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;

  constructor(options: SarvamSTTCallOptions = {}) {
    this.apiKey = options.apiKey ?? config.sarvamApiKey;
    this.model = options.model ?? config.sarvamSttModel ?? 'saaras:v4';
    this.timeoutMs = options.timeoutMs ?? config.sarvamSttTimeoutMs ?? 15000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribe(
    audioBuffer: Buffer,
    mimeType: string,
    languageHint?: SupportedLanguage,
    explicitMode?: 'transcribe' | 'codemix'
  ): Promise<STTResult> {
    if (!this.apiKey) {
      throw new Error('Sarvam API key not configured for Speech-to-Text.');
    }

    const { mime, filename } = normalizeAudioMime(mimeType);

    if (!audioBuffer || audioBuffer.length === 0) {
      return {
        text: '[unintelligible]',
        language: mapSarvamBcp47ToSupported(undefined, languageHint),
        provider: this.name,
        isMock: false,
      };
    }

    if (audioBuffer.length < 1000) {
      return {
        text: '[unintelligible]',
        language: mapSarvamBcp47ToSupported(undefined, languageHint),
        provider: this.name,
        isMock: false,
      };
    }

    // Handle WAV recordings exceeding Sarvam REST 30s limit via safe lossless chunking
    if (mime.includes('wav')) {
      const wavChunks = splitWavBufferIfNeeded(audioBuffer);
      if (wavChunks && wavChunks.length > 1) {
        const transcripts: string[] = [];
        let detectedLang: SupportedLanguage = mapSarvamBcp47ToSupported(undefined, languageHint);
        let confidenceSum = 0;

        for (const chunk of wavChunks) {
          const part = await this.transcribeSingleChunk(chunk, mime, filename, languageHint, explicitMode);
          if (part.text && part.text !== '[unintelligible]') {
            transcripts.push(part.text);
          }
          detectedLang = part.language;
          if (typeof part.confidence === 'number') {
            confidenceSum += part.confidence;
          }
        }

        return {
          text: transcripts.join(' ').trim() || '[unintelligible]',
          language: detectedLang,
          confidence: wavChunks.length > 0 ? confidenceSum / wavChunks.length : undefined,
          provider: this.name,
          isMock: false,
        };
      }
    }

    return this.transcribeSingleChunk(audioBuffer, mime, filename, languageHint, explicitMode);
  }

  private async transcribeSingleChunk(
    audioBuffer: Buffer,
    mime: string,
    filename: string,
    languageHint?: SupportedLanguage,
    explicitMode?: 'transcribe' | 'codemix'
  ): Promise<STTResult> {
    const hintBcp = mapLanguageToSarvamBcp47(languageHint);
    const sarvamLang = hintBcp === 'kn-IN' || hintBcp === 'hi-IN' ? hintBcp : 'unknown';
    // Use 'transcribe' for explicit same-language input and 'codemix' for auto/mixed input; never 'translate'
    const mode: 'transcribe' | 'codemix' =
      explicitMode || (sarvamLang === 'unknown' ? 'codemix' : 'transcribe');

    const formData = new FormData();
    const audioBlob = new Blob([new Uint8Array(audioBuffer)], { type: mime });
    formData.append('file', audioBlob, filename);
    formData.append('model', this.model);
    formData.append('mode', mode);
    formData.append('language_code', sarvamLang);
    formData.append('keyterms', JSON.stringify(HONEYCHAIN_KEYTERMS));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const apiStart = Date.now();

    try {
      const response = await this.fetchImpl(SARVAM_STT_ENDPOINT, {
        method: 'POST',
        headers: {
          'api-subscription-key': this.apiKey,
        },
        body: formData,
        signal: controller.signal,
      });
      const sarvamApiMs = Date.now() - apiStart;

      if (response.status === 401 || response.status === 403) {
        throw new SarvamAuthError(response.status);
      }
      if (response.status === 429) {
        throw new Error('Sarvam STT rate limit exceeded (HTTP 429). Please retry shortly.');
      }
      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const safeSnippet = errBody.slice(0, 200);
        if (response.status === 400 && /duration|30\s*sec/i.test(safeSnippet)) {
          throw new Error('Audio exceeds Sarvam REST 30-second limit. Use WAV chunking or Sarvam Batch API for recordings >30s.');
        }
        throw new Error(`Sarvam STT API error (HTTP ${response.status}): ${safeSnippet || response.statusText}`);
      }

      const payload: any = await response.json();
      const rawTranscript = typeof payload?.transcript === 'string' ? payload.transcript.trim() : '';
      const rawCode = payload?.language_code ? String(payload.language_code).trim() : '';
      const confidence =
        typeof payload?.language_probability === 'number' ? payload.language_probability : undefined;
      const detectedLang = mapSarvamBcp47ToSupported(rawCode, languageHint);
      const languageUncertain =
        !rawCode || (typeof confidence === 'number' && confidence < 0.45);
      const hasKannada = /[\u0C80-\u0CFF]/.test(rawTranscript);
      const hasHindi = /[\u0900-\u097F]/.test(rawTranscript);
      const hasLatin = /[A-Za-z]{2,}/.test(rawTranscript);
      const isCodeMixed = (hasKannada || hasHindi) && hasLatin;

      console.log(
        `[STT Metrics] provider=${this.name} model=${this.model} mode=${mode} bytes=${audioBuffer.length} sarvamApiMs=${sarvamApiMs}ms detected=${detectedLang} conf=${confidence ?? 'n/a'}`
      );

      return {
        text: rawTranscript || '[unintelligible]',
        language: detectedLang,
        confidence,
        languageUncertain,
        isCodeMixed,
        provider: this.name,
        model: this.model,
        mode,
        audioBytes: audioBuffer.length,
        sarvamApiMs,
        isMock: false,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new SarvamTimeoutError(this.timeoutMs);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}

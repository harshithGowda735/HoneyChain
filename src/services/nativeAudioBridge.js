/**
 * Native Audio Bridge
 *
 * Safely abstracts audio recording, audio file playback (base64 MP3),
 * and text-to-speech fallback across Expo Go and Custom Development builds.
 * Never crashes if native audio components differ between client environments.
 */

import { Vibration, Platform } from 'react-native';

let expoAudio = null;
let expoSpeech = null;
let legacyFileSystem = null;
let audioInitAttempted = false;
let speechInitAttempted = false;
let fsInitAttempted = false;
let activeAudioPlayer = null;
let activePlayerSubscription = null;
let activePlaybackTimer = null;
let activeTempAudioUri = null;

function getLegacyFileSystem() {
  if (!fsInitAttempted) {
    fsInitAttempted = true;
    try {
      legacyFileSystem = require('expo-file-system/legacy');
    } catch (_) {
      try {
        legacyFileSystem = require('expo-file-system');
      } catch (_2) {
        legacyFileSystem = null;
      }
    }
  }
  return legacyFileSystem;
}

export function getExpoAudio() {
  if (!audioInitAttempted) {
    audioInitAttempted = true;
    try {
      expoAudio = require('expo-audio');
    } catch (err) {
      console.warn('[NativeAudioBridge] expo-audio is not available in this client binary:', err?.message);
      expoAudio = null;
    }
  }
  return expoAudio;
}

export function getExpoSpeech() {
  if (!speechInitAttempted) {
    speechInitAttempted = true;
    try {
      expoSpeech = require('expo-speech');
    } catch (err) {
      console.warn('[NativeAudioBridge] expo-speech is not available in this client binary:', err?.message);
      expoSpeech = null;
    }
  }
  return expoSpeech;
}

export function isRecordingSupported() {
  const mod = getExpoAudio();
  return Boolean(mod && (mod.AudioModule || typeof mod.useAudioRecorder === 'function'));
}

export function isSpeechSupported() {
  const mod = getExpoSpeech();
  return Boolean(mod && typeof mod.speak === 'function');
}

/**
 * Requests microphone recording permissions.
 * Returns { granted: boolean, canAskAgain: boolean }
 */
export async function requestMicrophonePermission() {
  const mod = getExpoAudio();
  if (mod && mod.AudioModule && typeof mod.AudioModule.requestRecordingPermissionsAsync === 'function') {
    try {
      const res = await mod.AudioModule.requestRecordingPermissionsAsync();
      return {
        granted: Boolean(res && res.granted),
        canAskAgain: res?.canAskAgain !== false,
      };
    } catch (err) {
      console.warn('[NativeAudioBridge] Error requesting mic permission:', err);
    }
  }
  return { granted: false, canAskAgain: true };
}

/**
 * Prepares audio mode for recording (enables mic, plays in silent mode)
 */
export async function configureAudioRecordingMode() {
  const mod = getExpoAudio();
  if (mod && typeof mod.setAudioModeAsync === 'function') {
    try {
      await mod.setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
      });
    } catch (err) {
      console.warn('[NativeAudioBridge] configureAudioRecordingMode warning:', err);
    }
  }
}

/**
 * Prepares audio mode for loud speaker playback
 */
export async function configureAudioPlaybackMode() {
  const mod = getExpoAudio();
  if (mod && typeof mod.setAudioModeAsync === 'function') {
    try {
      await mod.setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: false,
      });
    } catch (err) {
      console.warn('[NativeAudioBridge] configureAudioPlaybackMode warning:', err);
    }
  }
}

function cleanupTempAudioFile(uri) {
  if (!uri) return;
  const fsMod = getLegacyFileSystem();
  if (fsMod && typeof fsMod.deleteAsync === 'function') {
    fsMod.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
}

/**
 * Stops any active audio playback (both expo-audio player and expo-speech)
 * and releases listeners + temporary cache files.
 */
export function stopAudioPlayback() {
  if (activePlaybackTimer) {
    clearTimeout(activePlaybackTimer);
    activePlaybackTimer = null;
  }

  if (activePlayerSubscription) {
    try {
      if (typeof activePlayerSubscription.remove === 'function') {
        activePlayerSubscription.remove();
      }
    } catch (_) {}
    activePlayerSubscription = null;
  }

  if (activeAudioPlayer) {
    try {
      if (typeof activeAudioPlayer.pause === 'function') {
        activeAudioPlayer.pause();
      }
      if (typeof activeAudioPlayer.remove === 'function') {
        activeAudioPlayer.remove();
      }
    } catch (_) {}
    activeAudioPlayer = null;
  }

  if (activeTempAudioUri) {
    const uriToDelete = activeTempAudioUri;
    activeTempAudioUri = null;
    cleanupTempAudioFile(uriToDelete);
  }

  stopSpeechSafe();
}

/**
 * Plays base64-encoded MP3 audio from the backend using expo-audio.
 * Falls back to expo-speech if audioBase64 is empty or playback fails.
 */
export async function playAudioResponse(audioBase64, fallbackText, options = {}) {
  stopAudioPlayback();

  const onDone = options.onDone || (() => {});
  const onError = options.onError || (() => {});

  if (!audioBase64 || typeof audioBase64 !== 'string' || audioBase64.length < 100) {
    console.log('[NativeAudioBridge] No audioBase64 provided. Using on-device speech fallback.');
    const spoke = speakSafe(fallbackText, {
      language: options.language,
      onDone,
      onError: () => {
        onError(new Error('On-device speech fallback failed.'));
        onDone();
      },
    });
    if (!spoke) onDone();
    return;
  }

  try {
    const playbackStartT0 = Date.now();
    const fsMod = getLegacyFileSystem();
    if (!fsMod || !fsMod.cacheDirectory) {
      throw new Error('FileSystem cache directory unavailable');
    }

    const mime = String(options.mimeType || '').toLowerCase();
    const isWav = mime.includes('wav');
    const ext = isWav ? 'wav' : 'mp3';
    const fileUri = `${fsMod.cacheDirectory}hc_voice_answer_${Date.now()}.${ext}`;
    await fsMod.writeAsStringAsync(fileUri, audioBase64, {
      encoding: fsMod.EncodingType?.Base64 || 'base64',
    });
    activeTempAudioUri = fileUri;

    await configureAudioPlaybackMode();

    const expoAudioMod = getExpoAudio();
    if (!expoAudioMod || typeof expoAudioMod.createAudioPlayer !== 'function') {
      throw new Error('createAudioPlayer function unavailable');
    }

    const player = expoAudioMod.createAudioPlayer(fileUri);
    activeAudioPlayer = player;

    const charsPerSec = isWav ? 64000 : 8000;
    const approxDurationSec = Math.max(3, Math.min(35, Math.round(audioBase64.length / charsPerSec)));
    let completed = false;
    let hasLoaded = false;
    const finishPlayback = () => {
      if (completed) return;
      completed = true;
      stopAudioPlayback();
      onDone();
    };

    if (player.addListener && typeof player.addListener === 'function') {
      activePlayerSubscription = player.addListener('playbackStatusUpdate', (status) => {
        if (!status) return;
        if (status.isLoaded) {
          hasLoaded = true;
        }
        if (status.didJustFinish || (hasLoaded && status.isLoaded === false)) {
          finishPlayback();
        }
      });
    }

    activePlaybackTimer = setTimeout(() => {
      finishPlayback();
    }, (approxDurationSec + 2) * 1000);

    player.play();
    const playbackStartupMs = Date.now() - playbackStartT0;
    if (typeof options.onPlaybackStarted === 'function') {
      options.onPlaybackStarted(playbackStartupMs);
    }
    console.log(`[NativeAudioBridge] Playing audio response via expo-audio (~${approxDurationSec}s, startup=${playbackStartupMs}ms)...`);
  } catch (playErr) {
    console.warn(`[NativeAudioBridge] Audio playback notice (${playErr?.message}). Falling back to expo-speech.`);
    stopAudioPlayback();
    const spoke = speakSafe(fallbackText, {
      language: options.language,
      onDone,
      onError: () => {
        onError(playErr);
        onDone();
      },
    });
    if (!spoke) onDone();
  }
}

/**
 * Plays text using on-device expo-speech
 */
export function speakSafe(text, options = {}) {
  const speech = getExpoSpeech();
  if (speech && typeof speech.speak === 'function') {
    try {
      const clean = (text || '')
        .replace(/[*_#`~[\](){}<>|\\]/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[•–—]/g, ' ')
        .trim();

      if (!clean) return false;

      speech.speak(clean, {
        language: options.language || 'en-IN',
        pitch: 1.0,
        rate: 0.95,
        onDone: options.onDone,
        onError: options.onError,
      });
      return true;
    } catch (err) {
      console.warn('[NativeAudioBridge] Speech error:', err?.message);
    }
  }
  return false;
}

export function stopSpeechSafe() {
  const speech = getExpoSpeech();
  if (speech && typeof speech.stop === 'function') {
    try {
      speech.stop();
    } catch (_) {}
  }
}

function buildBuzzerWavBase64() {
  const sampleRate = 22050;
  const pulses = [
    { freq: 1568, ms: 240 },
    { freq: 0, ms: 70 },
    { freq: 2093, ms: 240 },
    { freq: 0, ms: 70 },
    { freq: 1568, ms: 240 },
    { freq: 0, ms: 70 },
    { freq: 2093, ms: 320 },
  ];
  const totalSamples = pulses.reduce((sum, p) => sum + Math.floor((sampleRate * p.ms) / 1000), 0);
  const dataSize = totalSamples * 2;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let sampleIdx = 0;
  for (const p of pulses) {
    const count = Math.floor((sampleRate * p.ms) / 1000);
    for (let i = 0; i < count; i++) {
      let val = 0;
      if (p.freq > 0) {
        const phase = (2 * Math.PI * p.freq * i) / sampleRate;
        // Rich, full-scale square-like harmonic blend for maximum phone speaker loudness
        const harmonic =
          Math.sin(phase) * 0.72 +
          Math.sin(2 * phase) * 0.22 +
          Math.sin(3 * phase) * 0.18;
        val = Math.max(-32767, Math.min(32767, Math.round(harmonic * 32767)));
      }
      view.setInt16(44 + sampleIdx * 2, val, true);
      sampleIdx++;
    }
  }

  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? chars[b2 & 63] : '=';
  }
  return out;
}

let cachedBuzzerWavBase64 = null;
let emergencyBuzzerActive = false;
let emergencyBuzzerTimer = null;

export async function playEmergencyBuzzer() {
  if (emergencyBuzzerActive) return;
  emergencyBuzzerActive = true;

  try {
    if (Platform.OS !== 'web' && typeof Vibration?.vibrate === 'function') {
      // Repeat vibration continuously until stopEmergencyBuzzer() is called
      Vibration.vibrate([0, 500, 180, 500, 180], true);
    }
  } catch (_) {}

  const triggerSirenCycle = async () => {
    if (!emergencyBuzzerActive) return;
    try {
      if (!cachedBuzzerWavBase64) {
        cachedBuzzerWavBase64 = buildBuzzerWavBase64();
      }
      await playAudioResponse(cachedBuzzerWavBase64, 'Emergency hive temperature alert!', {
        language: 'en-IN',
        mimeType: 'audio/wav',
      });
    } catch (_) {}
  };

  triggerSirenCycle();
  emergencyBuzzerTimer = setInterval(() => {
    if (!emergencyBuzzerActive) {
      clearInterval(emergencyBuzzerTimer);
      emergencyBuzzerTimer = null;
      return;
    }
    triggerSirenCycle();
  }, 1500);
}

export function stopEmergencyBuzzer() {
  emergencyBuzzerActive = false;
  if (emergencyBuzzerTimer) {
    clearInterval(emergencyBuzzerTimer);
    emergencyBuzzerTimer = null;
  }
  try {
    if (Platform.OS !== 'web' && typeof Vibration?.cancel === 'function') {
      Vibration.cancel();
    }
  } catch (_) {}
  stopAudioPlayback();
}

export default {
  getExpoAudio,
  getExpoSpeech,
  isRecordingSupported,
  isSpeechSupported,
  requestMicrophonePermission,
  configureAudioRecordingMode,
  configureAudioPlaybackMode,
  playAudioResponse,
  stopAudioPlayback,
  playEmergencyBuzzer,
  stopEmergencyBuzzer,
  speakSafe,
  stopSpeechSafe,
};

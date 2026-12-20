/**
 * Native Audio Bridge
 *
 * Safely abstracts audio recording, audio file playback (base64 MP3),
 * and text-to-speech fallback across Expo Go and Custom Development builds.
 * Never crashes if native audio components differ between client environments.
 */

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
  speakSafe,
  stopSpeechSafe,
};

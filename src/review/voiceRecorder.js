// Browser MediaRecorder voice-note helper with Safari/iOS audio/mp4 fallback,
// live audio level meter, MM:SS / MM:SS countdown, and hard auto-stop at maxSeconds.
// Safe to import in Node (no top-level window/navigator/document access).

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg'
];

const ALLOWED_BASE_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/mpeg',
  'audio/wav',
  'audio/x-m4a',
  'audio/aac'
]);

export function pickSupportedAudioMimeType(isTypeSupportedFn) {
  if (typeof isTypeSupportedFn !== 'function') return '';
  for (const candidate of MIME_CANDIDATES) {
    try {
      if (isTypeSupportedFn(candidate)) return candidate;
    } catch {
      // ignore unsupported check errors
    }
  }
  return '';
}

export function normalizeAudioMimeType(rawMime = '') {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'audio/wave' || base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'video/mp4') return 'audio/mp4';
  if (base === 'video/webm') return 'audio/webm';
  return ALLOWED_BASE_MIMES.has(base) ? base : '';
}

export function formatCountdown(elapsedSec = 0, maxSec = 60) {
  const fmt = (val) => {
    const total = Math.max(0, Math.floor(Number(val) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };
  return `${fmt(elapsedSec)} / ${fmt(maxSec)}`;
}

export function createVoiceRecorder({
  maxSeconds = 60,
  onStateChange = null,
  onLevel = null,
  onTick = null,
  onRecorded = null,
  onError = null
} = {}) {
  const limitSec = Math.max(10, Math.min(300, Math.floor(Number(maxSeconds) || 60)));

  let state = 'idle'; // idle | recording | recorded
  let mediaStream = null;
  let mediaRecorder = null;
  let chunks = [];
  let startedAt = 0;
  let tickTimer = null;
  let autoStopTimer = null;
  let audioCtx = null;
  let analyser = null;
  let levelRaf = null;
  let recording = null;
  let destroyed = false;

  const setState = (next) => {
    state = next;
    onStateChange?.(state);
  };

  const stopMeter = () => {
    if (levelRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(levelRaf);
    }
    levelRaf = null;
    analyser = null;
    if (audioCtx) {
      audioCtx.close?.().catch(() => {});
      audioCtx = null;
    }
    onLevel?.(0);
  };

  const stopTimers = () => {
    if (tickTimer) clearInterval(tickTimer);
    if (autoStopTimer) clearTimeout(autoStopTimer);
    tickTimer = null;
    autoStopTimer = null;
  };

  const stopTracks = () => {
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStream = null;
    }
  };

  const revokePreview = () => {
    if (recording?.previewUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try {
        URL.revokeObjectURL(recording.previewUrl);
      } catch {
        // ignore
      }
    }
  };

  const startMeter = (stream) => {
    const AudioCtx = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
    if (!AudioCtx || typeof requestAnimationFrame !== 'function') return;
    try {
      audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const pump = () => {
        if (destroyed || !analyser || state !== 'recording') {
          levelRaf = null;
          return;
        }
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        onLevel?.(Math.max(0, Math.min(1, rms * 3.2)));
        levelRaf = requestAnimationFrame(pump);
      };
      levelRaf = requestAnimationFrame(pump);
    } catch {
      stopMeter();
    }
  };

  const discard = () => {
    stopTimers();
    stopMeter();
    stopTracks();
    revokePreview();
    recording = null;
    chunks = [];
    if (!destroyed) setState('idle');
  };

  const stop = () => {
    stopTimers();
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      try {
        mediaRecorder.stop();
      } catch {
        stopMeter();
        stopTracks();
      }
    }
  };

  const start = async () => {
    if (destroyed || state === 'recording') return false;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError?.('Voice recording is not supported in this browser.');
      return false;
    }

    discard();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = String(err?.name || '');
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        onError?.(
          'Microphone permission is blocked (NotAllowedError). Allow Microphone access in your browser site settings for review.wedhubhq.com and try again.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        onError?.('No microphone was found on this device (NotFoundError). Connect a microphone and try again.');
      } else if (name === 'SecurityError') {
        onError?.(
          'Microphone access is blocked by browser security policy (SecurityError). Ensure you are on https://review.wedhubhq.com.'
        );
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        onError?.('Your microphone is currently in use by another app or tab. Close it and try again.');
      } else {
        onError?.(`Could not access your microphone${name ? ` (${name})` : ''}.`);
      }
      return false;
    }

    if (destroyed) {
      for (const t of stream.getTracks()) t.stop();
      return false;
    }

    mediaStream = stream;
    chunks = [];
    const chosenMime = pickSupportedAudioMimeType((m) => MediaRecorder.isTypeSupported?.(m));
    let recorder;
    try {
      recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        stopTracks();
        onError?.('Could not initialize audio recorder.');
        return false;
      }
    }

    mediaRecorder = recorder;
    startedAt = Date.now();
    setState('recording');
    onTick?.(0, limitSec);
    startMeter(stream);

    recorder.addEventListener('dataavailable', (e) => {
      if (e?.data && e.data.size > 0) chunks.push(e.data);
    });

    recorder.addEventListener('stop', () => {
      stopTimers();
      stopMeter();
      stopTracks();
      if (destroyed) return;

      const rawMime = recorder.mimeType || chosenMime || chunks[0]?.type || 'audio/webm';
      const mimeType = normalizeAudioMimeType(rawMime) || 'audio/webm';
      // Use normalized base MIME (e.g. 'audio/webm' without ';codecs=opus') so FormData and R2 never reject parameterized codecs.
      const blob = new Blob(chunks, { type: mimeType });
      const durationSec = Math.max(0.5, Math.min(limitSec, Number(((Date.now() - startedAt) / 1000).toFixed(2))));

      if (!blob.size) {
        onError?.('No audio was captured. Try recording again.');
        setState('idle');
        return;
      }

      const previewUrl = URL.createObjectURL(blob);
      recording = { blob, mimeType, durationSec, previewUrl };
      setState('recorded');
      onRecorded?.(recording);
    });

    recorder.start(250);

    tickTimer = setInterval(() => {
      const elapsed = Math.min(limitSec, (Date.now() - startedAt) / 1000);
      onTick?.(elapsed, limitSec);
    }, 200);

    autoStopTimer = setTimeout(() => {
      onTick?.(limitSec, limitSec);
      stop();
    }, limitSec * 1000);

    return true;
  };

  return {
    get state() {
      return state;
    },
    maxSeconds: limitSec,
    start,
    stop,
    discard,
    getRecording: () => recording,
    destroy() {
      destroyed = true;
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        try {
          mediaRecorder.stop();
        } catch {
          // ignore
        }
      }
      mediaRecorder = null;
      stopTimers();
      stopMeter();
      stopTracks();
      revokePreview();
      recording = null;
      chunks = [];
    }
  };
}

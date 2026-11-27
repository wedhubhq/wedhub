// Lightweight Web Audio preview synthesizer so "Play" gives real musical feedback offline
// while clearly linking out to the original YouTube / Spotify / SoundCloud track.

class AudioPreviewEngine {
  constructor() {
    this.ctx = null;
    this.timer = null;
    this.progressTimer = null;
    this.currentTrack = null;
    this.isPlaying = false;
    this.elapsed = 0;
    this.durationSec = 24;
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const snapshot = {
      track: this.currentTrack,
      isPlaying: this.isPlaying,
      elapsed: this.elapsed,
      durationSec: this.durationSec
    };
    this.listeners.forEach((fn) => fn(snapshot));
  }

  ensureCtx() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  playChordStep(step, bpm = 96) {
    if (!this.ctx) return;
    const scales = [
      [261.63, 329.63, 392.0, 493.88],
      [293.66, 349.23, 440.0, 523.25],
      [220.0, 261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66, 392.0]
    ];
    const chord = scales[step % scales.length];
    const now = this.ctx.currentTime;
    const noteDur = Math.max(0.55, 60 / bpm);

    chord.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(idx === 0 ? 0.045 : 0.025, now + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + noteDur * 1.4);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + idx * 0.03);
      osc.stop(now + noteDur * 1.45);
    });
  }

  toggle(track) {
    if (this.currentTrack && this.currentTrack.id === track.id && this.isPlaying) {
      this.pause();
      return;
    }
    this.play(track);
  }

  play(track) {
    this.stopTimers();
    this.ensureCtx();
    if (!this.currentTrack || this.currentTrack.id !== track.id) {
      this.elapsed = 0;
    }
    this.currentTrack = track;
    this.isPlaying = true;
    let step = 0;

    this.playChordStep(step++, track.bpm || 96);
    const intervalMs = Math.round((60 / (track.bpm || 96)) * 2000);

    this.timer = setInterval(() => {
      if (this.isPlaying) {
        this.playChordStep(step++, track.bpm || 96);
      }
    }, intervalMs);

    this.progressTimer = setInterval(() => {
      if (!this.isPlaying) return;
      this.elapsed += 1;
      if (this.elapsed >= this.durationSec) {
        this.elapsed = 0;
      }
      this.emit();
    }, 1000);

    this.emit();
  }

  pause() {
    this.isPlaying = false;
    this.stopTimers();
    this.emit();
  }

  stop() {
    this.isPlaying = false;
    this.currentTrack = null;
    this.elapsed = 0;
    this.stopTimers();
    this.emit();
  }

  stopTimers() {
    if (this.timer) clearInterval(this.timer);
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.timer = null;
    this.progressTimer = null;
  }
}

export const audioPlayer = new AudioPreviewEngine();

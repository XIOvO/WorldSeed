/** Lightweight 3-channel (BGM / SE / Voice) audio controller kept outside the PixiJS render loop. */
export class AudioController {
  private audio: HTMLAudioElement | null = null;
  private voiceAudio: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private targetVolume = 0.35;
  private seVolume = 0.5;
  private voiceVolume = 0.85;
  private muted = true;
  private fadeTimer: number | null = null;

  isMuted(): boolean {
    return this.muted;
  }

  getVolume(): number {
    return this.targetVolume;
  }

  setVolume(volume: number): void {
    this.targetVolume = Math.max(0, Math.min(1, volume));
    if (this.audio && !this.muted) {
      if (this.fadeTimer !== null) {
        window.clearInterval(this.fadeTimer);
        this.fadeTimer = null;
      }
      this.audio.volume = this.targetVolume;
    }
  }

  getCurrentUrl(): string | null {
    return this.currentUrl;
  }

  setTrack(url: string | null): void {
    if (url === this.currentUrl) return;
    this.currentUrl = url;
    if (this.muted) {
      if (this.audio) {
        this.audio.pause();
        this.audio = null;
      }
      return;
    }
    this.playUrl(url);
  }

  toggleMute(defaultUrl: string | null): boolean {
    this.muted = !this.muted;
    if (this.muted) {
      this.fadeTo(0, 260, () => {
        this.audio?.pause();
      });
    } else {
      const url = this.currentUrl ?? defaultUrl;
      this.currentUrl = url;
      this.playUrl(url);
    }
    return this.muted;
  }

  private playUrl(url: string | null): void {
    if (!url) {
      this.audio?.pause();
      this.audio = null;
      return;
    }
    if (this.audio && this.audio.src.endsWith(url)) {
      this.audio.play().catch(() => {});
      this.fadeTo(this.targetVolume, 400);
      return;
    }
    const prev = this.audio;
    if (prev) {
      prev.pause();
    }
    const next = new Audio(url);
    next.loop = true;
    next.volume = 0;
    this.audio = next;
    next.play().then(() => this.fadeTo(this.targetVolume, 600)).catch(() => {
      // Browser autoplay policy; user can click again.
    });
  }

  private fadeTo(target: number, durationMs: number, done?: () => void): void {
    if (this.fadeTimer !== null) window.clearInterval(this.fadeTimer);
    const audio = this.audio;
    if (!audio) {
      done?.();
      return;
    }
    const start = audio.volume;
    const steps = Math.max(1, Math.round(durationMs / 30));
    let i = 0;
    this.fadeTimer = window.setInterval(() => {
      i += 1;
      audio.volume = Math.max(0, Math.min(1, start + ((target - start) * i) / steps));
      if (i >= steps) {
        if (this.fadeTimer !== null) window.clearInterval(this.fadeTimer);
        this.fadeTimer = null;
        done?.();
      }
    }, 30);
  }

  setSeVolume(volume: number): void {
    this.seVolume = Math.max(0, Math.min(1, volume));
  }

  getSeVolume(): number {
    return this.seVolume;
  }

  playSe(url: string | null): void {
    if (!url || this.seVolume <= 0) return;
    const se = new Audio(url);
    se.volume = this.seVolume;
    se.play().catch(() => {});
  }

  setVoiceVolume(volume: number): void {
    this.voiceVolume = Math.max(0, Math.min(1, volume));
    if (this.voiceAudio) this.voiceAudio.volume = this.voiceVolume;
  }

  getVoiceVolume(): number {
    return this.voiceVolume;
  }

  playVoice(url: string | null, onEnd?: () => void): void {
    this.stopVoice();
    if (!url || this.voiceVolume <= 0) {
      onEnd?.();
      return;
    }
    const voice = new Audio(url);
    voice.volume = this.voiceVolume;
    voice.onended = () => {
      if (this.voiceAudio === voice) this.voiceAudio = null;
      onEnd?.();
    };
    voice.onerror = () => {
      if (this.voiceAudio === voice) this.voiceAudio = null;
      onEnd?.();
    };
    this.voiceAudio = voice;
    voice.play().catch(() => {
      if (this.voiceAudio === voice) this.voiceAudio = null;
      onEnd?.();
    });
  }

  stopVoice(): void {
    if (this.voiceAudio) {
      this.voiceAudio.pause();
      this.voiceAudio.onended = null;
      this.voiceAudio.onerror = null;
      this.voiceAudio = null;
    }
  }

  destroy(): void {
    if (this.fadeTimer !== null) window.clearInterval(this.fadeTimer);
    this.audio?.pause();
    this.audio = null;
    this.stopVoice();
  }
}

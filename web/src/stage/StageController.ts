import { Application, Assets, Container, Graphics, Sprite, type Texture } from "pixi.js";
import { SpriteActorRenderer } from "./SpriteActorRenderer.ts";
import type { ActorRenderer, StageSnapshot } from "./types.ts";

const bgCache = new Map<string, Promise<Texture>>();

function loadBg(url: string): Promise<Texture> {
  const existing = bgCache.get(url);
  if (existing) return existing;
  const p = Assets.load<Texture>(url).catch(err => {
    bgCache.delete(url);
    throw err;
  });
  bgCache.set(url, p);
  return p;
}

const FALLBACK_COLORS: Record<"day" | "sunset" | "night", number> = {
  day: 0x1e2c3f,
  sunset: 0x3b2631,
  night: 0x111726,
};

function computeSlots(count: number, width: number, insetLeft = 0, insetRight = 0): number[] {
  if (count <= 0) return [];
  const safeLeft = Math.max(0, Math.min(insetLeft, width * 0.45));
  const safeRight = Math.max(0, Math.min(insetRight, width * 0.45));
  const availWidth = Math.max(260, width - safeLeft - safeRight);
  const originX = safeLeft;
  if (count === 1) return [originX + availWidth * 0.5];
  if (count === 2) return [originX + availWidth * 0.29, originX + availWidth * 0.71];
  const pad = availWidth * (count >= 4 ? 0.14 : 0.18);
  const usable = availWidth - pad * 2;
  return Array.from({ length: count }, (_, i) => originX + pad + (usable * i) / (count - 1));
}

export class StageController {
  private readonly host: HTMLElement;
  private app: Application | null = null;
  private readonly fallbackBg = new Graphics();
  private readonly bgLayer = new Container();
  private readonly bgBack = new Sprite();
  private readonly bgFront = new Sprite();
  private readonly actorLayer = new Container();
  private readonly actors = new Map<string, ActorRenderer>();
  private readonly exitingActors = new Set<ActorRenderer>();

  private currentBgUrl: string | null = null;
  private bgFade = 1;
  private bgToken = 0;
  private currentTimeOfDay: "day" | "sunset" | "night" = "day";
  private speakingActorId: string | null = null;
  private lastSnapshot: StageSnapshot | null = null;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(host: HTMLElement) {
    this.host = host;
    this.actorLayer.sortableChildren = true;
    this.bgBack.alpha = 0;
    this.bgLayer.addChild(this.bgBack, this.bgFront);
    void this.init();
  }

  private async init(): Promise<void> {
    const app = new Application();
    await app.init({
      resizeTo: this.host,
      backgroundColor: FALLBACK_COLORS.day,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
    });

    if (this.disposed) {
      app.destroy(true, { children: true });
      return;
    }

    this.app = app;
    this.host.appendChild(app.canvas);
    app.stage.addChild(this.fallbackBg, this.bgLayer, this.actorLayer);

    app.ticker.add(ticker => {
      this.tick(ticker.deltaMS);
    });

    this.resizeObserver = new ResizeObserver(() => this.layout());
    this.resizeObserver.observe(this.host);

    if (this.lastSnapshot) {
      this.applySnapshot(this.lastSnapshot);
    } else {
      this.layout();
    }
  }

  update(snapshot: StageSnapshot): void {
    this.lastSnapshot = snapshot;
    if (!this.app || this.disposed) return;
    this.applySnapshot(snapshot);
  }

  setSpeaking(actorId: string | null): void {
    this.speakingActorId = actorId;
    for (const [id, renderer] of this.actors) {
      renderer.setSpeaking(id === actorId);
    }
  }

  private applySnapshot(snapshot: StageSnapshot): void {
    this.currentTimeOfDay = snapshot.timeOfDay;
    this.redrawFallback();
    this.updateBackground(snapshot.backgroundUrl);

    const nextIds = new Set(snapshot.actors.map(a => a.actorId));
    for (const [id, renderer] of this.actors) {
      if (!nextIds.has(id)) {
        this.actors.delete(id);
        if (renderer.fadeOut && renderer.isFadedOut) {
          renderer.fadeOut();
          this.exitingActors.add(renderer);
        } else {
          this.actorLayer.removeChild(renderer.view);
          renderer.destroy();
        }
      }
    }

    const hasHighlight =
      snapshot.highlightedActorId !== null && nextIds.has(snapshot.highlightedActorId);

    for (const entry of snapshot.actors) {
      let renderer = this.actors.get(entry.actorId);
      if (!renderer) {
        renderer = new SpriteActorRenderer(entry.actorId);
        this.actors.set(entry.actorId, renderer);
        this.actorLayer.addChild(renderer.view);
      }
      renderer.setSprite(entry.sprite);
      renderer.setHighlighted(
        hasHighlight && entry.actorId === snapshot.highlightedActorId,
        hasHighlight && entry.actorId !== snapshot.highlightedActorId,
      );
      renderer.setSpeaking(entry.actorId === this.speakingActorId);
    }

    this.layout();
  }

  private updateBackground(url: string | null): void {
    if (url === this.currentBgUrl) return;
    this.currentBgUrl = url;
    const token = ++this.bgToken;
    if (!url) {
      this.bgFront.alpha = 0;
      this.bgBack.alpha = 0;
      return;
    }
    loadBg(url)
      .then(tex => {
        if (this.disposed || token !== this.bgToken) return;
        if (this.bgFront.texture && this.bgFront.texture.width > 1) {
          this.bgBack.texture = this.bgFront.texture;
          this.bgBack.alpha = 1;
          this.bgFront.alpha = 0;
          this.bgFade = 0;
        } else {
          this.bgBack.alpha = 0;
          this.bgFront.alpha = 1;
          this.bgFade = 1;
        }
        this.bgFront.texture = tex;
        this.fitBackground();
      })
      .catch(() => {
        // Keep fallback background on load failure.
      });
  }

  private redrawFallback(): void {
    if (!this.app) return;
    const { width, height } = this.app.screen;
    this.fallbackBg.clear();
    this.fallbackBg.rect(0, 0, width, height).fill(FALLBACK_COLORS[this.currentTimeOfDay]);
  }

  private fitSpriteCover(sprite: Sprite, width: number, height: number): void {
    if (!sprite.texture || sprite.texture.width <= 1) return;
    const scale = Math.max(width / sprite.texture.width, height / sprite.texture.height);
    sprite.scale.set(scale, scale);
    sprite.anchor.set(0.5);
    sprite.position.set(width / 2, height / 2);
  }

  private fitBackground(): void {
    if (!this.app) return;
    const { width, height } = this.app.screen;
    this.fitSpriteCover(this.bgBack, width, height);
    this.fitSpriteCover(this.bgFront, width, height);
  }

  private layout(): void {
    if (!this.app) return;
    const { width, height } = this.app.screen;
    this.redrawFallback();
    this.fitBackground();

    const ordered = this.lastSnapshot ? this.lastSnapshot.actors.map(a => a.actorId) : [...this.actors.keys()];
    const insetLeft = this.lastSnapshot?.viewportInsetLeft ?? 0;
    const insetRight = this.lastSnapshot?.viewportInsetRight ?? 0;
    const slots = computeSlots(ordered.length, width, insetLeft, insetRight);
    const bottomY = height + Math.round(height * 0.08);

    ordered.forEach((id, idx) => {
      const renderer = this.actors.get(id);
      if (renderer) renderer.setTargetPosition(slots[idx], bottomY, height);
    });
  }

  private tick(dtMs: number): void {
    const clamped = Math.min(dtMs, 100);
    if (this.bgFade < 1) {
      this.bgFade = Math.min(1, this.bgFade + clamped / 420);
      this.bgFront.alpha = this.bgFade;
      this.bgBack.alpha = 1 - this.bgFade;
      if (this.bgFade >= 1) this.bgBack.alpha = 0;
    }
    for (const renderer of this.actors.values()) {
      renderer.tick(clamped);
    }
    for (const exiting of this.exitingActors) {
      exiting.tick(clamped);
      if (exiting.isFadedOut?.()) {
        this.actorLayer.removeChild(exiting.view);
        exiting.destroy();
        this.exitingActors.delete(exiting);
      }
    }
  }

  destroy(): void {
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    for (const renderer of this.actors.values()) renderer.destroy();
    for (const exiting of this.exitingActors) exiting.destroy();
    this.actors.clear();
    this.exitingActors.clear();
    if (this.app) {
      const canvas = this.app.canvas;
      this.app.destroy(true, { children: true });
      canvas.remove();
      this.app = null;
    }
  }
}

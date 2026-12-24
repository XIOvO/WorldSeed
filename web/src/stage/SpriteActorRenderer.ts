import { Assets, Container, Sprite, type Texture } from "pixi.js";
import type { MouthSpec, ResolvedActorSprite } from "../types.ts";
import type { ActorRenderer } from "./types.ts";

const textureCache = new Map<string, Promise<Texture>>();

function loadTexture(url: string): Promise<Texture> {
  const existing = textureCache.get(url);
  if (existing) return existing;
  const promise = Assets.load<Texture>(url).catch(err => {
    textureCache.delete(url);
    throw err;
  });
  textureCache.set(url, promise);
  return promise;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.min(1, Math.max(0, t));
}

function blendColor(current: number, target: number, t: number): number {
  const cr = (current >> 16) & 0xff;
  const cg = (current >> 8) & 0xff;
  const cb = current & 0xff;
  const tr = (target >> 16) & 0xff;
  const tg = (target >> 8) & 0xff;
  const tb = target & 0xff;
  const r = Math.round(lerp(cr, tr, t));
  const g = Math.round(lerp(cg, tg, t));
  const b = Math.round(lerp(cb, tb, t));
  return (r << 16) | (g << 8) | b;
}

/**
 * Renders a static differential PNG actor with:
 * - smooth cross-fade on expression/pose/outfit swap
 * - pixel-accurate mouth-open patch animation (lip-sync) when MouthSpec is provided
 * - subtle breathing motion and speaker highlight/dimming
 */
export class SpriteActorRenderer implements ActorRenderer {
  readonly actorId: string;
  readonly view = new Container();

  private readonly rig = new Container();
  private readonly backSprite = new Sprite();
  private readonly frontSprite = new Sprite();
  private readonly mouthSprite = new Sprite();

  private currentKey: string | null = null;
  private loadToken = 0;
  private destroyed = false;

  private mouthSpec: MouthSpec | null = null;
  private mouthTextures: Texture[] = [];
  private speaking = false;
  private lipTimerMs = 0;
  private lipStep = 0;

  // Natural talking cycle: closed (-1), half (0), open (1), half (0), closed (-1), open (1)
  private static readonly LIP_PATTERN = [0, 1, 0, -1, 1, 0, -1];

  private targetX = 0;
  private targetBottomY = 0;
  private baseScale = 1;
  private spriteWidth = 750;
  private spriteHeight = 1200;
  private anchorX = 375;

  private targetTint = 0xffffff;
  private currentTint = 0xffffff;
  private targetScaleMul = 1;
  private currentScaleMul = 1;
  private targetAlpha = 1;
  private crossFadeAlpha = 1;
  private breathTime = Math.random() * Math.PI * 2;
  private positioned = false;
  private stageHeight = 720;

  constructor(actorId: string) {
    this.actorId = actorId;
    this.view.alpha = 0;
    this.backSprite.alpha = 0;
    this.mouthSprite.visible = false;

    this.rig.addChild(this.backSprite);
    this.rig.addChild(this.frontSprite);
    this.rig.addChild(this.mouthSprite);
    this.view.addChild(this.rig);
  }

  setSprite(sprite: ResolvedActorSprite | null): void {
    if (!sprite) {
      this.currentKey = null;
      this.mouthSpec = null;
      this.mouthTextures = [];
      this.mouthSprite.visible = false;
      this.targetAlpha = 0;
      return;
    }

    const key = `${sprite.baseUrl}|${sprite.mouth ? `${sprite.mouth.x},${sprite.mouth.y}` : "none"}`;
    if (key === this.currentKey) return;
    this.currentKey = key;
    this.targetAlpha = 1;

    const token = ++this.loadToken;
    const basePromise = loadTexture(sprite.baseUrl);
    const mouthPromises = sprite.mouth ? sprite.mouth.frames.map(f => loadTexture(f)) : [];

    Promise.all([basePromise, Promise.all(mouthPromises)])
      .then(([baseTex, mouthTexs]) => {
        if (this.destroyed || token !== this.loadToken) return;

        // Cross-fade only if swapping between same-size textures (e.g. expression change)
        const hadFront = this.frontSprite.texture && this.frontSprite.texture.width > 1;
        const sameSize =
          hadFront &&
          this.frontSprite.texture.width === baseTex.width &&
          this.frontSprite.texture.height === baseTex.height;

        if (sameSize) {
          this.backSprite.texture = this.frontSprite.texture;
          this.backSprite.alpha = 1;
          this.frontSprite.alpha = 0;
          this.crossFadeAlpha = 0;
        } else {
          this.backSprite.alpha = 0;
          this.frontSprite.alpha = 1;
          this.crossFadeAlpha = 1;
        }

        this.frontSprite.texture = baseTex;
        this.spriteWidth = sprite.width ?? baseTex.width;
        this.spriteHeight = sprite.height ?? baseTex.height;
        // Center horizontally around the mouth when available so asymmetric full-body canvases align naturally.
        const mouthHalfW = mouthTexs[0] ? mouthTexs[0].width / 2 : 30;
        this.anchorX = sprite.mouth ? sprite.mouth.x + mouthHalfW : this.spriteWidth / 2;

        this.mouthSpec = sprite.mouth ?? null;
        this.mouthTextures = mouthTexs;
        if (this.mouthSpec && mouthTexs.length > 0) {
          this.mouthSprite.position.set(this.mouthSpec.x, this.mouthSpec.y);
          this.mouthSprite.texture = mouthTexs[0];
        } else {
          this.mouthSprite.visible = false;
        }

        this.recomputeLayout();
        this.applyLipFrame();
      })
      .catch(() => {
        // Ignore transient texture load errors; keep previous sprite visible.
      });
  }

  setTargetPosition(x: number, bottomY: number, stageHeight: number, immediate = false): void {
    this.targetX = x;
    this.targetBottomY = bottomY;
    this.stageHeight = stageHeight;
    this.recomputeLayout();
    if (immediate || !this.positioned) {
      this.view.x = x;
      this.view.y = bottomY;
      this.positioned = true;
    }
  }

  setHighlighted(highlighted: boolean, dimmed: boolean): void {
    if (highlighted) {
      this.targetTint = 0xffffff;
      this.targetScaleMul = 1.025;
      this.view.zIndex = 2;
    } else if (dimmed) {
      this.targetTint = 0xa9b3c4;
      this.targetScaleMul = 0.975;
      this.view.zIndex = 1;
    } else {
      this.targetTint = 0xffffff;
      this.targetScaleMul = 1;
      this.view.zIndex = 1;
    }
  }

  setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    this.lipTimerMs = 0;
    this.lipStep = 0;
    this.applyLipFrame();
  }

  private recomputeLayout(): void {
    const desiredHeight = Math.max(460, this.stageHeight * 0.96);
    this.baseScale = desiredHeight / Math.max(1, this.spriteHeight);
    this.rig.pivot.set(this.anchorX, this.spriteHeight);
  }

  private applyLipFrame(): void {
    if (!this.speaking || !this.mouthSpec || this.mouthTextures.length === 0) {
      this.mouthSprite.visible = false;
      return;
    }
    const patternIdx = SpriteActorRenderer.LIP_PATTERN[this.lipStep % SpriteActorRenderer.LIP_PATTERN.length];
    if (patternIdx < 0) {
      this.mouthSprite.visible = false;
      return;
    }
    const tex = this.mouthTextures[Math.min(patternIdx, this.mouthTextures.length - 1)];
    if (tex) {
      this.mouthSprite.texture = tex;
      this.mouthSprite.visible = true;
    }
  }

  fadeOut(): void {
    this.targetAlpha = 0;
    this.setSpeaking(false);
  }

  isFadedOut(): boolean {
    return this.targetAlpha === 0 && this.view.alpha <= 0.02;
  }

  tick(dtMs: number): void {
    const smooth = 1 - Math.exp(-dtMs / 140);

    // Position & fade
    this.view.x = lerp(this.view.x, this.targetX, smooth);
    this.view.y = lerp(this.view.y, this.targetBottomY, smooth);
    this.view.alpha = lerp(this.view.alpha, this.targetAlpha, smooth);

    // Cross-fade expression
    if (this.crossFadeAlpha < 1) {
      this.crossFadeAlpha = Math.min(1, this.crossFadeAlpha + dtMs / 160);
      this.frontSprite.alpha = this.crossFadeAlpha;
      this.backSprite.alpha = 1 - this.crossFadeAlpha;
      if (this.crossFadeAlpha >= 1) this.backSprite.alpha = 0;
    }

    // Highlight tint & scale
    this.currentScaleMul = lerp(this.currentScaleMul, this.targetScaleMul, smooth);
    const scale = this.baseScale * this.currentScaleMul;
    this.rig.scale.set(scale, scale);

    if (this.currentTint !== this.targetTint) {
      this.currentTint = blendColor(this.currentTint, this.targetTint, smooth);
      this.frontSprite.tint = this.currentTint;
      this.backSprite.tint = this.currentTint;
      this.mouthSprite.tint = this.currentTint;
    }

    // Subtle breathing motion (slightly livelier when speaking)
    this.breathTime += (dtMs / 1000) * (this.speaking ? 2.4 : 1.35);
    this.rig.y = Math.sin(this.breathTime) * (this.speaking ? 3.2 : 1.8);

    // Lip-sync cycling
    if (this.speaking && this.mouthSpec && this.mouthTextures.length > 0) {
      this.lipTimerMs += dtMs;
      const interval = this.mouthSpec.intervalMs || 140;
      if (this.lipTimerMs >= interval) {
        this.lipTimerMs -= interval;
        this.lipStep += 1;
        this.applyLipFrame();
      }
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.loadToken += 1;
    this.view.destroy({ children: true });
  }
}

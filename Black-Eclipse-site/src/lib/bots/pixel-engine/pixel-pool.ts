// ── Shared 3D Multi-Plane HD Pixel Pool ──────────────────────────────────────
// Drives ALL live HD Pixel avatars from a SINGLE `requestAnimationFrame` loop.
// Combines Live2D-style 8-plane Z-depth parallax with Visi-grade 90Hz
// sub-stepped harmonic spring physics (`pixel-physics.ts`):
//   Z0: volumetric mood aura
//   Z1: torso/shoulders (grounded anchor)
//   Z2: back hair (tucks behind face opposite to yaw)
//   Z3: face base (foreshortened 3D turn + dynamic cursor key light)
//   Z4: eyes (saccade-lead gaze + asymmetric blink + wink)
//   Z5: independent L/R brows, parallax nose (strongest 3D cue), lip-sync mouth
//   Z6: front hair & accessories (underdamped secondary spring bounce!)
//   Z7: eyewear (furthest parallax + dynamic normal-mapped glint) & custom paint
//   FX: crisp hi-bit mood particles (sparks, thought dots, confetti, rain)

import type { PixelSpec } from '../pixel';
import type { GhostMood } from '../ghost-mood';
import {
  getHdPortraitBundle,
  HD_FULL_RECT,
  HD_HEAD_CROP_RECT,
  type HdPortraitBundle,
} from './pixel-hd-composer';
import { PIXEL_MOOD_TARGETS, type PixelEmote } from './pixel-mood-params';
import {
  clamp,
  createPixelRigState,
  stepPixelRig,
  triggerRigEmote,
  triggerRigPoke,
  type PixelRigState,
} from './pixel-physics';

export interface PixelInstanceOptions {
  spec: PixelSpec;
  mood: GhostMood;
  size: number;
  crop: 'auto' | 'full' | 'head';
  hovered: boolean;
  listening?: boolean;
  followPointer: boolean;
  still: boolean;
}

export interface PixelHandle {
  update: (next: PixelInstanceOptions) => void;
  poke: () => 'poke' | 'dizzy';
  emote: (emote: PixelEmote) => void;
  setDrag: (dx: number, dy: number) => void;
  destroy: () => void;
}

const HEAD_CROP_BELOW = 44;

function animationsDisabled(): boolean {
  if (typeof window === 'undefined') return true;
  if (document.documentElement.dataset.animations === 'off') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

interface PixelEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  opts: PixelInstanceOptions;
  bundle: HdPortraitBundle | null;
  rig: PixelRigState;
  visible: boolean;
  io?: IntersectionObserver;
}

class SharedPixelEngine {
  private entries = new Set<PixelEntry>();
  private raf = 0;
  private lastTs = 0;
  private pointerX = 0;
  private pointerY = 0;
  private hasPointer = false;
  private pointerBound = false;

  private bindPointer(): void {
    if (this.pointerBound || typeof window === 'undefined') return;
    this.pointerBound = true;
    window.addEventListener(
      'pointermove',
      (e) => {
        this.pointerX = e.clientX;
        this.pointerY = e.clientY;
        this.hasPointer = true;
      },
      { passive: true },
    );
  }

  register(canvas: HTMLCanvasElement, opts: PixelInstanceOptions): PixelHandle | null {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    this.bindPointer();

    const entry: PixelEntry = {
      canvas,
      ctx,
      opts,
      bundle: getHdPortraitBundle(opts.spec),
      rig: createPixelRigState(opts.mood),
      visible: true,
    };

    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver(
        (items) => {
          entry.visible = items[0]?.isIntersecting ?? true;
          if (entry.visible) this.ensureRunning();
        },
        { rootMargin: '96px' },
      );
      io.observe(canvas);
      entry.io = io;
    }

    this.resizeCanvas(entry);
    this.entries.add(entry);
    this.drawEntry(entry, 0, animationsDisabled() || opts.still);
    this.ensureRunning();

    return {
      update: (next) => {
        const sizeChanged = next.size !== entry.opts.size;
        entry.opts = next;
        entry.bundle = getHdPortraitBundle(next.spec);
        if (sizeChanged) this.resizeCanvas(entry);
        if (animationsDisabled() || next.still) {
          this.drawEntry(entry, 0, true);
        } else {
          this.ensureRunning();
        }
      },
      poke: () => {
        const result = triggerRigPoke(entry.rig);
        this.ensureRunning();
        return result;
      },
      emote: (emote) => {
        triggerRigEmote(entry.rig, emote, entry.opts.spec.likenessId);
        this.ensureRunning();
      },
      setDrag: (dx, dy) => {
        entry.rig.dragX = clamp(dx, -1, 1);
        entry.rig.dragY = clamp(dy, -1, 1);
        this.ensureRunning();
      },
      destroy: () => {
        entry.io?.disconnect();
        this.entries.delete(entry);
        if (this.entries.size === 0 && this.raf) {
          cancelAnimationFrame(this.raf);
          this.raf = 0;
        }
      },
    };
  }

  private resizeCanvas(entry: PixelEntry): void {
    const dpr = typeof window !== 'undefined' ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 2;
    const target = clamp(Math.round(entry.opts.size * dpr), 128, 512);
    if (entry.canvas.width !== target || entry.canvas.height !== target) {
      entry.canvas.width = target;
      entry.canvas.height = target;
    }
  }

  private ensureRunning(): void {
    if (this.raf || this.entries.size === 0 || typeof requestAnimationFrame === 'undefined') return;
    this.lastTs = performance.now();
    const tick = (ts: number) => {
      this.raf = 0;
      const dt = clamp((ts - this.lastTs) / 1000, 0.001, 0.05);
      this.lastTs = ts;
      const disabled = animationsDisabled();

      let anyLive = false;
      for (const entry of this.entries) {
        if (!entry.visible || !entry.bundle) continue;
        const frozen = disabled || entry.opts.still;
        this.drawEntry(entry, dt, frozen);
        if (!frozen) anyLive = true;
      }
      if (anyLive && this.entries.size > 0) {
        this.raf = requestAnimationFrame(tick);
      }
    };
    this.raf = requestAnimationFrame(tick);
  }

  private drawEntry(entry: PixelEntry, dt: number, frozen: boolean): void {
    const { ctx, canvas, bundle, opts, rig } = entry;
    if (!bundle) return;
    const W = canvas.width;
    const H = canvas.height;
    const headOnly = opts.crop === 'head' || (opts.crop === 'auto' && opts.size < HEAD_CROP_BELOW);
    const src = headOnly ? HD_HEAD_CROP_RECT : HD_FULL_RECT;
    const px = W / src.w; // rendered size of one 128×128 logical pixel

    ctx.clearRect(0, 0, W, H);

    if (frozen) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(bundle.flat, src.x, src.y, src.w, src.h, 0, 0, W, H);
      return;
    }

    // Compute normalized pointer offset (-1..1) relative to this avatar.
    let ptrX = 0;
    let ptrY = 0;
    if (opts.followPointer && this.hasPointer) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.45;
        const reach = Math.max(rect.width, rect.height, 220) * 0.9;
        ptrX = clamp((this.pointerX - cx) / reach, -1, 1);
        ptrY = clamp((this.pointerY - cy) / reach, -1, 1);
      }
    }

    stepPixelRig(rig, {
      dt,
      mood: opts.mood,
      motionStyle: opts.spec.motionStyle,
      hovered: opts.hovered,
      listening: Boolean(opts.listening),
      pointerX: ptrX,
      pointerY: ptrY,
      hasEyewear: bundle.hasEyewear,
      likenessId: opts.spec.likenessId,
    });

    const moodTarget = PIXEL_MOOD_TARGETS[opts.mood];

    // ── Z0: Volumetric Mood Aura & Hover Halo ───────────────────────────────
    if (opts.mood !== 'idle' || rig.hoverAmt > 0.04 || rig.listeningAmt > 0.08) {
      const grad = ctx.createRadialGradient(
        W * (0.5 + rig.yaw * 0.08),
        H * (0.46 + rig.pitch * 0.06),
        W * 0.08,
        W * 0.5,
        H * 0.5,
        W * 0.52,
      );
      grad.addColorStop(0, moodTarget.aura);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }

    const yaw = rig.yaw;
    const pitch = rig.pitch;
    const stretch = Math.exp(0.11 * rig.pop);
    const bodyScaleX = (1 + rig.lean * 0.55) / Math.sqrt(stretch);
    const bodyScaleY = (1 + rig.lean * 0.55) * stretch;
    const liftPx = -rig.lift * 46 * px;

    ctx.save();
    ctx.translate(W * 0.5, H);
    ctx.scale(bodyScaleX, bodyScaleY);
    ctx.translate(-W * 0.5, -H + liftPx);
    ctx.imageSmoothingEnabled = false;

    // ── Z1: Torso & Shoulders (grounded, only 15% of yaw) ───────────────────
    ctx.drawImage(bundle.torso, src.x, src.y, src.w, src.h, yaw * 1.1 * px, pitch * 0.5 * px, W, H);

    // ── Head 3D Pivot Transform (true yaw/pitch/roll + foreshortening) ──────
    const pivotX = W * 0.5;
    const pivotY = H * (headOnly ? 0.85 : 0.72);
    const headScaleX = Math.max(0.84, Math.cos(yaw * 0.34));
    const headScaleY = 1 - Math.abs(pitch) * 0.05;

    ctx.save();
    ctx.translate(pivotX + yaw * 2.2 * px, pivotY + pitch * 1.6 * px);
    ctx.rotate(rig.roll + rig.wobble * 0.04);
    ctx.scale(headScaleX, headScaleY);
    ctx.translate(-pivotX, -pivotY);

    // ── Z2: Back Hair (shifts OPPOSITE to yaw so it tucks behind head!) ────
    ctx.drawImage(
      bundle.hairBack,
      src.x, src.y, src.w, src.h,
      -rig.hairLagX * 3.6 * px,
      -rig.hairLagY * 1.8 * px,
      W, H,
    );

    // ── Z3: Face Base ───────────────────────────────────────────────────────
    ctx.drawImage(bundle.face, src.x, src.y, src.w, src.h, 0, 0, W, H);

    // Dynamic subtle directional key-light wash across rotated face normal
    if (Math.abs(yaw) > 0.06 || rig.hoverAmt > 0.1) {
      const lx = (64 + yaw * 22 - src.x) * px;
      const ly = (48 + pitch * 14 - src.y) * px;
      const light = ctx.createRadialGradient(lx, ly, 4 * px, lx, ly, 36 * px);
      light.addColorStop(0, `rgba(255,255,255,${(0.06 + rig.hoverAmt * 0.06).toFixed(3)})`);
      light.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // ── Z4: Eyes (saccade-lead gaze + asymmetric blink + wink!) ─────────────
    const eyeOffX = (rig.gazeX * 2.4 + yaw * 1.8) * px;
    const eyeOffY = (rig.gazeY * 1.8 + pitch * 1.2) * px;
    const eyeCY = (49 - src.y) * px;
    const eyeOpenL = clamp(rig.lidOpen, 0.08, 1.2);
    const eyeOpenR = clamp(rig.lidOpen * (1 - rig.winkR), 0.08, 1.2);

    // Left half of eyes
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W * 0.5, H);
    ctx.clip();
    ctx.translate(eyeOffX, eyeCY + eyeOffY);
    ctx.scale(1, Math.min(1, eyeOpenL) * rig.eyeScale);
    ctx.translate(0, -eyeCY);
    ctx.drawImage(bundle.eyes, src.x, src.y, src.w, src.h, 0, 0, W, H);
    ctx.restore();

    // Right half of eyes (independent wink!)
    ctx.save();
    ctx.beginPath();
    ctx.rect(W * 0.5, 0, W * 0.5, H);
    ctx.clip();
    ctx.translate(eyeOffX, eyeCY + eyeOffY);
    ctx.scale(1, Math.min(1, eyeOpenR) * rig.eyeScale);
    ctx.translate(0, -eyeCY);
    ctx.drawImage(bundle.eyes, src.x, src.y, src.w, src.h, 0, 0, W, H);
    ctx.restore();

    // ── Z5: Independent L/R Brows (skeptic raises!) ─────────────────────────
    const browX = yaw * 2.1 * px;
    ctx.drawImage(bundle.browL, src.x, src.y, src.w, src.h, browX, (rig.browL + pitch * 1.0) * px, W, H);
    ctx.drawImage(bundle.browR, src.x, src.y, src.w, src.h, browX, (rig.browR + pitch * 1.0) * px, W, H);

    // ── Z5: Nose (strongest 3D parallax cue!) ───────────────────────────────
    ctx.drawImage(
      bundle.nose,
      src.x, src.y, src.w, src.h,
      yaw * 3.4 * px,
      pitch * 1.8 * px,
      W, H,
    );

    // ── Z5: Mouth (multi-cadence lip-sync speaking loop) ────────────────────
    const mouthX = yaw * 2.3 * px;
    const mouthY = pitch * 1.3 * px;
    const talkWave = opts.mood === 'speaking' ? Math.abs(Math.sin(rig.clock * 14.5)) : 0;
    if (opts.mood === 'speaking' && talkWave > 0.22) {
      const mouthCY = (72 - src.y) * px;
      ctx.save();
      ctx.translate(mouthX, mouthCY + mouthY);
      ctx.scale(0.95 + talkWave * 0.14, 0.9 + talkWave * 0.62);
      ctx.translate(0, -mouthCY);
      ctx.drawImage(bundle.mouth, src.x, src.y, src.w, src.h, 0, 0, W, H);
      ctx.restore();
    } else {
      ctx.drawImage(bundle.mouth, src.x, src.y, src.w, src.h, mouthX, mouthY, W, H);
    }

    // ── Z6: Front Accessories & Front Hair (underdamped bounce lag!) ────────
    const hairX = rig.hairLagX * 2.6 * px;
    const hairY = rig.hairLagY * 1.4 * px;
    ctx.drawImage(bundle.frontAcc, src.x, src.y, src.w, src.h, yaw * 1.6 * px, pitch * 0.8 * px, W, H);
    ctx.drawImage(bundle.hairFront, src.x, src.y, src.w, src.h, hairX, hairY, W, H);

    // ── Z7: Eyewear (furthest parallax + dynamic lens glint!) ───────────────
    const glassX = rig.glassLagX * 4.1 * px;
    const glassY = pitch * 1.9 * px;
    if (bundle.hasEyewear) {
      ctx.drawImage(bundle.eyewear, src.x, src.y, src.w, src.h, glassX, glassY, W, H);
      if (rig.glintStart >= 0) {
        const gt = clamp((rig.clock - rig.glintStart) / 0.56, 0, 1);
        const gx = (32 + gt * 66 - src.x) * px + glassX;
        const gy = (43 - src.y) * px + glassY;
        const gw = 10 * px;
        const gh = 15 * px;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
        ctx.beginPath();
        ctx.moveTo(gx, gy + gh);
        ctx.lineTo(gx + gw * 0.55, gy);
        ctx.lineTo(gx + gw, gy);
        ctx.lineTo(gx + gw * 0.45, gy + gh);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // ── Z7: Custom Freehand Overlay ─────────────────────────────────────────
    ctx.drawImage(bundle.overlay, src.x, src.y, src.w, src.h, yaw * 1.8 * px, pitch * 1.0 * px, W, H);

    ctx.restore(); // end head pivot
    ctx.restore(); // end body squash/lift

    // ── FX: Crisp Hi-Bit Mood & Emote Particles ─────────────────────────────
    if (rig.particles.length > 0) {
      for (const p of rig.particles) {
        const alpha = 1 - p.life / p.maxLife;
        if (alpha <= 0.02) continue;
        const s = Math.max(2, Math.round(p.size * px * 0.85));
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = p.color;
        ctx.fillRect(Math.round(p.x * W - s * 0.5), Math.round(p.y * H - s * 0.5), s, s);
      }
      ctx.globalAlpha = 1;
    }
  }
}

let singleton: SharedPixelEngine | null = null;

function engine(): SharedPixelEngine {
  if (!singleton) singleton = new SharedPixelEngine();
  return singleton;
}

export function registerPixelAvatar(
  canvas: HTMLCanvasElement,
  opts: PixelInstanceOptions,
): PixelHandle | null {
  return engine().register(canvas, opts);
}

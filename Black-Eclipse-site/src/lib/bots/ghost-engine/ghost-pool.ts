// ── Shared HD 3D WebGL Ghost Pool (v4) ───────────────────────────────────────
// Single offscreen WebGL context shared by ALL live GhostAvatar canvases:
//  - True 3D ray-marched rotation (yaw, pitch, roll) via turnMatrix
//  - visi-style CAT attention & 3-tier cascading springs (eyes -> head -> body)
//  - Real 3D PAD resting mood blending (pleasure, arousal, dominance)
//  - Multi-beat Accent engine + liquid aurora follow-through slosh
//  - 3-layer speech babble cadence (syllable / word / phrase)
//  - Fun interactions: petting crown rub, rapid-poke combos (dizzy spin!),
//    mochi drag-stretch, idle sleepy micro-life, and optional targetRef gaze

import { resolveGhostTuning, type GhostGesture, type GhostSpec } from '../ghost';
import type { GhostMood } from '../ghost-mood';
import { createAccentState, stepGhostAccents, triggerGhostAccent, type GhostAccentState } from './ghost-accents';
import { createGhostMind, stepGhostMind, type GhostMind } from './ghost-attention';
import { GHOST_FRAGMENT, GHOST_VERTEX } from './ghost-shader';
import { GHOST_MOOD_TARGETS, padBlend, resolveGhostRamp } from './mood-params';

export interface GhostInstanceOptions {
  spec: GhostSpec;
  mood: GhostMood;
  size: number;
  hovered: boolean;
  followPointer: boolean;
  still: boolean;
  targetEl?: Element | null;
}

export interface GhostHandle {
  update: (next: GhostInstanceOptions) => void;
  poke: () => void;
  pet: () => void;
  setDrag: (dx: number, dy: number) => void;
  accent: (kind: GhostGesture) => void;
  destroy: () => void;
}

function sprung(
  value: number,
  speed: number,
  target: number,
  w: number,
  damping: number,
  dt: number,
): [number, number] {
  const nextSpeed = (speed + w * w * (target - value) * dt) / (1 + 2 * damping * w * dt);
  return [value + nextSpeed * dt, nextSpeed];
}

const approach = (from: number, to: number, dt: number, rate: number) =>
  to + (from - to) * Math.exp(-dt * rate);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const EYE_KEYS: ReadonlySet<string> = new Set([
  'eyeWide', 'eyeTall', 'eyeSize', 'eyeTilt', 'uneven',
  'lidTop', 'lidTopLean', 'lidBottom', 'lidBottomLean', 'gazeX', 'gazeY',
]);
const SHAPE_KEYS: ReadonlySet<string> = new Set(['wide', 'tall', 'lift', 'tilt', 'lean']);

const NUM_KEYS = [
  'eyeWide', 'eyeTall', 'eyeSize', 'eyeTilt', 'uneven',
  'lidTop', 'lidTopLean', 'lidBottom', 'lidBottomLean', 'glow',
  'gazeX', 'gazeY', 'wide', 'tall', 'lift', 'tilt', 'lean',
  'flowX', 'flowY', 'swirl', 'fur', 'ball', 'bounce', 'dart', 'tremble',
] as const;

interface GhostEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  opts: GhostInstanceOptions;
  lastMood: GhostMood;
  visible: boolean;
  clock: number;
  flowedX: number;
  flowedY: number;
  flowedSwirl: number;
  pop: number;
  popV: number;
  wobble: number;
  wobbleV: number;
  spin: number;
  hoverAmt: number;
  nextBlink: number;
  blinkUntil: number;
  open: number;
  sproutMode: number;
  sprout: number;
  crown: [number, number, number];
  mid: [number, number, number];
  hem: [number, number, number];
  crownV: [number, number, number];
  midV: [number, number, number];
  hemV: [number, number, number];
  nums: Record<string, number>;
  vs: Record<string, number>;
  mind: GhostMind;
  accents: GhostAccentState;
  dragX: number;
  dragY: number;
  dragTargetX: number;
  dragTargetY: number;
  pokeTimes: number[];
  io?: IntersectionObserver;
}

class SharedGhostEngine {
  private offscreen: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private entries = new Set<GhostEntry>();
  private raf = 0;
  private lastNow = 0;
  private pointer: { x: number; y: number } | null = null;
  private failed = false;

  private ensureGl(): boolean {
    if (this.failed) return false;
    if (this.gl && this.prog && this.offscreen) return true;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const gl = canvas.getContext('webgl', {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
      });
      if (!gl) {
        this.failed = true;
        return false;
      }
      const compile = (type: number, src: string) => {
        const s = gl.createShader(type);
        if (!s) throw new Error('shader');
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
          throw new Error(gl.getShaderInfoLog(s) || 'compile error');
        }
        return s;
      };
      const vs = compile(gl.VERTEX_SHADER, GHOST_VERTEX);
      const fs = compile(gl.FRAGMENT_SHADER, GHOST_FRAGMENT);
      const prog = gl.createProgram();
      if (!prog) throw new Error('program');
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(prog) || 'link error');
      }
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const posLoc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      gl.clearColor(0, 0, 0, 0);

      const names = [
        'uRes', 'uClock', 'uVariant', 'uEyeStyle', 'uMouth', 'uAccessory', 'uPattern',
        'uCrown', 'uMid', 'uHem', 'uFlowed', 'uFlow', 'uFur',
        'uWide', 'uTall', 'uLift', 'uTurn', 'uZoom', 'uSway', 'uGaze', 'uOpen',
        'uEyeForm', 'uUneven', 'uLids', 'uGlow', 'uBall', 'uWobble', 'uSpin',
        'uSproutMode', 'uSprout', 'uHover', 'uShapeTune', 'uEyeTune', 'uColorTune',
        'uAuroraTune', 'uFX', 'uDrag',
      ];
      for (const n of names) {
        this.u[n] = gl.getUniformLocation(prog, n);
      }

      this.offscreen = canvas;
      this.gl = gl;
      this.prog = prog;

      window.addEventListener('pointermove', this.onPointerMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', this.onPointerLeave);
      window.addEventListener('blur', this.onPointerLeave);
      return true;
    } catch {
      this.failed = true;
      return false;
    }
  }

  private onPointerMove = (e: PointerEvent) => {
    this.pointer = { x: e.clientX, y: e.clientY };
  };

  private onPointerLeave = () => {
    this.pointer = null;
  };

  private startLoop() {
    if (this.raf) return;
    this.lastNow = 0;
    this.raf = requestAnimationFrame(this.tick);
  }

  private stopLoopIfEmpty() {
    if (this.entries.size === 0 && this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private getSeenVec(entry: GhostEntry): { x: number; y: number } | null {
    const rect = entry.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.45;
    const reach = Math.max(rect.width, rect.height, 240) * 0.9;

    const el = entry.opts.targetEl;
    if (el && el.isConnected) {
      const tr = el.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0) {
        return {
          x: clamp((tr.left + tr.width * 0.5 - cx) / reach, -1, 1),
          y: clamp((cy - (tr.top + tr.height * 0.5)) / reach, -1, 1),
        };
      }
    }
    if (!this.pointer) return null;
    return {
      x: clamp((this.pointer.x - cx) / reach, -1, 1),
      y: clamp((cy - this.pointer.y) / reach, -1, 1),
    };
  }

  private renderEntry(entry: GhostEntry, dt: number) {
    const gl = this.gl!;
    const off = this.offscreen!;
    const { opts } = entry;
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
    const targetRes = Math.min(512, Math.max(128, Math.round(opts.size * dpr)));
    if (entry.canvas.width !== targetRes || entry.canvas.height !== targetRes) {
      entry.canvas.width = targetRes;
      entry.canvas.height = targetRes;
    }
    if (off.width !== targetRes || off.height !== targetRes) {
      off.width = targetRes;
      off.height = targetRes;
    }
    gl.viewport(0, 0, targetRes, targetRes);

    const tune = resolveGhostTuning(opts.spec.tuning);
    const effectiveMood: GhostMood = opts.mood === 'working' && !tune.orbWhileWorking ? 'thinking' : opts.mood;
    const target = GHOST_MOOD_TARGETS[effectiveMood];
    const pad = padBlend(tune.pleasure, tune.arousal, tune.dominance);
    const ramp = resolveGhostRamp(
      effectiveMood,
      opts.spec.bodyColor,
      opts.spec.accentColor,
      opts.spec.midColor,
      {
        saturation: tune.saturation,
        hueShift: tune.hueShift,
        tintColor: tune.tintColor,
        tintStrength: tune.tintStrength,
      },
    );
    if (target.sproutMode > 0) entry.sproutMode = target.sproutMode;

    // Blend PAD resting mood cleanly into idle targets!
    const isIdle = effectiveMood === 'idle';
    const moodVal = (k: (typeof NUM_KEYS)[number]): number => {
      const base = target[k];
      if (!isIdle) return base;
      if (k === 'eyeSize') return base * pad.eyeSize;
      if (k === 'lidTop') return Math.min(base, pad.lidTop);
      if (k === 'lidTopLean') return pad.lidTopLean;
      if (k === 'lidBottom') return Math.min(base, pad.lidBottom);
      if (k === 'lidBottomLean') return pad.lidBottomLean;
      if (k === 'tilt') return base + pad.tilt;
      if (k === 'bounce') return Math.max(base, pad.bounce);
      return base;
    };

    if (opts.still) {
      entry.crown = [...ramp.crown];
      entry.mid = [...ramp.mid];
      entry.hem = [...ramp.hem];
      for (const k of NUM_KEYS) entry.nums[k] = moodVal(k);
      entry.sprout = target.sproutAmount;
      entry.open = 1;
      entry.pop = 0;
      entry.wobble = 0;
      entry.hoverAmt = opts.hovered ? 1 : 0;
    } else {
      entry.clock += dt;
      entry.hoverAmt = approach(entry.hoverAmt, opts.hovered ? 1 : 0, dt, 9.0);
      entry.dragX = approach(entry.dragX, entry.dragTargetX, dt, 10.0);
      entry.dragY = approach(entry.dragY, entry.dragTargetY, dt, 10.0);

      // 3-tier cascading attention springs (eyes -> 3D head -> trailing skirt)
      const wokeUp = stepGhostMind(
        entry.mind,
        this.getSeenVec(entry),
        dt,
        opts.followPointer && tune.followPointer,
      );
      if (wokeUp) {
        triggerGhostAccent(entry.accents, 'up-nod');
      }

      const steps = Math.max(1, Math.ceil(dt * 90));
      const h = dt / steps;
      const baseW = 4.74 / 0.54;

      for (let i = 0; i < steps; i += 1) {
        for (const k of NUM_KEYS) {
          const w = baseW * (EYE_KEYS.has(k) ? 1.5 : SHAPE_KEYS.has(k) ? 1.15 : 1.0);
          const damping = SHAPE_KEYS.has(k) ? 0.66 : 1.0;
          const [nv, ns] = sprung(entry.nums[k], entry.vs[k] ?? 0, moodVal(k), w, damping, h);
          entry.nums[k] = nv;
          entry.vs[k] = ns;
        }
        const [nsprout, nsproutV] = sprung(entry.sprout, entry.vs.sprout ?? 0, target.sproutAmount, baseW * 1.1, 0.72, h);
        entry.sprout = Math.max(0, nsprout);
        entry.vs.sprout = nsproutV;

        for (let c = 0; c < 3; c += 1) {
          const cw = baseW * 0.85;
          [entry.crown[c], entry.crownV[c]] = sprung(entry.crown[c], entry.crownV[c], ramp.crown[c], cw, 1.0, h);
          [entry.mid[c], entry.midV[c]] = sprung(entry.mid[c], entry.midV[c], ramp.mid[c], cw, 1.0, h);
          [entry.hem[c], entry.hemV[c]] = sprung(entry.hem[c], entry.hemV[c], ramp.hem[c], cw, 1.0, h);
        }

        [entry.pop, entry.popV] = sprung(entry.pop, entry.popV, 0, 2 * Math.PI * 3.1, 0.3, h);
        const orbKick = (entry.vs.ball ?? 0) * 0.42;
        [entry.wobble, entry.wobbleV] = sprung(entry.wobble, entry.wobbleV, orbKick, 2 * Math.PI * 2.2, 0.22, h);
      }

      if (entry.nums.ball > 0.04) entry.spin += dt * 1.25;

      // Blinking (faster close, slower open)
      if (entry.clock >= entry.nextBlink) {
        entry.blinkUntil = entry.clock + 0.11;
        entry.nextBlink = entry.clock + 2.4 + Math.random() * 3.4;
      }
      const targetOpen = entry.clock < entry.blinkUntil ? 0 : 1;
      entry.open = approach(entry.open, targetOpen, dt, targetOpen < entry.open ? 30 : 12);
    }

    const c = entry.clock;
    const hBoost = entry.hoverAmt;
    const acc = stepGhostAccents(
      entry.accents,
      opts.still ? 0 : dt,
      c,
      effectiveMood === 'speaking',
      entry.mind.head.x,
      entry.mind.head.y,
    );

    const padFlow = isIdle ? pad.flowMul : 1.0;
    const padFloat = isIdle ? pad.floatMul : 1.0;
    const hoverSpeed = (1 + 0.85 * hBoost) * tune.flowSpeed * padFlow;
    if (!opts.still) {
      entry.flowedX = acc.sloshX;
      entry.flowedY = acc.sloshY;
      entry.flowedSwirl += dt * (entry.nums.swirl * 1.15 + acc.speechFlow) * hoverSpeed;
    }

    const fs = tune.floatSpeed * padFloat;
    const fh = tune.floatHeight;
    const breathe = opts.still ? 0 : Math.sin(c * (2.4 * fs + 1.3 * hBoost)) * (0.030 * fh + 0.016 * hBoost);
    const idleSway = opts.still ? 0 : Math.sin(c * (1.4 * fs + 0.8 * hBoost)) * (0.016 * fh + 0.01 * hBoost);
    const idleTilt = opts.still ? 0 : Math.sin(c * (1.4 * fs + 0.8 * hBoost) + 0.7) * (0.06 * fh + 0.05 * hBoost);
    const idleGlanceX = opts.still ? 0 : Math.sin(c * 0.9) * Math.tanh(2.4 * Math.sin(c * 0.45)) * 0.2;
    const idleGlanceY = opts.still ? 0 : Math.cos(c * 0.68) * 0.08;
    const bounce = opts.still ? 0 : entry.nums.bounce * Math.abs(Math.sin(c * 5.2));
    const tremble = opts.still ? 0 : entry.nums.tremble * Math.sin(c * 38) * 0.012;
    const dart = opts.still ? 0 : entry.nums.dart * Math.tanh(4.5 * Math.sin(c * 2.2));
    const dizzyShake = entry.accents.dizzy > 0.05 ? Math.sin(c * 14.0) * 0.22 * entry.accents.dizzy : 0;
    const stretch = Math.exp(0.14 * (entry.pop + acc.pop) + 0.045 * bounce + 0.035 * hBoost * Math.sin(c * 7.0));

    // True 3D yaw, pitch, roll (yaw turns ±34°, pitch ±22°!)
    const yaw = entry.mind.head.x * 0.58 + acc.yaw + entry.dragX * 0.35;
    const pitch = entry.mind.head.y * 0.38 + acc.pitch + entry.dragY * 0.25;
    const roll = entry.nums.tilt + entry.mind.tilt + idleTilt + acc.roll + dizzyShake;
    const rightOpen = acc.wink ? 0.08 : entry.open;

    const u = this.u;
    const flowMag = Math.hypot(entry.nums.flowX, entry.nums.flowY) || 1;
    gl.uniform2f(u.uRes, targetRes, targetRes);
    gl.uniform1f(u.uClock, c);
    gl.uniform1f(u.uVariant, opts.spec.variant);
    gl.uniform1f(u.uEyeStyle, opts.spec.eyes);
    gl.uniform1f(u.uMouth, opts.spec.mouth);
    gl.uniform1f(u.uAccessory, opts.spec.accessory);
    gl.uniform1f(u.uPattern, opts.spec.pattern);
    gl.uniform3f(u.uCrown, entry.crown[0], entry.crown[1], entry.crown[2]);
    gl.uniform3f(u.uMid, entry.mid[0], entry.mid[1], entry.mid[2]);
    gl.uniform3f(u.uHem, entry.hem[0], entry.hem[1], entry.hem[2]);
    gl.uniform3f(u.uFlowed, entry.flowedX, entry.flowedY, entry.flowedSwirl);
    gl.uniform3f(u.uFlow, entry.nums.flowX / flowMag, entry.nums.flowY / flowMag, entry.nums.swirl);
    gl.uniform1f(u.uFur, entry.nums.fur * tune.spikiness);
    gl.uniform1f(u.uWide, (entry.nums.wide * tune.widthScale) / Math.sqrt(stretch));
    gl.uniform1f(u.uTall, entry.nums.tall * tune.heightScale * stretch);
    gl.uniform1f(u.uLift, entry.nums.lift + breathe + 0.024 * bounce + 0.015 * entry.pop + 0.022 * hBoost + acc.lift);
    gl.uniform3f(u.uTurn, yaw, pitch, roll);
    gl.uniform1f(u.uZoom, 1.0 + entry.nums.lean + 0.06 * hBoost + entry.mind.interest * 0.08);
    gl.uniform1f(u.uSway, entry.mind.body.x * 0.032 + idleSway + tremble + acc.sway + entry.dragX * 0.05);
    gl.uniform2f(
      u.uGaze,
      clamp(entry.nums.gazeX + entry.mind.gaze.x * 0.65 + idleGlanceX * (1 - entry.mind.interest) + dart * 0.4 + acc.gazeX, -1.1, 1.1),
      clamp(entry.nums.gazeY + entry.mind.gaze.y * 0.48 + idleGlanceY * (1 - entry.mind.interest) + dart * 0.1 + acc.gazeY, -1.0, 1.0),
    );
    gl.uniform2f(u.uOpen, entry.open, rightOpen);
    gl.uniform4f(
      u.uEyeForm,
      entry.nums.eyeWide,
      entry.nums.eyeTall,
      entry.nums.eyeSize * tune.eyeSize,
      entry.nums.eyeTilt + tune.eyeTilt,
    );
    gl.uniform1f(u.uUneven, entry.nums.uneven);
    gl.uniform4f(u.uLids, entry.nums.lidTop, entry.nums.lidTopLean, entry.nums.lidBottom, entry.nums.lidBottomLean);
    gl.uniform1f(u.uGlow, entry.nums.glow);
    gl.uniform1f(u.uBall, clamp(entry.nums.ball, 0, 1));
    gl.uniform1f(u.uWobble, entry.wobble);
    gl.uniform1f(u.uSpin, entry.spin);
    gl.uniform1f(u.uSproutMode, entry.sproutMode);
    gl.uniform1f(u.uSprout, clamp(entry.sprout, 0, 1));
    gl.uniform1f(u.uHover, hBoost);
    gl.uniform4f(u.uShapeTune, tune.skirtFlare, tune.waveCount, tune.waveDepth, tune.orbSize);
    gl.uniform4f(u.uEyeTune, tune.eyeMode === 'luminous' ? 1 : 0, tune.eyeSpacing, tune.blushIntensity, tune.eyeSize);
    gl.uniform4f(u.uColorTune, tune.auraGlow, tune.gloss, tune.swirl, tune.spikiness);
    gl.uniform4f(u.uAuroraTune, tune.auroraIntensity, tune.rimIridescence, acc.speechFlow, 0);
    gl.uniform4f(u.uFX, entry.accents.pet, entry.accents.dizzy, acc.sparkle, entry.mind.sleepy);
    gl.uniform2f(u.uDrag, entry.dragX, entry.dragY);

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    entry.ctx.clearRect(0, 0, targetRes, targetRes);
    entry.ctx.drawImage(off, 0, 0, targetRes, targetRes, 0, 0, targetRes, targetRes);
  }

  private tick = (now: number) => {
    const dt = Math.min((now - (this.lastNow || now)) / 1000, 0.06);
    this.lastNow = now;
    if (this.gl && this.entries.size > 0) {
      for (const entry of this.entries) {
        if (!entry.visible) continue;
        this.renderEntry(entry, dt);
      }
      this.raf = requestAnimationFrame(this.tick);
    } else {
      this.raf = 0;
    }
  };

  register(canvas: HTMLCanvasElement, initial: GhostInstanceOptions): GhostHandle | null {
    if (!this.ensureGl()) return null;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const target = GHOST_MOOD_TARGETS[initial.mood];
    const ramp = resolveGhostRamp(initial.mood, initial.spec.bodyColor, initial.spec.accentColor, initial.spec.midColor);
    const nums: Record<string, number> = {};
    for (const k of NUM_KEYS) nums[k] = target[k];

    const entry: GhostEntry = {
      canvas,
      ctx,
      opts: initial,
      lastMood: initial.mood,
      visible: true,
      clock: Math.random() * 12,
      flowedX: 0,
      flowedY: 0,
      flowedSwirl: 0,
      pop: 0,
      popV: 0,
      wobble: 0,
      wobbleV: 0,
      spin: 0,
      hoverAmt: initial.hovered ? 1 : 0,
      nextBlink: 1.4 + Math.random() * 3.0,
      blinkUntil: 0,
      open: 1,
      sproutMode: target.sproutMode,
      sprout: target.sproutAmount,
      crown: [...ramp.crown],
      mid: [...ramp.mid],
      hem: [...ramp.hem],
      crownV: [0, 0, 0],
      midV: [0, 0, 0],
      hemV: [0, 0, 0],
      nums,
      vs: {},
      mind: createGhostMind(),
      accents: createAccentState(),
      dragX: 0,
      dragY: 0,
      dragTargetX: 0,
      dragTargetY: 0,
      pokeTimes: [],
    };

    if (typeof IntersectionObserver !== 'undefined') {
      entry.io = new IntersectionObserver(
        (entries) => {
          entry.visible = entries[0]?.isIntersecting ?? true;
        },
        { rootMargin: '80px' },
      );
      entry.io.observe(canvas);
    }

    this.entries.add(entry);
    this.renderEntry(entry, 0);
    this.startLoop();

    return {
      update: (next) => {
        const moodChanged = next.mood !== entry.lastMood;
        const justHovered = next.hovered && !entry.opts.hovered;
        entry.opts = next;
        if (moodChanged) {
          entry.lastMood = next.mood;
          const nt = GHOST_MOOD_TARGETS[next.mood];
          entry.popV += 8.5 * (nt.pop || 0.35);
          if (nt.sproutMode > 0) entry.sproutMode = nt.sproutMode;
        }
        if (justHovered) {
          entry.popV += 5.5;
          entry.wobbleV += 1.6;
        }
      },
      poke: () => {
        const now = performance.now();
        entry.pokeTimes = entry.pokeTimes.filter((t) => now - t < 1800);
        entry.pokeTimes.push(now);

        // Rapid-poke combos!
        if (entry.pokeTimes.length >= 6) {
          entry.accents.dizzy = 1.0;
          triggerGhostAccent(entry.accents, 'shake');
          entry.pokeTimes = [];
        } else if (entry.pokeTimes.length === 3) {
          triggerGhostAccent(entry.accents, 'spin');
        } else {
          entry.popV -= 11.0;
          entry.wobbleV += 3.4;
          entry.blinkUntil = entry.clock + 0.12;
          entry.nextBlink = Math.max(entry.nextBlink, entry.clock + 1.8);
        }
      },
      pet: () => {
        entry.accents.pet = Math.min(1, entry.accents.pet + 0.32);
        entry.accents.sparkle = Math.max(entry.accents.sparkle, 0.55);
      },
      setDrag: (dx, dy) => {
        entry.dragTargetX = clamp(dx, -1, 1);
        entry.dragTargetY = clamp(dy, -1, 1);
      },
      accent: (kind) => {
        triggerGhostAccent(entry.accents, kind);
      },
      destroy: () => {
        entry.io?.disconnect();
        this.entries.delete(entry);
        this.stopLoopIfEmpty();
      },
    };
  }
}

let singleton: SharedGhostEngine | null = null;

export function registerGhost(canvas: HTMLCanvasElement, opts: GhostInstanceOptions): GhostHandle | null {
  if (typeof window === 'undefined') return null;
  if (!singleton) singleton = new SharedGhostEngine();
  return singleton.register(canvas, opts);
}

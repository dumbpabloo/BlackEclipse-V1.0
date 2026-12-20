// ── Ghost WebGL renderer ─────────────────────────────────────────────────────
// Drives the volumetric SDF ghost shader with overlapping spring physics
// inspired by `visi` (joshkim456/visi):
//  - Eyes lead mood transitions (1.5x speed), body shapes follow with slight
//    overshoot (damping 0.7), colours trail (0.8x speed)
//  - Cursor gaze tracking (eyes dart first, body sways & tilts with lag)
//  - Natural asymmetric blinking (shuts fast, opens slower)
//  - Liquid orb morph on `working` mood with wobbling spring jiggle
//  - Squash-and-stretch pop on mood change or click poke
//  - Respects `still` / `prefers-reduced-motion` (zero rAF loop when still)

import type { GhostMood } from '../ghost-mood';
import type { GhostSpec } from '../ghost';
import { GHOST_FRAGMENT, GHOST_VERTEX } from './ghost-shader';
import { GHOST_MOOD_TARGETS, resolveGhostRamp, type GhostMoodTarget } from './mood-params';

export interface GhostMountOptions {
  spec: GhostSpec;
  mood: GhostMood;
  framing: 'full' | 'head';
  still: boolean;
  followPointer: boolean;
}

export interface GhostMounted {
  update: (next: GhostMountOptions) => void;
  poke: () => void;
  destroy: () => void;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('ghost: unable to create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'compile error';
    gl.deleteShader(shader);
    throw new Error(`ghost shader: ${info}`);
  }
  return shader;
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

interface SpringState {
  crown: [number, number, number];
  mid: [number, number, number];
  hem: [number, number, number];
  crownV: [number, number, number];
  midV: [number, number, number];
  hemV: [number, number, number];
  eyeWide: number;
  eyeTall: number;
  eyeSize: number;
  eyeTilt: number;
  uneven: number;
  lidTop: number;
  lidTopLean: number;
  lidBottom: number;
  lidBottomLean: number;
  glow: number;
  gazeX: number;
  gazeY: number;
  wide: number;
  tall: number;
  lift: number;
  tilt: number;
  lean: number;
  flowX: number;
  flowY: number;
  swirl: number;
  fur: number;
  furPace: number;
  furLength: number;
  furUp: number;
  furRag: number;
  ball: number;
  sprout: number;
  bounce: number;
  dart: number;
  tremble: number;
  v: Record<string, number>;
}

function createInitialState(opts: GhostMountOptions): SpringState {
  const t = GHOST_MOOD_TARGETS[opts.mood];
  const ramp = resolveGhostRamp(opts.mood, opts.spec.bodyColor, opts.spec.accentColor);
  return {
    crown: [...ramp.crown],
    mid: [...ramp.mid],
    hem: [...ramp.hem],
    crownV: [0, 0, 0],
    midV: [0, 0, 0],
    hemV: [0, 0, 0],
    eyeWide: t.eyeWide,
    eyeTall: t.eyeTall,
    eyeSize: t.eyeSize,
    eyeTilt: t.eyeTilt,
    uneven: t.uneven,
    lidTop: t.lidTop,
    lidTopLean: t.lidTopLean,
    lidBottom: t.lidBottom,
    lidBottomLean: t.lidBottomLean,
    glow: t.glow,
    gazeX: t.gazeX,
    gazeY: t.gazeY,
    wide: t.wide,
    tall: t.tall,
    lift: t.lift,
    tilt: t.tilt,
    lean: t.lean,
    flowX: t.flowX,
    flowY: t.flowY,
    swirl: t.swirl,
    fur: t.fur,
    furPace: t.furPace,
    furLength: t.furLength,
    furUp: t.furUp,
    furRag: t.furRag,
    ball: t.ball,
    sprout: t.sproutAmount,
    bounce: t.bounce,
    dart: t.dart,
    tremble: t.tremble,
    v: {},
  };
}

const EYE_KEYS: ReadonlySet<string> = new Set([
  'eyeWide', 'eyeTall', 'eyeSize', 'eyeTilt', 'uneven',
  'lidTop', 'lidTopLean', 'lidBottom', 'lidBottomLean', 'gazeX', 'gazeY',
]);
const SHAPE_KEYS: ReadonlySet<string> = new Set(['wide', 'tall', 'lift', 'tilt', 'lean']);

const NUMERIC_KEYS = [
  'eyeWide', 'eyeTall', 'eyeSize', 'eyeTilt', 'uneven',
  'lidTop', 'lidTopLean', 'lidBottom', 'lidBottomLean', 'glow',
  'gazeX', 'gazeY', 'wide', 'tall', 'lift', 'tilt', 'lean',
  'flowX', 'flowY', 'swirl', 'fur', 'furPace', 'furLength', 'furUp', 'furRag',
  'ball', 'bounce', 'dart', 'tremble',
] as const;

export function mountGhost(canvas: HTMLCanvasElement, initial: GhostMountOptions): GhostMounted {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error('ghost: WebGL unavailable');

  const vs = compileShader(gl, gl.VERTEX_SHADER, GHOST_VERTEX);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, GHOST_FRAGMENT);
  const prog = gl.createProgram();
  if (!prog) throw new Error('ghost: unable to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`ghost link: ${gl.getProgramInfoLog(prog) || 'failed'}`);
  }
  gl.useProgram(prog);

  // Full-screen triangle
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const posLoc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  gl.clearColor(0, 0, 0, 0);

  const loc = (name: string) => gl.getUniformLocation(prog, name);
  const u = {
    res: loc('uRes'),
    clock: loc('uClock'),
    variant: loc('uVariant'),
    eyeStyle: loc('uEyeStyle'),
    face: loc('uFace'),
    crown: loc('uCrown'),
    mid: loc('uMid'),
    hem: loc('uHem'),
    flowed: loc('uFlowed'),
    flow: loc('uFlow'),
    wave: loc('uWave'),
    fur: loc('uFur'),
    rag: loc('uRag'),
    wide: loc('uWide'),
    tall: loc('uTall'),
    lift: loc('uLift'),
    tilt: loc('uTilt'),
    zoom: loc('uZoom'),
    sway: loc('uSway'),
    gaze: loc('uGaze'),
    open: loc('uOpen'),
    eyeForm: loc('uEyeForm'),
    uneven: loc('uUneven'),
    lids: loc('uLids'),
    glow: loc('uGlow'),
    ball: loc('uBall'),
    wobble: loc('uWobble'),
    spin: loc('uSpin'),
    sproutMode: loc('uSproutMode'),
    sprout: loc('uSprout'),
  };

  let opts = initial;
  const s = createInitialState(initial);
  let lastMood = opts.mood;
  let sproutMode = GHOST_MOOD_TARGETS[opts.mood].sproutMode;

  let clock = Math.random() * 10; // desync multiple ghosts slightly
  let flowedX = 0;
  let flowedY = 0;
  let flowedSwirl = 0;
  let waveHeading = 0.4;
  let waveFront = -1.2;

  // Pop (squash/stretch impulse on mood change / click) & orb wobble
  let pop = 0;
  let popV = 0;
  let wobble = 0;
  let wobbleV = 0;
  let spin = 0;

  // Pointer gaze tracking
  let pointer: { x: number; y: number } | null = null;
  let gazeTargetX = 0;
  let gazeTargetY = 0;
  let pointerGazeX = 0;
  let pointerGazeY = 0;
  let bodySway = 0;

  // Natural asymmetric blink
  let nextBlink = clock + 1.8 + Math.random() * 3.2;
  let blinkUntil = 0;
  let open = 1;

  const onPointerMove = (event: PointerEvent) => {
    if (!opts.followPointer || opts.still) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const cx = rect.left + rect.width * 0.5;
    const cy = rect.top + rect.height * 0.45;
    const reach = Math.max(rect.width, rect.height, 260) * 0.9;
    pointer = {
      x: clamp((event.clientX - cx) / reach, -1, 1),
      y: clamp((cy - event.clientY) / reach, -1, 1),
    };
  };
  const onPointerLeave = () => {
    pointer = null;
  };
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('blur', onPointerLeave);

  let raf = 0;
  let lastNow = 0;
  let destroyed = false;

  const drawFrame = (dt: number) => {
    if (destroyed) return;
    const width = Math.max(1, Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 2)));
    const height = Math.max(1, Math.round(canvas.clientHeight * Math.min(window.devicePixelRatio || 1, 2)));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }

    const target: GhostMoodTarget = GHOST_MOOD_TARGETS[opts.mood];
    const ramp = resolveGhostRamp(opts.mood, opts.spec.bodyColor, opts.spec.accentColor);
    if (target.sproutMode > 0) sproutMode = target.sproutMode;

    if (opts.still) {
      // Snap immediately for static / reduced motion mode
      s.crown = [...ramp.crown];
      s.mid = [...ramp.mid];
      s.hem = [...ramp.hem];
      for (const k of NUMERIC_KEYS) {
        s[k] = k === 'ball' ? target.ball : target[k];
      }
      s.sprout = target.sproutAmount;
      open = 1;
      pop = 0;
      wobble = 0;
    } else {
      clock += dt;
      const steps = Math.max(1, Math.ceil(dt * 120));
      const h = dt / steps;
      const baseW = 4.74 / 0.58; // ~0.58s settle

      for (let i = 0; i < steps; i += 1) {
        for (const k of NUMERIC_KEYS) {
          const w = baseW * (EYE_KEYS.has(k) ? 1.5 : SHAPE_KEYS.has(k) ? 1.15 : 1.0);
          const damping = SHAPE_KEYS.has(k) ? 0.68 : 1.0;
          const [nv, ns] = sprung(s[k], s.v[k] ?? 0, target[k], w, damping, h);
          s[k] = nv;
          s.v[k] = ns;
        }
        const [nsprout, nsproutV] = sprung(s.sprout, s.v.sprout ?? 0, target.sproutAmount, baseW * 1.1, 0.72, h);
        s.sprout = Math.max(0, nsprout);
        s.v.sprout = nsproutV;

        for (let c = 0; c < 3; c += 1) {
          const cw = baseW * 0.8;
          [s.crown[c], s.crownV[c]] = sprung(s.crown[c], s.crownV[c], ramp.crown[c], cw, 1.0, h);
          [s.mid[c], s.midV[c]] = sprung(s.mid[c], s.midV[c], ramp.mid[c], cw, 1.0, h);
          [s.hem[c], s.hemV[c]] = sprung(s.hem[c], s.hemV[c], ramp.hem[c], cw, 1.0, h);
        }

        // Pop spring (squash/stretch on arrival / poke)
        const pw = 2 * Math.PI * 3.1;
        [pop, popV] = sprung(pop, popV, 0, pw, 0.3, h);

        // Liquid orb wobble spring
        const ww = 2 * Math.PI * 2.2;
        const orbKick = s.v.ball ? s.v.ball * 0.42 : 0;
        [wobble, wobbleV] = sprung(wobble, wobbleV, orbKick, ww, 0.22, h);
      }

      if (s.ball > 0.05) spin += dt * 0.9;

      // Flowing gradient distance accumulator
      flowedX += dt * s.flowX * 0.65;
      flowedY += dt * s.flowY * 0.65;
      flowedSwirl += dt * s.swirl * 0.85;

      // Travelling micro-spike wave across the ghost surface
      waveFront += dt * s.furPace * 0.95;
      if (waveFront > 1.85) {
        waveFront = -1.25;
        waveHeading += 2.35;
      }

      // Pointer gaze tracking with eye-lead + body lag
      gazeTargetX = pointer && opts.followPointer ? pointer.x : 0;
      gazeTargetY = pointer && opts.followPointer ? pointer.y : 0;
      pointerGazeX = approach(pointerGazeX, gazeTargetX, dt, 9.0);
      pointerGazeY = approach(pointerGazeY, gazeTargetY, dt, 9.0);
      bodySway = approach(bodySway, pointerGazeX * 0.032, dt, 3.8);

      // Blinking (closes fast, opens slower)
      if (clock >= nextBlink) {
        blinkUntil = clock + 0.11;
        nextBlink = clock + 2.6 + Math.random() * 3.8;
      }
      const targetOpen = clock < blinkUntil ? 0 : 1;
      open = approach(open, targetOpen, dt, targetOpen < open ? 30 : 12);
    }

    // Continuous lively ambient motion (clearly alive even without moving the mouse!)
    const breathe = opts.still ? 0 : Math.sin(clock * 2.4) * 0.036;
    const idleSway = opts.still ? 0 : Math.sin(clock * 1.45) * 0.022;
    const idleTilt = opts.still ? 0 : Math.sin(clock * 1.45 + 0.8) * 0.075;
    const idleGlanceX = opts.still ? 0 : Math.sin(clock * 0.9) * Math.tanh(2.5 * Math.sin(clock * 0.45)) * 0.28;
    const idleGlanceY = opts.still ? 0 : Math.cos(clock * 0.7) * 0.12;
    const bounce = opts.still ? 0 : s.bounce * Math.abs(Math.sin(clock * 5.2));
    const tremble = opts.still ? 0 : s.tremble * Math.sin(clock * 38) * 0.012;
    const dart = opts.still ? 0 : s.dart * Math.tanh(4.5 * Math.sin(clock * 2.2));

    const stretch = Math.exp(0.14 * pop + 0.045 * bounce);
    const flowMag = Math.hypot(s.flowX, s.flowY) || 1;
    const wBias = Math.abs(s.furUp);
    const wx = Math.cos(waveHeading) * (1 - wBias);
    const wy = Math.sin(waveHeading) * (1 - wBias) + Math.sign(s.furUp || 1) * wBias;
    const wz = 0.25 * Math.sin(waveHeading * 1.7);
    const wn = Math.hypot(wx, wy, wz) || 1;

    gl.uniform2f(u.res, width, height);
    gl.uniform1f(u.clock, clock);
    gl.uniform1f(u.variant, opts.spec.variant);
    gl.uniform1f(u.eyeStyle, opts.spec.eyes);
    gl.uniform2f(u.face, opts.framing === 'head' ? 1 : 0, 0);

    gl.uniform3f(u.crown, s.crown[0], s.crown[1], s.crown[2]);
    gl.uniform3f(u.mid, s.mid[0], s.mid[1], s.mid[2]);
    gl.uniform3f(u.hem, s.hem[0], s.hem[1], s.hem[2]);

    gl.uniform3f(u.flowed, flowedX, flowedY, flowedSwirl);
    gl.uniform3f(u.flow, s.flowX / flowMag, s.flowY / flowMag, s.swirl);
    gl.uniform4f(u.wave, wx / wn, wy / wn, wz / wn, waveFront);
    gl.uniform1f(u.fur, clamp(s.fur, 0, 1.6));
    gl.uniform1f(u.rag, s.furRag);

    gl.uniform1f(u.wide, s.wide / Math.sqrt(stretch));
    gl.uniform1f(u.tall, s.tall * stretch);
    gl.uniform1f(u.lift, s.lift + breathe + 0.024 * bounce + 0.016 * pop);
    gl.uniform1f(u.tilt, s.tilt + idleTilt + pointerGazeX * -0.10);
    gl.uniform1f(u.zoom, 1.0 + s.lean);
    gl.uniform1f(u.sway, bodySway + idleSway + tremble);
    gl.uniform2f(
      u.gaze,
      clamp(s.gazeX + idleGlanceX * (1 - Math.abs(pointerGazeX)) + pointerGazeX * 0.72 + dart * 0.45, -1.1, 1.1),
      clamp(s.gazeY + idleGlanceY * (1 - Math.abs(pointerGazeY)) + pointerGazeY * 0.52 + dart * 0.12, -1.0, 1.0),
    );
    gl.uniform2f(u.open, open, open);
    gl.uniform4f(u.eyeForm, s.eyeWide, s.eyeTall, s.eyeSize, s.eyeTilt);
    gl.uniform1f(u.uneven, s.uneven);
    gl.uniform4f(u.lids, s.lidTop, s.lidTopLean, s.lidBottom, s.lidBottomLean);
    gl.uniform1f(u.glow, s.glow);
    gl.uniform1f(u.ball, clamp(s.ball, 0, 1));
    gl.uniform1f(u.wobble, wobble);
    gl.uniform1f(u.spin, spin);
    gl.uniform1f(u.sproutMode, sproutMode);
    gl.uniform1f(u.sprout, clamp(s.sprout, 0, 1));

    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const loop = (now: number) => {
    if (destroyed) return;
    const dt = Math.min((now - (lastNow || now)) / 1000, 0.08);
    lastNow = now;
    drawFrame(dt);
    if (!opts.still) {
      raf = requestAnimationFrame(loop);
    } else {
      raf = 0;
    }
  };

  if (opts.still) {
    drawFrame(0);
  } else {
    raf = requestAnimationFrame(loop);
  }

  return {
    update(next) {
      const moodChanged = next.mood !== lastMood;
      const wasStill = opts.still;
      opts = next;
      if (moodChanged && !opts.still) {
        lastMood = opts.mood;
        const target = GHOST_MOOD_TARGETS[opts.mood];
        popV += 8.2 * (target.pop || 0.25);
        if (target.sproutMode > 0) sproutMode = target.sproutMode;
      } else {
        lastMood = opts.mood;
      }
      if (opts.still) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        drawFrame(0);
      } else if (wasStill && !raf) {
        lastNow = 0;
        raf = requestAnimationFrame(loop);
      }
    },
    poke() {
      if (opts.still) return;
      popV -= 10.5;
      wobbleV += 3.2;
      blinkUntil = clock + 0.12;
      nextBlink = Math.max(nextBlink, clock + 1.8);
    },
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onPointerMove);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

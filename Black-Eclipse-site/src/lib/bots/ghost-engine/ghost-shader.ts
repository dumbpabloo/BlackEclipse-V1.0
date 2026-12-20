// ── True 3D Ray-Marched Ghost WebGL Shader (v4) ──────────────────────────────
// Full 3D sphere-traced volumetric ghost inspired by `visi` (joshkim456/visi):
//  - True 3D turnMatrix(yaw, pitch, roll): looking around physically turns the
//    entire ghost, its 3D fluted pleated skirt, and its 3D accessories
//  - Surface-mapped eyes, blush, and mouth wrap naturally with foreshortening
//  - Staged 3D orb morph with rising gather bulge & off-axis spinning lobes
//  - Orbiting 3D aurora gradient with liquid follow-through slosh
//  - Petting happy-glow, dizzy swirl eyes, sparkle bursts, mochi drag-stretch
//  - Strictly valid premultiplied alpha (RGB <= A always, zero white halos)

export const GHOST_VERTEX = /* glsl */ `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const GHOST_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec2 uRes;
uniform float uClock;
uniform float uVariant;    // 0 classic, 1 wide, 2 tall, 3 slim
uniform float uEyeStyle;   // 0 pill, 1 oval, 2 happy ^, 3 star, 4 sleepy, 5 sparkle
uniform float uMouth;      // 0 none, 1 smile, 2 open, 3 flat, 4 o, 5 cat
uniform float uAccessory;  // 0 none, 1 antenna, 2 sprout, 3 halo, 4 horns, 5 headphones, 6 crown
uniform float uPattern;    // 0 aurora, 1 stipple, 2 sparkles, 3 swirl

uniform vec3 uCrown;
uniform vec3 uMid;
uniform vec3 uHem;

uniform vec3 uFlowed;      // accumulated slosh x, y, swirl
uniform vec3 uFlow;        // flow dir x, y, swirl strength
uniform float uFur;
uniform float uWide;
uniform float uTall;
uniform float uLift;
uniform vec3 uTurn;        // true 3D yaw, pitch, roll (radians)
uniform float uZoom;
uniform float uSway;
uniform vec2 uGaze;
uniform vec2 uOpen;
uniform vec4 uEyeForm;     // wide, tall, size, tilt
uniform float uUneven;
uniform vec4 uLids;        // top, topLean, bottom, bottomLean
uniform float uGlow;
uniform float uBall;       // 0 ghost, 1 liquid orb
uniform float uWobble;
uniform float uSpin;
uniform float uSproutMode; // 0 none, 1 crown wisps, 2 bottom drips
uniform float uSprout;
uniform float uHover;

uniform vec4 uShapeTune;   // x: skirtFlare, y: waveCount, z: waveDepth, w: orbSize
uniform vec4 uEyeTune;     // x: eyeMode (0 glossy, 1 luminous), y: eyeSpacing, z: blushIntensity, w: eyeSize
uniform vec4 uColorTune;   // x: auraGlow, y: gloss, z: swirlScale, w: spikiness
uniform vec4 uAuroraTune;  // x: auroraIntensity, y: rimIridescence, z: speechFlow, w: unused
uniform vec4 uFX;          // x: pet (0..1), y: dizzy (0..1), z: sparkle (0..1), w: sleepy (0..1)
uniform vec2 uDrag;        // mochi drag-stretch xy

float hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float smax(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}

float smin(float a, float b, float k) {
  return -smax(-a, -b, k);
}

float roundBox2(vec2 p, vec2 h, float r) {
  vec2 q = abs(p) - h + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float roundBox3(vec3 p, vec3 h, float r) {
  vec3 q = abs(p) - h + r;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// visi-style 3D turn matrix (yaw, pitch, roll)
mat3 turnMatrix(vec3 t) {
  float cy = cos(t.x), sy = -sin(t.x);
  float cp = cos(t.y), sp = -sin(t.y);
  float cr = cos(t.z), sr = sin(t.z);
  mat3 yaw   = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy);
  mat3 pitch = mat3(1.0, 0.0, 0.0, 0.0, cp, -sp, 0.0, sp, cp);
  mat3 roll  = mat3(cr, sr, 0.0, -sr, cr, 0.0, 0.0, 0.0, 1.0);
  return roll * yaw * pitch;
}

// Off-axis spin matrix for the 3D liquid orb (straight from visi ball-glsl.ts)
mat3 spinMatrix(float angle) {
  const vec3 a = vec3(0.2873, 0.9578, 0.0);
  float c = cos(angle), s = sin(angle), k = 1.0 - c;
  return mat3(
    c + a.x * a.x * k, a.y * a.x * k + a.z * s, a.z * a.x * k - a.y * s,
    a.x * a.y * k - a.z * s, c + a.y * a.y * k, a.z * a.y * k + a.x * s,
    a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, c + a.z * a.z * k
  );
}

// True 3D fluted Ghost SDF (revolved dome + radial pleated wavy skirt)
float ghostSdf3(vec3 p, out float headW, out float topY, out float botY) {
  float v0 = step(uVariant, 0.5);
  float v1 = step(0.5, uVariant) * step(uVariant, 1.5);
  float v2 = step(1.5, uVariant) * step(uVariant, 2.5);
  float v3 = step(2.5, uVariant);

  headW = 0.228 * v0 + 0.268 * v1 + 0.195 * v2 + 0.192 * v3;
  topY  = 0.315 * v0 + 0.278 * v1 + 0.352 * v2 + 0.312 * v3;
  botY  = -0.285 * v0 - 0.258 * v1 - 0.312 * v2 - 0.282 * v3;
  float flare = (0.072 * v0 + 0.085 * v1 + 0.056 * v2 + 0.048 * v3) * uShapeTune.x;
  float waves = uShapeTune.y;

  // Apply stretch & gentle mochi drag skew
  p.y -= uDrag.y * 0.04 * (p.y + 0.2);
  p.x -= uDrag.x * 0.055 * (p.y + 0.25);
  p.x /= max(uWide, 0.5);
  p.y /= max(uTall, 0.5);
  p.z /= max(uWide * 0.96, 0.5);

  float normY = clamp((topY - p.y) / max(topY - botY, 0.05), 0.0, 1.0);
  float skirtCurve = smoothstep(0.24, 1.0, normY);

  // Cloth sway trails gently down the skirt
  p.x -= 0.018 * sin(normY * 4.2 - uClock * (2.6 + 1.4 * uHover)) * skirtCurve;

  // Radial 3D pleats around the skirt!
  float ang = atan(p.z, p.x);
  float pleatWave = cos(ang * waves + uClock * (1.8 + 1.2 * uHover));
  float pleatAmp = 0.022 * uShapeTune.z * skirtCurve;
  float rad = headW + flare * skirtCurve * skirtCurve + pleatAmp * pleatWave;

  // Upper revolved dome smoothly blended into the fluted lower cylinder
  float domeCy = topY - headW;
  float dCap = length(vec3(p.x, max(p.y - domeCy, 0.0), p.z)) - headW;
  float dCyl = length(p.xz) - rad;
  float blend = smoothstep(-0.07, 0.07, p.y - domeCy);
  float dSides = mix(dCyl, dCap, blend);

  // Travelling 3D scalloped bottom hem
  float hemY = botY + 0.036 * uShapeTune.z * (0.5 - 0.5 * pleatWave);
  float dBot = hemY - p.y;
  float dGhost = smax(dSides, dBot, 0.046);

  // Rising gather bulge during staged orb morph
  float swell = 0.048 * smoothstep(0.22, 0.52, uBall) * (1.0 - smoothstep(0.55, 0.88, uBall));
  float swellAt = mix(botY, topY * 0.6, smoothstep(0.2, 0.8, uBall));
  float off = (p.y - swellAt) / 0.16;
  dGhost -= swell * exp(-off * off);

  return dGhost;
}

// 3D liquid orb SDF with off-axis spin & rolling lobes
float orbSdf3(vec3 p) {
  float tall = exp(0.24 * uWobble);
  vec3 sp = p * vec3(sqrt(tall), 1.0 / tall, sqrt(tall));
  float r = length(sp);
  vec3 dir = sp / max(r, 1e-4);
  float roll = sin(dot(dir, vec3(2.4, 1.5, -1.9)) + 2.2 * uClock + 4.0 * uBall)
             + 0.65 * sin(dot(dir, vec3(-1.8, 2.6, 1.3)) * 1.5 - 2.6 * uClock);
  float orbR = 0.268 * uShapeTune.w;
  return (r - orbR * (1.0 + 0.055 * roll)) / max(sqrt(tall), 1.0 / tall);
}

// True 3D accessory SDF in head local space (rotates with 3D head turn!)
float accessorySdf3(vec3 p, float topY, float headW, out vec3 accCol) {
  accCol = mix(uHem, vec3(1.0, 0.9, 0.35), 0.45);
  if (uAccessory < 0.5) return 1.0;

  if (uAccessory < 1.5) {
    // 3D glowing antenna
    vec3 a = vec3(0.0, topY - 0.02, 0.0);
    vec3 b = vec3(0.025 * sin(uClock * 3.2), topY + 0.095, 0.0);
    vec3 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
    float stem = length(pa - ba * h) - 0.011;
    float tip = length(p - b) - 0.032;
    if (tip < stem) accCol = vec3(1.0, 0.92, 0.35);
    return min(stem, tip);
  }
  if (uAccessory < 2.5) {
    // 3D sprout leaf
    vec3 q = p - vec3(0.0, topY + 0.02, 0.0);
    float stem = length(vec2(q.x, q.z)) - 0.009;
    stem = smax(stem, abs(q.y - 0.02) - 0.03, 0.006);
    float l1 = length((q - vec3(-0.05, 0.06, 0.0)) * vec3(0.85, 1.8, 1.4)) - 0.032;
    float l2 = length((q - vec3(0.05, 0.055, 0.0)) * vec3(0.85, 1.8, 1.4)) - 0.032;
    accCol = vec3(0.16, 0.9, 0.48);
    return min(stem, min(l1, l2));
  }
  if (uAccessory < 3.5) {
    // 3D floating golden halo torus
    vec3 q = p - vec3(0.0, topY + 0.075 + 0.012 * sin(uClock * 3.2), 0.0);
    vec2 t = vec2(length(q.xz) - 0.145, q.y);
    accCol = vec3(1.0, 0.86, 0.22);
    return length(t) - 0.018;
  }
  if (uAccessory < 4.5) {
    // 3D devil horns
    vec3 q = vec3(abs(p.x), p.y, p.z) - vec3(0.135, topY - 0.025, 0.0);
    float h = clamp(q.y / 0.105, 0.0, 1.0);
    float cone = length(vec2(q.x - q.y * 0.42, q.z)) - mix(0.044, 0.008, h);
    accCol = vec3(0.96, 0.18, 0.36);
    return smax(cone, max(-q.y, q.y - 0.105), 0.012);
  }
  if (uAccessory < 5.5) {
    // 3D cozy headphones
    float bandR = headW + 0.024;
    vec3 q = p - vec3(0.0, topY - headW, 0.0);
    float band = length(vec2(length(q.xy) - bandR, q.z)) - 0.018;
    band = smax(band, -q.y, 0.01);
    vec3 cq = vec3(abs(q.x) - (headW + 0.024), q.y - 0.01, q.z);
    float cup = roundBox3(cq, vec3(0.026, 0.062, 0.062), 0.024);
    accCol = mix(vec3(0.15, 0.13, 0.28), uHem, 0.58);
    return min(band, cup);
  }
  // 3D golden crown
  vec3 q = p - vec3(0.0, topY + 0.028, 0.0);
  float ring = abs(length(q.xz) - 0.105) - 0.018;
  ring = smax(ring, abs(q.y) - 0.028, 0.008);
  float ang = atan(q.z, q.x);
  float spikes = 0.042 * (0.5 + 0.5 * cos(ang * 5.0));
  float crownTop = q.y - (0.018 + spikes);
  accCol = vec3(1.0, 0.82, 0.16);
  return smax(ring, crownTop, 0.01);
}

// Unified scene SDF (returns distance; mat = 0 ghost/orb, 1 accessory, 2 droplet)
float sceneSdf(vec3 p, mat3 spin, out float headW, out float topY, out float botY, out float mat, out vec3 accCol) {
  float dG = ghostSdf3(p, headW, topY, botY);
  float dO = orbSdf3(spin * p);
  float morph = smoothstep(0.32, 0.92, uBall);
  float d = mix(dG, dO, morph);
  mat = 0.0;
  accCol = vec3(0.0);

  // Accessories attached to 3D head frame (retract into orb during working morph)
  if (uAccessory > 0.5 && morph < 0.85) {
    vec3 aCol;
    float dA = accessorySdf3(p, topY, headW, aCol) + morph * 0.18;
    if (dA < d) {
      d = dA;
      mat = 1.0;
      accCol = aCol;
    }
  }

  // Hanging 3D teardrop wisps when sad
  if (uSprout > 0.02 && uSproutMode > 1.5 && morph < 0.5) {
    float dDrop = 1.0;
    for (int i = -1; i <= 1; i++) {
      float fi = float(i);
      float dy = botY - 0.032 - 0.048 * (0.5 + 0.5 * sin(uClock * 2.4 + fi * 2.0)) * uSprout;
      vec3 c = vec3(fi * 0.11, dy, 0.03);
      float r = (i == 0 ? 0.022 : 0.016) * uSprout;
      dDrop = smin(dDrop, length(p - c) - r, 0.016);
    }
    if (dDrop < d) {
      d = dDrop;
      mat = 2.0;
    }
  }
  return d;
}

vec3 calcNormal(vec3 p, mat3 spin) {
  const float e = 0.0025;
  float hw, ty, by, m;
  vec3 ac;
  return normalize(vec3(
    sceneSdf(p + vec3(e, 0, 0), spin, hw, ty, by, m, ac) - sceneSdf(p - vec3(e, 0, 0), spin, hw, ty, by, m, ac),
    sceneSdf(p + vec3(0, e, 0), spin, hw, ty, by, m, ac) - sceneSdf(p - vec3(0, e, 0), spin, hw, ty, by, m, ac),
    sceneSdf(p + vec3(0, 0, e), spin, hw, ty, by, m, ac) - sceneSdf(p - vec3(0, 0, e), spin, hw, ty, by, m, ac)
  ));
}

// Double-harmonic domain-warped 3D aurora field with liquid follow-through slosh
vec3 auroraField(vec3 p, float normY) {
  float t = uClock * (1.15 + 0.9 * uHover) + uFlowed.z * 0.65;
  float s = uFlow.z * 0.62 * uColorTune.z;

  vec2 q = p.xy + vec2(uFlowed.x, uFlowed.y) * 0.11;
  // Two-octave domain warp for silky, unmistakable northern-lights folds
  q.x += 0.11 * s * sin(q.y * 7.5 + t * 1.45 + p.z * 3.2);
  q.y += 0.11 * s * cos(q.x * 7.0 - t * 1.25 - p.z * 2.8);
  q.x += 0.045 * s * cos(q.y * 13.0 - t * 2.1);
  q.y += 0.045 * s * sin(q.x * 12.0 + t * 1.9);

  vec2 c1 = vec2(0.19 * sin(t * 0.85), 0.22 + 0.12 * cos(t * 0.72));
  vec2 c2 = vec2(-0.20 * cos(t * 0.68 + 1.2), 0.01 + 0.15 * sin(t * 0.92 + 0.8));
  vec2 c3 = vec2(0.17 * sin(t * 1.08 + 2.6), -0.21 + 0.12 * cos(t * 0.78 + 2.1));

  float w1 = exp(-dot(q - c1, q - c1) / 0.13);
  float w2 = exp(-dot(q - c2, q - c2) / 0.14);
  float w3 = exp(-dot(q - c3, q - c3) / 0.13);
  vec3 orbMix = (uCrown * w1 + uMid * w2 + uHem * w3) / max(w1 + w2 + w3, 0.001);
  vec3 baseRamp = normY < 0.5 ? mix(uCrown, uMid, normY * 2.0) : mix(uMid, uHem, (normY - 0.5) * 2.0);
  return mix(baseRamp, orbMix, 0.78);
}

// 8 signature 3D Aurora FX shader modes (closed-form, fast, vibrant)
vec3 applyAuroraFx(vec3 base, vec3 sampP, vec3 viewNrm, float normY, float rim) {
  float inten = uAuroraTune.x * (1.0 + 0.28 * uAuroraTune.z + 0.25 * uHover);
  float t = uClock * (1.25 + 0.75 * uHover);
  vec3 glowHi = mix(uHem, uMid, 0.5 + 0.5 * sin(t * 0.9 + sampP.y * 4.0));
  vec3 outCol = base;

  if (uPattern < 0.5) {
    // 0: Curtains — vertical northern-lights ribbons folding across the 3D body
    float fold1 = sin(sampP.x * 10.0 + sin(sampP.y * 5.2 + t * 1.4) * 1.8 + t * 0.9);
    float fold2 = sin(sampP.x * 6.5 - sampP.y * 4.0 - t * 1.2 + sampP.z * 3.0);
    float curtain = smoothstep(0.25, 0.98, fold1 * 0.6 + fold2 * 0.4);
    vec3 ribbon = mix(uMid, uHem, 0.5 + 0.5 * sin(sampP.y * 6.0 - t));
    outCol = mix(outCol, mix(ribbon, vec3(1.0), 0.28), clamp(curtain * 0.56 * inten, 0.0, 0.85));
  } else if (uPattern < 1.5) {
    // 1: Stipple — bold diagonal wave-lifted hexagonal micro-dots
    vec2 gq = sampP.xy / 0.023;
    float row = floor(gq.y / 0.866 + 0.5);
    gq.x -= 0.5 * mod(row, 2.0);
    vec2 cell = vec2(floor(gq.x + 0.5), row);
    float off = length(vec2(gq.x - cell.x, gq.y - row * 0.866)) / 0.38;
    float wv = 0.5 + 0.5 * sin(sampP.y * 9.5 - t * 2.8 + sampP.x * 6.0);
    float dotM = smoothstep(0.50, 0.0, off) * smoothstep(0.25, 0.88, wv) * smoothstep(0.12, 0.92, normY);
    outCol = mix(outCol, mix(glowHi, vec3(1.0), 0.55), clamp(dotM * 0.78 * uColorTune.w * inten, 0.0, 0.9));
  } else if (uPattern < 2.5) {
    // 2: Embers — multi-layer rising twinkling 4-point sparkles
    vec2 sp1 = sampP.xy * 8.0 + vec2(0.0, -t * 0.42);
    vec2 id1 = floor(sp1);
    vec2 f1 = fract(sp1) - 0.5;
    float r1 = hash2(id1);
    if (r1 > 0.62) {
      float tw = 0.45 + 0.55 * sin(t * 4.5 + r1 * 28.0);
      float star = exp(- (abs(f1.x) * 14.0 + abs(f1.y) * 14.0)) * tw;
      float core = exp(-length(f1) * 12.0) * tw;
      outCol = mix(outCol, mix(glowHi, vec3(1.0), 0.65), clamp((star + core) * 0.85 * inten, 0.0, 0.92));
    }
  } else if (uPattern < 3.5) {
    // 3: Helix — dual counter-rotating 3D plasma spirals wrapped around body
    float ang = atan(sampP.z, sampP.x);
    float h1 = sin(ang * 3.0 + sampP.y * 15.0 - t * 2.6);
    float h2 = sin(ang * 2.0 - sampP.y * 12.0 - t * 2.1);
    float rib = max(smoothstep(0.42, 0.98, h1), smoothstep(0.55, 0.98, h2) * 0.8);
    vec3 ribCol = h1 > h2 ? uHem : uCrown;
    outCol = mix(outCol, mix(ribCol, vec3(1.0), 0.35), clamp(rib * 0.62 * inten, 0.0, 0.88));
  } else if (uPattern < 4.5) {
    // 4: Caustics — refractive underwater jelly light interference lattice
    vec2 cp = sampP.xy * 8.5;
    float c1 = sin(cp.x + sin(cp.y * 1.3 + t * 1.4));
    float c2 = cos(cp.y - sin(cp.x * 1.2 - t * 1.2));
    float c3 = sin(cp.x * 0.7 - cp.y * 0.9 + t * 1.1);
    float caust = pow(clamp(abs(c1 * c2 + c3 * 0.5), 0.0, 1.0), 3.0);
    outCol = mix(outCol, mix(glowHi, vec3(1.0), 0.5), clamp(caust * 0.72 * inten, 0.0, 0.85));
  } else if (uPattern < 5.5) {
    // 5: Solar — surging upward plasma waves from hem to crown
    float w = sin(sampP.y * 18.0 - t * 4.2 + sin(sampP.x * 9.0 + t) * 1.5);
    float crest = smoothstep(0.38, 0.98, w);
    vec3 flare = mix(uMid, vec3(1.0, 0.90, 0.38), crest * 0.65);
    outCol = mix(outCol, flare, clamp(crest * 0.62 * inten, 0.0, 0.86));
  } else if (uPattern < 6.5) {
    // 6: Nebula — layered cosmic clouds with bright glowing veins
    float n1 = sin(sampP.x * 6.5 + cos(sampP.y * 5.5 + t * 0.9) * 2.1);
    float n2 = cos(sampP.y * 7.2 - sin(sampP.x * 6.0 - t * 0.8) * 1.9);
    float vein = exp(-abs(n1 + n2) * 3.2);
    vec3 neb = mix(uCrown, uHem, 0.5 + 0.5 * n1);
    outCol = mix(outCol, mix(neb, vec3(1.0), 0.38), clamp(vein * 0.7 * inten, 0.0, 0.88));
  } else {
    // 7: Holo — iridescent rainbow Fresnel sheen + holographic shimmer
    float phase = rim * 4.2 + sampP.y * 3.2 + viewNrm.x * 2.4 + t * 0.9;
    vec3 rainbow = 0.5 + 0.5 * cos(phase + vec3(0.0, 2.094, 4.188));
    float scan = 0.75 + 0.25 * sin(sampP.y * 42.0 - t * 6.0);
    outCol = mix(outCol, rainbow * scan, clamp(0.58 * inten * (0.35 + 0.65 * rim), 0.0, 0.85));
  }
  return outCol;
}

// Cute 3D surface-mapped eyes (glossy obsidian, luminous glow, petting ^ ^, dizzy swirl)
vec4 drawCuteEye(vec2 at, float side, float open, float aa) {
  vec2 own = vec2(0.050, 0.068) * uEyeForm.z * (1.0 + uUneven * (side > 0.0 ? 0.52 : -0.22));
  float mean = sqrt(own.x * own.y);

  // Petting forces happy ^ ^ eyes!
  float petHappy = smoothstep(0.25, 0.65, uFX.x);
  float wideStyle = step(0.5, uEyeStyle) * step(uEyeStyle, 1.5);
  float happyStyle = max(petHappy, step(1.5, uEyeStyle) * step(uEyeStyle, 2.5));
  float starStyle = step(2.5, uEyeStyle) * step(uEyeStyle, 3.5);
  float sleepyStyle = max(step(3.5, uEyeStyle) * step(uEyeStyle, 4.5), smoothstep(0.4, 0.9, uFX.w));
  float sparkleStyle = step(4.5, uEyeStyle);

  float tilt = -side * uEyeForm.w * open;
  float ct = cos(tilt), st = sin(tilt);
  vec2 q = mat2(ct, st, -st, ct) * at;

  vec2 half_ = vec2(
    mix(own.x * 1.14, own.x * uEyeForm.x * (1.0 + 0.16 * wideStyle), open),
    mix(0.16 * mean, own.y * uEyeForm.y * (1.0 - 0.52 * sleepyStyle), open)
  );
  float pill = roundBox2(q, half_, min(half_.x, half_.y));
  float oval = (length(q / max(half_, vec2(1e-4))) - 1.0) * min(half_.x, half_.y);
  float awake = smoothstep(0.2, 0.8, open);
  float d = mix(pill, mix(pill, oval, 0.6 * wideStyle), awake);

  if (uFX.y > 0.15) {
    // Playful dizzy spiral eyes!
    float r = length(q) / max(own.x, 1e-4);
    float ang = atan(q.y, q.x);
    float spiral = sin(r * 7.5 - ang * 2.0 - uClock * 16.0);
    float disc = length(q) - own.x * 1.05;
    float mask = 1.0 - smoothstep(-aa, aa, disc);
    vec3 col = mix(vec3(0.06, 0.05, 0.15), vec3(1.0), smoothstep(0.1, 0.5, spiral));
    return vec4(mask, col);
  }

  if (starStyle > 0.5 && awake > 0.2 && happyStyle < 0.5) {
    vec2 s = abs(q) / max(own.y, 1e-4);
    float star = (s.x + s.y + 1.8 * min(s.x, s.y)) * own.y * 0.48 - own.x * 0.9;
    d = mix(d, star, awake);
  } else if (sparkleStyle > 0.5 && awake > 0.2 && happyStyle < 0.5) {
    float crossV = roundBox2(q, vec2(own.x * 0.36, own.y * 1.05), own.x * 0.32);
    float crossH = roundBox2(q, vec2(own.x * 1.05, own.y * 0.36), own.y * 0.32);
    d = mix(d, min(crossV, crossH), awake);
  }

  if (happyStyle > 0.5 && awake > 0.2) {
    float arch = abs(q.y + (q.x * q.x) / (own.x * 1.32) - own.y * 0.28) - own.x * 0.24;
    float clip = abs(q.x) - own.x * 1.05;
    d = mix(d, smax(arch, clip, 0.012), awake);
  }

  float out_ = side * q.x / max(own.x, 1e-4);
  float rise = own.y / 1.15;
  float upper = q.y - rise * (mix(2.0, uLids.x, awake) + uLids.y * out_);
  float lower = rise * (uLids.w * out_ - mix(2.0, uLids.z, awake)) - q.y;
  float blend = 0.24 * min(own.x, rise);
  d = smax(smax(d, upper, blend), lower, blend);

  float mask = 1.0 - smoothstep(-aa, aa, d);
  vec3 eyeCol = mix(vec3(0.14, 0.10, 0.30), vec3(0.05, 0.04, 0.12), smoothstep(-own.y, own.y, q.y));

  if (uEyeTune.x > 0.5) {
    float rimEdge = smoothstep(-aa * 3.5, 0.0, d);
    eyeCol = mix(mix(vec3(1.0), uHem, 0.16), vec3(0.08, 0.07, 0.18), rimEdge * 0.72);
  } else if (awake > 0.4 && happyStyle < 0.5 && sleepyStyle < 0.5) {
    vec2 g1p = q - vec2(-own.x * 0.26, own.y * 0.34);
    float g1 = 1.0 - smoothstep(0.0, aa * 0.9, length(g1p) - own.x * 0.29);
    vec2 g2p = q - vec2(own.x * 0.24, -own.y * 0.28);
    float g2 = 1.0 - smoothstep(0.0, aa * 0.9, length(g2p) - own.x * 0.13);
    eyeCol = mix(eyeCol, vec3(1.0), clamp(g1 + g2 * 0.7, 0.0, 1.0));
  }
  return vec4(mask, eyeCol);
}

float drawMouth(vec2 p, vec2 center, float aa) {
  if (uMouth < 0.5) return 0.0;
  vec2 q = p - center;
  float d = 1.0;
  if (uMouth < 1.5) {
    float arc = abs(q.y - (q.x * q.x) * 3.8 + 0.012) - 0.008;
    d = smax(arc, abs(q.x) - 0.046, 0.006);
  } else if (uMouth < 2.5) {
    float circle = length(q * vec2(1.0, 1.25)) - 0.034;
    d = smax(circle, q.y - 0.004, 0.006);
  } else if (uMouth < 3.5) {
    d = roundBox2(q, vec2(0.036, 0.007), 0.007);
  } else if (uMouth < 4.5) {
    d = length(q) - 0.022;
  } else {
    float l = abs(length(q - vec2(-0.021, 0.004)) - 0.021) - 0.007;
    float r = abs(length(q - vec2(0.021, 0.004)) - 0.021) - 0.007;
    d = smax(min(l, r), q.y - 0.002, 0.005);
  }
  return 1.0 - smoothstep(-aa, aa, d);
}

void main() {
  float minDim = min(uRes.x, uRes.y);
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / max(minDim, 1.0);
  float px = 1.0 / max(minDim, 1.0);

  vec2 sc = uv / (uZoom * 1.05);
  sc.y -= uLift + 0.005;
  sc.x -= uSway;

  // Orthographic camera ray-marched into true 3D local space
  mat3 turn = turnMatrix(uTurn);
  mat3 spin = spinMatrix(uSpin);
  vec3 pivot = vec3(0.0, 0.04, 0.0);
  vec3 ro = vec3(sc, 0.65);
  vec3 rd = vec3(0.0, 0.0, -1.0);

  float t = 0.0;
  float nearest = 1.0;
  bool hit = false;
  vec3 local = vec3(0.0);
  float headW = 0.228;
  float topY = 0.315;
  float botY = -0.285;
  float mat = 0.0;
  vec3 accCol = vec3(0.0);

  // Fast bounding check skips empty background pixels completely
  if (length(sc) < 0.54) {
    for (int i = 0; i < 40; i++) {
      vec3 wp = ro + rd * t;
      local = turn * (wp - pivot) + pivot;
      float d = sceneSdf(local, spin, headW, topY, botY, mat, accCol);
      if (d < nearest) nearest = d;
      if (d < 0.002) {
        hit = true;
        break;
      }
      t += max(d * 0.82, 0.012);
      if (t > 1.3) break;
    }
  }

  float aa = max(px * 1.4, 0.0025);
  float bodyAlpha = hit ? 1.0 : 1.0 - smoothstep(0.0, aa * 1.6, nearest);
  // Layer D: rotating chromatic outer aurora halo (never white wash!)
  float haloAng = atan(sc.y, sc.x);
  vec3 haloCol = mix(uCrown, uHem, 0.5 + 0.5 * sin(haloAng * 2.0 - uClock * 1.5));
  haloCol = mix(haloCol, uMid, 0.35 + 0.25 * cos(haloAng * 3.0 + uClock * 1.1));
  float aura = exp(-max(nearest, 0.0) / 0.115) * (0.28 + 0.18 * uHover + 0.20 * uFX.x + 0.12 * uAuroraTune.z) * uColorTune.x * (1.0 - bodyAlpha);

  vec3 color = haloCol;

  if (bodyAlpha > 0.001) {
    float morph = smoothstep(0.32, 0.92, uBall);
    float normY = clamp((topY - local.y) / max(topY - botY, 0.05), 0.0, 1.0);
    vec3 nrm = hit ? calcNormal(local, spin) : normalize(vec3(sc, 0.5));
    vec3 viewNrm = nrm * turn;
    float facing = clamp(viewNrm.z, 0.0, 1.0);
    float rim = 1.0 - facing;

    if (mat > 1.5) {
      color = mix(uHem, vec3(0.45, 0.85, 1.0), 0.35);
    } else if (mat > 0.5) {
      float specA = pow(max(dot(viewNrm, normalize(vec3(-0.35, 0.65, 0.72))), 0.0), 18.0);
      color = accCol * (0.82 + 0.28 * facing) + vec3(0.35 * specA);
    } else {
      vec3 sampP = mix(local, spin * local, morph);
      color = auroraField(sampP, normY);
      color = applyAuroraFx(color, sampP, viewNrm, normY, rim);

      // True 3D specular gloss + view-angle iridescent Fresnel rim glow!
      float spec = pow(max(dot(viewNrm, normalize(vec3(-0.36, 0.62, 0.72))), 0.0), 26.0);
      color *= 0.80 + 0.22 * facing;
      color = mix(color, vec3(1.0), clamp(0.38 * spec * uColorTune.y, 0.0, 0.78));
      float rimPhase = rim * 3.6 + normY * 2.2 + viewNrm.x * 1.8 + uClock * 0.85;
      vec3 iriRim = mix(mix(uCrown, uHem, 0.5 + 0.5 * sin(rimPhase)), vec3(1.0), 0.18);
      color = mix(color, iriRim, clamp(0.46 * pow(rim, 1.85) * uAuroraTune.y, 0.0, 0.82));

      // Surface-mapped 3D face (only on front hemisphere!)
      if (hit && nrm.z > 0.12) {
        float eyeY = mix(0.098, 0.025, morph);
        float eyeX = mix(0.088, 0.094, morph) * uEyeTune.y;
        vec2 gazeShift = uGaze * vec2(0.044, 0.028);
        vec2 faceP = local.xy;
        vec2 eyeL = vec2(-eyeX, eyeY) + gazeShift;
        vec2 eyeR = vec2(eyeX, eyeY) + gazeShift;

        float blushAmt = clamp(uEyeTune.z + uFX.x * 0.35, 0.0, 0.85);
        float bL = exp(-dot(faceP - (eyeL + vec2(-0.042, -0.082)), faceP - (eyeL + vec2(-0.042, -0.082))) / 0.0022);
        float bR = exp(-dot(faceP - (eyeR + vec2(0.042, -0.082)), faceP - (eyeR + vec2(0.042, -0.082))) / 0.0022);
        color = mix(color, vec3(1.0, 0.30, 0.60), clamp((bL + bR) * blushAmt, 0.0, 0.65));

        vec4 eL = drawCuteEye(faceP - eyeL, -1.0, uOpen.x, aa * 0.9);
        vec4 eR = drawCuteEye(faceP - eyeR, 1.0, uOpen.y, aa * 0.9);
        color = mix(color, eL.yzw, eL.x);
        color = mix(color, eR.yzw, eR.x);

        float mouthM = drawMouth(faceP, vec2(0.0, eyeY - 0.088) + gazeShift * 0.55, aa * 0.9) * (1.0 - morph * 0.6);
        color = mix(color, vec3(0.06, 0.05, 0.14), mouthM);
      }
    }
  }

  // Joyful floating sparkle burst on hop / spin / petting / combo!
  float spark = max(uFX.z, uFX.x * 0.65);
  float sparkAlpha = 0.0;
  if (spark > 0.05) {
    for (int i = 0; i < 4; i++) {
      float fi = float(i);
      vec2 sp = vec2(sin(fi * 2.1 + uClock * 2.2) * 0.32, 0.24 + fract(uClock * 0.65 + fi * 0.27) * 0.22);
      float star = exp(-length(sc - sp) * 28.0) * spark;
      sparkAlpha = max(sparkAlpha, star);
    }
  }

  float finalAlpha = clamp(bodyAlpha + aura + sparkAlpha, 0.0, 1.0);
  if (sparkAlpha > bodyAlpha && sparkAlpha > aura) {
    color = vec3(1.0, 0.94, 0.65);
  }
  gl_FragColor = vec4(color * finalAlpha, finalAlpha);
}
`;

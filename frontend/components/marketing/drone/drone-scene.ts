/**
 * Drone-cam city flight for the landing page.
 *
 * Plain three.js (no R3F / postprocessing) so the chunk stays small. Everything is
 * procedural — no models or textures to download. One instanced draw call for the
 * city, a handful of point clouds for traffic, guards and checkpoints, and cheap
 * additive meshes for beams, rings and data arcs. Glow comes from additive blending
 * rather than a bloom pass.
 *
 * The host component owns scroll: it hands us `getProgress()` (0..1 through the
 * flight section) and we ease the camera along a Catmull-Rom path toward it.
 */
import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  QuadraticBezierCurve3,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TubeGeometry,
  Vector3,
  WebGLRenderer,
  BackSide,
  type Material,
} from 'three';

export type DroneTarget = { x: number; y: number; visible: boolean };

export type DroneFrame = {
  /** Eased flight progress, 0..1. */
  progress: number;
  altitude: number;
  speed: number;
  heading: number;
  lat: number;
  lon: number;
  /** Screen-space anchors in CSS px relative to the host element. */
  targets: { guard: DroneTarget; site: DroneTarget; incident: DroneTarget; hq: DroneTarget };
};

export type DroneSceneOptions = {
  getProgress: () => number;
  onFrame?: (f: DroneFrame) => void;
  reduceMotion?: boolean;
  lowPower?: boolean;
  /** Shift the picture right so chapter copy on the left doesn't cover the action. */
  shiftRight?: () => number;
};

export type DroneSceneHandle = {
  setActive: (active: boolean) => void;
  dispose: () => void;
};

/* ------------------------------------------------------------------ helpers */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** 1 at chapter `i`, fading to 0 one chapter away. */
const bump = (c: number, i: number, width = 0.75) => clamp01(1 - Math.abs(c - i) / width);

const FOG_COLOR = new Color('#060605');
const FOG_DENSITY = 0.0066;

const FOG_GLSL = /* glsl */ `
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  vec3 applyFog(vec3 col, vec3 worldPos) {
    float d = length(worldPos - cameraPosition);
    float f = 1.0 - exp(-pow(uFogDensity * d, 2.0));
    return mix(col, uFogColor, clamp(f, 0.0, 1.0));
  }
  float fogAmount(vec3 worldPos) {
    float d = length(worldPos - cameraPosition);
    return clamp(1.0 - exp(-pow(uFogDensity * d, 2.0)), 0.0, 1.0);
  }
`;

const HASH_GLSL = /* glsl */ `
  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
`;

/* ------------------------------------------------------------------- layout */

const PITCH = 7; // lot spacing incl. street
const HQ_H = 30;
const AMBER = new Color('#FFB000');
const ORANGE = new Color('#FF7700');
const CREAM = new Color('#FFD985');
const ALERT = new Color('#FF3B14');

/** Client sites, in lot coordinates. Index 3 is the incident site. */
const SITE_LOTS: [number, number][] = [
  [-3, -2],
  [2, -4],
  [4, 2],
  [-2, 4],
  [-6, 1],
];
const INCIDENT_SITE = 3;
const GUARD_SITE = 0;
const PATROL_SITE = 1;

const lotToWorld = (gx: number, gz: number) => new Vector3(gx * PITCH, 0, gz * PITCH);

/** Camera waypoints: one per chapter (hero, sites, guards, patrol, incident, billing). */
function buildPaths() {
  const s0 = lotToWorld(...SITE_LOTS[GUARD_SITE]);
  const s1 = lotToWorld(...SITE_LOTS[PATROL_SITE]);
  const s3 = lotToWorld(...SITE_LOTS[INCIDENT_SITE]);
  const pos = [
    new Vector3(72, 58, 96),
    new Vector3(50, 46, 30),
    new Vector3(s0.x + 19, 21, s0.z + 17),
    new Vector3(s1.x - 6, 31, s1.z + 16),
    new Vector3(s3.x + 21, 22, s3.z + 12),
    new Vector3(-58, 100, 78),
  ];
  const look = [
    new Vector3(0, 3, 0),
    new Vector3(0, 0, -4),
    new Vector3(s0.x, 0, s0.z),
    new Vector3(s1.x, 0, s1.z),
    new Vector3(s3.x, 2, s3.z),
    new Vector3(2, 4, 2),
  ];
  return {
    waypoints: pos.map((p, i) => [p, look[i]] as const),
    pos: new CatmullRomCurve3(pos, false, 'centripetal'),
    look: new CatmullRomCurve3(look, false, 'centripetal'),
  };
}

/* -------------------------------------------------------------------- scene */

export function createDroneScene(host: HTMLElement, opts: DroneSceneOptions): DroneSceneHandle {
  const { getProgress, onFrame, reduceMotion = false, lowPower = false } = opts;
  const rand = mulberry32(20261201);

  const renderer = new WebGLRenderer({
    antialias: !lowPower && window.devicePixelRatio < 2,
    alpha: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  const maxDpr = lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
  let dpr = maxDpr;
  renderer.setPixelRatio(dpr);
  renderer.setClearColor(FOG_COLOR, 1);
  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.setAttribute('aria-hidden', 'true');
  host.appendChild(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(42, 1, 0.5, 700);

  const disposables: { dispose: () => void }[] = [];
  const track = <T extends { dispose: () => void }>(o: T) => {
    disposables.push(o);
    return o;
  };

  const shared = {
    uTime: { value: 0 },
    uFogColor: { value: FOG_COLOR },
    uFogDensity: { value: FOG_DENSITY },
  };

  /* --- sky dome: black with a low amber city glow on the horizon --- */
  {
    const geo = track(new SphereGeometry(500, 24, 12));
    const mat = track(
      new ShaderMaterial({
        side: BackSide,
        depthWrite: false,
        uniforms: { uGlow: { value: ORANGE } },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uGlow;
          varying vec3 vDir;
          void main() {
            float h = vDir.y;
            float glow = exp(-abs(h - 0.02) * 6.0) * 0.08 + exp(-abs(h) * 2.0) * 0.025;
            gl_FragColor = vec4(vec3(0.0235, 0.0235, 0.0196) + uGlow * glow, 1.0);
          }`,
      })
    );
    const sky = new Mesh(geo, mat);
    sky.frustumCulled = false;
    scene.add(sky);
  }

  /* --- city blocks --- */
  const GRID = lowPower ? 10 : 15; // half-extent in lots
  const paths = buildPaths();
  const pathSamples = paths.pos.getSpacedPoints(240);
  const siteKey = new Set(SITE_LOTS.map(([x, z]) => `${x},${z}`));

  type Lot = { x: number; z: number; w: number; d: number; h: number; kind: number; seed: number };
  const lots: Lot[] = [];
  for (let gx = -GRID; gx <= GRID; gx++) {
    for (let gz = -GRID; gz <= GRID; gz++) {
      const r = Math.hypot(gx, gz) / GRID;
      if (r > 1.02) continue;
      const isSite = siteKey.has(`${gx},${gz}`);
      const isHq = gx === 0 && gz === 0;
      // Parks / plazas: leave some lots empty so the grid breathes.
      if (!isSite && !isHq && rand() < 0.13) continue;
      const falloff = Math.pow(1 - r, 1.4);
      let h = 1.2 + Math.pow(rand(), 3) * 17 * falloff + rand() * 2.5 * falloff;
      if (rand() < 0.035 * falloff) h += 11;
      // Keep the blocks around each client site low so the site and its guards read.
      if (SITE_LOTS.some(([sx, sz]) => Math.max(Math.abs(sx - gx), Math.abs(sz - gz)) === 1)) h = Math.min(h, 4.2);
      let w = 3.2 + rand() * 1.9;
      let d = 3.2 + rand() * 1.9;
      let kind = 0;
      if (isSite) {
        h = 6.5 + rand() * 1.5;
        w = 4.2;
        d = 4.2;
        kind = 1;
      }
      if (isHq) {
        h = HQ_H;
        w = 4.6;
        d = 4.6;
        kind = 2;
      }
      const x = gx * PITCH + (kind ? 0 : (rand() - 0.5) * 0.6);
      const z = gz * PITCH + (kind ? 0 : (rand() - 0.5) * 0.6);
      // Keep the drone's flight line clear of rooftops.
      if (!isHq) {
        for (const p of pathSamples) {
          const dist = Math.hypot(p.x - x, p.z - z);
          if (dist < 9) h = Math.min(h, Math.max(1.2, p.y - 6 - (9 - dist) * 0.5));
        }
        // Clear the line of sight from each chapter's camera to its subject.
        for (const [cp, lk] of paths.waypoints.slice(1, 5)) {
          const dx = lk.x - cp.x;
          const dz = lk.z - cp.z;
          const len2 = dx * dx + dz * dz;
          const t = Math.max(0, Math.min(1, ((x - cp.x) * dx + (z - cp.z) * dz) / len2));
          if (t < 0.05 || t > 0.8) continue;
          const lateral = Math.hypot(cp.x + dx * t - x, cp.z + dz * t - z);
          if (lateral < 6) h = Math.min(h, Math.max(1.2, cp.y + (lk.y - cp.y) * t - 3));
        }
      }
      lots.push({ x, z, w, d, h, kind, seed: rand() });
    }
  }

  const buildingMat = track(
    new ShaderMaterial({
      uniforms: {
        ...shared,
        uSiteGlow: { value: 0.3 },
        uIncident: { value: 0 },
        uIncidentPos: { value: lotToWorld(...SITE_LOTS[INCIDENT_SITE]) },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        attribute float aKind;
        varying vec3 vW;
        varying vec3 vN;
        varying vec3 vL;
        varying float vSeed;
        varying float vKind;
        void main() {
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vW = w.xyz;
          vN = normal;
          vL = position;
          vSeed = aSeed;
          vKind = aKind;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSiteGlow;
        uniform float uIncident;
        uniform vec3 uIncidentPos;
        varying vec3 vW;
        varying vec3 vN;
        varying vec3 vL;
        varying float vSeed;
        varying float vKind;
        ${FOG_GLSL}
        ${HASH_GLSL}
        void main() {
          float side = 1.0 - step(0.5, abs(vN.y));
          vec3 col = vec3(0.028, 0.026, 0.023) + vec3(0.03, 0.022, 0.012) * vL.y;

          // Windows on side faces, in world units so every tower shares one scale.
          vec2 uv = abs(vN.x) > 0.5 ? vec2(vW.z, vW.y) : vec2(vW.x, vW.y);
          vec2 cell = vec2(0.5, 0.7);
          vec2 id = floor(uv / cell);
          vec2 f = fract(uv / cell);
          float frame = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.78);
          // Quantise per-face inputs so interpolation noise can't flip the hash.
          vec3 n = sign(vN) * step(0.5, abs(vN));
          float sd = floor(vSeed * 97.0);
          float h = hash(id + sd + n.xz * 13.0);
          float lit = step(0.8, h) * frame * side * step(0.7, vW.y);
          float flick = 0.75 + 0.25 * sin(uTime * (0.6 + h * 2.0) + h * 40.0);
          vec3 warm = mix(vec3(1.0, 0.56, 0.16), vec3(1.0, 0.86, 0.62), hash(id + 3.1));
          vec3 windows = warm * lit * (0.35 + 0.75 * hash(id + 7.7)) * flick;
          // When a window is smaller than ~a pixel, swap the pattern for its average
          // glow: no shimmer on distant towers, which is what makes it feel smooth.
          vec2 fw = fwidth(uv / cell);
          float detail = 1.0 - smoothstep(0.25, 0.6, max(fw.x, fw.y));
          vec3 avg = vec3(1.0, 0.62, 0.25) * 0.075 * side * step(0.7, vW.y);
          col += mix(avg, windows, detail);

          // Corner edges + roofline: the thin amber wire look.
          float edgeU = abs(vN.x) > 0.5 ? vL.z : vL.x;
          float edge = smoothstep(0.47, 0.5, abs(edgeU)) * side;
          float roof = smoothstep(0.975, 1.0, vL.y) * side;
          float kindBoost = vKind > 0.5 ? 2.6 : 0.7;
          col += vec3(1.0, 0.48, 0.08) * (edge * 0.05 + roof * 0.35) * kindBoost;

          // Client sites: warm pulse up the facade.
          if (vKind > 0.5 && vKind < 1.5) {
            float scan = smoothstep(0.0, 0.08, fract(vL.y - uTime * 0.25)) * (1.0 - smoothstep(0.08, 0.2, fract(vL.y - uTime * 0.25)));
            col += vec3(1.0, 0.45, 0.05) * uSiteGlow * (0.08 + scan * 0.35) * side;
            float near = 1.0 - smoothstep(1.0, 4.0, length(vW.xz - uIncidentPos.xz));
            col += vec3(1.0, 0.12, 0.03) * uIncident * near * (0.25 + 0.2 * sin(uTime * 6.0)) * side;
          }
          // HQ crown.
          if (vKind > 1.5) {
            col += vec3(1.0, 0.55, 0.1) * smoothstep(0.9, 1.0, vL.y) * 0.6 * side;
          }
          if (vN.y > 0.5) col = vec3(0.04, 0.037, 0.033);

          gl_FragColor = vec4(applyFog(col, vW), 1.0);
        }`,
    })
  );

  {
    const geo = track(new BoxGeometry(1, 1, 1));
    geo.translate(0, 0.5, 0);
    const seeds = new Float32Array(lots.length);
    const kinds = new Float32Array(lots.length);
    lots.forEach((l, i) => {
      seeds[i] = l.seed;
      kinds[i] = l.kind;
    });
    geo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 1));
    geo.setAttribute('aKind', new InstancedBufferAttribute(kinds, 1));
    const city = new InstancedMesh(geo, buildingMat, lots.length);
    const m = new Matrix4();
    lots.forEach((l, i) => {
      m.makeScale(l.w, l.h, l.d);
      m.setPosition(l.x, 0, l.z);
      city.setMatrixAt(i, m);
    });
    city.instanceMatrix.needsUpdate = true;
    city.frustumCulled = false;
    scene.add(city);
  }

  /* --- ground: street grid, survey grid and the drone's scan sweep --- */
  const groundMat = track(
    new ShaderMaterial({
      uniforms: {
        ...shared,
        uPitch: { value: PITCH },
        uScan: { value: new Vector3() },
        uScanAmt: { value: 0 },
        uRadius: { value: (GRID + 1) * PITCH },
      },
      vertexShader: /* glsl */ `
        varying vec3 vW;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uPitch;
        uniform vec3 uScan;
        uniform float uScanAmt;
        uniform float uRadius;
        varying vec3 vW;
        ${FOG_GLSL}
        float line(float coord, float width) {
          float d = abs(fract(coord) - 0.5);
          float fw = fwidth(coord);
          return 1.0 - smoothstep(width, width + fw * 1.5, 0.5 - d);
        }
        void main() {
          vec2 p = vW.xz;
          vec3 col = vec3(0.016, 0.015, 0.013);

          // Street centre lines (dashed) + kerbs.
          vec2 s = abs(fract(p / uPitch) - 0.5) * uPitch; // distance to street centre
          float dashX = step(0.5, fract(p.x * 0.6));
          float dashZ = step(0.5, fract(p.y * 0.6));
          float centre = (1.0 - smoothstep(0.03, 0.09, s.x)) * dashZ + (1.0 - smoothstep(0.03, 0.09, s.y)) * dashX;
          float kerb = (1.0 - smoothstep(0.0, 0.06, abs(s.x - 0.95))) + (1.0 - smoothstep(0.0, 0.06, abs(s.y - 0.95)));
          col += vec3(1.0, 0.62, 0.2) * centre * 0.12;
          col += vec3(0.5, 0.35, 0.2) * kerb * 0.05;

          // Survey grid every 4 lots.
          vec2 g = p / (uPitch * 4.0);
          vec2 gd = abs(fract(g) - 0.5);
          vec2 gw = fwidth(g);
          float grid = max(1.0 - smoothstep(0.0, gw.x * 1.2, 0.5 - gd.x), 1.0 - smoothstep(0.0, gw.y * 1.2, 0.5 - gd.y));
          col += vec3(1.0, 0.55, 0.1) * grid * 0.06;

          // Drone scan: expanding rings + rotating sweep around the focus point.
          vec2 q = p - uScan.xz;
          float r = length(q);
          float ring = 1.0 - smoothstep(0.0, 0.35, abs(fract(r / 9.0 - uTime * 0.35) - 0.5) * 9.0 - 4.1);
          float ang = atan(q.y, q.x);
          float sweep = pow(fract((ang + uTime * 1.4) / 6.28318), 6.0);
          float inside = 1.0 - smoothstep(18.0, 26.0, r);
          float scan = (ring * 0.16 + sweep * 0.2) * inside;
          col += vec3(1.0, 0.6, 0.1) * scan * uScanAmt;

          // Fade the city edge into the dark.
          col *= 1.0 - smoothstep(uRadius * 0.85, uRadius * 1.25, length(p));
          gl_FragColor = vec4(applyFog(col, vW), 1.0);
        }`,
    })
  );
  {
    const geo = track(new PlaneGeometry(900, 900, 1, 1));
    geo.rotateX(-Math.PI / 2);
    const ground = new Mesh(geo, groundMat);
    ground.frustumCulled = false;
    scene.add(ground);
  }

  /* --- additive point sprites (traffic, guards, checkpoints, dust) --- */
  const pointVS = /* glsl */ `
    attribute vec3 aColor;
    attribute float aSize;
    varying vec3 vColor;
    varying float vFog;
    uniform float uPx;
    uniform vec3 uFogColor;
    uniform float uFogDensity;
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vec4 mv = viewMatrix * w;
      vColor = aColor;
      float d = length(w.xyz - cameraPosition);
      vFog = clamp(1.0 - exp(-pow(uFogDensity * d, 2.0)), 0.0, 1.0);
      gl_PointSize = aSize * uPx / max(-mv.z, 0.1);
      gl_Position = projectionMatrix * mv;
    }`;
  const pointFS = /* glsl */ `
    varying vec3 vColor;
    varying float vFog;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      float d = length(c);
      float core = 1.0 - smoothstep(0.05, 0.16, d);
      float halo = pow(1.0 - smoothstep(0.0, 0.5, d), 2.4) * 0.55;
      float a = (core + halo) * (1.0 - vFog);
      gl_FragColor = vec4(vColor * a, a);
    }`;
  const pxUniform = { value: 600 };
  const makePointMat = () =>
    track(
      new ShaderMaterial({
        uniforms: { ...shared, uPx: pxUniform },
        vertexShader: pointVS,
        fragmentShader: pointFS,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      })
    );

  /* traffic: animated entirely on the GPU */
  {
    const n = lowPower ? 220 : 520;
    const base = new Float32Array(n * 3);
    const color = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const motion = new Float32Array(n * 4); // axis, line, speed, offset
    const L = (GRID * 2 + 1) * PITCH;
    for (let i = 0; i < n; i++) {
      const axis = rand() < 0.5 ? 0 : 1;
      const street = Math.floor(rand() * (GRID * 2)) - GRID + 0.5;
      const dir = rand() < 0.5 ? 1 : -1;
      const lane = dir * 0.45;
      motion.set([axis, street * PITCH + lane, dir * (3 + rand() * 5), rand() * L], i * 4);
      const c = dir > 0 ? CREAM : ALERT;
      color.set([c.r, c.g * (dir > 0 ? 1 : 0.5), c.b], i * 3);
      size[i] = 0.55 + rand() * 0.3;
    }
    const geo = track(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(base, 3));
    geo.setAttribute('aColor', new BufferAttribute(color, 3));
    geo.setAttribute('aSize', new BufferAttribute(size, 1));
    geo.setAttribute('aMotion', new BufferAttribute(motion, 4));
    const mat = makePointMat();
    mat.uniforms.uLen = { value: L };
    mat.vertexShader = pointVS
      .replace('attribute float aSize;', 'attribute float aSize;\n    attribute vec4 aMotion;\n    uniform float uTime;\n    uniform float uLen;')
      .replace(
        'vec4 w = modelMatrix * vec4(position, 1.0);',
        `float s = mod(aMotion.w + uTime * aMotion.z, uLen) - uLen * 0.5;
      vec3 pos = aMotion.x < 0.5 ? vec3(s, 0.18, aMotion.y) : vec3(aMotion.y, 0.18, s);
      vec4 w = modelMatrix * vec4(pos, 1.0);`
      );
    const pts = new Points(geo, mat);
    pts.frustumCulled = false;
    scene.add(pts);
  }

  /* dust: slow amber specks hanging in the air */
  {
    const n = lowPower ? 260 : 650;
    const pos = new Float32Array(n * 3);
    const color = new Float32Array(n * 3);
    const size = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos.set([(rand() - 0.5) * 200, rand() * 70 + 2, (rand() - 0.5) * 200], i * 3);
      const c = rand() < 0.7 ? AMBER : CREAM;
      const k = 0.25 + rand() * 0.35;
      color.set([c.r * k, c.g * k, c.b * k], i * 3);
      size[i] = 0.25 + rand() * 0.35;
    }
    const geo = track(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new BufferAttribute(color, 3));
    geo.setAttribute('aSize', new BufferAttribute(size, 1));
    const mat = makePointMat();
    mat.vertexShader = pointVS
      .replace('attribute float aSize;', 'attribute float aSize;\n    uniform float uTime;')
      .replace(
        'vec4 w = modelMatrix * vec4(position, 1.0);',
        `vec3 pos = position + vec3(sin(uTime * 0.2 + position.y), sin(uTime * 0.3 + position.x) * 0.6, cos(uTime * 0.17 + position.z));
      vec4 w = modelMatrix * vec4(pos, 1.0);`
      );
    const pts = new Points(geo, mat);
    pts.frustumCulled = false;
    scene.add(pts);
  }

  /* --- sites: ground rings + light beams --- */
  const sitePos = SITE_LOTS.map(([x, z]) => lotToWorld(x, z));
  const ringMats: ShaderMaterial[] = [];
  const beamMats: ShaderMaterial[] = [];
  {
    const ringGeo = track(new PlaneGeometry(16, 16));
    ringGeo.rotateX(-Math.PI / 2);
    const beamGeo = track(new CylinderGeometry(0.35, 1.1, 70, 20, 1, true));
    beamGeo.translate(0, 35, 0);
    sitePos.forEach((p, i) => {
      const isIncident = i === INCIDENT_SITE;
      const ringMat = track(
        new ShaderMaterial({
          uniforms: {
            ...shared,
            uColor: { value: (isIncident ? ALERT : AMBER).clone() },
            uAmt: { value: 0.3 },
            uPhase: { value: i * 0.7 },
            uSpeed: { value: isIncident ? 1.4 : 0.5 },
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv; varying vec3 vW;
            void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uColor; uniform float uAmt; uniform float uTime; uniform float uPhase; uniform float uSpeed;
            varying vec2 vUv; varying vec3 vW;
            ${FOG_GLSL}
            void main() {
              vec2 c = vUv - 0.5;
              float r = length(c) * 2.0;
              float base = 1.0 - smoothstep(0.0, 0.025, abs(r - 0.62));
              // Square "site boundary" brackets.
              vec2 a = abs(c) * 2.0;
              float sq = max(a.x, a.y);
              float bracket = (1.0 - smoothstep(0.0, 0.02, abs(sq - 0.46))) * step(0.3, min(a.x, a.y));
              float t = fract(uTime * uSpeed + uPhase);
              float pulse = (1.0 - smoothstep(0.0, 0.03, abs(r - t))) * (1.0 - t);
              float a2 = (base * 0.7 + pulse + bracket * 0.6) * uAmt * (1.0 - fogAmount(vW));
              gl_FragColor = vec4(uColor * a2, a2);
            }`,
          transparent: true,
          depthWrite: false,
          blending: AdditiveBlending,
        })
      );
      const ring = new Mesh(ringGeo, ringMat);
      ring.position.set(p.x, 0.06, p.z);
      ring.frustumCulled = false;
      scene.add(ring);
      ringMats.push(ringMat);

      const beamMat = track(
        new ShaderMaterial({
          uniforms: {
            ...shared,
            uColor: { value: (isIncident ? ALERT : ORANGE).clone() },
            uAmt: { value: 0.2 },
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv; varying vec3 vW; varying vec3 vN;
            void main() { vUv = uv; vN = normalize(normalMatrix * normal); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uColor; uniform float uAmt; uniform float uTime;
            varying vec2 vUv; varying vec3 vW; varying vec3 vN;
            ${FOG_GLSL}
            void main() {
              float fres = pow(1.0 - abs(vN.z), 1.5);
              float v = pow(1.0 - vUv.y, 2.2);
              float band = 0.8 + 0.2 * sin(vUv.y * 40.0 - uTime * 3.0);
              float a = v * (0.35 + 0.65 * (1.0 - fres)) * band * uAmt * (1.0 - fogAmount(vW) * 0.8);
              gl_FragColor = vec4(uColor * a, a);
            }`,
          transparent: true,
          depthWrite: false,
          side: DoubleSide,
          blending: AdditiveBlending,
        })
      );
      const beam = new Mesh(beamGeo, beamMat);
      beam.position.set(p.x, 0, p.z);
      beam.frustumCulled = false;
      scene.add(beam);
      beamMats.push(beamMat);
    });
  }

  /* --- guards patrolling the street loop around each site + checkpoints --- */
  type Guard = { site: number; phase: number; speed: number; dir: number };
  const guards: Guard[] = [];
  sitePos.forEach((_, s) => {
    const count = s === GUARD_SITE || s === PATROL_SITE ? 3 : 2;
    for (let k = 0; k < count; k++) {
      guards.push({ site: s, phase: k / count + rand() * 0.1, speed: 0.018 + rand() * 0.01, dir: rand() < 0.5 ? 1 : -1 });
    }
  });
  const LOOP = 3.55; // half-size of the patrol square (street around the lot)
  const loopPoint = (site: number, t: number, out: Vector3) => {
    const c = sitePos[site];
    const u = ((t % 1) + 1) % 1;
    const seg = Math.floor(u * 4);
    const f = u * 4 - seg;
    const a = -LOOP + f * 2 * LOOP;
    if (seg === 0) out.set(c.x + a, 0.5, c.z - LOOP);
    else if (seg === 1) out.set(c.x + LOOP, 0.5, c.z + a);
    else if (seg === 2) out.set(c.x - a, 0.5, c.z + LOOP);
    else out.set(c.x - LOOP, 0.5, c.z - a);
    return out;
  };

  const guardGeo = track(new BufferGeometry());
  const guardPos = new Float32Array(guards.length * 3);
  const guardColor = new Float32Array(guards.length * 3);
  const guardSize = new Float32Array(guards.length);
  guards.forEach((_, i) => {
    guardColor.set([CREAM.r * 1.4, CREAM.g * 1.3, CREAM.b], i * 3);
    guardSize[i] = 2.6;
  });
  guardGeo.setAttribute('position', new BufferAttribute(guardPos, 3));
  guardGeo.setAttribute('aColor', new BufferAttribute(guardColor, 3));
  guardGeo.setAttribute('aSize', new BufferAttribute(guardSize, 1));
  {
    const pts = new Points(guardGeo, makePointMat());
    pts.frustumCulled = false;
    scene.add(pts);
  }

  const checkpoints: { pos: Vector3; flash: number }[] = [];
  sitePos.forEach((c) => {
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      checkpoints.push({ pos: new Vector3(c.x + sx * LOOP, 0.35, c.z + sz * LOOP), flash: 0 });
    }
  });
  const cpGeo = track(new BufferGeometry());
  const cpPos = new Float32Array(checkpoints.length * 3);
  const cpColor = new Float32Array(checkpoints.length * 3);
  const cpSize = new Float32Array(checkpoints.length);
  checkpoints.forEach((cp, i) => cpPos.set([cp.pos.x, cp.pos.y, cp.pos.z], i * 3));
  cpGeo.setAttribute('position', new BufferAttribute(cpPos, 3));
  cpGeo.setAttribute('aColor', new BufferAttribute(cpColor, 3));
  cpGeo.setAttribute('aSize', new BufferAttribute(cpSize, 1));
  {
    const mat = makePointMat();
    // Diamond-shaped checkpoint markers.
    mat.fragmentShader = /* glsl */ `
      varying vec3 vColor;
      varying float vFog;
      void main() {
        vec2 c = abs(gl_PointCoord - 0.5);
        float d = c.x + c.y;
        float outline = 1.0 - smoothstep(0.0, 0.05, abs(d - 0.22));
        float fill = 1.0 - smoothstep(0.08, 0.12, d);
        float halo = pow(1.0 - smoothstep(0.0, 0.5, d), 3.0) * 0.4;
        float a = (outline + fill + halo) * (1.0 - vFog);
        gl_FragColor = vec4(vColor * a, a);
      }`;
    const pts = new Points(cpGeo, mat);
    pts.frustumCulled = false;
    scene.add(pts);
  }

  /* --- data arcs from every site into the HQ tower (payroll / billing) --- */
  const arcMats: ShaderMaterial[] = [];
  {
    const hqTop = new Vector3(0, HQ_H, 0);
    sitePos.forEach((p, i) => {
      const from = new Vector3(p.x, 8, p.z);
      const mid = from.clone().lerp(hqTop, 0.5);
      mid.y += 22;
      const curve = new QuadraticBezierCurve3(from, mid, hqTop);
      const geo = track(new TubeGeometry(curve, 48, 0.14, 5, false));
      const mat = track(
        new ShaderMaterial({
          uniforms: { ...shared, uAmt: { value: 0 }, uPhase: { value: i * 0.21 } },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
          fragmentShader: /* glsl */ `
            uniform float uAmt; uniform float uTime; uniform float uPhase;
            varying vec2 vUv;
            void main() {
              float head = fract(uTime * 0.45 + uPhase);
              float tail = smoothstep(head - 0.25, head, vUv.x) * step(vUv.x, head);
              float a = (0.32 + tail * 1.3) * uAmt;
              vec3 col = mix(vec3(1.0, 0.47, 0.0), vec3(1.0, 0.85, 0.52), tail);
              gl_FragColor = vec4(col * a, a);
            }`,
          transparent: true,
          depthWrite: false,
          blending: AdditiveBlending,
        })
      );
      const arc = new Mesh(geo, mat);
      arc.frustumCulled = false;
      scene.add(arc);
      arcMats.push(mat);
    });
  }

  /* ------------------------------------------------------------- loop */

  let width = 1;
  let height = 1;
  const resize = () => {
    const r = host.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Narrow screens need a wider lens to keep the city in frame.
    camera.fov = width / height < 0.8 ? 58 : 42;
    const shift = opts.shiftRight ? opts.shiftRight() : 0;
    if (shift) camera.setViewOffset(width, height, -width * shift, 0, width, height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    pxUniform.value = (height * dpr) / (2 * Math.tan((camera.fov * Math.PI) / 360));
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  let pointerX = 0;
  let pointerY = 0;
  const onPointer = (e: PointerEvent) => {
    pointerX = (e.clientX / window.innerWidth) * 2 - 1;
    pointerY = (e.clientY / window.innerHeight) * 2 - 1;
  };
  if (!reduceMotion) window.addEventListener('pointermove', onPointer, { passive: true });

  const camPos = new Vector3();
  const camLook = new Vector3();
  const tmpPos = new Vector3();
  const tmpLook = new Vector3();
  const tmp = new Vector3();
  const lastPos = new Vector3();
  let eased = clamp01(getProgress());
  paths.pos.getPoint(eased, camPos);
  paths.look.getPoint(eased, camLook);
  lastPos.copy(camPos);
  let px = 0;
  let py = 0;

  const project = (v: Vector3): DroneTarget => {
    tmp.copy(v).project(camera);
    const visible = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
    return { x: (tmp.x * 0.5 + 0.5) * width, y: (-tmp.y * 0.5 + 0.5) * height, visible };
  };

  const guardWorld = guards.map(() => new Vector3());
  const hqTarget = new Vector3(0, HQ_H, 0);
  const siteTarget = sitePos[PATROL_SITE].clone().setY(6);
  const incidentTarget = sitePos[INCIDENT_SITE].clone().setY(5);

  let raf = 0;
  let running = false;
  let last = performance.now();
  let time = 0;
  let slowFrames = 0;
  let sampleFrames = 0;
  let telemetryClock = 0;
  const frame: DroneFrame = {
    progress: 0,
    altitude: 0,
    speed: 0,
    heading: 0,
    lat: 0,
    lon: 0,
    targets: {
      guard: { x: 0, y: 0, visible: false },
      site: { x: 0, y: 0, visible: false },
      incident: { x: 0, y: 0, visible: false },
      hq: { x: 0, y: 0, visible: false },
    },
  };

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!reduceMotion) time += dt;
    shared.uTime.value = time;

    // Ease toward the scroll position like a real drone pilot would.
    const target = clamp01(getProgress());
    eased = reduceMotion ? target : eased + (target - eased) * (1 - Math.exp(-dt * 2.6));
    const c = eased * 5;

    paths.pos.getPoint(eased, tmpPos);
    paths.look.getPoint(eased, tmpLook);
    // Slow orbit while parked on the hero shot.
    const orbit = bump(c, 0, 1) * (reduceMotion ? 0 : 1);
    if (orbit > 0) {
      const a = Math.sin(time * 0.06) * 0.22 * orbit;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const x = tmpPos.x;
      const z = tmpPos.z;
      tmpPos.x = x * cos - z * sin;
      tmpPos.z = x * sin + z * cos;
    }
    camPos.copy(tmpPos);
    camLook.copy(tmpLook);

    // Hover wobble + pointer parallax.
    if (!reduceMotion) {
      px += (pointerX - px) * (1 - Math.exp(-dt * 2));
      py += (pointerY - py) * (1 - Math.exp(-dt * 2));
      camPos.x += Math.sin(time * 0.9) * 0.18 + px * 2.2;
      camPos.y += Math.sin(time * 1.3) * 0.12 - py * 1.2;
      camPos.z += Math.cos(time * 0.7) * 0.18;
    }
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    if (!reduceMotion) camera.rotation.z += Math.sin(time * 0.5) * 0.006 - px * 0.015;

    // Chapter-driven emphasis.
    const wSites = Math.max(bump(c, 1), 0.25);
    const wGuards = bump(c, 2);
    const wPatrol = bump(c, 3);
    const wIncident = bump(c, 4);
    const wBilling = bump(c, 5, 1);
    buildingMat.uniforms.uSiteGlow.value = wSites + wPatrol * 0.5 + wBilling * 0.6;
    buildingMat.uniforms.uIncident.value = wIncident;
    ringMats.forEach((m, i) => {
      m.uniforms.uAmt.value = i === INCIDENT_SITE ? 0.3 + wIncident * 1.4 : 0.3 + wSites * 0.9 + (i === PATROL_SITE ? wPatrol * 0.8 : 0);
    });
    beamMats.forEach((m, i) => {
      m.uniforms.uAmt.value = i === INCIDENT_SITE ? 0.15 + wIncident * 0.9 : 0.12 + wSites * 0.45 + wBilling * 0.25;
    });
    arcMats.forEach((m) => (m.uniforms.uAmt.value = wBilling));
    groundMat.uniforms.uScan.value.copy(camLook);
    groundMat.uniforms.uScanAmt.value = Math.max(wGuards, wPatrol, wIncident * 0.6, bump(c, 0, 1) * 0.35);

    // Guards walk their loops; checkpoints flash when passed.
    guards.forEach((g, i) => {
      loopPoint(g.site, g.phase + time * g.speed * g.dir, guardWorld[i]);
      guardPos.set([guardWorld[i].x, guardWorld[i].y, guardWorld[i].z], i * 3);
    });
    guardGeo.attributes.position.needsUpdate = true;
    checkpoints.forEach((cp, i) => {
      for (const gw of guardWorld) {
        if (Math.abs(gw.x - cp.pos.x) + Math.abs(gw.z - cp.pos.z) < 0.6) cp.flash = 1;
      }
      cp.flash = Math.max(0, cp.flash - dt * 0.9);
      const f = cp.flash;
      const boost = 0.6 + wPatrol * 0.8;
      // Idle amber -> scanned green-white flash.
      cpColor.set([(0.95 - f * 0.55) * boost, (0.55 + f * 0.45) * boost, (0.08 + f * 0.35) * boost], i * 3);
      cpSize[i] = 1.6 + f * 1.6 + wPatrol * 0.6;
    });
    cpGeo.attributes.aColor.needsUpdate = true;
    cpGeo.attributes.aSize.needsUpdate = true;

    renderer.render(scene, camera);

    // HUD telemetry (throttled — the DOM doesn't need 60 Hz numbers).
    telemetryClock += dt;
    if (onFrame && (telemetryClock > 0.066 || reduceMotion)) {
      const speed = camPos.distanceTo(lastPos) / Math.max(telemetryClock, 1e-3);
      lastPos.copy(camPos);
      telemetryClock = 0;
      camera.getWorldDirection(tmp);
      frame.progress = eased;
      frame.altitude = camPos.y * 3.2;
      frame.speed = speed * 0.9;
      frame.heading = ((Math.atan2(tmp.x, -tmp.z) * 180) / Math.PI + 360) % 360;
      frame.lat = 51.5072 - camPos.z * 0.00009;
      frame.lon = -0.1276 + camPos.x * 0.00014;
      // Lock onto whichever guard at the featured site is nearest the drone.
      let best = 0;
      let bestD = Infinity;
      guards.forEach((g, i) => {
        if (g.site !== GUARD_SITE) return;
        const d = guardWorld[i].distanceToSquared(camPos);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      frame.targets.guard = project(guardWorld[best]);
      frame.targets.site = project(siteTarget);
      frame.targets.incident = project(incidentTarget);
      frame.targets.hq = project(hqTarget);
      onFrame(frame);
    }

    // Adaptive resolution: if we're consistently slow, drop pixel ratio.
    sampleFrames++;
    if (dt > 0.024) slowFrames++;
    if (sampleFrames >= 90) {
      if (slowFrames > 45 && dpr > 0.75) {
        dpr = Math.max(0.75, dpr - 0.25);
        renderer.setPixelRatio(dpr);
        resize();
      }
      sampleFrames = 0;
      slowFrames = 0;
    }
  };

  const setActive = (active: boolean) => {
    if (active === running) return;
    running = active;
    if (active) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(raf);
    }
  };

  const onVisibility = () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else if (running) {
      last = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  setActive(true);

  return {
    setActive,
    dispose: () => {
      cancelAnimationFrame(raf);
      running = false;
      ro.disconnect();
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVisibility);
      disposables.forEach((d) => d.dispose());
      scene.traverse((o) => {
        const m = (o as Mesh).material as Material | Material[] | undefined;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

/**
 * Tiny shared runtime for the marketing-page 3D backdrops.
 *
 * Owns the boring parts every scene needs — renderer, resize, pointer, scroll,
 * pause-when-hidden, adaptive resolution, disposal — so each scene module is just
 * "build some meshes, update them per frame". Scenes render onto a transparent
 * canvas so the page's own theme background shows through.
 */
import { AdditiveBlending, Color, NormalBlending, PerspectiveCamera, Scene, ShaderMaterial, WebGLRenderer } from 'three';

export type Palette = { a: string; b: string; c?: string };

export type SceneCtx = {
  scene: Scene;
  camera: PerspectiveCamera;
  renderer: WebGLRenderer;
  width: number;
  height: number;
  /** Smoothed pointer, -1..1 on both axes. */
  pointer: { x: number; y: number };
  /** 0 when the host's top enters the viewport bottom, 1 when its bottom leaves the top. */
  scroll: number;
  time: number;
  dt: number;
  dpr: number;
  lowPower: boolean;
  reduceMotion: boolean;
  /** Drawn on the light page background: glow (additive) blending would vanish on white. */
  light: boolean;
  colors: { a: Color; b: Color; c: Color };
};

export type SceneInstance = {
  update: (ctx: SceneCtx) => void;
  resize?: (ctx: SceneCtx) => void;
  dispose?: () => void;
};

export type SceneFactory = (ctx: SceneCtx) => SceneInstance;

export type SceneHandle = { setActive: (on: boolean) => void; dispose: () => void };

export function runScene(
  host: HTMLElement,
  factory: SceneFactory,
  opts: { palette: Palette; reduceMotion: boolean; lowPower: boolean; light?: boolean; fov?: number }
): SceneHandle {
  const renderer = new WebGLRenderer({
    antialias: !opts.lowPower && window.devicePixelRatio < 2,
    alpha: true,
    stencil: false,
    powerPreference: 'high-performance',
  });
  const maxDpr = opts.lowPower ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(maxDpr);
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%' });
  host.appendChild(canvas);

  const camera = new PerspectiveCamera(opts.fov ?? 40, 1, 0.1, 400);
  const ctx: SceneCtx = {
    scene: new Scene(),
    camera,
    renderer,
    width: 1,
    height: 1,
    pointer: { x: 0, y: 0 },
    scroll: 0,
    time: 0,
    dt: 0,
    dpr: maxDpr,
    lowPower: opts.lowPower,
    reduceMotion: opts.reduceMotion,
    light: Boolean(opts.light),
    colors: {
      a: new Color(opts.palette.a),
      b: new Color(opts.palette.b),
      c: new Color(opts.palette.c ?? opts.palette.b),
    },
  };
  const inst = factory(ctx);

  // On white, additive glow disappears. Our shaders write premultiplied colour
  // (col * a, a), so normal blending with premultiplied alpha draws them as ink.
  if (ctx.light) {
    ctx.scene.traverse((o) => {
      const mats = (o as unknown as { material?: ShaderMaterial | ShaderMaterial[] }).material;
      (Array.isArray(mats) ? mats : mats ? [mats] : []).forEach((m) => {
        if (m.blending === AdditiveBlending) {
          m.blending = NormalBlending;
          m.premultipliedAlpha = true;
          m.needsUpdate = true;
        }
      });
    });
  }

  const resize = () => {
    const r = host.getBoundingClientRect();
    ctx.width = Math.max(1, Math.round(r.width));
    ctx.height = Math.max(1, Math.round(r.height));
    renderer.setSize(ctx.width, ctx.height, false);
    camera.aspect = ctx.width / ctx.height;
    camera.updateProjectionMatrix();
    inst.resize?.(ctx);
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  let px = 0;
  let py = 0;
  const onPointer = (e: PointerEvent) => {
    px = (e.clientX / window.innerWidth) * 2 - 1;
    py = (e.clientY / window.innerHeight) * 2 - 1;
  };
  if (!opts.reduceMotion) window.addEventListener('pointermove', onPointer, { passive: true });

  let raf = 0;
  let running = false;
  let last = performance.now();
  let slow = 0;
  let frames = 0;
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    ctx.dt = opts.reduceMotion ? 0 : dt;
    ctx.time += ctx.dt;
    const k = 1 - Math.exp(-dt * 3);
    ctx.pointer.x += (px - ctx.pointer.x) * k;
    ctx.pointer.y += (py - ctx.pointer.y) * k;
    const r = host.getBoundingClientRect();
    const vh = window.innerHeight;
    ctx.scroll = Math.min(1, Math.max(0, (vh - r.top) / (vh + r.height)));
    inst.update(ctx);
    renderer.render(ctx.scene, camera);

    // Adaptive resolution: drop pixel ratio if we keep missing frames.
    frames++;
    if (dt > 0.024) slow++;
    if (frames >= 90) {
      if (slow > 45 && ctx.dpr > 0.75) {
        ctx.dpr = Math.max(0.75, ctx.dpr - 0.25);
        renderer.setPixelRatio(ctx.dpr);
        resize();
      }
      frames = 0;
      slow = 0;
    }
  };

  const start = () => {
    if (!running || document.hidden) return;
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(tick);
  };
  const setActive = (on: boolean) => {
    if (on === running) return;
    running = on;
    if (on) start();
    else cancelAnimationFrame(raf);
  };
  const onVisibility = () => (document.hidden ? cancelAnimationFrame(raf) : start());
  document.addEventListener('visibilitychange', onVisibility);

  return {
    setActive,
    dispose: () => {
      cancelAnimationFrame(raf);
      running = false;
      ro.disconnect();
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVisibility);
      inst.dispose?.();
      ctx.scene.traverse((o) => {
        const m = o as unknown as { geometry?: { dispose(): void }; material?: { dispose(): void } | { dispose(): void }[] };
        m.geometry?.dispose();
        if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
        else m.material?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

/** Shared GLSL: cheap 3D value noise used by several scenes. */
export const NOISE_GLSL = /* glsl */ `
  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash3(i + vec3(0,0,0)), hash3(i + vec3(1,0,0)), f.x),
                   mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x),
                   mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
`;

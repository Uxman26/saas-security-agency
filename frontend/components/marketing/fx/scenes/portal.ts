/** Pricing page: particle portal ring (crimson theme). */
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, ShaderMaterial } from 'three';
import type { SceneFactory } from '../run-scene';

const portal: SceneFactory = (ctx) => {
  const { scene, camera, colors } = ctx;
  camera.position.set(0, 0, 9);

  const n = ctx.lowPower ? 4000 : 11000;
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    // Most particles hug the ring; a few drift into the void.
    const spread = Math.pow(Math.random(), 3) * (Math.random() < 0.5 ? -1 : 1);
    const r = 3 + spread * 1.6;
    pos.set([a, r, (Math.random() - 0.5) * 0.5 * (1 + Math.abs(spread) * 3)], i * 3);
    seed[i] = Math.random();
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new BufferAttribute(seed, 1));

  const uniforms = {
    uTime: { value: 0 },
    uA: { value: colors.a },
    uB: { value: colors.b },
    uPx: { value: 1 },
    uTilt: { value: 0 },
  };
  const points = new Points(
    geo,
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime; uniform float uPx; uniform float uTilt;
        varying float vMix; varying float vA;
        void main() {
          float a = position.x + uTime * (0.9 / position.y) * (0.4 + aSeed * 0.3);
          float r = position.y + sin(uTime * 0.6 + aSeed * 30.0) * 0.06;
          vec3 p = vec3(cos(a) * r, sin(a) * r, position.z);
          // Tilt toward the viewer.
          float c = cos(uTilt); float s = sin(uTilt);
          p = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vMix = clamp(abs(position.y - 3.0) / 1.6, 0.0, 1.0);
          vA = 0.35 + aSeed * 0.65;
          gl_PointSize = uPx * (0.7 + aSeed * 1.4) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB;
        varying float vMix; varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * vA * (1.0 - vMix * 0.6);
          vec3 col = mix(mix(vec3(1.0, 0.9, 0.85), uA, smoothstep(0.0, 0.15, vMix)), uB, vMix);
          gl_FragColor = vec4(col * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  scene.add(points);

  return {
    resize: (c) => {
      uniforms.uPx.value = c.height * c.dpr * 0.022;
      points.scale.setScalar(c.width < 640 ? 0.7 : 1);
    },
    update: (c) => {
      uniforms.uTime.value = c.time;
      uniforms.uTilt.value = 0.9 - c.scroll * 0.9 + c.pointer.y * 0.15;
      points.rotation.z = c.pointer.x * 0.2;
    },
  };
};

export default portal;

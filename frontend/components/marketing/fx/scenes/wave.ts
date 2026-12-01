/** Contact / Book demo / Help: a rolling field of signal points. */
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, ShaderMaterial } from 'three';
import type { SceneFactory } from '../run-scene';

const wave: SceneFactory = (ctx) => {
  const { scene, camera, colors } = ctx;
  camera.position.set(0, 2.6, 9);
  camera.lookAt(0, 0, -2);

  const W = ctx.lowPower ? 90 : 150;
  const D = ctx.lowPower ? 50 : 80;
  const pos = new Float32Array(W * D * 3);
  let i = 0;
  for (let x = 0; x < W; x++) {
    for (let z = 0; z < D; z++) {
      pos.set([(x / (W - 1) - 0.5) * 30, 0, -(z / (D - 1)) * 26 + 4], i * 3);
      i++;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  const uniforms = {
    uTime: { value: 0 },
    uA: { value: colors.a },
    uB: { value: colors.b },
    uPx: { value: 1 },
    uPointer: { value: { x: 0, y: 0 } },
  };
  const points = new Points(
    geo,
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform float uPx; uniform vec2 uPointer;
        varying float vH; varying float vFar;
        void main() {
          vec3 p = position;
          float w = sin(p.x * 0.45 + uTime * 0.9) * 0.45 + sin(p.z * 0.6 - uTime * 1.2) * 0.35
                  + sin((p.x + p.z) * 0.25 + uTime * 0.5) * 0.5;
          vec2 pp = vec2(uPointer.x * 12.0, -2.0 - uPointer.y * 8.0);
          float ripple = sin(length(p.xz - pp) * 1.6 - uTime * 4.0) * exp(-length(p.xz - pp) * 0.35) * 0.6;
          p.y = w + ripple;
          vH = clamp((p.y + 1.2) / 2.4, 0.0, 1.0);
          vFar = clamp(-p.z / 22.0, 0.0, 1.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = uPx * (0.6 + vH * 0.9) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; varying float vH; varying float vFar;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.05, d) * (0.15 + vH * 0.85) * (1.0 - vFar * 0.75);
          gl_FragColor = vec4(mix(uB, uA, vH) * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  scene.add(points);

  return {
    resize: (c) => {
      uniforms.uPx.value = c.height * c.dpr * 0.03;
    },
    update: (c) => {
      uniforms.uTime.value = c.time;
      uniforms.uPointer.value = { x: c.pointer.x, y: c.pointer.y };
      camera.position.y = 2.6 + c.scroll * 1.5;
      camera.lookAt(0, 0, -2);
    },
  };
};

export default wave;

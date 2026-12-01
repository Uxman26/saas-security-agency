/** About page: glowing core wrapped in glassy rings (violet "core" theme). */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
} from 'three';
import type { SceneFactory } from '../run-scene';

const fresnelVS = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;

const orb: SceneFactory = (ctx) => {
  const { scene, camera, colors } = ctx;
  camera.position.set(0, 0, 9);

  const root = new Group();
  scene.add(root);

  const uniforms = {
    uA: { value: colors.a },
    uB: { value: colors.b },
    uTime: { value: 0 },
  };

  // Glass rings: rim-lit, additive, each spinning on its own axis.
  const ringMat = (strength: number) =>
    new ShaderMaterial({
      uniforms: { ...uniforms, uStrength: { value: strength } },
      vertexShader: fresnelVS,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; uniform float uStrength;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - abs(dot(vN, vV)), 2.2);
          vec3 col = mix(uA, uB, f) * (0.12 + f * 1.4) * uStrength;
          gl_FragColor = vec4(col, (0.08 + f) * uStrength);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    });

  const rings: { mesh: Mesh; speed: number; axis: [number, number] }[] = [];
  const spec: [number, number, number][] = [
    // radius, tube, strength
    [2.25, 0.62, 0.9],
    [1.55, 0.16, 1.0],
    [2.9, 0.05, 1.1],
    [3.35, 0.025, 0.9],
    [1.1, 0.06, 1.2],
  ];
  spec.forEach(([r, tube, s], i) => {
    const mesh = new Mesh(new TorusGeometry(r, tube, ctx.lowPower ? 24 : 40, ctx.lowPower ? 96 : 160), ringMat(s));
    mesh.rotation.set(1.2 + i * 0.35, i * 0.6, i * 0.2);
    root.add(mesh);
    rings.push({ mesh, speed: 0.08 + i * 0.05, axis: [i % 2 ? 1 : -1, i % 3 ? 0.6 : -0.4] });
  });

  // Core: bright centre falling off to the rim.
  const core = new Mesh(
    new SphereGeometry(0.62, 48, 32),
    new ShaderMaterial({
      uniforms,
      vertexShader: fresnelVS,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; uniform float uTime;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float d = abs(dot(vN, vV));
          float pulse = 0.85 + 0.15 * sin(uTime * 2.0);
          vec3 col = mix(uB, vec3(1.0), pow(d, 3.0)) * (0.4 + pow(d, 1.5) * 1.6) * pulse;
          gl_FragColor = vec4(col, 1.0);
        }`,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
    })
  );
  root.add(core);

  // Soft halo behind everything.
  const halo = new Mesh(
    new PlaneGeometry(16, 16),
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float g = exp(-d * 4.0) * 0.55 + exp(-d * 1.6) * 0.18;
          vec3 col = mix(uB, uA, smoothstep(0.0, 0.6, d)) * g;
          gl_FragColor = vec4(col, g);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  halo.position.z = -3;
  scene.add(halo);

  // Orbiting dust.
  const n = ctx.lowPower ? 260 : 700;
  const pos = new Float32Array(n * 3);
  const seed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 2 + Math.random() * 3.5;
    pos.set([Math.cos(a) * r, (Math.random() - 0.5) * 1.4, Math.sin(a) * r], i * 3);
    seed[i] = Math.random();
  }
  const dustGeo = new BufferGeometry();
  dustGeo.setAttribute('position', new BufferAttribute(pos, 3));
  dustGeo.setAttribute('aSeed', new BufferAttribute(seed, 1));
  const dust = new Points(
    dustGeo,
    new ShaderMaterial({
      uniforms: { ...uniforms, uPx: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aSeed; uniform float uTime; uniform float uPx; varying float vS;
        void main() {
          vS = aSeed;
          float a = uTime * (0.05 + aSeed * 0.12);
          vec3 p = vec3(position.x * cos(a) - position.z * sin(a), position.y, position.x * sin(a) + position.z * cos(a));
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = (1.0 + aSeed * 2.0) * uPx / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; varying float vS;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * (0.3 + vS * 0.7);
          gl_FragColor = vec4(mix(uA, uB, vS) * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  dust.rotation.x = 0.35;
  root.add(dust);

  return {
    resize: (c) => {
      (dust.material as ShaderMaterial).uniforms.uPx.value = c.height * c.dpr * 0.06;
      // Push the orb right on wide screens so copy can sit on the left.
      root.position.x = c.width > 1024 ? 2.4 : 0;
      // On phones the copy fills the lower half, so the orb floats above it.
      root.position.y = c.width > 1024 ? 0 : 2.3;
      halo.position.x = root.position.x;
      halo.position.y = root.position.y;
      root.scale.setScalar(c.width < 640 ? 0.6 : 1);
    },
    update: (c) => {
      uniforms.uTime.value = c.time;
      rings.forEach(({ mesh, speed, axis }) => {
        mesh.rotation.x += c.dt * speed * axis[0];
        mesh.rotation.y += c.dt * speed * axis[1];
      });
      // Rings fan out as you scroll past.
      const spread = 1 + c.scroll * 0.35;
      root.scale.setScalar((c.width < 640 ? 0.6 : 1) * spread);
      root.rotation.y = c.pointer.x * 0.35;
      root.rotation.x = c.pointer.y * 0.25 + c.scroll * 0.6;
    },
  };
};

export default orb;

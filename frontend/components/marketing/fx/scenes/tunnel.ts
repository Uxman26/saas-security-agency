/** Platform page: endless light tunnel ("Light, motion, code" — Halcyon teal). */
import {
  AdditiveBlending,
  BoxGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from 'three';
import type { SceneFactory } from '../run-scene';

const tunnel: SceneFactory = (ctx) => {
  const { scene, camera, colors } = ctx;
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);

  const RINGS = ctx.lowPower ? 44 : 70;
  const AROUND = ctx.lowPower ? 14 : 20;
  const SPACING = 1.7;
  const RADIUS = 4.2;
  const count = RINGS * AROUND;

  const geo = new BoxGeometry(1, 1, 1);
  const seeds = new Float32Array(count);
  const mesh = new InstancedMesh(
    geo,
    new ShaderMaterial({
      uniforms: { uA: { value: colors.a }, uB: { value: colors.b }, uTime: { value: 0 }, uBoost: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        varying float vSeed; varying float vDepth; varying vec3 vL;
        void main() {
          vSeed = aSeed; vL = position;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; uniform float uTime; uniform float uBoost;
        varying float vSeed; varying float vDepth; varying vec3 vL;
        void main() {
          float lit = step(0.72, fract(vSeed * 13.7 + floor(uTime * (0.3 + vSeed)) * 0.37));
          float edge = smoothstep(0.42, 0.5, max(abs(vL.x), abs(vL.z)));
          float near = 1.0 - smoothstep(4.0, 75.0, vDepth);
          float flare = smoothstep(2.5, 0.0, vDepth);
          vec3 col = mix(uA, uB, vSeed) * (0.04 + edge * 0.18 + lit * (0.75 + uBoost)) * near;
          col += uA * flare * 0.15;
          gl_FragColor = vec4(col, 1.0);
        }`,
      depthWrite: true,
    }),
    count
  );
  const m = new Matrix4();
  const q = new Quaternion();
  const s = new Vector3();
  const p = new Vector3();
  const z = new Vector3(0, 0, 1);
  let i = 0;
  for (let r = 0; r < RINGS; r++) {
    for (let k = 0; k < AROUND; k++) {
      const a = (k / AROUND) * Math.PI * 2 + (r % 2) * (Math.PI / AROUND);
      const jitter = Math.random() * 0.4;
      p.set(Math.cos(a) * (RADIUS + jitter), Math.sin(a) * (RADIUS + jitter), -r * SPACING);
      q.setFromAxisAngle(z, a);
      // Thin light strips with dark gaps between them, not solid tiles.
      s.set(0.06, ((2 * Math.PI * RADIUS) / AROUND) * (0.18 + Math.random() * 0.22), SPACING * (0.35 + Math.random() * 0.55));
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      seeds[i] = Math.random();
      i++;
    }
  }
  geo.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 1));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;

  const group = new Group();
  group.add(mesh);
  scene.add(group);

  // The light at the end of the tunnel.
  const glow = new Mesh(
    new PlaneGeometry(30, 30),
    new ShaderMaterial({
      uniforms: { uA: { value: colors.a }, uB: { value: colors.b } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uA; uniform vec3 uB; varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float g = exp(-d * 6.0) * 0.9 + exp(-d * 2.0) * 0.2;
          gl_FragColor = vec4(mix(vec3(1.0), uA, smoothstep(0.0, 0.3, d)) * g, g);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  glow.position.z = -RINGS * SPACING * 0.85;
  scene.add(glow);

  const mat = mesh.material as ShaderMaterial;
  let travel = 0;
  return {
    update: (c) => {
      mat.uniforms.uTime.value = c.time;
      // Cruise forward; scrolling hits the throttle.
      const speed = 3 + c.scroll * 14;
      travel = (travel + c.dt * speed) % SPACING;
      group.position.z = travel;
      group.rotation.z += c.dt * 0.05;
      mat.uniforms.uBoost.value = c.scroll * 0.6;
      camera.position.x = c.pointer.x * 0.6;
      camera.position.y = -c.pointer.y * 0.4;
      camera.lookAt(c.pointer.x * 0.2, -c.pointer.y * 0.15, -10);
      camera.rotation.z = Math.sin(c.time * 0.2) * 0.05;
    },
  };
};

export default tunnel;

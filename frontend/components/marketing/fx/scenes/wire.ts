/** Industries pages: breathing wireframe form with one accent dot ("Design. Build. Grow."). */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  IcosahedronGeometry,
  LineSegments,
  Mesh,
  Points,
  ShaderMaterial,
  SphereGeometry,
  WireframeGeometry,
} from 'three';
import { NOISE_GLSL, type SceneFactory } from '../run-scene';

const displace = /* glsl */ `
  uniform float uTime;
  uniform vec2 uPointer;
  ${NOISE_GLSL}
  vec3 displaced(vec3 p) {
    vec3 n = normalize(p);
    float k = noise3(n * 2.2 + vec3(uTime * 0.18, uTime * 0.11, 0.0));
    float k2 = noise3(n * 5.0 - uTime * 0.25) * 0.35;
    float bulge = smoothstep(0.6, 1.0, dot(n, normalize(vec3(uPointer, 0.9)))) * 0.35;
    return n * (1.75 + (k - 0.5) * 0.9 + k2 + bulge);
  }
`;

const wire: SceneFactory = (ctx) => {
  const { scene, camera, colors } = ctx;
  camera.position.set(0, 0, 7.2);
  const uniforms = {
    uTime: { value: 0 },
    uPointer: { value: { x: 0, y: 0 } },
    uA: { value: colors.a },
    uB: { value: colors.b },
    uPx: { value: 1 },
  };

  const root = new Group();
  scene.add(root);

  const detail = ctx.lowPower ? 10 : 18;
  const lines = new LineSegments(
    new WireframeGeometry(new IcosahedronGeometry(1, Math.round(detail * 0.6))),
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        ${displace}
        varying float vFacing;
        void main() {
          vec3 p = displaced(position);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vFacing = clamp(normalize(normalMatrix * normalize(p)).z, 0.0, 1.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uB; varying float vFacing;
        void main() {
          float a = 0.05 + vFacing * 0.22;
          gl_FragColor = vec4(uB * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  root.add(lines);

  const ico = new IcosahedronGeometry(1, detail);
  const pts = new BufferGeometry();
  pts.setAttribute('position', new BufferAttribute(ico.attributes.position.array as Float32Array, 3));
  ico.dispose();
  const points = new Points(
    pts,
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        ${displace}
        uniform float uPx;
        varying float vFacing;
        void main() {
          vec3 p = displaced(position);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vFacing = clamp(normalize(normalMatrix * normalize(p)).z, 0.0, 1.0);
          gl_PointSize = uPx * (0.6 + vFacing) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uB; varying float vFacing;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.1, d) * (0.15 + vFacing * 0.6);
          gl_FragColor = vec4(uB * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
    })
  );
  root.add(points);

  // The accent dot — the full stop in "Design. Build. Grow."
  const dot = new Mesh(
    new SphereGeometry(0.11, 24, 16),
    new ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: /* glsl */ `uniform vec3 uA; void main(){ gl_FragColor = vec4(uA * 1.4, 1.0); }`,
    })
  );
  scene.add(dot);

  return {
    resize: (c) => {
      uniforms.uPx.value = c.height * c.dpr * 0.018;
      root.position.x = c.width > 1024 ? 2.3 : 0;
      root.position.y = c.width > 1024 ? 0 : 2.2;
      root.scale.setScalar(c.width < 640 ? 0.62 : 1);
    },
    update: (c) => {
      uniforms.uTime.value = c.time;
      uniforms.uPointer.value = { x: c.pointer.x, y: -c.pointer.y };
      root.rotation.y = c.time * 0.08 + c.pointer.x * 0.4;
      root.rotation.x = c.pointer.y * 0.25 + c.scroll * 0.8;
      const a = c.time * 0.5;
      dot.position.set(
        root.position.x + Math.cos(a) * 2.6,
        root.position.y + Math.sin(a * 1.3) * 0.7,
        Math.sin(a) * 2.6
      );
    },
  };
};

export default wire;

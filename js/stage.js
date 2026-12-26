/**
 * AR Portal: a doorway that stands in a quiet dusk room and opens onto a 360° world.
 *
 * One Three.js scene renders both sides. A mask the size of the opening writes 1 into the
 * stencil buffer; the world beyond draws only where the stencil is 1 and the room only where
 * it is not. Step through and the two swap, so from inside the world the doorway looks back
 * into the room. The same scene runs in WebXR (immersive-ar with hit-test): the room is then
 * the visitor's own, seen through the camera, and the doorway stands life-size on their floor.
 */
import * as THREE from 'three';

const WORLDS = [
  { id: 'eden', name: 'Eden', src: './assets/worlds/solarpunk-sanctuary.jpg', tint: '#ffb05a', glow: 1.0, motes: 'lanterns' },
  { id: 'lunar', name: 'Lunar', src: './assets/worlds/lunar-observatory.jpg', tint: '#dbe6f7', glow: 0.8, motes: 'dust' },
  { id: 'nexus', name: 'Nexus', src: './assets/worlds/cyber-nexus.jpg', tint: '#46b4ff', glow: 1.0, motes: 'stream' }
];

const DOOR_W = 1.0;
const DOOR_H = 2.05;
const EYE = 1.55;
const WORLD_CENTER = new THREE.Vector3(0, EYE, -2.2);
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- renderer, scene, camera
const canvas = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, stencil: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.setClearColor(0x05070d, 1);
renderer.xr.enabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.02, 200);
scene.add(camera);

const portal = new THREE.Group(); // everything hangs off the doorway, so AR can move it as one
scene.add(portal);
const room = new THREE.Group(); // the dusk room (hidden in AR, where the room is real)
const beyond = new THREE.Group(); // the world on the other side
const frameGroup = new THREE.Group(); // the doorway itself: always drawn
portal.add(room, beyond, frameGroup);

const roomMats = [];
const beyondMats = [];
const tint = new THREE.Color(WORLDS[0].tint);
const uniformsShared = { uTime: { value: 0 }, uTint: { value: tint }, uGlow: { value: 1 } };
// the two panoramas being shown (B fades in over A when the world changes); the floor reads them too
const panoU = { uA: { value: null }, uB: { value: null }, uMix: { value: 0 }, uReady: { value: 0 } };
const PANO_GLSL = /* glsl */ `
  uniform sampler2D uA; uniform sampler2D uB; uniform float uMix; uniform float uReady;
  const float PI = 3.141592653589793;
  vec2 equirectUV(vec3 d) { return vec2(atan(d.x, -d.z) / (2.0 * PI) + 0.5, asin(clamp(d.y, -1.0, 1.0)) / PI + 0.5); }
  vec3 panoLod(vec3 d, float lod) {
    vec2 uv = equirectUV(d);
    return mix(textureLod(uA, uv, lod).rgb, textureLod(uB, uv, lod).rgb, uMix);
  }`;

// ---------------------------------------------------------------- the dusk room
const HORIZON = new THREE.Color('#c3cfdf');
const ZENITH = new THREE.Color('#0d1730');
{
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(90, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uTop: { value: ZENITH }, uHorizon: { value: HORIZON } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop; uniform vec3 uHorizon; varying vec3 vDir;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 mid = vec3(0.24, 0.33, 0.52);
          vec3 c = mix(uHorizon, mid, smoothstep(0.0, 0.22, h));
          c = mix(c, uTop, smoothstep(0.12, 0.75, h));
          c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`
    })
  );
  sky.renderOrder = -50;
  room.add(sky);
  roomMats.push(sky.material);

  // A matte floor that fades into the horizon, lit by whatever is on the other side of the door
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(160, 160, 1, 1),
    new THREE.ShaderMaterial({
      uniforms: {
        ...uniformsShared,
        ...panoU,
        uBase: { value: new THREE.Color('#161d2c') },
        uFar: { value: HORIZON },
        uDoor: { value: new THREE.Vector2(DOOR_W, DOOR_H) },
        uEye: { value: new THREE.Vector3() }
      },
      vertexShader: /* glsl */ `
        varying vec3 vLocal; varying vec3 vView;
        void main() {
          vLocal = vec3(position.x, 0.0, -position.y);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uBase; uniform vec3 uFar; uniform vec3 uTint; uniform float uGlow; uniform float uTime; uniform vec2 uDoor;
        uniform vec3 uEye;
        varying vec3 vLocal; varying vec3 vView;
        ${PANO_GLSL}
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec2 p = vLocal.xz;
          // the light carries the colours of the world it comes from
          vec3 toDoor = normalize(vec3(-p.x * 0.6, 1.1, -max(p.y, 0.2)));
          vec3 lightCol = mix(uTint, panoLod(toDoor, 7.0) * 1.25 + uTint * 0.12, 0.7 * uReady);
          // light thrown forward through the opening: a soft trapezoid that widens and fades
          float z = max(p.y, 0.0);
          float halfW = uDoor.x * 0.5 + z * 0.42;
          float across = 1.0 - smoothstep(halfW * 0.55, halfW * 1.15, abs(p.x));
          float along = exp(-z * 0.42) * smoothstep(-0.05, 0.12, p.y);
          float spill = across * along;
          // and a faint halo all around the foot of the frame
          float halo = exp(-length(p * vec2(1.4, 2.2)) * 2.2) * 0.35;
          float breathe = 0.93 + 0.07 * sin(uTime * 0.9);
          vec3 c = uBase * (0.55 + 0.45 * exp(-length(p) * 0.08));
          c += lightCol * (spill * 0.5 + halo * 0.8) * uGlow * breathe;
          // a soft, blurred reflection of the opening in the floor
          vec3 v = normalize(vLocal - uEye);
          vec3 r = vec3(v.x, -v.y, v.z);
          if (p.y > 0.0 && r.z < -1e-3) {
            float t = -p.y / r.z;
            vec3 h = vec3(p.x, 0.0, p.y) + r * t;
            float inX = 1.0 - smoothstep(uDoor.x * 0.5 - 0.03, uDoor.x * 0.5 + 0.03, abs(h.x));
            float inY = smoothstep(-0.02, 0.05, h.y) * (1.0 - smoothstep(uDoor.y - 0.05, uDoor.y + 0.02, h.y));
            float fres = 0.18 + 0.5 * pow(1.0 - abs(v.y), 5.0);
            float fade = exp(-t * 0.55);
            vec3 seen = mix(uTint * 0.4, panoLod(r, 2.0 + t * 1.6), uReady);
            c = mix(c, seen, inX * inY * fres * fade);
          }
          float fogF = 1.0 - exp(-pow(length(vView) / 24.0, 1.6));
          c = mix(c, uFar, fogF);
          c += (hash(gl_FragCoord.xy + uTime) - 0.5) / 255.0;
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.renderOrder = -40;
  room.add(floor);
  roomMats.push(floor.material);
}

// ---------------------------------------------------------------- the doorway
const frameMat = new THREE.MeshStandardMaterial({ color: '#3a4252', roughness: 0.38, metalness: 0.45 });
const edgeMat = new THREE.MeshBasicMaterial({ color: tint });
{
  const T = 0.085; // frame thickness
  const D = 0.16; // depth
  const parts = [
    [DOOR_W + 2 * T, T, 0, DOOR_H + T / 2], // lintel
    [T, DOOR_H + T, -(DOOR_W + T) / 2, (DOOR_H + T) / 2], // left jamb
    [T, DOOR_H + T, (DOOR_W + T) / 2, (DOOR_H + T) / 2] // right jamb
  ];
  for (const [w, h, x, y] of parts) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, D), frameMat);
    m.position.set(x, y, -D / 2 + 0.002);
    frameGroup.add(m);
  }
  // a hairline of light along the inside of the opening, in the colour of the world beyond
  const E = 0.012;
  const edges = [
    [DOOR_W, E, 0, DOOR_H - E / 2],
    [E, DOOR_H, -DOOR_W / 2 + E / 2, DOOR_H / 2],
    [E, DOOR_H, DOOR_W / 2 - E / 2, DOOR_H / 2]
  ];
  for (const [w, h, x, y] of edges) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.01), edgeMat);
    m.position.set(x, y, 0.004);
    frameGroup.add(m);
  }
  // threshold plate
  const sill = new THREE.Mesh(new THREE.BoxGeometry(DOOR_W + 2 * T, 0.012, D + 0.04), frameMat);
  sill.position.set(0, 0.006, -D / 2);
  frameGroup.add(sill);

  // a soft contact shadow so it stands on the floor rather than floats over it
  const sh = document.createElement('canvas');
  sh.width = 128; sh.height = 64;
  const g = sh.getContext('2d');
  const grd = g.createRadialGradient(64, 32, 4, 64, 32, 60);
  grd.addColorStop(0, 'rgba(0,0,0,0.55)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 64);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(DOOR_W + 1.2, 0.9),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sh), transparent: true, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.003, -0.08);
  shadow.renderOrder = -30;
  room.add(shadow);
  roomMats.push(shadow.material);
}

// A soft bloom around the opening, in the world's colour. Front side only, so it is not there from behind.
{
  const W = DOOR_W + 2.2;
  const H = DOOR_H + 2.2;
  const halo = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { ...uniformsShared, uSize: { value: new THREE.Vector2(W, H) }, uDoor: { value: new THREE.Vector2(DOOR_W, DOOR_H) } },
      vertexShader: /* glsl */ `
        varying vec2 vQ; uniform vec2 uSize;
        void main() { vQ = uv * uSize - uSize * 0.5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTint; uniform float uGlow; uniform float uTime; uniform vec2 uDoor; varying vec2 vQ;
        void main() {
          vec2 d = abs(vQ) - uDoor * 0.5;
          float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
          if (dist < 0.0) discard;
          // values are linear, so keep the tail short: sRGB output lifts faint light a lot
          float g = exp(-dist * 11.0) * 0.32 + exp(-dist * 4.0) * 0.05;
          g *= 1.0 - smoothstep(0.5, 1.05, dist);
          g *= 0.92 + 0.08 * sin(uTime * 1.3);
          gl_FragColor = vec4(uTint * g * uGlow, 1.0);
          #include <colorspace_fragment>
        }`
    })
  );
  halo.position.set(0, DOOR_H / 2, 0.012);
  halo.renderOrder = 8;
  frameGroup.add(halo);
}

const hemi = new THREE.HemisphereLight('#9fb1cf', '#141a26', 1.1);
scene.add(hemi);
const key = new THREE.DirectionalLight('#c8d4ea', 0.8);
key.position.set(-3, 5, 4);
scene.add(key);
const spill = new THREE.PointLight(tint, 3.2, 3.5, 2); // light from the other side on the jambs
spill.position.set(0, 1.2, -0.25);
portal.add(spill);

// ---------------------------------------------------------------- the opening (stencil mask)
const maskMat = new THREE.MeshBasicMaterial({
  colorWrite: false,
  depthWrite: false,
  stencilWrite: true,
  stencilRef: 1,
  stencilFunc: THREE.AlwaysStencilFunc,
  stencilZPass: THREE.ReplaceStencilOp,
  side: THREE.FrontSide
});
const mask = new THREE.Mesh(new THREE.PlaneGeometry(DOOR_W, DOOR_H), maskMat);
mask.position.set(0, DOOR_H / 2, 0);
mask.renderOrder = -100;
portal.add(mask);

// ---------------------------------------------------------------- the world beyond
const PANO_W = 4096; // the panoramas are 4096 × 2048
const panoMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  depthWrite: true,
  uniforms: { ...panoU, uTint: uniformsShared.uTint, uTime: uniformsShared.uTime, uSharp: { value: 1 }, uTexel: { value: new THREE.Vector2(1 / PANO_W, 2 / PANO_W) } },
  vertexShader: /* glsl */ `
    varying vec3 vPos;
    void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uTint; uniform float uSharp; uniform vec2 uTexel; uniform float uTime;
    varying vec3 vPos;
    ${PANO_GLSL}
    vec2 equirect(vec3 d) {
      // pick whichever longitude has no seam at this pixel, so mipmapping doesn't draw a line
      float u = atan(d.x, -d.z) / (2.0 * PI);
      float u1 = fract(u + 0.5);
      float u2 = fract(u);
      float uu = fwidth(u1) <= fwidth(u2) + 1e-6 ? u1 : u2 + 0.5; // the texture repeats, so 0.5..1.5 is fine
      return vec2(uu, asin(clamp(d.y, -1.0, 1.0)) / PI + 0.5);
    }
    // while no world is fading in, read only one panorama
    vec3 at(vec2 uv) {
      if (uMix < 0.001) return texture2D(uA, uv).rgb;
      if (uMix > 0.999) return texture2D(uB, uv).rgb;
      return mix(texture2D(uA, uv).rgb, texture2D(uB, uv).rgb, uMix);
    }
    float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec3 d = normalize(vPos);
      vec2 uv = equirect(d);
      vec3 c = at(uv);
      // Up close a 4096 px panorama is magnified two or three times on screen, so it reads soft.
      // Where it is magnified, sharpen at the picture's own texel scale (contrast-adaptive, so edges
      // don't ring); where it is shrunk (near the poles, through a far-off door) leave it alone.
      vec2 tpp = fwidth(uv) / uTexel; // texels per screen pixel
      float k = uSharp * (1.0 - smoothstep(0.7, 1.3, max(tpp.x, tpp.y)));
      if (k > 0.001) {
        vec3 n = at(uv + vec2(0.0, uTexel.y));
        vec3 s = at(uv - vec2(0.0, uTexel.y));
        vec3 e = at(uv + vec2(uTexel.x, 0.0));
        vec3 w = at(uv - vec2(uTexel.x, 0.0));
        vec3 mn = min(c, min(min(n, s), min(e, w)));
        vec3 mx = max(c, max(max(n, s), max(e, w)));
        vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
        vec3 wt = -amp * (k * 0.12);
        c = clamp((c + (n + s + e + w) * wt) / (1.0 + 4.0 * wt), 0.0, 1.0);
      }
      // until the picture arrives, a soft glow of the world's colour
      vec3 wait = uTint * (0.25 + 0.35 * (1.0 - abs(d.y)));
      gl_FragColor = vec4(mix(wait, c, uReady), 1.0);
      #include <colorspace_fragment>
      // a whisper of grain at screen scale, which the eye reads as fine detail
      gl_FragColor.rgb += (grain(gl_FragCoord.xy + fract(uTime) * 97.0) - 0.5) * (2.5 / 255.0) * uReady;
    }`
});
const pano = new THREE.Mesh(new THREE.SphereGeometry(38, 96, 48), panoMat);
pano.position.copy(WORLD_CENTER);
pano.renderOrder = 0;
beyond.add(pano);
beyondMats.push(panoMat);

// Motes: lanterns rising in Eden, dust hanging over the crater, light streaming down the Nexus.
// They sit at many depths between the door and the panorama, which is what makes the opening read as deep.
const MOTES = 900;
const moteGeo = new THREE.BufferGeometry();
{
  const seed = new Float32Array(MOTES * 4);
  const pos = new Float32Array(MOTES * 3);
  for (let i = 0; i < MOTES; i++) {
    seed[i * 4] = Math.random();
    seed[i * 4 + 1] = Math.random();
    seed[i * 4 + 2] = Math.random();
    seed[i * 4 + 3] = Math.random();
  }
  moteGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  moteGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  moteGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
}
const moteMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    ...uniformsShared,
    uKind: { value: 0 },
    uFade: { value: 1 },
    uCenter: { value: WORLD_CENTER },
    uPx: { value: renderer.getPixelRatio() * window.innerHeight }
  },
  vertexShader: /* glsl */ `
    attribute vec4 seed;
    uniform float uTime; uniform float uKind; uniform vec3 uCenter; uniform float uPx;
    varying float vAlpha; varying vec3 vCol; varying float vSoft;
    const float TAU = 6.283185307;
    void main() {
      vec3 p; float size; vec3 col; float a;
      if (uKind < 0.5) {
        // Nexus: points of light running down the corridor towards the door
        float lane = floor(seed.x * 14.0);
        float ang = lane / 14.0 * TAU + seed.w * 0.2;
        float r = 1.6 + seed.y * 4.5;
        float z = mod(seed.z * 46.0 + uTime * (3.0 + seed.y * 5.0), 46.0);
        p = uCenter + vec3(cos(ang) * r, sin(ang) * r * 0.75 + 0.4, -40.0 + z);
        size = 0.035 + seed.w * 0.05;
        col = mix(vec3(0.35, 0.8, 1.0), vec3(0.85, 0.45, 1.0), step(0.78, seed.w));
        a = smoothstep(0.0, 6.0, z) * (1.0 - smoothstep(40.0, 46.0, z));
      } else if (uKind < 1.5) {
        // Lunar: fine dust low over the regolith, catching the sun
        float ang = seed.x * TAU;
        float r = 1.2 + pow(seed.y, 0.7) * 16.0;
        p = uCenter + vec3(cos(ang) * r, -1.45 + seed.z * 1.6, sin(ang) * r);
        p.x += sin(uTime * 0.07 + seed.w * 20.0) * 0.6;
        p.y += sin(uTime * 0.11 + seed.x * 30.0) * 0.12;
        size = 0.012 + seed.w * 0.02;
        col = vec3(1.0, 0.97, 0.9);
        a = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.6 + seed.w) + seed.z * 40.0), 3.0);
      } else {
        // Eden: lanterns drifting up off the water
        float ang = seed.x * TAU;
        float r = 1.8 + pow(seed.y, 0.8) * 20.0;
        float rise = mod(seed.z * 9.0 + uTime * (0.08 + seed.w * 0.1), 9.0);
        p = uCenter + vec3(cos(ang) * r, -1.2 + rise, sin(ang) * r);
        p.x += sin(uTime * 0.3 + seed.w * 12.0) * 0.15;
        p.z += cos(uTime * 0.25 + seed.y * 12.0) * 0.15;
        size = 0.06 + seed.w * 0.07;
        col = mix(vec3(1.0, 0.72, 0.32), vec3(1.0, 0.86, 0.55), seed.y);
        a = smoothstep(0.0, 1.0, rise) * (1.0 - smoothstep(7.0, 9.0, rise)) * (0.75 + 0.25 * sin(uTime * 2.0 + seed.x * 50.0));
      }
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(size * uPx * projectionMatrix[1][1] * 0.5 / -mv.z, 1.0, 64.0);
      vAlpha = a; vCol = col; vSoft = uKind;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uFade;
    varying float vAlpha; varying vec3 vCol; varying float vSoft;
    void main() {
      vec2 q = gl_PointCoord * 2.0 - 1.0;
      float d = dot(q, q);
      if (d > 1.0) discard;
      float core = exp(-d * 6.0);
      float halo = exp(-d * 2.2) * 0.35;
      gl_FragColor = vec4(vCol * (core + halo) * vAlpha * uFade, 1.0);
      #include <colorspace_fragment>
    }`
});
const motes = new THREE.Points(moteGeo, moteMat);
motes.frustumCulled = false;
motes.renderOrder = 5;
beyond.add(motes);
beyondMats.push(moteMat);

// Glints: a few hundred specks within arm's reach to a few metres, drawn hard-edged at one or two
// pixels. The panorama is a picture at a distance; these are the sharp near things the eye lands on,
// and they slide against it as you look round, so the world reads as having depth up close too.
const GLINTS = 520;
const glintGeo = new THREE.BufferGeometry();
{
  const seed = new Float32Array(GLINTS * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  glintGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(GLINTS * 3), 3));
  glintGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  glintGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
}
const glintMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: {
    uTime: uniformsShared.uTime,
    uKind: moteMat.uniforms.uKind,
    uFade: moteMat.uniforms.uFade,
    uPx: moteMat.uniforms.uPx,
    uCenter: { value: new THREE.Vector3(0, EYE, -1.9) }
  },
  vertexShader: /* glsl */ `
    attribute vec4 seed;
    uniform float uTime; uniform float uKind; uniform vec3 uCenter; uniform float uPx;
    varying float vA; varying vec3 vCol; varying float vSize;
    const float TAU = 6.283185307;
    void main() {
      // a shell round where the visitor stands once through, thickest close in
      float ang = seed.x * TAU;
      float r = 0.55 + pow(seed.y, 1.6) * 5.0;
      float y = (seed.z - 0.5) * 2.6;
      vec3 p; vec3 col; float tw;
      if (uKind < 0.5) {
        // Nexus: sparks sliding along the corridor
        float z = mod(seed.z * 9.0 + uTime * (0.6 + seed.w * 1.4), 9.0);
        p = vec3(cos(ang) * r * 0.8, sin(ang) * r * 0.55, -9.0 + z);
        col = mix(vec3(0.55, 0.9, 1.0), vec3(0.95, 0.6, 1.0), step(0.85, seed.w));
        tw = 0.55 + 0.45 * sin(uTime * (3.0 + seed.w * 4.0) + seed.x * 60.0);
        vA = smoothstep(0.0, 1.5, z) * (1.0 - smoothstep(7.5, 9.0, z));
      } else if (uKind < 1.5) {
        // Lunar: specks of regolith hanging in the low sun
        p = vec3(cos(ang) * r, -1.2 + seed.z * seed.z * 2.2, sin(ang) * r);
        p.x += sin(uTime * 0.05 + seed.w * 20.0) * 0.12;
        p.y += sin(uTime * 0.08 + seed.x * 30.0) * 0.04;
        col = vec3(1.0, 0.98, 0.94);
        tw = pow(0.5 + 0.5 * sin(uTime * (0.5 + seed.w * 0.8) + seed.z * 40.0), 4.0);
        vA = 1.0;
      } else {
        // Eden: pollen turning slowly in the warm air
        p = vec3(cos(ang) * r, y, sin(ang) * r);
        p.y += mod(uTime * 0.03 * (0.4 + seed.w), 1.2) - 0.6;
        p.x += sin(uTime * 0.21 + seed.w * 12.0) * 0.1;
        p.z += cos(uTime * 0.17 + seed.y * 12.0) * 0.1;
        col = mix(vec3(1.0, 0.93, 0.72), vec3(1.0, 0.8, 0.45), seed.w);
        tw = 0.35 + 0.65 * pow(0.5 + 0.5 * sin(uTime * (0.9 + seed.w) + seed.x * 50.0), 3.0);
        vA = 1.0;
      }
      p += uCenter;
      p.z = min(p.z, -0.25 - seed.w * 0.3); // always on the world's side of the door
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      float px = (0.0016 + seed.w * 0.0022) * uPx * projectionMatrix[1][1] * 0.5 / max(-mv.z, 0.01);
      vSize = clamp(px, 1.5, 5.0);
      gl_PointSize = vSize + 1.0;
      // too close to stay sharp: let it go rather than blur
      vA *= tw * smoothstep(0.3, 0.7, -mv.z) * (1.0 - smoothstep(4.5, 7.0, -mv.z));
      vCol = col;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uFade;
    varying float vA; varying vec3 vCol; varying float vSize;
    void main() {
      // a hard disc, antialiased over one pixel
      float r = length(gl_PointCoord * 2.0 - 1.0) * (vSize + 1.0) * 0.5;
      float a = 1.0 - smoothstep(vSize * 0.5 - 0.5, vSize * 0.5 + 0.5, r);
      if (a <= 0.0) discard;
      gl_FragColor = vec4(vCol * a * vA * uFade * 0.9, 1.0);
      #include <colorspace_fragment>
    }`
});
const glints = new THREE.Points(glintGeo, glintMat);
glints.frustumCulled = false;
glints.renderOrder = 6;
beyond.add(glints);
beyondMats.push(glintMat);

// Dust in the light that falls out of the door, on the room side.
const DUST = 90;
const dustGeo = new THREE.BufferGeometry();
{
  const seed = new Float32Array(DUST * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DUST * 3), 3));
  dustGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
}
const dustMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: { ...uniformsShared, uPx: moteMat.uniforms.uPx },
  vertexShader: /* glsl */ `
    attribute vec4 seed; uniform float uTime; uniform float uPx; varying float vA;
    void main() {
      float z = 0.15 + seed.z * 2.4;
      float halfW = 0.5 + z * 0.42;
      vec3 p = vec3((seed.x - 0.5) * 2.0 * halfW * 0.7, 0.05 + seed.y * seed.y * 1.7, z);
      p.x += sin(uTime * 0.15 + seed.w * 30.0) * 0.08;
      p.y += mod(uTime * 0.02 * (0.5 + seed.w), 0.4) - 0.2;
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = clamp(0.012 * uPx * projectionMatrix[1][1] * 0.5 / -mv.z, 1.0, 6.0);
      vA = 0.6 * exp(-z * 0.8) * (0.3 + 0.7 * pow(0.5 + 0.5 * sin(uTime * 0.8 + seed.x * 40.0), 2.0));
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uTint; uniform float uGlow; varying float vA;
    void main() {
      vec2 q = gl_PointCoord * 2.0 - 1.0;
      float d = dot(q, q);
      if (d > 1.0) discard;
      gl_FragColor = vec4(uTint * exp(-d * 4.0) * vA * 0.9 * uGlow, 1.0);
      #include <colorspace_fragment>
    }`
});
const dust = new THREE.Points(dustGeo, dustMat);
dust.frustumCulled = false;
dust.renderOrder = 6;
room.add(dust);
roomMats.push(dustMat);

// ---------------------------------------------------------------- which side is drawn where
// 'outside': room everywhere, world through the opening. 'inside': the reverse.
// 'ahead-in' / 'ahead-out': the camera is within a hand's width of the opening, where its near plane
// would clip the mask, so draw only the side it is facing.
let view = '';
function setView(next) {
  if (next === view) return;
  view = next;
  const set = (mats, func) => mats.forEach((m) => {
    m.stencilWrite = func !== null;
    m.stencilRef = 1;
    m.stencilFunc = func ?? THREE.AlwaysStencilFunc;
    m.stencilZPass = THREE.KeepStencilOp;
    m.stencilFail = THREE.KeepStencilOp;
    m.stencilZFail = THREE.KeepStencilOp;
    m.needsUpdate = true;
  });
  const inAR = renderer.xr.isPresenting;
  if (next === 'outside') {
    set(roomMats, THREE.NotEqualStencilFunc);
    set(beyondMats, THREE.EqualStencilFunc);
    mask.visible = true;
    maskMat.side = THREE.FrontSide;
    room.visible = !inAR; beyond.visible = true;
  } else if (next === 'inside') {
    set(roomMats, THREE.EqualStencilFunc);
    set(beyondMats, THREE.NotEqualStencilFunc);
    mask.visible = true;
    maskMat.side = THREE.BackSide;
    room.visible = !inAR; beyond.visible = true;
  } else if (next === 'ahead-in') {
    set(beyondMats, null);
    mask.visible = false;
    room.visible = false; beyond.visible = true;
  } else {
    set(roomMats, null);
    mask.visible = false;
    room.visible = !inAR; beyond.visible = false;
  }
  maskMat.needsUpdate = true;
}

// ---------------------------------------------------------------- worlds
const loader = new THREE.TextureLoader();
const textures = new Map();
function loadWorld(i) {
  if (textures.has(i)) return textures.get(i);
  const p = new Promise((resolve) => {
    loader.load(WORLDS[i].src, (t) => {
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      resolve(t);
    }, undefined, () => resolve(null));
  });
  textures.set(i, p);
  return p;
}

let worldIndex = 0;
let switching = null; // { t0 }
const targetTint = new THREE.Color(WORLDS[0].tint);
let targetGlow = WORLDS[0].glow;

async function selectWorld(i, { sound = true } = {}) {
  i = (i + WORLDS.length) % WORLDS.length;
  const w = WORLDS[i];
  document.querySelectorAll('[data-world]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.world === i)));
  document.documentElement.style.setProperty('--tint', w.tint);
  if (sound) Sound.chord(i);
  const first = !panoMat.uniforms.uA.value;
  worldIndex = i;
  targetTint.set(w.tint);
  targetGlow = w.glow;
  const tex = await loadWorld(i);
  if (worldIndex !== i || !tex) return;
  if (first) {
    panoMat.uniforms.uA.value = tex;
    panoMat.uniforms.uB.value = tex;
    moteMat.uniforms.uKind.value = ['stream', 'dust', 'lanterns'].indexOf(w.motes);
    ready();
    return;
  }
  panoMat.uniforms.uB.value = tex;
  panoMat.uniforms.uMix.value = 0;
  switching = { t0: performance.now(), kind: ['stream', 'dust', 'lanterns'].indexOf(w.motes), swapped: false };
}

function ready() {
  const t0 = performance.now();
  const fade = () => {
    const k = Math.min(1, (performance.now() - t0) / 900);
    panoMat.uniforms.uReady.value = k * k * (3 - 2 * k);
    if (k < 1) requestAnimationFrame(fade);
  };
  fade();
  window.dispatchEvent(new Event('portal-ready'));
  // the others load quietly once the first is up
  setTimeout(() => WORLDS.forEach((_, j) => loadWorld(j)), 600);
}

// ---------------------------------------------------------------- sound (quiet, only after a gesture)
const Sound = {
  ctx: null,
  on: true,
  wake() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      if (C) this.ctx = new C();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  chord(i) {
    if (!this.on || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const base = [196, 164.8, 220][i % 3];
    [1, 1.5, 2, 3].forEach((m, k) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = k % 2 ? 'triangle' : 'sine';
      o.frequency.value = base * m;
      g.gain.setValueAtTime(0.0001, now + k * 0.05);
      g.gain.exponentialRampToValueAtTime(0.05 / (k + 1), now + 0.06 + k * 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 1.4 + k * 0.05);
      o.connect(g).connect(ctx.destination);
      o.start(now + k * 0.05);
      o.stop(now + 1.5 + k * 0.05);
    });
  },
  cross(entering) {
    if (!this.on || !this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    // a breath of filtered noise and a low tone that rises (in) or falls (out)
    const len = 1.2;
    const buf = ctx.createBuffer(1, ctx.sampleRate * len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.sin((Math.PI * i) / d.length);
    const n = ctx.createBufferSource();
    n.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 0.8;
    f.frequency.setValueAtTime(entering ? 300 : 1800, now);
    f.frequency.exponentialRampToValueAtTime(entering ? 2200 : 260, now + len);
    const g = ctx.createGain();
    g.gain.value = 0.09;
    n.connect(f).connect(g).connect(ctx.destination);
    n.start(now);
    const o = ctx.createOscillator();
    const og = ctx.createGain();
    o.frequency.setValueAtTime(entering ? 70 : 140, now);
    o.frequency.exponentialRampToValueAtTime(entering ? 140 : 70, now + 0.9);
    og.gain.setValueAtTime(0.0001, now);
    og.gain.exponentialRampToValueAtTime(0.06, now + 0.3);
    og.gain.exponentialRampToValueAtTime(0.0001, now + 1.1);
    o.connect(og).connect(ctx.destination);
    o.start(now);
    o.stop(now + 1.2);
  }
};

// ---------------------------------------------------------------- the visitor's camera (outside AR)
// The camera is a position plus yaw and pitch. Outside, it hangs in front of the door, drifting with the
// pointer or the phone's tilt so the opening behaves like a window. Inside, it turns freely.
const OUT_HOME = new THREE.Vector3(0, EYE, 3.9);
const IN_HOME = new THREE.Vector3(0, EYE, -1.7);
const rig = {
  pos: OUT_HOME.clone(),
  yaw: 0,
  pitch: -0.06,
  orbit: 0, // drag offset around the door while outside
  dist: 3.9,
  lookYaw: 0, // drag offset inside
  lookPitch: 0,
  sway: new THREE.Vector2(), // smoothed pointer / tilt
  swayTarget: new THREE.Vector2(),
  inside: false,
  travel: null // { kind, t0, dur, path, ... }
};

function aspectDist() {
  // keep the whole door in view on tall, narrow screens
  const a = camera.aspect;
  return a < 0.6 ? 5.4 : a < 0.9 ? 4.6 : 3.9;
}

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const angleLerp = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function outsidePose(out) {
  const d = rig.dist;
  const yaw = rig.orbit + rig.sway.x * 0.16;
  out.pos.set(Math.sin(yaw) * d + rig.sway.x * 0.35, EYE + rig.sway.y * 0.32, Math.cos(yaw) * d);
  const look = new THREE.Vector3(0, 1.08, 0).sub(out.pos);
  out.yaw = Math.atan2(-look.x, -look.z);
  out.pitch = Math.atan2(look.y, Math.hypot(look.x, look.z));
  return out;
}
const scratchPose = { pos: new THREE.Vector3(), yaw: 0, pitch: 0 };

function stepThrough() {
  if (rig.travel || renderer.xr.isPresenting) return;
  Sound.wake();
  Gyro.ask();
  const look = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
  const from = { pos: rig.pos.clone(), yaw: look.y, pitch: look.x };
  if (!rig.inside) {
    const curve = new THREE.CatmullRomCurve3([
      from.pos.clone(),
      new THREE.Vector3(from.pos.x * 0.35, EYE, 1.9),
      new THREE.Vector3(0, EYE - 0.02, 0.35),
      new THREE.Vector3(0, EYE, -0.6),
      IN_HOME.clone()
    ], false, 'centripetal');
    rig.travel = { kind: 'in', t0: performance.now(), dur: REDUCED ? 600 : 2600, curve, from };
  } else {
    // turn to face the door, walk back through it, then turn round to look at it again
    const curve = new THREE.CatmullRomCurve3([
      from.pos.clone(),
      new THREE.Vector3(0, EYE, -0.7),
      new THREE.Vector3(0, EYE, 0.5),
      new THREE.Vector3(0, EYE, 2.2),
      new THREE.Vector3(0, EYE, rig.dist)
    ], false, 'centripetal');
    rig.travel = { kind: 'out', t0: performance.now(), dur: REDUCED ? 700 : 3600, curve, from };
  }
  UI.travelling(rig.travel.kind);
  clearTimeout(UI.inviteTimer);
}

let lastInput = 0; // when the pointer or the phone last moved the view
function updateRig(now, dt) {
  // left alone, the view drifts a little, so the depth through the opening shows without a touch
  if (!rig.inside && !rig.travel && !REDUCED && now - lastInput > 2500) {
    rig.swayTarget.set(Math.sin(now * 0.00026) * 0.55, Math.sin(now * 0.00017) * 0.22);
  }
  rig.sway.lerp(rig.swayTarget, 1 - Math.exp(-dt * (now - lastInput > 2500 ? 1.2 : 4)));
  rig.dist += (aspectDist() - rig.dist) * (1 - Math.exp(-dt * 3));

  if (rig.travel) {
    const tr = rig.travel;
    const raw = Math.min(1, (now - tr.t0) / tr.dur);
    if (tr.kind === 'in') {
      const k = ease(raw);
      tr.curve.getPoint(k, rig.pos);
      // look along the way in, ending looking straight ahead into the world
      const ahead = tr.curve.getPoint(Math.min(1, k + 0.04)).sub(rig.pos);
      const pathYaw = ahead.lengthSq() > 1e-6 ? Math.atan2(-ahead.x, -ahead.z) : 0;
      const blend = Math.min(1, raw * 2.2);
      rig.yaw = angleLerp(tr.from.yaw, pathYaw, blend);
      rig.pitch = THREE.MathUtils.lerp(tr.from.pitch, 0.02 * Math.sin(raw * Math.PI), blend);
      camera.fov = 55 + 9 * Math.sin(Math.PI * Math.min(1, raw * 1.15));
      if (raw >= 1) {
        rig.inside = true;
        rig.lookYaw = 0;
        rig.lookPitch = 0;
        rig.travel = null;
        camera.fov = 55;
        Gyro.anchor();
        UI.arrived(true);
      }
    } else {
      // 0–0.25 turn round, 0.25–0.8 walk out, 0.8–1 turn back to the door
      const turn = ease(Math.min(1, raw / 0.25));
      const walk = ease(THREE.MathUtils.clamp((raw - 0.2) / 0.6, 0, 1));
      const back = ease(THREE.MathUtils.clamp((raw - 0.72) / 0.28, 0, 1));
      tr.curve.getPoint(walk, rig.pos);
      const facingDoor = Math.PI; // looking towards +z
      rig.yaw = back > 0 ? angleLerp(facingDoor, outsidePose(scratchPose).yaw, back) : angleLerp(tr.from.yaw, facingDoor, turn);
      rig.pitch = THREE.MathUtils.lerp(tr.from.pitch * (1 - turn), outsidePose(scratchPose).pitch, back);
      camera.fov = 55 + 8 * Math.sin(Math.PI * walk);
      if (raw >= 1) {
        rig.inside = false;
        rig.orbit = 0;
        rig.travel = null;
        camera.fov = 55;
        UI.arrived(false);
      }
    }
    camera.updateProjectionMatrix();
  } else if (rig.inside) {
    const g = Gyro.quaternion();
    const drift = REDUCED ? 0 : Math.sin(now * 0.00011) * 0.05;
    rig.pos.set(IN_HOME.x + rig.sway.x * 0.12, EYE + rig.sway.y * 0.06, IN_HOME.z);
    if (g) {
      camera.position.copy(rig.pos);
      camera.quaternion.setFromAxisAngle(Y_AXIS, rig.lookYaw).multiply(g);
      return;
    }
    rig.yaw = rig.lookYaw + drift;
    rig.pitch = rig.lookPitch;
  } else {
    outsidePose(scratchPose);
    rig.pos.copy(scratchPose.pos);
    rig.yaw = scratchPose.yaw;
    rig.pitch = scratchPose.pitch;
  }
  camera.position.copy(rig.pos);
  camera.quaternion.setFromEuler(new THREE.Euler(rig.pitch, rig.yaw, 0, 'YXZ'));
}
const Y_AXIS = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------- phone orientation
// Outside, tilting the phone leans the view like a window; inside, the phone looks around the world.
const Gyro = {
  asked: false,
  live: false,
  q: new THREE.Quaternion(),
  ref: new THREE.Quaternion(),
  base: null, // { beta, gamma } for tilt
  last: null,
  ask() {
    if (this.asked) return;
    this.asked = true;
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === 'function') {
      D.requestPermission().then((s) => s === 'granted' && this.listen()).catch(() => {});
    }
  },
  listen() {
    if (this.listening) return;
    this.listening = true;
    const zee = new THREE.Vector3(0, 0, 1);
    const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
    const e = new THREE.Euler();
    const q0 = new THREE.Quaternion();
    window.addEventListener('deviceorientation', (ev) => {
      if (ev.beta == null || ev.gamma == null) return;
      this.last = ev;
      const orient = THREE.MathUtils.degToRad((screen.orientation && screen.orientation.angle) || window.orientation || 0);
      e.set(THREE.MathUtils.degToRad(ev.beta), THREE.MathUtils.degToRad(ev.alpha || 0), -THREE.MathUtils.degToRad(ev.gamma), 'YXZ');
      this.q.setFromEuler(e).multiply(q1).multiply(q0.setFromAxisAngle(zee, -orient));
      this.live = true;
      if (!this.base) this.base = { beta: ev.beta, gamma: ev.gamma };
      if (!rig.inside && !rig.travel) {
        const gx = THREE.MathUtils.clamp((ev.gamma - this.base.gamma) / 25, -1, 1);
        const gy = THREE.MathUtils.clamp((ev.beta - this.base.beta) / 25, -1, 1);
        rig.swayTarget.set(gx, -gy);
        if (Math.abs(gx) + Math.abs(gy) > 0.08) lastInput = performance.now();
      }
    });
  },
  anchor() {
    if (!this.live) return;
    // the direction the phone points now becomes "straight ahead into the world"
    const e = new THREE.Euler().setFromQuaternion(this.q, 'YXZ');
    this.ref.setFromAxisAngle(Y_AXIS, -e.y);
  },
  quaternion() {
    if (!this.live || !coarse) return null;
    return this.ref.clone().multiply(this.q);
  }
};
const coarse = matchMedia('(pointer: coarse)').matches;
if (coarse) Gyro.listen();

// ---------------------------------------------------------------- pointer, keys
{
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    Sound.wake();
    drag = { x: e.clientX, y: e.clientY, moved: 0, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag && e.pointerType === 'mouse' && !rig.travel) {
      lastInput = performance.now();
      rig.swayTarget.set((e.clientX / innerWidth) * 2 - 1, -((e.clientY / innerHeight) * 2 - 1));
    }
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    lastInput = performance.now();
    if (rig.travel) return;
    if (rig.inside) {
      rig.lookYaw += dx * 0.0045;
      rig.lookPitch = THREE.MathUtils.clamp(rig.lookPitch + dy * 0.0035, -1.2, 1.2);
    } else {
      rig.orbit = THREE.MathUtils.clamp(rig.orbit - dx * 0.004, -1.15, 1.15);
    }
    UI.dragged();
  });
  const end = (e) => {
    if (!drag) return;
    const tap = drag.moved < 6;
    drag = null;
    // a tap on the opening walks through it
    if (tap && !rig.inside && !rig.travel && hitsOpening(e.clientX, e.clientY)) stepThrough();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', () => (drag = null));

  canvas.addEventListener('wheel', (e) => {
    if (rig.travel) return;
    if (!rig.inside && e.deltaY < -30) stepThrough();
    else if (rig.inside && e.deltaY > 30) stepThrough();
  }, { passive: true });

  window.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('button, a, input')) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    }
    if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { if (!rig.inside) stepThrough(); }
    else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { if (rig.inside) stepThrough(); }
    else if (e.key === 'ArrowLeft') { if (rig.inside) rig.lookYaw += 0.25; else rig.orbit = Math.min(1.15, rig.orbit + 0.2); }
    else if (e.key === 'ArrowRight') { if (rig.inside) rig.lookYaw -= 0.25; else rig.orbit = Math.max(-1.15, rig.orbit - 0.2); }
    else if (['1', '2', '3'].includes(e.key)) selectWorld(+e.key - 1);
  });
}

const ray = new THREE.Raycaster();
function hitsOpening(x, y) {
  ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0).applyMatrix4(portal.matrixWorld);
  const p = ray.ray.intersectPlane(plane, new THREE.Vector3());
  if (!p) return false;
  portal.worldToLocal(p);
  return Math.abs(p.x) < DOOR_W / 2 && p.y > 0 && p.y < DOOR_H;
}

// ---------------------------------------------------------------- WebXR: the doorway in your own room
const AR = {
  supported: false,
  session: null,
  hitSource: null,
  placed: false,
  reticle: null,
  async check() {
    try {
      this.supported = !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar')));
    } catch (e) {
      this.supported = false;
    }
    return this.supported;
  },
  async start() {
    if (!this.supported || this.session) return;
    Sound.wake();
    const overlay = document.getElementById('xr-overlay');
    let session;
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay', 'local-floor'],
        domOverlay: { root: overlay }
      });
    } catch (e) {
      UI.toast('This phone could not start AR.');
      return;
    }
    this.session = session;
    this.placed = false;
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(session);
    renderer.setClearColor(0x000000, 0);
    scene.background = null;
    portal.visible = false;
    view = '';
    setView('outside');
    const viewer = await session.requestReferenceSpace('viewer');
    this.hitSource = await session.requestHitTestSource({ space: viewer });
    if (!this.reticle) {
      this.reticle = new THREE.Mesh(
        new THREE.RingGeometry(0.16, 0.2, 48).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85 })
      );
      this.reticle.matrixAutoUpdate = false;
      scene.add(this.reticle);
    }
    this.reticle.visible = false;
    overlay.hidden = false;
    // taps on the overlay's own buttons must not also place the door
    overlay.addEventListener('beforexrselect', (e) => e.preventDefault());
    UI.arStatus('Look at the floor, then tap to stand the door there.');
    session.addEventListener('select', () => this.place());
    session.addEventListener('end', () => this.end());
  },
  place() {
    if (!this.reticle || !this.reticle.visible || xrInside) return;
    const p = new THREE.Vector3().setFromMatrixPosition(this.reticle.matrix);
    const cam = new THREE.Vector3();
    renderer.xr.getCamera().getWorldPosition(cam);
    portal.position.copy(p);
    portal.rotation.set(0, Math.atan2(cam.x - p.x, cam.z - p.z), 0);
    portal.visible = true;
    this.placed = true;
    xrInside = false;
    UI.arStatus('Walk through the door. Tap the floor to move it.');
    Sound.chord(worldIndex);
  },
  frame(frame) {
    if (!this.hitSource || !frame) return;
    const hits = frame.getHitTestResults(this.hitSource);
    if (hits.length && !xrInside) {
      const pose = hits[0].getPose(renderer.xr.getReferenceSpace());
      this.reticle.visible = !!pose;
      this.reticle.material.opacity = this.placed ? 0.35 : 0.85;
      if (pose) this.reticle.matrix.fromArray(pose.transform.matrix);
    } else {
      this.reticle.visible = false;
    }
  },
  end() {
    if (this.hitSource) this.hitSource.cancel();
    this.hitSource = null;
    this.session = null;
    document.getElementById('xr-overlay').hidden = true;
    if (this.reticle) this.reticle.visible = false;
    portal.position.set(0, 0, 0);
    portal.rotation.set(0, 0, 0);
    portal.visible = true;
    renderer.setClearColor(0x05070d, 1);
    view = '';
    rig.inside = false;
    rig.travel = null;
    UI.arrived(false);
  }
};
let xrInside = false;

// ---------------------------------------------------------------- per frame
const camLocal = new THREE.Vector3();
const floorEye = room.children[1].material.uniforms.uEye.value;
const camDir = new THREE.Vector3();
let lastLocalZ = 1;
let last = performance.now();

function decideView() {
  const presenting = renderer.xr.isPresenting;
  const cam = presenting ? renderer.xr.getCamera() : camera;
  cam.getWorldPosition(camLocal);
  portal.worldToLocal(camLocal);
  cam.getWorldDirection(camDir);
  camDir.transformDirection(new THREE.Matrix4().copy(portal.matrixWorld).invert());

  const inOpening = Math.abs(camLocal.x) < DOOR_W / 2 + 0.05 && camLocal.y > -0.2 && camLocal.y < DOOR_H + 0.1;
  let inside;
  if (presenting) {
    if (inOpening && Math.sign(camLocal.z) !== Math.sign(lastLocalZ) && lastLocalZ !== 0) {
      xrInside = camLocal.z < 0;
      Sound.cross(xrInside);
      UI.arStatus(xrInside ? 'You are inside. Turn round to see your room through the door.' : 'Back in your room.');
    }
    inside = xrInside;
  } else {
    // in the 3D view the camera only ever crosses the plane through the opening
    inside = camLocal.z < 0;
    if (Math.sign(camLocal.z) !== Math.sign(lastLocalZ) && inOpening) Sound.cross(camLocal.z < 0);
  }
  lastLocalZ = camLocal.z || lastLocalZ;

  if (inOpening && Math.abs(camLocal.z) < 0.14) {
    setView(camDir.z < 0 ? 'ahead-in' : 'ahead-out');
  } else {
    setView(inside ? 'inside' : 'outside');
  }
}

function frame(t, xrFrame) {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  uniformsShared.uTime.value = REDUCED ? 0 : now / 1000;

  // world colour eases between worlds
  tint.lerp(targetTint, 1 - Math.exp(-dt * 2.5));
  uniformsShared.uGlow.value += (targetGlow - uniformsShared.uGlow.value) * (1 - Math.exp(-dt * 2.5));
  edgeMat.color.copy(tint);
  spill.color.copy(tint);

  if (switching) {
    const k = Math.min(1, (now - switching.t0) / 1100);
    panoMat.uniforms.uMix.value = k * k * (3 - 2 * k);
    moteMat.uniforms.uFade.value = Math.abs(1 - 2 * k);
    if (k >= 0.5 && !switching.swapped) {
      moteMat.uniforms.uKind.value = switching.kind;
      switching.swapped = true;
    }
    if (k >= 1) {
      panoMat.uniforms.uA.value = panoMat.uniforms.uB.value;
      panoMat.uniforms.uMix.value = 0;
      moteMat.uniforms.uFade.value = 1;
      switching = null;
    }
  }

  if (renderer.xr.isPresenting) AR.frame(xrFrame);
  else updateRig(now, dt);
  decideView();
  floorEye.copy(camLocal);
  renderer.render(scene, camera);
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  moteMat.uniforms.uPx.value = renderer.getPixelRatio() * h;
}
window.addEventListener('resize', resize);
resize();
rig.dist = aspectDist();

// ---------------------------------------------------------------- interface
const UI = {
  stepBtn: document.getElementById('step'),
  hint: document.getElementById('hint'),
  hintTimer: 0,
  draggedOnce: false,
  travelling(kind) {
    this.stepBtn.disabled = true;
    this.hide();
    document.body.dataset.state = kind === 'in' ? 'entering' : 'leaving';
  },
  arrived(inside) {
    this.stepBtn.disabled = false;
    this.stepBtn.querySelector('span').textContent = inside ? 'Step back' : 'Step through';
    this.stepBtn.setAttribute('aria-label', inside ? 'Step back out through the door' : 'Step through the door');
    document.body.dataset.state = inside ? 'inside' : 'outside';
    if (inside) this.say(coarse && Gyro.live ? 'Move your phone to look around. The door is behind you.' : 'Drag to look around. The door is behind you.', 5200);
  },
  say(text, ms) {
    this.hint.textContent = text;
    this.hint.classList.add('show');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hide(), ms);
  },
  hide() {
    this.hint.classList.remove('show');
  },
  dragged() {
    if (this.draggedOnce) return;
    this.draggedOnce = true;
  },
  toast(text) {
    this.say(text, 4000);
  },
  arStatus(text) {
    const el = document.getElementById('xr-status');
    if (el) el.textContent = text;
  }
};

UI.stepBtn.addEventListener('click', () => stepThrough());
document.querySelectorAll('[data-world]').forEach((b) => b.addEventListener('click', () => { Sound.wake(); selectWorld(+b.dataset.world); }));
document.getElementById('xr-exit').addEventListener('click', () => AR.session && AR.session.end());

const sheet = document.getElementById('ar-sheet');
document.getElementById('open-ar').addEventListener('click', () => { sheet.hidden = false; sheet.querySelector('button, a').focus(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('[data-close]')) sheet.hidden = true; });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet.hidden = true; });
document.getElementById('start-ar').addEventListener('click', () => { sheet.hidden = true; AR.start(); });

AR.check().then((ok) => {
  document.body.classList.toggle('xr-ok', ok);
});

// for the clip-maker and for tests
window.portalStage = { stepThrough, selectWorld, get inside() { return rig.inside; }, get busy() { return !!rig.travel; }, holdResolution() { pace.hold = true; } };

setView('outside');
selectWorld(0, { sound: false });
UI.inviteTimer = setTimeout(() => {
  if (!rig.inside && !rig.travel && !renderer.xr.isPresenting) UI.say('Tap the doorway to step through it.', 4500);
}, 9000);
// Drop the resolution a step when frames stay slow, so a phone keeps up. It never goes back up, so it can't flicker.
const PACE_FLOOR = window.devicePixelRatio >= 2 ? 1 : 0.75;
const pace = { last: 0, step: 0, ms: 16 };
function keepPace() {
  const now = performance.now();
  const ms = now - pace.last;
  pace.last = now;
  if (pace.hold || now < 4000 || ms > 400 || renderer.xr.isPresenting) return; // still loading, the tab was away, or AR (the headset or phone sets its own size)
  pace.ms += (ms - pace.ms) * 0.04;
  const pr = renderer.getPixelRatio();
  if (pace.ms < 26 || now - pace.step < 2500) return;
  if (pr <= PACE_FLOOR) {
    // at the floor already: the last thing to give up is the sharpening
    if (panoMat.uniforms.uSharp.value > 0) { pace.step = now; pace.ms = 16; panoMat.uniforms.uSharp.value = 0; }
    return;
  }
  pace.step = now;
  pace.ms = 16;
  renderer.setPixelRatio(Math.max(PACE_FLOOR, pr * 0.8));
  resize();
}

renderer.setAnimationLoop((t, xrFrame) => { keepPace(); frame(t, xrFrame); });

import * as THREE from 'three';

// The game over sequence. The desert falls away under a climbing camera, then this scene takes over:
// the whole Earth cracks open from the crash site and blows apart.

const { clamp, lerp, smoothstep } = THREE.MathUtils;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const HOLD_SECONDS = 0.4; // stay on the crash for a beat before climbing
const SPACE_AT = 1.45; // the cut to space, hidden inside a bank of cloud
const BOOM_AT = 3.8;
const TITLE_AT = BOOM_AT + 0.35;
const PLATES = 64;
const IMPACT = new THREE.Vector3(0, 0.3, 1).normalize(); // where the T. rex went down
const SUN = new THREE.Vector3(0.95, 0.4, 0.15).normalize();

const SHADER_OUTPUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const NOISE = `
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; }
    return v;
  }
`;

// Bends the borders between plates so they aren't straight lines. Written twice, for the GPU and the CPU: keep both the same.
const WARP = `
  vec3 warp(vec3 d) { return d + 0.09 * sin(d.yzx * 7.0 + 1.3) + 0.05 * sin(d.zxy * 15.0 + 0.7); }
`;
function warp(d, out) {
  return out.set(
    d.x + 0.09 * Math.sin(d.y * 7 + 1.3) + 0.05 * Math.sin(d.z * 15 + 0.7),
    d.y + 0.09 * Math.sin(d.z * 7 + 1.3) + 0.05 * Math.sin(d.x * 15 + 0.7),
    d.z + 0.09 * Math.sin(d.x * 7 + 1.3) + 0.05 * Math.sin(d.y * 15 + 0.7),
  );
}

function createPlateCenters() {
  const centers = [];
  for (let i = 0; i < PLATES; i++) { // evenly spread over the sphere, then jostled for uneven sizes
    const y = 1 - ((i + 0.5) / PLATES) * 2, r = Math.sqrt(1 - y * y), a = i * 2.39996;
    centers.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)
      .add(new THREE.Vector3().randomDirection().multiplyScalar(0.16)).normalize());
  }
  return centers;
}

// A sphere made of thousands of separate wedges. Each knows its plate, so big slabs break off first and then crumble.
function createShardGeometry(detail, plates) {
  const ico = new THREE.IcosahedronGeometry(1, detail).attributes.position;
  const triangles = ico.count / 3;
  const verts = triangles * 24;
  const position = new Float32Array(verts * 3);
  const shard = new Float32Array(verts * 3);
  const plate = new Float32Array(verts * 3);
  const seed = new Float32Array(verts * 2);
  const plateSeeds = plates.map(() => Math.random());
  const outer = [0, 1, 2].map(() => new THREE.Vector3());
  const inner = [0, 1, 2].map(() => new THREE.Vector3());
  const center = new THREE.Vector3(), bent = new THREE.Vector3();
  let v = 0;
  for (let t = 0; t < triangles; t++) {
    center.set(0, 0, 0);
    const depth = 1 - lerp(0.05, 0.13, Math.random()); // chunky rather than long and thin
    for (let k = 0; k < 3; k++) {
      outer[k].fromBufferAttribute(ico, t * 3 + k).normalize();
      inner[k].copy(outer[k]).multiplyScalar(depth);
      center.add(outer[k]);
    }
    center.normalize();
    warp(center, bent);
    let best = 0, bestDot = -9;
    for (let p = 0; p < plates.length; p++) {
      const dot = bent.dot(plates[p]);
      if (dot > bestDot) { bestDot = dot; best = p; }
    }
    const shardSeed = Math.random();
    const add = (point) => {
      position.set([point.x, point.y, point.z], v * 3);
      shard.set([center.x, center.y, center.z], v * 3);
      plate.set([plates[best].x, plates[best].y, plates[best].z], v * 3);
      seed.set([plateSeeds[best], shardSeed], v * 2);
      v++;
    };
    outer.forEach(add);
    add(inner[0]); add(inner[2]); add(inner[1]);
    for (let k = 0; k < 3; k++) {
      const n = (k + 1) % 3;
      add(outer[k]); add(inner[k]); add(outer[n]);
      add(outer[n]); add(inner[k]); add(inner[n]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('aShard', new THREE.BufferAttribute(shard, 3));
  geo.setAttribute('aPlate', new THREE.BufferAttribute(plate, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 2));
  return geo;
}

// The fiery glow behind "GAME OVER", painted once as a picture. As a CSS text-shadow it freezes Firefox for
// over a second at 4K, because the blur is redone at every step of the title's zoom.
const GLOW_MARGIN = 110; // px of room around the letters for the glow to fade out in
export function paintTitleGlow(title) {
  const style = getComputedStyle(title);
  const size = parseFloat(style.fontSize), spacing = parseFloat(style.letterSpacing) || 0;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const key = `${size} ${scale}`;
  const canvas = title.querySelector('canvas') ?? title.appendChild(document.createElement('canvas'));
  if (canvas.dataset.key === key) return;
  canvas.dataset.key = key;

  // Just the letters first, placed one by one because Safari's canvas may lack letter spacing
  const letters = document.createElement('canvas');
  const pen = letters.getContext('2d');
  const text = title.textContent;
  const font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
  pen.font = font;
  const { width, fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = pen.measureText(text);
  canvas.width = letters.width = Math.ceil((width + spacing * text.length + GLOW_MARGIN * 2) * scale);
  canvas.height = letters.height = Math.ceil((size + GLOW_MARGIN * 2) * scale);
  canvas.style.cssText = `left: ${-GLOW_MARGIN}px; top: ${-GLOW_MARGIN}px; width: ${canvas.width / scale}px; height: ${canvas.height / scale}px`;
  pen.font = font; // resizing a canvas resets it
  pen.scale(scale, scale);
  pen.translate(GLOW_MARGIN, GLOW_MARGIN + (size - ascent - descent) / 2 + ascent);
  for (let i = 0; i < text.length; i++) {
    const x = pen.measureText(text.slice(0, i + 1)).width - pen.measureText(text[i]).width; // keeps the font's kerning
    pen.fillText(text[i], x + spacing * i, 0);
  }

  // Then only their shadows, with the letters themselves out of sight to the left
  const ctx = canvas.getContext('2d');
  ctx.shadowOffsetX = canvas.width * 2;
  for (const [y, blur, color] of [[6, 0, 'rgba(120, 24, 4, 0.9)'], [0, 60, 'rgba(255, 90, 20, 0.85)'], [0, 18, 'rgba(255, 170, 60, 0.95)']]) {
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * scale;
    ctx.shadowOffsetY = y * scale;
    ctx.drawImage(letters, -canvas.width * 2, 0);
  }
}

export class Finale {
  // veil: a full-screen element used for the cloud bank and the flash
  constructor({ sound, veil, isMobile }) {
    this.sound = sound;
    this.veil = veil;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x010205);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
    this.active = false;
    this.time = 0;
    this.boom = 0; // seconds since the Earth blew up
    this.drift = 0;
    this.cloudColor = '#fff';

    this.uniforms = {
      uTime: { value: 0 }, uBoom: { value: 0 }, uCrack: { value: 0 }, uPixels: { value: 1 }, uDebrisLight: { value: isMobile ? 1 : 0.42 }, // more specks, each one dimmer
      uSun: { value: SUN }, uImpact: { value: IMPACT }, uPlates: { value: createPlateCenters() },
    };
    this._addStars(isMobile ? 900 : 2200);
    this._addEarth(isMobile ? 11 : 22);
    this._addAtmosphere();
    this._addDebris(isMobile ? 45000 : 220000);
    this._addFireball();
    this._addShockwave();
    this.stop();
  }

  // Fewer specks of debris, for devices that can't keep up
  setLite(lite) {
    const { count } = this.debris.geometry.attributes.position;
    this.debris.geometry.setDrawRange(0, lite ? Math.floor(count * 0.45) : count);
  }

  get inSpace() { return this.active && this.time >= SPACE_AT; }
  get exploded() { return this.active && this.time >= BOOM_AT; }
  get titleReady() { return this.active && this.time >= TITLE_AT; }
  // 0..1: how far the desert camera has climbed toward the clouds
  get climb() { return this.active ? clamp((this.time - HOLD_SECONDS) / (SPACE_AT - HOLD_SECONDS), 0, 1) : 0; }
  // Bloom strength that suits the moment
  get bloom() { return 0.10 + 0.22 * smoothstep(this.uniforms.uCrack.value, 0.3, 1) * Math.exp(-this.boom * 0.9); }

  _add(object) {
    object.frustumCulled = false; // shaders move everything far outside its original bounds
    this.scene.add(object);
    return object;
  }

  _addStars(count) {
    const pos = new Float32Array(count * 3), color = new Float32Array(count * 3);
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      p.randomDirection();
      if (i % 3 === 0) p.set(p.x, p.y * 0.12 + p.x * 0.45, p.z).normalize(); // a faint milky way
      pos.set([p.x * 90, p.y * 90, p.z * 90], i * 3);
      const b = 0.15 + 0.85 * Math.pow(Math.random(), 4), warm = Math.random();
      color.set([b * (0.8 + 0.2 * warm), b * 0.9, b * (1.05 - 0.25 * warm)], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
    this._add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false })));
  }

  _addEarth(detail) {
    const geo = createShardGeometry(detail, this.uniforms.uPlates.value);
    this.earth = this._add(new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      vertexShader: `
        uniform float uBoom;
        attribute vec3 aShard, aPlate;
        attribute vec2 aSeed; // plate, shard
        varying vec3 vPos, vWorld;
        mat3 spin(vec3 axis, float a) {
          axis = normalize(axis);
          float s = sin(a), c = cos(a), o = 1.0 - c;
          return mat3(o * axis.x * axis.x + c, o * axis.x * axis.y + axis.z * s, o * axis.z * axis.x - axis.y * s,
                      o * axis.x * axis.y - axis.z * s, o * axis.y * axis.y + c, o * axis.y * axis.z + axis.x * s,
                      o * axis.z * axis.x + axis.y * s, o * axis.y * axis.z - axis.x * s, o * axis.z * axis.z + c);
        }
        void main() {
          vPos = position;
          vec3 p = position;
          if (uBoom > 0.0) {
            // The shard works loose from its plate, tumbling and wearing down...
            float hold = max(0.0, aSeed.x - 0.45) * 16.0; // some continents survive in one piece for a while
            float loose = max(0.0, uBoom - 0.1 - hold - aSeed.y * aSeed.y * 2.4);
            vec3 odd = fract(sin(aShard * 91.7 + aSeed.y * 40.0) * 437.5) - 0.5;
            p = aShard + spin(odd + 0.01, loose * (0.8 + 3.0 * aSeed.y)) * (p - aShard) * mix(1.0, 0.25 + 1.1 * fract(aSeed.y * 31.3), smoothstep(0.0, 1.5, loose));
            p += (aShard * 0.5 + odd * 1.3) * (1.0 - exp(-loose * 0.6)) * (0.2 + 1.3 * pow(fract(aSeed.y * 7.7), 2.0));
            // ...while the plate itself is thrown outward: fast at first, then coasting forever
            p = aPlate + spin(aPlate.zxy + odd.x * 0.001, uBoom * (0.10 + 0.35 * fract(aSeed.x * 9.1))) * (p - aPlate);
            p += aPlate * (0.30 + 0.95 * fract(aSeed.x * 5.3)) * (1.5 * (1.0 - exp(-uBoom * 1.4)) + 0.06 * uBoom);
          }
          vWorld = p;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime, uBoom, uCrack;
        uniform vec3 uSun, uImpact;
        uniform vec3 uPlates[${PLATES}];
        varying vec3 vPos, vWorld;
        ${NOISE}
        ${WARP}

        vec3 landAndSea(vec3 d, vec3 n, vec3 view, float day) {
          float crash = dot(d, uImpact);
          float height = fbm(d * 1.55 + 4.2) + 0.30 * (fbm(d * 6.0) - 0.5) + 0.16 * smoothstep(0.55, 0.97, crash);
          float land = smoothstep(0.500, 0.512, height);
          float dry = smoothstep(0.38, 0.58, fbm(d * 2.6 + 9.0) + 0.35 * smoothstep(0.7, 1.0, crash) - 0.16 * abs(d.y));
          vec3 ground = mix(vec3(0.035, 0.11, 0.025), vec3(0.42, 0.22, 0.10), dry);
          ground = mix(ground, vec3(0.20, 0.13, 0.09), smoothstep(0.60, 0.72, height));
          ground *= 0.65 + 0.7 * fbm(d * 22.0);
          vec3 sea = mix(vec3(0.004, 0.028, 0.10), vec3(0.012, 0.10, 0.16), smoothstep(0.44, 0.50, height));
          sea += vec3(1.0, 0.85, 0.6) * pow(max(dot(reflect(-uSun, n), view), 0.0), 40.0) * 0.5;
          vec3 col = mix(sea, ground, land);
          col = mix(col, vec3(0.75, 0.82, 0.9), smoothstep(0.86, 0.93, abs(d.y) + 0.12 * (height - 0.5)));
          vec3 q = d * vec3(2.6, 4.6, 2.6) + vec3(uTime * 0.02, 0.0, 0.0);
          float cloud = smoothstep(0.44, 0.70, fbm(q + 2.2 * fbm(q * 1.3 + 7.0) - 0.6));
          return mix(col, vec3(0.86), cloud * 0.85 * (1.0 - smoothstep(0.0, 0.25, uBoom))) * (0.015 + 1.55 * day);
        }

        void main() {
          vec3 d = normalize(vPos);
          float depth = 1.0 - length(vPos);
          vec3 view = normalize(cameraPosition - vWorld);
          vec3 n = d;
          if (uBoom > 0.0) { n = normalize(cross(dFdx(vWorld), dFdy(vWorld))); if (dot(n, view) < 0.0) n = -n; }
          float day = smoothstep(-0.08, 0.95, dot(n, uSun));
          vec3 col;
          if (depth < 0.006) {
            col = landAndSea(d, n, view, day);
            if (uBoom <= 0.0) {
              // Glowing cracks race out from the crash site along the borders between plates
              float ang = acos(clamp(dot(d, uImpact), -1.0, 1.0));
              if (uCrack > 0.0) {
                vec3 w = warp(d) + (vec3(noise(d * 11.0), noise(d * 11.0 + 5.0), noise(d * 11.0 + 9.0)) - 0.5) * 0.09;
                float a = -9.0, b = -9.0;
                for (int i = 0; i < ${PLATES}; i++) { float s = dot(w, uPlates[i]); if (s > a) { b = a; a = s; } else if (s > b) b = s; }
                float reach = smoothstep(0.0, 0.5, uCrack * 3.9 - ang);
                float edge = a - b, width = (0.004 + 0.022 * uCrack * uCrack) * reach;
                float pulse = 0.85 + 0.15 * sin(uTime * 19.0 + ang * 5.0);
                col = mix(col, vec3(0.02, 0.008, 0.005), reach * smoothstep(width * 3.5, width, edge) * 0.8);
                col += vec3(3.2, 0.95, 0.13) * smoothstep(width, 0.0, edge) * reach * pulse;
                col += vec3(0.9, 0.14, 0.015) * exp(-edge * 16.0) * reach * uCrack * uCrack;
              }
              col += vec3(3.0, 1.0, 0.2) * exp(-ang * mix(26.0, 9.0, uCrack)) * smoothstep(0.0, 0.12, uCrack);
            }
          } else {
            // Freshly torn rock: thin dark crust over molten insides that slowly cool
            float grit = 0.55 + 0.9 * noise(vPos * 34.0);
            float heat = exp(-uBoom * 0.22) * smoothstep(0.008, 0.09, depth) * grit;
            col = vec3(0.17, 0.10, 0.07) * grit * (0.05 + 1.5 * day) + mix(vec3(0.9, 0.10, 0.01), vec3(3.4, 1.15, 0.2), heat) * heat;
          }
          // Lit from behind by the blast
          float inward = max(dot(n, -normalize(vWorld)), 0.0);
          col += vec3(2.6, 1.0, 0.28) * (0.25 + inward) * exp(-uBoom * 1.5) * step(0.0001, uBoom) * 0.45;
          gl_FragColor = vec4(col, 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));
  }

  _addAtmosphere() {
    this.air = this._add(new THREE.Mesh(new THREE.SphereGeometry(1.09, 64, 48), new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
      vertexShader: `
        varying vec3 vNorm, vWorld;
        void main() { vNorm = normalize(position); vWorld = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0); }
      `,
      fragmentShader: `
        uniform float uBoom, uCrack;
        uniform vec3 uSun;
        varying vec3 vNorm, vWorld;
        void main() {
          // Seen edge-on past the limb: thickest right at the surface, gone at the outer shell
          float rim = clamp(-dot(vNorm, normalize(cameraPosition - vWorld)) / 0.40, 0.0, 1.0);
          float day = smoothstep(-0.35, 0.7, dot(vNorm, uSun));
          vec3 col = mix(vec3(0.22, 0.50, 1.15), vec3(1.4, 0.35, 0.08), uCrack * 0.75);
          gl_FragColor = vec4(col * pow(rim, 2.2) * (0.06 + day * 1.3) * exp(-uBoom * 7.0), 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));
  }

  // The rest of the billion pieces
  _addDebris(count) {
    const seeds = new Float32Array(count * 3), extra = new Float32Array(count);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    for (let i = 0; i < count; i++) extra[i] = Math.random();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seeds, 3)); // random seeds, not positions
    geo.setAttribute('aExtra', new THREE.BufferAttribute(extra, 1));
    this.debris = this._add(new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
        uniform float uBoom, uPixels, uDebrisLight;
        uniform vec3 uSun;
        attribute float aExtra;
        varying vec3 vColor;
        ${NOISE}
        void main() {
          float z = position.x * 2.0 - 1.0, a = position.y * 6.28318, r = sqrt(1.0 - z * z);
          vec3 dir = vec3(r * cos(a), z, r * sin(a));
          // Clumped into jets and filaments instead of an even shell
          float jet = noise(dir * 4.0) * 0.6 + noise(dir * 11.0) * 0.4;
          float speed = (0.12 + 3.6 * position.z * position.z) * (0.15 + 1.9 * jet * jet * 1.6);
          vec3 p = dir * (0.35 + 0.65 * aExtra + speed * (1.1 * (1.0 - exp(-uBoom * 1.25)) + 0.07 * uBoom));
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float big = pow(fract(aExtra * 53.7), 14.0);
          float size = (0.0045 + 0.030 * big) * uPixels / max(0.2, -mv.z);
          gl_PointSize = clamp(size, 1.0, 14.0);
          gl_Position = projectionMatrix * mv;
          float heat = exp(-uBoom * (0.18 + 0.9 * fract(aExtra * 17.3)));
          float glint = 0.55 + 0.45 * sin(uBoom * (3.0 + 9.0 * aExtra) + aExtra * 90.0); // tumbling in the sunlight
          vec3 hot = mix(vec3(1.4, 0.20, 0.03), vec3(2.8, 1.5, 0.55), heat);
          vec3 cold = vec3(0.34, 0.28, 0.25) * glint * (0.3 + 0.7 * smoothstep(-0.6, 0.8, dot(dir, uSun)));
          vColor = (hot * heat + cold) * min(1.0, size) * smoothstep(0.05, 0.6, -mv.z) * mix(0.8, 0.5, smoothstep(0.0, 1.0, uBoom)) * mix(uDebrisLight, 1.0, big);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          gl_FragColor = vec4(vColor * smoothstep(1.0, 0.3, length(gl_PointCoord - 0.5) * 2.0), 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));
  }

  _addFireball() {
    this.fireball = this._add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform float uBoom;
        varying vec2 vUv;
        ${NOISE}
        void main() {
          float r = length(vUv);
          vec2 dir = vUv / max(r, 0.001);
          float billow = fbm(vec3(vUv * 3.2 - dir * uBoom * 0.35, uBoom * 0.35));
          float body = smoothstep(1.0, 0.0, r + (billow - 0.45) * 0.95);
          float rays = pow(noise(vec3(dir * 6.0, uBoom * 0.3)), 3.0) * smoothstep(1.0, 0.1, r) * exp(-uBoom * 1.6);
          float heat = body * exp(-uBoom * 0.75);
          vec3 col = mix(vec3(0.75, 0.09, 0.015), vec3(3.0, 1.05, 0.20), smoothstep(0.08, 0.5, heat));
          col = mix(col, vec3(4.2, 3.4, 2.4), smoothstep(0.5, 0.95, heat));
          vec3 light = col * heat * 0.8 + vec3(2.0, 0.95, 0.35) * rays;
          light += vec3(0.30, 0.045, 0.012) * body * (0.35 + billow) * exp(-uBoom * 0.12); // an ember cloud that lingers
          gl_FragColor = vec4(light * smoothstep(1.0, 0.75, r), 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));
  }

  _addShockwave() {
    this.shock = this._add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform float uBoom;
        varying vec2 vUv;
        ${NOISE}
        void main() {
          float r = length(vUv);
          float streak = 0.5 + noise(vec3(normalize(vUv + 0.0001) * 9.0, 1.0));
          float ring = smoothstep(0.965, 0.93, r) * smoothstep(0.74, 0.935, r);
          ring = ring * ring * ring * 0.45 + smoothstep(0.965, 0.95, r) * smoothstep(0.925, 0.945, r) * 1.1;
          vec3 col = mix(vec3(1.5, 2.0, 3.2), vec3(2.6, 0.75, 0.18), smoothstep(0.0, 1.1, uBoom));
          gl_FragColor = vec4(col * ring * streak * exp(-uBoom * 1.15), 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));
    this.shock.rotation.set(-1.18, 0.26, 0);
  }

  // cloudColor: CSS color of the haze the camera climbs into
  start(cloudColor) {
    this.active = true;
    this.time = 0;
    this.drift = 0;
    this.cloudColor = cloudColor;
    this.sound.playFinaleRise(BOOM_AT);
    this._apply();
  }

  // Jumps straight to the explosion
  skip() {
    if (!this.active || this.exploded) return;
    this.time = BOOM_AT;
    this._explode();
    this._apply();
  }

  stop() {
    this.active = false;
    this.time = 0;
    this.sound.stopFinale();
    this.veil.style.opacity = 0;
  }

  _explode() {
    this.sound.playFinaleBoom();
  }

  update(dt) {
    if (!this.active) return;
    const wasExploded = this.exploded;
    this.time += dt;
    if (this.exploded && !wasExploded) this._explode();
    this._apply();
  }

  _apply() {
    const t = this.time;
    const u = this.uniforms;
    this.boom = Math.max(0, t - BOOM_AT);
    u.uTime.value = t;
    u.uBoom.value = this.exploded ? Math.max(0.001, this.boom) : 0;
    u.uCrack.value = smoothstep(t, SPACE_AT + 0.35, BOOM_AT - 0.05);

    // Cloud bank on the way up, one flash for the explosion
    const flash = this.exploded ? (reducedMotion ? 0.25 : 1) * Math.exp(-this.boom * 4.2) : 0;
    const cloud = t < SPACE_AT ? smoothstep(t, SPACE_AT - 0.65, SPACE_AT - 0.2) : 1 - smoothstep(t, SPACE_AT, SPACE_AT + 0.6);
    this.veil.style.background = this.exploded ? '#fff4e0' : this.cloudColor;
    this.veil.style.opacity = (this.exploded ? flash : cloud).toFixed(3);

    this.debris.visible = this.fireball.visible = this.shock.visible = this.exploded;
    this.air.visible = this.boom < 0.8;
    this.air.scale.setScalar(1 + this.boom * 1.6);
    this.fireball.scale.setScalar(1.15 + 3.4 * (1 - Math.exp(-this.boom * 1.5)) + this.boom * 0.05);
    this.shock.scale.setScalar(1 + 7.5 * (1 - Math.exp(-this.boom * 0.8)));
  }

  // Places the space camera. Call after update(), before rendering.
  frame(width, height, pixelRatio) {
    const cam = this.camera;
    const aspect = width / height;
    const t = this.time;
    const far = 4.5 * Math.max(1, 0.98 / aspect); // keep the whole planet in frame on tall screens
    const out = 1 - Math.pow(1 - clamp((t - SPACE_AT) / (BOOM_AT - SPACE_AT - 0.25), 0, 1), 3);
    const dist = lerp(1.12, far, out) + far * 0.55 * (1 - Math.exp(-this.boom * 0.4));

    // Starts right above the crash site, swinging around as it pulls away
    const swing = 0.55 * out + 0.05 * Math.log1p(this.boom);
    cam.position.copy(IMPACT).applyAxisAngle(THREE.Object3D.DEFAULT_UP, swing).multiplyScalar(dist);
    cam.lookAt(0, 0, 0);
    if (!reducedMotion) {
      const quake = 0.35 * this.uniforms.uCrack.value * (this.exploded ? 0 : 1) + (this.exploded ? 2.2 * Math.exp(-this.boom * 1.5) : 0);
      cam.rotateX((Math.sin(t * 83) + Math.sin(t * 127)) * 0.0045 * quake);
      cam.rotateY((Math.sin(t * 71) + Math.sin(t * 109)) * 0.0045 * quake);
      cam.rotateZ((Math.sin(t * 61) + Math.sin(t * 97)) * 0.003 * quake);
    }
    cam.aspect = aspect;
    cam.updateProjectionMatrix();
    this.uniforms.uPixels.value = (height * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));
    this.fireball.quaternion.copy(cam.quaternion);
  }

  // Draws one hidden frame of everything, so the first real explosion doesn't stutter while loading onto the GPU
  warmUp(render) {
    this.active = true;
    this.time = BOOM_AT + 0.2;
    this._apply();
    render();
    this.stop();
  }
}

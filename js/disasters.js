import * as THREE from 'three';
import { duneHeight } from './environment.js';
import { CPU_CANVAS } from './particles.js';

// Storms, lightning, erupting volcanoes and burning asteroids.
// All of it is scenery: nothing here ever lands in the running lanes.

const { clamp, lerp, smoothstep } = THREE.MathUtils;
const rand = (min, max) => min + Math.random() * (max - min);

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FLASH_STRENGTH = reducedMotion ? 0.25 : 1;
const MIN_FLASH_GAP = reducedMotion ? 2.4 : 1; // seconds; keeps even the worst storm from strobing

// How bad the weather is. 0 is a peaceful day, 1 (at 8000 m) is a full disaster movie, and it never stops rising:
// 2 at 16000 m, 3 at 32000 m...
const PEACE_ENDS = 1500;
const FULL_FURY = 8000;
function severityAt(distance) {
  if (distance < FULL_FURY) return Math.max(0, (distance - PEACE_ENDS) / (FULL_FURY - PEACE_ENDS));
  return 1 + Math.log2(distance / FULL_FURY);
}

// How often something happens at a severity: never before `start`, normally at 1, then ever more often
function rateAt(severity, start, growth) {
  if (severity < start) return 0;
  return severity < 1 ? lerp(0.45, 1, (severity - start) / (1 - start)) : Math.pow(severity, growth);
}

const STORMS_START = 0.2; // 2800 m
const ERUPTIONS_START = 0.3; // 3450 m
const ASTEROIDS_START = 0.4; // 4100 m

const ASTEROID_CLEARANCE = 11; // closest an asteroid may land to the center of the track
const ERUPTION_SECONDS = 10;
const UP = new THREE.Vector3(0, 1, 0);

// Shared by every custom shader so they look the same with and without post-processing
const SHADER_OUTPUT = `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const HEAT_RAMP = `
  vec3 heatRamp(float t) { // 0 = fresh and white-hot, 1 = burnt out
    vec3 c = mix(vec3(3.2, 2.3, 1.1), vec3(3.0, 0.95, 0.12), smoothstep(0.0, 0.3, t));
    c = mix(c, vec3(1.3, 0.16, 0.02), smoothstep(0.3, 0.7, t));
    return mix(c, vec3(0.12, 0.02, 0.01), smoothstep(0.7, 1.0, t));
  }
`;

// Dark crust split by glowing cracks, hottest around the rim
function createBurningRockMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vPos, vNorm, vView;
      void main() {
        vPos = position;
        vNorm = normalMatrix * normal;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vPos, vNorm, vView;
      void main() {
        vec3 q = vPos * 3.1 + sin(vPos.yzx * 5.3) * 0.7;
        float cracks = 1.0 - smoothstep(0.0, 0.42, abs(sin(q.x) * sin(q.y + 1.0) + sin(q.z) * 0.6));
        float rim = pow(1.0 - abs(dot(normalize(vNorm), normalize(vView))), 1.6);
        vec3 col = vec3(0.16, 0.035, 0.012) + vec3(3.2, 1.05, 0.16) * cracks + vec3(3.0, 1.5, 0.45) * rim;
        gl_FragColor = vec4(col, 1.0);
        ${SHADER_OUTPUT}
      }
    `,
  });
}

function createGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d', CPU_CANVAS);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (let i = 0; i <= 10; i++) g.addColorStop(i / 10, `rgba(255, 255, 255, ${Math.pow(1 - i / 10, 2.6)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function createScorchTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d', CPU_CANVAS);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 62);
  g.addColorStop(0, 'rgba(255, 150, 40, 1)');
  g.addColorStop(0.16, 'rgba(200, 60, 10, 1)');
  g.addColorStop(0.34, 'rgba(34, 18, 12, 0.95)');
  g.addColorStop(1, 'rgba(20, 14, 10, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Fire or smoke puffs simulated on the CPU, drawn in one call
class ParticlePool {
  constructor(scene, count, isSmoke) {
    this.count = count;
    this.cursor = 0;
    this.pos = new Float32Array(count * 3).fill(-999);
    this.vel = new Float32Array(count * 3);
    this.look = new Float32Array(count * 2); // size, age 0..1
    this.life = new Float32Array(count);
    this.grow = new Float32Array(count);
    this.drag = isSmoke ? 1.1 : 1.6;
    this.gravity = isSmoke ? -1.6 : 9; // smoke rises
    this.look.fill(1);
    this.lite = false; // show only every other puff
    this.skip = false;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aLook', new THREE.BufferAttribute(this.look, 2).setUsage(THREE.DynamicDrawUsage));
    this.uniforms = { uScale: { value: 800 }, uTint: { value: new THREE.Color(1, 1, 1) } };
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: isSmoke ? THREE.NormalBlending : THREE.AdditiveBlending,
      vertexShader: `
        uniform float uScale;
        attribute vec2 aLook;
        varying float vAge, vNear;
        void main() {
          vAge = aLook.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNear = smoothstep(14.0, 40.0, -mv.z); // never let a puff cover the player's view
          gl_PointSize = vAge >= 1.0 ? 0.0 : min(aLook.x * uScale / max(0.5, -mv.z), 420.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform vec3 uTint;
        varying float vAge, vNear;
        ${HEAT_RAMP}
        void main() {
          float soft = vNear * smoothstep(1.0, 0.0, length(gl_PointCoord - 0.5) * 2.0);
          ${isSmoke
            ? 'gl_FragColor = vec4(mix(vec3(0.5, 0.16, 0.05), uTint, smoothstep(0.0, 0.22, vAge)), soft * 0.55 * (1.0 - vAge) * smoothstep(0.0, 0.06, vAge));'
            : 'gl_FragColor = vec4(heatRamp(vAge) * soft, soft * (1.0 - vAge));'}
          ${SHADER_OUTPUT}
        }
      `,
    }));
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  emit(x, y, z, vx, vy, vz, size, life, grow = 0) {
    if (this.lite && (this.skip = !this.skip)) return;
    const i = this.cursor;
    this.cursor = (i + 1) % this.count;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.look[i * 2] = size;
    this.look[i * 2 + 1] = 0;
    this.life[i] = life;
    this.grow[i] = grow;
  }

  update(dt, worldSpeed) {
    const damp = Math.exp(-this.drag * dt);
    for (let i = 0; i < this.count; i++) {
      if (this.look[i * 2 + 1] >= 1) continue;
      this.look[i * 2 + 1] = Math.min(1, this.look[i * 2 + 1] + dt / this.life[i]);
      this.look[i * 2] += this.grow[i] * dt;
      this.vel[i * 3] *= damp;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * damp - this.gravity * dt;
      this.vel[i * 3 + 2] *= damp;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] = Math.max(0.1, this.pos[i * 3 + 1] + this.vel[i * 3 + 1] * dt);
      this.pos[i * 3 + 2] += (this.vel[i * 3 + 2] + worldSpeed) * dt;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aLook.needsUpdate = true;
  }

  clear() {
    for (let i = 0; i < this.count; i++) this.look[i * 2 + 1] = 1;
    this.points.geometry.attributes.aLook.needsUpdate = true;
  }
}

// Rain streaks that wrap around the camera, moved entirely on the GPU
class Rain {
  constructor(scene, count) {
    const pos = new Float32Array(count * 6);
    const end = new Float32Array(count * 2);
    this.box = new THREE.Vector3(40, 24, 46);
    for (let i = 0; i < count; i++) {
      const x = Math.random() * this.box.x, y = Math.random() * this.box.y, z = Math.random() * this.box.z;
      pos.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.uniforms = {
      uBox: { value: this.box },
      uCenter: { value: new THREE.Vector3() },
      uOffset: { value: new THREE.Vector3() },
      uStreak: { value: new THREE.Vector3() },
      uAlpha: { value: 0 },
      uFlash: { value: 0 },
      uLight: { value: 1 },
    };
    this.lines = new THREE.LineSegments(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: `
        uniform vec3 uBox, uCenter, uOffset, uStreak;
        attribute float aEnd;
        varying float vEnd, vNear;
        void main() {
          vEnd = aEnd;
          vec3 p = mod(position + uOffset, uBox) - uBox * 0.5 + uCenter + uStreak * aEnd;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          vNear = smoothstep(3.0, 11.0, -mv.z); // no thick streaks right in front of the lens
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uAlpha, uFlash, uLight;
        varying float vEnd, vNear;
        void main() {
          gl_FragColor = vec4(vec3(0.62, 0.70, 0.80) * (uLight + uFlash * 0.7), uAlpha * vNear * (0.25 + 0.75 * vEnd));
          ${SHADER_OUTPUT}
        }
      `,
    }));
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  update(dt, storm, flash, daylight, worldSpeed, camera) {
    this.lines.visible = storm > 0.01;
    if (!this.lines.visible) return;
    const u = this.uniforms;
    const drift = Math.min(worldSpeed, 32);
    const off = u.uOffset.value;
    off.x = (off.x + 5 * dt) % this.box.x;
    off.y = (off.y - 34 * dt) % this.box.y;
    off.z = (off.z + drift * dt) % this.box.z;
    u.uStreak.value.set(5, -34, drift).multiplyScalar(0.024);
    u.uCenter.value.set(camera.position.x, camera.position.y + 4, camera.position.z - 18);
    u.uAlpha.value = storm * 0.42;
    u.uFlash.value = flash;
    u.uLight.value = lerp(0.3, 1, daylight);
  }
}

// A jagged, branching bolt built from thin quads facing the camera
class Bolt {
  constructor(scene) {
    this.maxSegs = 90;
    this.pos = new Float32Array(this.maxSegs * 12);
    const index = [];
    for (let i = 0; i < this.maxSegs; i++) index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(index);
    this.mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 2.9, 4.2), transparent: true, opacity: 0, fog: false,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
    this.segs = 0;
    this.age = 99;
    this.power = 0;
  }

  _segment(x0, y0, x1, y1, z, w0, w1) {
    if (this.segs >= this.maxSegs) return;
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    this.pos.set([
      x0 + nx * w0, y0 + ny * w0, z, x0 - nx * w0, y0 - ny * w0, z,
      x1 + nx * w1, y1 + ny * w1, z, x1 - nx * w1, y1 - ny * w1, z,
    ], this.segs++ * 12);
  }

  _path(x, y, z, dx, dy, steps, width, branchChance) {
    let px = x, py = y;
    for (let i = 0; i < steps; i++) {
      const nx = px + dx / steps + rand(-1, 1) * Math.abs(dy / steps) * 0.75;
      const ny = py + (dy / steps) * rand(0.75, 1.25);
      const w = width * (1 - (i / steps) * 0.55);
      this._segment(px, py, nx, ny, z, w, w * 0.92);
      if (branchChance && i > 2 && Math.random() < branchChance) {
        this._path(nx, ny, z, rand(-1, 1) * 26, dy * rand(0.18, 0.34), 7, w * 0.45, 0);
      }
      px = nx; py = ny;
    }
    // Finish exactly on the ground
    if (branchChance) this._segment(px, py, px, -2, z, width * 0.45, width * 0.4);
  }

  strike(x, z) {
    this.segs = 0;
    const width = 0.0032 * Math.abs(z);
    this._path(x + rand(-14, 14), 92, z, rand(-10, 10), -90, 24, width, 0.2);
    this.pos.fill(0, this.segs * 12);
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, this.segs * 6);
    this.mesh.visible = true;
  }

  setBrightness(v) {
    this.mat.opacity = Math.min(1, v);
    this.mesh.visible = v > 0.01;
  }
}

class Volcano {
  constructor(scene, glowTex, { x, z, height, seed, isMobile }) {
    this.start = -1e3;
    this.end = -1e3;
    this.group = new THREE.Group();
    this.group.position.set(x, -4, z);
    scene.add(this.group);

    const profile = [];
    for (let i = 0; i <= 26; i++) {
      const t = i / 26;
      profile.push(new THREE.Vector2(height * (0.13 + 1.05 * Math.pow(1 - t, 1.9)), t * height));
    }
    profile.push(new THREE.Vector2(height * 0.10, height * 0.985), new THREE.Vector2(0.01, height * 0.90)); // crater
    const geo = new THREE.LatheGeometry(profile, 56);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
      const a = Math.atan2(pz, px);
      const ny = py / height;
      const gully = 1 + (0.10 * Math.sin(a * 5 + seed) + 0.07 * Math.sin(a * 11 - seed * 2 + ny * 3) + 0.04 * Math.sin(a * 23 + seed)) * (1 - ny * 0.6);
      const rim = ny > 0.88 ? (Math.sin(a * 3 + seed) * 0.03 + Math.sin(a * 7 + seed * 3) * 0.018) * height : 0;
      p.setXYZ(i, px * gully, py + rim, pz * gully);
    }
    geo.computeVertexNormals();

    this.uniforms = {
      uTime: { value: 0 }, uStart: { value: -1e3 }, uEnd: { value: -1e3 }, uHeat: { value: 0 }, uSmolder: { value: 0 },
      uHeight: { value: height }, uScale: { value: 800 },
      uHaze: { value: new THREE.Color() }, uLight: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    };

    this.group.add(new THREE.Mesh(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec3 vPos, vNorm;
        void main() {
          vPos = position;
          vNorm = normalize(normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime, uHeat, uHeight;
        uniform vec3 uHaze, uLight, uSunDir;
        varying vec3 vPos, vNorm;
        float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        void main() {
          float h = vPos.y / uHeight;
          float a = atan(vPos.z, vPos.x);
          float grit = noise(vec2(a * 14.0, h * 16.0)) * 0.6 + noise(vec2(a * 40.0, h * 50.0)) * 0.4;
          float sun = max(dot(normalize(vNorm), normalize(uSunDir)), 0.0);
          vec3 rock = mix(vec3(0.10, 0.07, 0.065), vec3(0.30, 0.19, 0.15), grit) * (uLight * (0.35 + sun * 0.9));
          vec3 col = mix(rock, uHaze, 0.42 + 0.25 * (1.0 - h));

          // Lava rivers wander down from the crater, reaching further when it erupts
          float wander = a * 5.0 + noise(vec2(a * 3.0, h * 7.0)) * 1.6;
          float river = smoothstep(0.80, 0.97, noise(vec2(wander, 3.7)) + 0.12 * noise(vec2(a * 30.0, h * 22.0 + uTime * 0.9)));
          float reach = smoothstep(0.92 - 0.75 * uHeat, 1.0, h);
          float crater = smoothstep(0.93, 1.0, h);
          col += vec3(3.4, 0.75, 0.10) * (river * reach + crater * 0.55) * uHeat;
          gl_FragColor = vec4(col, 1.0);
          ${SHADER_OUTPUT}
        }
      `,
    })));

    this.puffs = [this._createPlume(isMobile ? 60 : 110), this._createFountain(isMobile ? 140 : 300)];
    this.group.add(...this.puffs);

    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xff6a1c, transparent: true, opacity: 0, fog: false, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.glow.position.y = height * 1.12;
    this.glow.scale.setScalar(height * 2.3);
    this.group.add(this.glow);
  }

  _createPoints(count, blending, vertexBody, fragmentBody) {
    const seeds = new Float32Array(count * 3);
    for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seeds, 3)); // random seeds, not positions
    const points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending,
      vertexShader: `
        uniform float uTime, uStart, uEnd, uHeight, uScale, uSmolder;
        varying float vAge, vOn;
        void main() {
          float life, size; vec3 p;
          ${vertexBody}
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = min(size * uScale / -mv.z, 400.0) * step(0.01, vOn);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uHeat;
        uniform vec3 uHaze, uLight;
        varying float vAge, vOn;
        ${HEAT_RAMP}
        void main() {
          float soft = smoothstep(1.0, 0.0, length(gl_PointCoord - 0.5) * 2.0);
          ${fragmentBody}
          ${SHADER_OUTPUT}
        }
      `,
    }));
    points.frustumCulled = false;
    return points;
  }

  _createPlume(count) {
    return this._createPoints(count, THREE.NormalBlending, `
      life = 11.0;
      float t = fract(position.x + uTime / life) * life;
      float born = uTime - t;
      vOn = born > uStart && born < uEnd ? 1.0 : 0.3 * uSmolder;
      vAge = t / life;
      float ang = position.y * 6.2832;
      float rise = uHeight * mix(0.5, 1.15, vOn) * (1.0 - exp(-t * 0.32));
      float spread = (0.05 + 0.34 * vAge) * uHeight * vOn * sqrt(position.z);
      p = vec3(cos(ang) * spread + vAge * vAge * uHeight * 0.55, uHeight * 0.97 + rise, sin(ang) * spread);
      size = uHeight * mix(0.16, 0.62, vAge) * mix(0.55, 1.0, vOn);
    `, `
      vec3 ash = mix(vec3(0.085, 0.075, 0.075) * uLight, uHaze, 0.10 + 0.40 * vAge);
      ash += vec3(1.5, 0.36, 0.06) * uHeat * smoothstep(0.13, 0.0, vAge) * vOn;
      gl_FragColor = vec4(ash, soft * vOn * 0.85 * smoothstep(0.0, 0.03, vAge) * (1.0 - vAge));
    `);
  }

  _createFountain(count) {
    return this._createPoints(count, THREE.AdditiveBlending, `
      life = 2.4 + position.y * 1.6;
      float t = fract(position.x + uTime / life) * life;
      float born = uTime - t;
      vOn = born > uStart && born < uEnd ? 1.0 : 0.0;
      vAge = t / life;
      float ang = position.z * 6.2832;
      float power = uHeight * (0.36 + 0.34 * fract(position.y * 7.3));
      float side = uHeight * (0.03 + 0.17 * fract(position.x * 13.7));
      p = vec3(cos(ang) * side * t, uHeight * 0.96 + power * t - uHeight * 0.15 * t * t, sin(ang) * side * t);
      size = uHeight * (0.022 + 0.03 * fract(position.z * 5.1)) * (1.0 - 0.5 * vAge);
    `, `
      gl_FragColor = vec4(heatRamp(vAge * 0.85) * soft, soft * vOn);
    `);
  }

  erupt(time) {
    if (!this.isErupting(time)) this.start = time;
    this.end = time + ERUPTION_SECONDS;
  }

  isErupting(time) {
    return time >= this.start && time < this.end;
  }

  // smolder: 0 dormant .. 1 smoking and glowing between eruptions
  update(time, env, scale, daylight, smolder) {
    const u = this.uniforms;
    u.uSmolder.value = smolder;
    const active = smoothstep(time, this.start, this.start + 0.5) * (1 - smoothstep(time, this.end - 2, this.end + 3));
    const flicker = 0.88 + 0.12 * Math.sin(time * 17) * Math.sin(time * 7.3);
    u.uTime.value = time;
    u.uStart.value = this.start;
    u.uEnd.value = this.end;
    u.uHeat.value = lerp(0.22 * smolder, 1, active) * flicker;
    u.uScale.value = scale;
    u.uHaze.value.copy(env.fog.color);
    u.uLight.value.copy(env.sunLight.color).multiplyScalar(0.12 + env.sunLight.intensity * 0.3);
    u.uSunDir.value.copy(env.sunLight.position);
    this.glow.material.opacity = (0.12 * smolder + 0.75 * active) * flicker * lerp(1, 0.4, daylight);
    return active;
  }
}

export class Disasters {
  constructor({ scene, camera, renderer, env, sound, isMobile }) {
    this.camera = camera;
    this.renderer = renderer;
    this.env = env;
    this.sound = sound;
    this.time = 0;
    this.shake = 0; // 0..1, read by the chase camera
    this._stormColor = new THREE.Color();
    this._slope = new THREE.Vector3();

    const glowTex = createGlowTexture();
    this.fire = new ParticlePool(scene, isMobile ? 520 : 1700, false);
    this.smoke = new ParticlePool(scene, isMobile ? 130 : 380, true);
    this.rain = new Rain(scene, isMobile ? 700 : 1700);
    this.bolts = Array.from({ length: 6 }, () => new Bolt(scene));
    this.volcanoes = [
      new Volcano(scene, glowTex, { x: -8, z: -232, height: 66, seed: 1.3, isMobile }),
      new Volcano(scene, glowTex, { x: -62, z: -258, height: 54, seed: 4.1, isMobile }),
    ];

    // One light shared by impacts and nearby strikes, always present so shaders never recompile mid-run
    this.blastLight = new THREE.PointLight(0xff7a2a, 0, 90, 1.6);
    scene.add(this.blastLight);

    this.asteroids = [];
    const rockGeo = new THREE.IcosahedronGeometry(1, 3);
    const rp = rockGeo.attributes.position;
    for (let i = 0; i < rp.count; i++) {
      const x = rp.getX(i), y = rp.getY(i), z = rp.getZ(i);
      const s = 0.86 + 0.22 * Math.sin(x * 5.1 + y * 3.7) * Math.cos(z * 4.3);
      rp.setXYZ(i, x * s, y * s, z * s);
    }
    rockGeo.computeVertexNormals();
    const rockMat = createBurningRockMaterial();
    const scorchGeo = new THREE.PlaneGeometry(1, 1);
    scorchGeo.rotateX(-Math.PI / 2);
    const scorchTex = createScorchTexture();
    const ringGeo = new THREE.RingGeometry(0.82, 1, 48);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < (isMobile ? 9 : 18); i++) {
      const rock = new THREE.Mesh(rockGeo, rockMat);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color: 0xff8a2e, transparent: true, fog: false, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      const scorch = new THREE.Mesh(scorchGeo, new THREE.MeshBasicMaterial({
        map: scorchTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
      }));
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: 0xffb070, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      }));
      for (const o of [rock, glow, scorch, ring]) { o.visible = false; scene.add(o); }
      this.asteroids.push({ state: 'idle', t: 0, duration: 1, size: 1, from: new THREE.Vector3(), to: new THREE.Vector3(), rock, glow, scorch, ring, trail: 0 });
    }

    this.reset();
  }

  // Thinner rain, fire and smoke and plainer clouds, for devices that can't keep up
  setLite(lite) {
    this.fire.lite = this.smoke.lite = lite;
    this.env.skyUniforms.uLite.value = lite ? 1 : 0;
    for (const { geometry } of [this.rain.lines, ...this.volcanoes.flatMap((v) => v.puffs)]) {
      const { count } = geometry.attributes.position;
      geometry.setDrawRange(0, lite ? count / 2 : count);
    }
  }

  reset() {
    this.severity = 0;
    this.storm = 0; // how dark and rainy it is now, easing toward stormTarget
    this.stormTarget = 0;
    this.stormOn = false;
    // Seconds until each first event, counted from when the weather is bad enough for it
    this.stormTimer = 4;
    this.strikeTimer = 2.5;
    this.eruptTimer = 3;
    this.nextVolcano = 0;
    this.asteroidTimer = 3;
    this.shower = 0;
    this.flashAge = 99;
    this.flashPower = 0;
    this.shake = 0;
    this.fire.clear();
    this.smoke.clear();
    this.blastLight.intensity = 0;
    for (const v of this.volcanoes) v.start = v.end = -1e3;
    for (const b of this.bolts) { b.age = 99; b.setBrightness(0); }
    for (const a of this.asteroids) {
      a.state = 'idle';
      a.rock.visible = a.glow.visible = a.scorch.visible = a.ring.visible = false;
    }
  }

  // Two quick pulses then a fade. Strikes are spaced so this never strobes.
  _pulse(t) {
    if (t < 0 || t > 0.7) return 0;
    return t < 0.07 ? 1 : t < 0.14 ? 0.3 : 0.85 * Math.exp(-(t - 0.14) * 7);
  }

  strike() {
    const near = Math.random() < 0.4;
    const z = near ? rand(-75, -105) : rand(-130, -200);
    // The chase camera looks slightly left of straight ahead, so aim around that line
    const center = z * 0.16;
    let x = center + rand(-0.42, 0.42) * Math.abs(z);
    if (Math.abs(x) < 14) x = x < 0 ? -14 : 14;
    // Past 8000 m several bolts can come down in the same flash
    const extra = Math.floor(Math.random() * clamp(this.severity * 1.4 - 0.6, 1, 5));
    for (let i = 0; i <= extra; i++) {
      const bolt = this.bolts.reduce((a, b) => (b.age > a.age ? b : a));
      bolt.strike(i ? center + rand(-0.6, 0.6) * Math.abs(z) : x, z);
      bolt.age = i ? -rand(0, 0.12) : 0;
      bolt.power = i ? 0.75 : 1;
    }
    const frequent = Math.max(1, this.severity);
    this.flashAge = 0;
    this.flashPower = (near ? 1 : 0.65) * Math.pow(frequent, -0.2);
    this.env.skyUniforms.uFlashDir.value.set(x, 70, z).normalize();
    this.sound.playThunder(near, Math.abs(z) / 340, clamp((x - center) / 60, -0.8, 0.8), Math.pow(frequent, -0.4));
    if (near) this.shake = Math.max(this.shake, 0.45);
  }

  erupt(index = this.nextVolcano) {
    this.volcanoes[index].erupt(this.time);
    this.nextVolcano = (index + 1) % this.volcanoes.length;
    this.sound.playEruption(0.5);
  }

  dropAsteroid() {
    const a = this.asteroids.find((o) => o.state === 'idle');
    if (!a) return;
    const side = Math.random() < 0.5 ? -1 : 1;
    a.state = 'falling';
    a.t = 0;
    a.trail = 0;
    a.duration = rand(1.7, 2.4);
    const worse = clamp(this.severity - 1, 0, 3);
    a.size = rand(1.3, 3) * (1 + worse * 0.15);
    a.to.set(side * rand(ASTEROID_CLEARANCE + a.size, 25 + worse * 5), 0, rand(-64, -28));
    a.to.y = duneHeight(a.to.x, a.to.z);
    // Come in from the far side of the sky, crossing over the track
    a.from.set(a.to.x - side * rand(28, 70) + rand(-45, 45) * worse, rand(78, 96), a.to.z - rand(60, 105));
    a.rock.visible = a.glow.visible = true;
    a.rock.scale.setScalar(a.size);
    const falling = this.asteroids.filter((o) => o.state === 'falling').length;
    this.sound.playMeteor(clamp(a.from.x / 60, -0.8, 0.8), a.duration, 1 / Math.sqrt(falling));
  }

  _impact(a) {
    const { x, y, z } = a.to;
    a.state = 'landed';
    a.t = 0;
    a.rock.visible = false;
    a.scorch.visible = a.ring.visible = true;
    a.scorch.position.set(x, y, z);
    a.glow.position.set(x, y + a.size, z);
    a.scorch.scale.setScalar(a.size * 5);
    a.ring.position.set(x, y, z);
    for (let i = 0; i < 60; i++) {
      const ang = Math.random() * Math.PI * 2, out = rand(2, 15) * Math.sqrt(a.size), up = rand(4, 24) * Math.sqrt(a.size);
      this.fire.emit(x, y + 0.5, z, Math.cos(ang) * out, up, Math.sin(ang) * out, rand(0.6, 2.4) * a.size, rand(0.5, 1.5), 1.2);
    }
    for (let i = 0; i < 16; i++) {
      this.smoke.emit(x + rand(-1, 1), y + rand(0.5, 2), z + rand(-1, 1), rand(-4, 4), rand(3, 11), rand(-3, 3), rand(2, 4) * a.size, rand(1.8, 3.6), 3.2);
    }
    const closeness = 1 / (1 + Math.hypot(x, z) / 40);
    this.blastLight.position.set(x, y + 4, z);
    this.blastLight.color.setHex(0xff7a2a);
    this.blastLight.intensity = 480 * a.size;
    this.shake = Math.max(this.shake, clamp(1.5 * closeness * Math.sqrt(a.size), 0.3, 1) / Math.sqrt(Math.max(1, this.severity)));
    this.sound.playImpact(clamp(closeness * 1.7, 0.4, 1), clamp(x / 30, -0.8, 0.8));
  }

  // Rests a flat mesh on the dunes, tilted to match the slope
  _layOnSand(mesh, lift) {
    const { x, z } = mesh.position;
    const h = duneHeight(x, z);
    mesh.position.y = h + lift;
    this._slope.set(duneHeight(x - 1, z) - duneHeight(x + 1, z), 2, duneHeight(x, z - 1) - duneHeight(x, z + 1)).normalize();
    mesh.quaternion.setFromUnitVectors(UP, this._slope);
  }

  _updateAsteroids(dt, worldSpeed) {
    for (const a of this.asteroids) {
      if (a.state === 'idle') continue;
      a.t += dt;
      if (a.state === 'falling') {
        const k = Math.min(1, a.t / a.duration);
        const p = a.rock.position.lerpVectors(a.from, a.to, k * (0.75 + 0.25 * k)); // speeds up as it falls
        p.z -= Math.min(worldSpeed, 60) * (a.duration - Math.min(a.t, a.duration)); // the ground it's aimed at is rushing closer
        a.rock.rotation.x += dt * 5;
        a.rock.rotation.y += dt * 3.4;
        a.glow.position.copy(p);
        a.glow.scale.setScalar(a.size * (7.5 + Math.sin(a.t * 40) * 0.7));
        a.glow.material.opacity = 0.9;
        // The trail is left behind in the air, streaming back up the flight path
        const back = 1 / a.duration;
        const vx = (a.from.x - a.to.x) * back * 0.22, vy = (a.from.y - a.to.y) * back * 0.22, vz = (a.from.z - a.to.z) * back * 0.22;
        a.trail += dt * 85;
        while (a.trail >= 1) {
          a.trail -= 1;
          const j = a.size * 0.5, u = Math.random() * dt * back;
          const ex = p.x + (a.from.x - a.to.x) * u, ey = p.y + (a.from.y - a.to.y) * u, ez = p.z + (a.from.z - a.to.z) * u;
          this.fire.emit(ex + rand(-j, j), ey + rand(-j, j), ez + rand(-j, j), vx + rand(-2, 2), vy + rand(0, 4), vz, rand(1.2, 2.6) * a.size, rand(0.35, 0.95), -0.8);
          if (Math.random() < 0.13) this.smoke.emit(ex, ey, ez, vx * 0.3, 2, vz * 0.3, a.size * 1.6, rand(1.2, 2.2), 2.4);
        }
        if (k >= 1) this._impact(a);
      } else {
        // Crater, shockwave and embers scroll past with the ground
        for (const o of [a.scorch, a.ring, a.glow]) o.position.z += worldSpeed * dt;
        this._layOnSand(a.scorch, 0.12);
        this._layOnSand(a.ring, 0.5);
        a.glow.position.y = a.scorch.position.y + a.size;
        const wave = Math.min(1, a.t / 0.7);
        a.ring.scale.setScalar(1 + wave * 15 * Math.sqrt(a.size));
        a.ring.material.opacity = 0.8 * (1 - wave) * (1 - wave);
        a.ring.visible = wave < 1;
        a.glow.scale.setScalar(a.size * (7 + 26 * Math.exp(-a.t * 5)));
        a.glow.material.opacity = 0.25 + 0.75 * Math.exp(-a.t * 4);
        a.scorch.material.opacity = 1 - smoothstep(a.t, 7, 9);
        if (a.scorch.position.z > 16 || a.t > 9) {
          a.state = 'idle';
          a.scorch.visible = a.ring.visible = a.glow.visible = false;
        }
      }
    }
  }

  _schedule(dt) {
    const { severity } = this;

    // Storms come and go, starting as drizzle under gray skies. From 16000 m on they never let up.
    const stormRate = rateAt(severity, STORMS_START, 1);
    if (!this.stormOn) this.stormTimer -= dt * stormRate;
    else if (severity < 2) this.stormTimer -= dt / Math.max(1, severity * severity);
    if (this.stormTimer <= 0) {
      this.stormOn = !this.stormOn;
      this.stormTimer = this.stormOn ? rand(24, 34) : rand(24, 40);
      this.strikeTimer = 2.5;
    }
    this.stormTarget = this.stormOn ? clamp(lerp(0.4, 1, (severity - STORMS_START) / (1 - STORMS_START)), 0.4, 1) : 0;

    if (this.storm > 0.6) { // too light for lightning before about 4500 m
      this.strikeTimer -= dt;
      if (this.strikeTimer <= 0) {
        this.strike();
        this.strikeTimer = Math.max(MIN_FLASH_GAP, rand(2.4, 6.5) / Math.max(0.5, severity));
      }
    }

    this.eruptTimer -= dt * rateAt(severity, ERUPTIONS_START, 1);
    if (this.eruptTimer <= 0) {
      this.erupt();
      this.eruptTimer = ERUPTION_SECONDS + rand(8, 20);
    }

    this.asteroidTimer -= dt * rateAt(severity, ASTEROIDS_START, 1.4);
    if (this.asteroidTimer <= 0) {
      if (this.shower <= 0) { // lone asteroids at first, then more and bigger showers
        this.shower = Math.random() < clamp(severity - 0.55, 0, 0.9) ? Math.floor(rand(4, 8) * Math.max(1, severity)) : 1;
      }
      this.dropAsteroid();
      this.shower--;
      this.asteroidTimer = this.shower > 0 ? rand(0.35, 1.1) : rand(7, 15);
    }
  }

  // Darkens the time-of-day look. env.updateTimeOfDay() must have run first this frame.
  _applySky(flash) {
    const { env, storm: s } = this;
    const sky = env.skyUniforms;
    const h = sky.uHorizon.value;
    const lum = h.r * 0.3 + h.g * 0.5 + h.b * 0.2;
    this.daylight = smoothstep(lum, 0.03, 0.55); // 0 at night, 1 at noon
    flash *= lerp(0.6, 1, this.daylight);
    const c = this._stormColor.setRGB(0.86, 0.97, 1.1).multiplyScalar(0.02 + lum * 0.34);
    sky.uStorm.value = s;
    sky.uStormColor.value.copy(c);
    sky.uFlash.value = flash;
    sky.uSkyTime.value = this.time;
    sky.uHorizon.value.lerp(c, s * 0.85);
    sky.uZenith.value.lerp(c, s * 0.85);
    sky.uSunColor.value.multiplyScalar(1 - s * 0.96);
    env.fog.color.lerp(c, s * 0.85);
    env.fog.density = lerp(0.0068, 0.0086, s);
    // Nights are dark already, so dim them less to keep obstacles easy to see
    env.sunLight.intensity *= 1 - s * lerp(0.2, 0.7, this.daylight);
    env.hemiLight.intensity = env.hemiLight.intensity * (1 + s * lerp(0.6, -0.15, this.daylight)) + flash * 2.6;
    if (env.scene.environment) env.scene.environmentIntensity *= 1 + s * lerp(0.35, -0.35, this.daylight);
    env.cloudMat.color.lerp(c, s * 0.8);
    env.cloudMat.opacity = 0.84 * (1 - s * 0.6);
    env.starMat.opacity *= 1 - s;
    if (env.ground) {
      // Rain-soaked sand is darker and shinier
      env.ground.material.roughness = lerp(0.96, 0.74, s);
      env.ground.material.color.setHex(0xe6caa6).multiplyScalar(1 - s * 0.38);
    }
  }

  // running: whether new events may begin
  update(dt, worldSpeed, distance, running) {
    this.severity = severityAt(distance);
    this.time += dt;
    this.flashAge += dt;
    if (running) this._schedule(dt);

    this.storm += clamp(this.stormTarget - this.storm, -dt / 5, dt / 5);
    const flash = this._pulse(this.flashAge) * this.flashPower * FLASH_STRENGTH;
    this._applySky(flash);
    for (const b of this.bolts) {
      b.age += dt;
      b.setBrightness(this._pulse(b.age) * b.power * 1.2);
    }
    const downpour = this.storm * (1 + 0.2 * clamp(this.severity - 1, 0, 2));
    this.rain.update(dt, downpour, flash, this.daylight, worldSpeed, this.camera);

    const scale = this.renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    const smolder = smoothstep(this.severity, 0, 0.35);
    let rumble = 0;
    for (const v of this.volcanoes) rumble = Math.max(rumble, v.update(this.time, this.env, scale, this.daylight, smolder) * 0.22);

    this._updateAsteroids(dt, worldSpeed);
    this.fire.uniforms.uScale.value = this.smoke.uniforms.uScale.value = scale;
    this.smoke.uniforms.uTint.value.copy(this.env.fog.color).multiplyScalar(0.28);
    this.fire.update(dt, worldSpeed);
    this.smoke.update(dt, worldSpeed);
    this.blastLight.position.z += worldSpeed * dt;
    this.blastLight.intensity *= Math.exp(-dt * 5);

    this.shake = Math.max(rumble, this.shake * Math.exp(-dt * 2.6));
    this.sound.setRain(document.hidden ? 0 : downpour);
  }
}

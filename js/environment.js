import * as THREE from 'three';
import { createSaguaro, createDesertShrub, createRockCluster, createPterosaur, animatePterosaur } from './props.js';
import { CPU_CANVAS } from './particles.js';

const TOD_PRESETS = [
  {
    name: 'NOON',
    zenith: new THREE.Color(0x2a6ec2),
    horizon: new THREE.Color(0xb6d6ec),
    fog: new THREE.Color(0xd2d8d6),
    sunColor: new THREE.Color(0xfff4db),
    sunIntensity: 3.15,
    sunPos: new THREE.Vector3(38, 48, -44),
    hemiSky: new THREE.Color(0x9ac8f5),
    hemiGround: new THREE.Color(0xb88b5a),
    hemiIntensity: 1.0,
    envIntensity: 0.88,
    cloudTint: new THREE.Color(0xffffff),
    starAlpha: 0.0,
    dustHex: 0xebd0aa,
  },
  {
    name: 'GOLDEN HOUR',
    zenith: new THREE.Color(0x2e5894),
    horizon: new THREE.Color(0xf4b068),
    fog: new THREE.Color(0xe6b482),
    sunColor: new THREE.Color(0xffbe6b),
    sunIntensity: 2.9,
    sunPos: new THREE.Vector3(58, 22, -55),
    hemiSky: new THREE.Color(0xf0b878),
    hemiGround: new THREE.Color(0x8c5934),
    hemiIntensity: 0.85,
    envIntensity: 0.72,
    cloudTint: new THREE.Color(0xffe1b8),
    starAlpha: 0.0,
    dustHex: 0xebb176,
  },
  {
    name: 'SUNSET',
    zenith: new THREE.Color(0x261f4d),
    horizon: new THREE.Color(0xe8643a),
    fog: new THREE.Color(0xb55e4a),
    sunColor: new THREE.Color(0xff7642),
    sunIntensity: 2.3,
    sunPos: new THREE.Vector3(62, 10, -68),
    hemiSky: new THREE.Color(0xd97254),
    hemiGround: new THREE.Color(0x522d24),
    hemiIntensity: 0.72,
    envIntensity: 0.45,
    cloudTint: new THREE.Color(0xff9a70),
    starAlpha: 0.25,
    dustHex: 0xc97b5d,
  },
  {
    name: 'DESERT NIGHT',
    zenith: new THREE.Color(0x070d1f),
    horizon: new THREE.Color(0x1b2d4d),
    fog: new THREE.Color(0x16243d),
    sunColor: new THREE.Color(0xb4d2ff),
    sunIntensity: 1.6,
    sunPos: new THREE.Vector3(-42, 46, -60),
    hemiSky: new THREE.Color(0x3a5680),
    hemiGround: new THREE.Color(0x1f2230),
    hemiIntensity: 0.68,
    envIntensity: 0.28,
    cloudTint: new THREE.Color(0x3e5273),
    starAlpha: 1.0,
    dustHex: 0x60728f,
  },
];

// Mesas and their talus slopes stay well outside the three running lanes and the chase camera.
const MESA_CLEARANCE = 26;
const SCENIC_CLEARANCE = 8.5;
const HORIZON_START_Z = -150;
const HORIZON_RECYCLE_Z = -90;
const MESA_CYCLE = 180;

const GROUND_Z = -90;

// Height of the sand at a world position: flat along the track, rising into dunes on both sides
export function duneHeight(x, z) {
  const absX = Math.abs(x);
  if (absX <= 6.8) return 0;
  const lz = z - GROUND_Z;
  const edge = Math.min(1, (absX - 6.8) / 22.0);
  const dune = (Math.sin(x * 0.08 + lz * 0.04) * 1.6 + Math.cos(x * 0.045 - lz * 0.03) * 1.4 + 1.5);
  return edge * edge * dune;
}

function createCloudTexture() {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const ctx = c.getContext('2d', CPU_CANVAS);
  const puffs = [
    [62, 82, 36], [100, 62, 46], [146, 60, 44], [186, 78, 34], [124, 86, 38],
  ];
  for (const [x, y, r] of puffs) {
    const g = ctx.createRadialGradient(x, y - r * 0.18, r * 0.1, x, y, r);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.90)');
    g.addColorStop(0.55, 'rgba(246, 249, 255, 0.56)');
    g.addColorStop(1, 'rgba(235, 242, 255, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Eroded Arizona red-orange sandstone mesa with irregular craggy cliffs, vertical erosion flutes & wide talus apron!
function createErodedMesaMesh(width, height, depth, seed, mat) {
  const radialSegs = 40;
  const heightSegs = 14;
  const geo = new THREE.CylinderGeometry(width * 0.34, width * 0.72, height, radialSegs, heightSegs, false);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = (y + height * 0.5) / height; // 0 = base, 1 = summit
    const r = Math.hypot(x, z);
    if (r > 0.01) {
      const a = Math.atan2(z, x);
      // Profile: wide sloping talus apron (0..0.38), steep sheer cliff wall (0.38..0.84), stepped caprock rim (0.84..1.0)
      let profile = 1.0;
      if (ny < 0.38) {
        const t = ny / 0.38;
        profile = 1.25 - t * 0.42;
      } else if (ny < 0.84) {
        const t = (ny - 0.38) / 0.46;
        profile = 0.83 - t * 0.14 + Math.sin(t * Math.PI * 3) * 0.03;
      } else {
        const t = (ny - 0.84) / 0.16;
        profile = 0.69 - t * 0.12;
      }

      // Craggy vertical buttresses + canyon erosion flutes + irregular rock silhouette
      const buttress = 1.0
        + 0.22 * Math.sin(a * 3 + seed)
        + 0.15 * Math.cos(a * 5 - seed * 1.7)
        + 0.09 * Math.sin(a * 9 + ny * 2.5 + seed)
        + 0.05 * Math.cos(a * 15 - ny * 4.0);

      // Slight summit height irregularity (eroded craggy caprock instead of ruler-flat cylinder)
      const capErosion = ny > 0.85 ? (Math.sin(a * 4 + seed) * 0.09 + Math.cos(a * 7 - seed) * 0.05) * height : 0;

      const rx = (x / r) * (width * 0.5) * profile * buttress;
      const rz = (z / r) * (depth * 0.5) * profile * buttress;
      pos.setXYZ(i, rx, y + height * 0.5 + capErosion, rz);
      uv.setXY(i, (a / (Math.PI * 2) + 0.5) * 4.0, ny * 2.2);
    } else {
      pos.setY(i, y + height * 0.5);
    }
  }
  geo.computeVertexNormals();
  geo.setAttribute('uv1', geo.attributes.uv);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  return mesh;
}

export class DesertEnvironment {
  constructor(scene, renderer, isMobile) {
    this.scene = scene;
    this.renderer = renderer;
    this.isMobile = isMobile;
    this.todName = 'NOON';
    this.sandTexs = [];
    this.scenicItems = [];
    this.skyPteros = [];
    this.clouds = [];
    this.mesas = [];
    this.pebbleInst = null;
    this.pebbleData = [];
    this._dummy = new THREE.Object3D();
    this._bounds = new THREE.Box3();

    this._initLights();
    this._initSkyDome();
    this._initClouds();
  }

  _initLights() {
    this.fog = new THREE.FogExp2(0xd2d8d6, 0.0068);
    this.scene.fog = this.fog;

    this.hemiLight = new THREE.HemisphereLight(0x9ac8f5, 0xb88b5a, 1.0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4db, 3.15);
    this.sunLight.position.set(38, 48, -44);
    this.sunLight.castShadow = true;
    const shadowRes = this.isMobile ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 160;
    const d = 26;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this.sunLight.target.position.set(0, 0, -10);
  }

  _initSkyDome() {
    this.skyUniforms = {
      uZenith: { value: TOD_PRESETS[0].zenith.clone() },
      uHorizon: { value: TOD_PRESETS[0].horizon.clone() },
      uSunDir: { value: TOD_PRESETS[0].sunPos.clone().normalize() },
      uSunColor: { value: TOD_PRESETS[0].sunColor.clone() },
      // Driven by disasters.js
      uStorm: { value: 0 },
      uStormColor: { value: new THREE.Color() },
      uFlash: { value: 0 },
      uFlashDir: { value: new THREE.Vector3(0, 0.3, -1).normalize() },
      uSkyTime: { value: 0 },
      uLite: { value: 0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uStormColor;
        uniform vec3 uFlashDir;
        uniform float uStorm;
        uniform float uFlash;
        uniform float uSkyTime;
        uniform float uLite;
        varying vec3 vWorldDir;

        float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        float billow(vec2 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < ${this.isMobile ? 3 : 5}; i++) { v += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
          return v;
        }

        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uZenith, pow(h, 0.50));
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          float halo = pow(sunDot, 12.0) * 0.45;
          float disc = smoothstep(0.9965, 0.999, sunDot) * 1.4;
          col += uSunColor * (halo + disc);

          if (uStorm > 0.001) {
            // A flat deck of storm cloud overhead that rolls in patch by patch and thins into haze at the horizon
            vec2 p = d.xz / (h + 0.16) * 1.3 + vec2(0.05, -0.14) * uSkyTime;
            float n = billow(uLite > 0.5 ? p : p + billow(p * 0.6) * 0.9);
            vec3 cloud = uStormColor * mix(0.4, 1.6, smoothstep(0.25, 0.75, n));
            float toward = max(dot(d, uFlashDir), 0.0);
            cloud += vec3(0.65, 0.75, 1.0) * uFlash * (0.10 + 1.1 * pow(toward, 14.0)) * (0.35 + n);
            float cover = smoothstep(1.0 - uStorm, 1.3 - uStorm, n + 0.3) * smoothstep(0.0, 0.14, h);
            col = mix(col, cloud, cover);
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(300, 24, 16), skyMat);
    this.skyDome.renderOrder = 1; // after the ground and props, so sky hidden behind them costs nothing
    this.scene.add(this.skyDome);

    const starCount = 320;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(0.15 + Math.random() * 0.85);
      const r = 250;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xe6f0ff, size: 1.5, sizeAttenuation: false,
      transparent: true, opacity: 0.0, fog: false, depthWrite: false,
    });
    this.stars = new THREE.Points(starGeo, this.starMat);
    this.scene.add(this.stars);
  }

  _initClouds() {
    const tex = createCloudTexture();
    this.cloudMat = new THREE.SpriteMaterial({
      map: tex, transparent: true, opacity: 0.84, depthWrite: false, fog: false, color: 0xffffff,
    });
    for (let i = 0; i < 18; i++) {
      const sp = new THREE.Sprite(this.cloudMat);
      const x = (Math.random() - 0.5) * 280;
      const y = 36 + Math.random() * 38;
      const z = -110 - Math.random() * 130;
      const w = 24 + Math.random() * 34;
      sp.position.set(x, y, z);
      sp.scale.set(w, w * 0.34, 1);
      sp.userData.drift = 0.6 + Math.random() * 1.1;
      this.scene.add(sp);
      this.clouds.push(sp);
    }
  }

  _initMesas(mesaDiff, mesaNor, mesaArm) {
    // Rich Arizona red-orange sandstone cliff material using Poly Haven CC0 rock_face_03 PBR maps!
    const mesaMat = new THREE.MeshStandardMaterial({
      map: mesaDiff,
      normalMap: mesaNor,
      normalScale: new THREE.Vector2(1.8, 1.8),
      roughnessMap: mesaArm,
      aoMap: mesaArm,
      aoMapIntensity: 0.75,
      roughness: 0.96,
      metalness: 0.0,
      color: 0xc47348, // Rich eroded Arizona terracotta red-orange sandstone
    });

    // Four pairs frame the runway as a canyon, with the long axis running along the track.
    const configs = [
      { side: 1, z: -32, w: 58, h: 27, d: 38, seed: 1.1 },
      { side: -1, z: -43, w: 60, h: 28, d: 38, seed: 2.7 },
      { side: 1, z: -77, w: 54, h: 25, d: 36, seed: 5.9 },
      { side: -1, z: -88, w: 56, h: 26, d: 36, seed: 7.2 },
      { side: 1, z: -122, w: 62, h: 31, d: 40, seed: 8.8 },
      { side: -1, z: -133, w: 58, h: 29, d: 38, seed: 10.4 },
      { side: 1, z: -162, w: 56, h: 29, d: 36, seed: 13.7 },
      { side: -1, z: -174, w: 60, h: 30, d: 38, seed: 15.2 },
    ];
    for (const c of configs) {
      const mat = mesaMat.clone();
      mat.transparent = true;
      const m = createErodedMesaMesh(c.w, c.h, c.d, c.seed, mat);
      m.position.set(c.side * 35, -1.2, c.z);
      m.rotation.y = Math.PI / 2 + Math.sin(c.seed) * 0.25;
      this.scene.add(m);
      this._placeSideMesa(m, c.side, MESA_CLEARANCE + 2 + (c.seed % 3) * 2);
      this._fadeMesa(m);
      this.mesas.push(m);
    }

    // Crossfading horizon mesas fill the distant center and disappear before approaching the track.
    const horizon = [
      { x: -12, front: -105, w: 62, h: 27, d: 24, seed: 4.3 },
      { x: 16, front: -135, w: 56, h: 25, d: 24, seed: 12.1 },
    ];
    for (const c of horizon) {
      const mat = mesaMat.clone();
      mat.transparent = true;
      const m = createErodedMesaMesh(c.w, c.h, c.d, c.seed, mat);
      m.position.set(c.x, -1.2, 0);
      m.rotation.y = Math.sin(c.seed) * 0.3;
      this.scene.add(m);
      this._cacheBounds(m);
      m.userData.horizon = true;
      m.position.z = c.front - m.userData.bounds.maxZ;
      this._fadeMesa(m);
      this.mesas.push(m);
    }
  }

  _keepOnSide(obj, side, clearance) {
    obj.updateMatrixWorld(true);
    this._bounds.setFromObject(obj);
    if (side < 0 && this._bounds.max.x > -clearance) {
      obj.position.x -= this._bounds.max.x + clearance;
    } else if (side > 0 && this._bounds.min.x < clearance) {
      obj.position.x += clearance - this._bounds.min.x;
    }
    obj.updateMatrixWorld(true);
  }

  _cacheBounds(obj) {
    obj.updateMatrixWorld(true);
    const b = this._bounds.setFromObject(obj);
    obj.userData.bounds = {
      minX: b.min.x - obj.position.x,
      maxX: b.max.x - obj.position.x,
      minZ: b.min.z - obj.position.z,
      maxZ: b.max.z - obj.position.z,
    };
  }

  _placeSideMesa(m, side, gap) {
    m.position.x = 0;
    this._cacheBounds(m);
    const b = m.userData.bounds;
    m.position.x = side < 0 ? -gap - b.maxX : gap - b.minX;
    this._keepOnSide(m, side, MESA_CLEARANCE);
  }

  _fadeMesa(m) {
    const clamp = THREE.MathUtils.clamp;
    if (m.userData.horizon) {
      const front = m.position.z + m.userData.bounds.maxZ;
      const phase = clamp((front - HORIZON_START_Z) / (HORIZON_RECYCLE_Z - HORIZON_START_Z), 0, 1);
      m.material.opacity = Math.min(1, 1.6 * Math.sin(Math.PI * phase));
    } else {
      const fadeIn = THREE.MathUtils.smoothstep(m.position.z, -MESA_CYCLE, -MESA_CYCLE + 12);
      const fadeOut = 1 - THREE.MathUtils.smoothstep(m.position.z, -16, 0);
      m.material.opacity = Math.min(fadeIn, fadeOut);
    }
    m.visible = m.material.opacity > 0.001;
    m.material.transparent = m.material.opacity < 1; // solid mesas hide what's behind them, which is much faster to draw
  }

  _recycleMesa(m) {
    let left = 0, right = 0;
    for (const other of this.mesas) {
      if (other === m || other.userData.horizon) continue;
      if (other.position.x < 0) left++; else right++;
    }
    // Randomize sides while keeping at least three canyon walls on each side.
    let side = Math.random() < 0.5 ? -1 : 1;
    if (left >= 5) side = 1;
    else if (right >= 5) side = -1;
    m.rotation.y = (Math.random() < 0.5 ? -1 : 1) * Math.PI / 2 + (Math.random() - 0.5) * 0.5;
    // Preserve spacing so recycled mesas do not bunch together and leave gaps.
    m.position.z -= MESA_CYCLE;
    this._placeSideMesa(m, side, MESA_CLEARANCE + 2 + Math.random() * 12);
  }

  _initInstancedPebbles() {
    // 220 small scattered desert stones/pebbles in ONE single draw call for rich ground detail density!
    const count = this.isMobile ? 130 : 220;
    const geo = new THREE.DodecahedronGeometry(0.16, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xa47d58,
      roughness: 0.94,
      metalness: 0.0,
    });
    const inst = new THREE.InstancedMesh(geo, mat, count);
    inst.receiveShadow = true;
    inst.castShadow = false;
    inst.frustumCulled = false;

    for (let i = 0; i < count; i++) {
      const x = (Math.random() - 0.5) * 46;
      const z = -125 + Math.random() * 145;
      const sx = 0.6 + Math.random() * 1.9;
      const sy = 0.35 + Math.random() * 0.75;
      const sz = 0.6 + Math.random() * 1.8;
      const ry = Math.random() * Math.PI * 2;
      const absX = Math.abs(x);
      const edge = absX > 6.8 ? Math.min(1, (absX - 6.8) / 22.0) : 0;
      const y = edge * edge * 0.45 + 0.02;
      this.pebbleData.push({ x, y, z, sx, sy, sz, ry });
      this._dummy.position.set(x, y, z);
      this._dummy.rotation.set(0, ry, 0);
      this._dummy.scale.set(sx, sy, sz);
      this._dummy.updateMatrix();
      inst.setMatrixAt(i, this._dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.scene.add(inst);
    this.pebbleInst = inst;
  }

  async loadAssets(rgbeLoader, texLoader, rockPrototypes) {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    try {
      const hdr = await rgbeLoader.loadAsync('./assets/sky_midday_1k.hdr');
      const envRT = pmrem.fromEquirectangular(hdr);
      this.scene.environment = envRT.texture;
      this.scene.environmentIntensity = 0.85;
      hdr.dispose();
    } catch (e) {
      console.warn('HDRI load fallback:', e);
    }
    pmrem.dispose();

    const [diff, nor, arm, mDiff, mNor, mArm] = await Promise.all([
      texLoader.loadAsync('./assets/textures/sand/diff.jpg'),
      texLoader.loadAsync('./assets/textures/sand/nor.jpg'),
      texLoader.loadAsync('./assets/textures/sand/arm.jpg'),
      texLoader.loadAsync('./assets/textures/mesa/diff.jpg'),
      texLoader.loadAsync('./assets/textures/mesa/nor.jpg'),
      texLoader.loadAsync('./assets/textures/mesa/arm.jpg'),
    ]);

    diff.colorSpace = THREE.SRGBColorSpace;
    mDiff.colorSpace = THREE.SRGBColorSpace;
    const maxAniso = Math.min(this.isMobile ? 4 : 8, this.renderer.capabilities.getMaxAnisotropy());
    for (const t of [diff, nor, arm]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(22, 26);
      t.anisotropy = maxAniso;
    }
    for (const t of [mDiff, mNor, mArm]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = maxAniso;
    }
    this.sandTexs = [diff, nor, arm];

    const groundGeo = new THREE.PlaneGeometry(210, 250, 72, 64);
    groundGeo.rotateX(-Math.PI * 0.5);
    const pos = groundGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, duneHeight(pos.getX(i), pos.getZ(i) + GROUND_Z));
    }
    groundGeo.computeVertexNormals();
    groundGeo.setAttribute('uv1', groundGeo.attributes.uv);

    const groundMat = new THREE.MeshStandardMaterial({
      map: diff, normalMap: nor, normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: arm, aoMap: arm, aoMapIntensity: 0.6,
      roughness: 0.96, metalness: 0.0, color: 0xe6caa6,
    });

    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.position.set(0, 0, GROUND_Z);
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this._initMesas(mDiff, mNor, mArm);
    this._initInstancedPebbles();
    this._initScenicProps(rockPrototypes);
    this._initSkyPterosaurs();
  }

  _initScenicProps(rockPrototypes) {
    const total = this.isMobile ? 48 : 66;
    for (let i = 0; i < total; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const roll = Math.random();
      let mesh;
      if (roll < 0.36) {
        mesh = createSaguaro(2.6 + Math.random() * 2.8, true, Math.random() > 0.2 ? 2 : 1);
      } else if (roll < 0.60) {
        mesh = createRockCluster(rockPrototypes, 0.7 + Math.random() * 1.15);
      } else {
        mesh = createDesertShrub(0.95 + Math.random() * 1.15);
      }
      const distX = 7.2 + Math.random() * 30;
      const z = -145 + (i / total) * 165 + (Math.random() - 0.5) * 4;
      const edge = Math.min(1, Math.max(0, (distX - 6.8) / 22.0));
      mesh.position.set(side * distX, edge * edge * 0.55, z);
      mesh.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(mesh);
      this._keepOnSide(mesh, side, SCENIC_CLEARANCE);
      this._placeOnDune(mesh);
      this.scenicItems.push(mesh);
    }
  }

  _placeOnDune(obj) {
    const edge = Math.min(1, Math.max(0, (Math.abs(obj.position.x) - 6.8) / 22.0));
    obj.position.y = edge * edge * 0.55;
  }

  _initSkyPterosaurs() {
    const spots = [
      { x: 14, y: 15, z: -42, s: 1.15, r: 16, spd: 0.24 },
      { x: 6, y: 12.5, z: -56, s: 0.9, r: 12, spd: 0.31 },
      { x: 20, y: 10.5, z: -68, s: 0.75, r: 14, spd: 0.27 },
      { x: -18, y: 17, z: -52, s: 1.0, r: 18, spd: -0.22 },
    ];
    for (const sp of spots) {
      const p = createPterosaur(sp.s, false);
      p.position.set(sp.x, sp.y, sp.z);
      p.userData.orbit = { cx: sp.x, cy: sp.y, cz: sp.z, r: sp.r, spd: sp.spd, ang: Math.random() * Math.PI * 2 };
      this.scene.add(p);
      this.skyPteros.push(p);
    }
  }

  updateTimeOfDay(distanceMeters, dustSystem) {
    const d = distanceMeters % 3000;
    let idxA = 0, idxB = 0, t = 0;
    if (d < 420) { idxA = 0; idxB = 0; t = 0; }
    else if (d < 560) { idxA = 0; idxB = 1; t = (d - 420) / 140; }
    else if (d < 1100) { idxA = 1; idxB = 1; t = 0; }
    else if (d < 1260) { idxA = 1; idxB = 2; t = (d - 1100) / 160; }
    else if (d < 1880) { idxA = 2; idxB = 2; t = 0; }
    else if (d < 2060) { idxA = 2; idxB = 3; t = (d - 1880) / 180; }
    else if (d < 2840) { idxA = 3; idxB = 3; t = 0; }
    else { idxA = 3; idxB = 0; t = (d - 2840) / 160; }

    const A = TOD_PRESETS[idxA];
    const B = TOD_PRESETS[idxB];
    const smoothT = t * t * (3 - 2 * t);

    this.skyUniforms.uZenith.value.lerpColors(A.zenith, B.zenith, smoothT);
    this.skyUniforms.uHorizon.value.lerpColors(A.horizon, B.horizon, smoothT);
    this.skyUniforms.uSunColor.value.lerpColors(A.sunColor, B.sunColor, smoothT);

    this.fog.color.lerpColors(A.fog, B.fog, smoothT);
    this.sunLight.color.lerpColors(A.sunColor, B.sunColor, smoothT);
    this.sunLight.intensity = A.sunIntensity + (B.sunIntensity - A.sunIntensity) * smoothT;
    this.sunLight.position.lerpVectors(A.sunPos, B.sunPos, smoothT);
    this.skyUniforms.uSunDir.value.copy(this.sunLight.position).normalize();

    this.hemiLight.color.lerpColors(A.hemiSky, B.hemiSky, smoothT);
    this.hemiLight.groundColor.lerpColors(A.hemiGround, B.hemiGround, smoothT);
    this.hemiLight.intensity = A.hemiIntensity + (B.hemiIntensity - A.hemiIntensity) * smoothT;

    if (this.scene.environment) {
      this.scene.environmentIntensity = A.envIntensity + (B.envIntensity - A.envIntensity) * smoothT;
    }

    this.cloudMat.color.lerpColors(A.cloudTint, B.cloudTint, smoothT);
    this.starMat.opacity = A.starAlpha + (B.starAlpha - A.starAlpha) * smoothT;

    const newName = smoothT > 0.5 ? B.name : A.name;
    if (newName !== this.todName) {
      this.todName = newName;
      if (dustSystem) dustSystem.setTint((smoothT > 0.5 ? B : A).dustHex);
    }
    return this.todName;
  }

  update(dt, worldSpeed) {
    if (this.sandTexs.length > 0 && worldSpeed > 0) {
      const uvDelta = worldSpeed * dt * (26 / 250);
      for (const t of this.sandTexs) {
        t.offset.y = (t.offset.y + uvDelta) % 1;
      }
    }

    if (worldSpeed > 0) {
      for (const item of this.scenicItems) {
        item.position.z += worldSpeed * dt;
        if (item.position.z > 22) {
          item.position.z -= 165;
          const side = item.position.x < 0 ? -1 : 1;
          const distX = 7.2 + Math.random() * 30;
          item.position.x = side * distX;
          item.rotation.y = Math.random() * Math.PI * 2;
          this._keepOnSide(item, side, SCENIC_CLEARANCE);
          this._placeOnDune(item);
        }
      }

      if (this.pebbleInst) {
        for (let i = 0; i < this.pebbleData.length; i++) {
          const p = this.pebbleData[i];
          p.z += worldSpeed * dt;
          if (p.z > 20) {
            p.z -= 145;
            p.x = (Math.random() - 0.5) * 46;
          }
          this._dummy.position.set(p.x, p.y, p.z);
          this._dummy.rotation.set(0, p.ry, 0);
          this._dummy.scale.set(p.sx, p.sy, p.sz);
          this._dummy.updateMatrix();
          this.pebbleInst.setMatrixAt(i, this._dummy.matrix);
        }
        this.pebbleInst.instanceMatrix.needsUpdate = true;
      }

      for (const m of this.mesas) {
        m.position.z += worldSpeed * dt * 0.04;
        if (m.userData.horizon) {
          if (m.position.z + m.userData.bounds.maxZ >= HORIZON_RECYCLE_Z) {
            const excess = m.position.z + m.userData.bounds.maxZ - HORIZON_RECYCLE_Z;
            m.rotation.y = (Math.random() - 0.5) * 0.6;
            m.position.x = (Math.random() - 0.5) * 24;
            this._cacheBounds(m);
            m.position.z = HORIZON_START_Z + excess - m.userData.bounds.maxZ;
          }
        } else if (m.position.z >= 0) {
          this._recycleMesa(m);
        }
        this._fadeMesa(m);
      }
    }

    for (const c of this.clouds) {
      c.position.x += c.userData.drift * dt;
      if (c.position.x > 145) c.position.x = -145;
    }

    for (const p of this.skyPteros) {
      const o = p.userData.orbit;
      o.ang += o.spd * dt;
      const nx = o.cx + Math.cos(o.ang) * o.r;
      const nz = o.cz + Math.sin(o.ang) * o.r * 0.65;
      const dx = nx - p.position.x;
      const dz = nz - p.position.z;
      p.position.set(nx, o.cy + Math.sin(o.ang * 2) * 0.8, nz);
      p.rotation.y = Math.atan2(dx, dz);
      animatePterosaur(p, dt, 0);
    }
  }
}

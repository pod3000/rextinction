import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { CPU_CANVAS } from './particles.js';

let _cactusMat = null;
let _cactusMatDark = null;
let _flowerMat = null;
let _flowerCenterMat = null;
let _shrubMat = null;
let _dryGrassMat = null;
let _pteroBodyMat = null;
let _pteroWingMat = null;
let _pteroBeakMat = null;
let _shadowDiscMat = null;

// High-craft 512x512 procedural Sonoran Saguaro PBR textures: dusty olive-grey albedo, true tangent-space normalMap, roughnessMap
function createSaguaroPBRTextures() {
  const w = 512, h = 512;
  const ribs = 18;
  const heightField = new Float32Array(w * h);

  // Plain pixels rather than canvases, whose colors can come out too bright on some phones and leave the cacti white
  const albedo = new Uint8Array(w * h * 4);
  const rough = new Uint8Array(w * h * 4);
  const normals = new Uint8Array(w * h * 4);

  // Deterministic pseudo-noise for organic desert dust mottling
  function hash(x, y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    // Slight horizontal growth ring bands & woody base callousing near bottom
    const ring = Math.sin(ny * 42.0) * 0.04;
    const baseWood = ny > 0.86 ? (ny - 0.86) / 0.14 : 0.0;

    for (let x = 0; x < w; x++) {
      const phase = (x / w) * ribs * Math.PI * 2;
      // Sharp ridge, deep shadowed valley
      const raw = 0.5 + 0.5 * Math.cos(phase);
      const ridge = Math.pow(raw, 1.45);
      const grain = (hash(x >> 1, y >> 1) - 0.5) * 0.09;
      const dustMottle = Math.sin(x * 0.05 + y * 0.03) * 0.05;

      heightField[y * w + x] = ridge * 0.85 + ring + grain * 0.35;

      // Dusty Sonoran sage-olive-grey green (NOT neon toy green!)
      let r = 46 + ridge * 46 + (dustMottle + grain) * 30;
      let g = 66 + ridge * 54 + (dustMottle + grain) * 28;
      let b = 36 + ridge * 30 + (dustMottle + grain) * 22;

      // Sun-baked dusty woody callous near ground
      if (baseWood > 0) {
        r = r * (1 - baseWood * 0.65) + 122 * (baseWood * 0.65);
        g = g * (1 - baseWood * 0.65) + 104 * (baseWood * 0.65);
        b = b * (1 - baseWood * 0.65) + 74 * (baseWood * 0.65);
      }

      const idx = (y * w + x) * 4;
      albedo[idx] = Math.max(0, Math.min(255, r));
      albedo[idx + 1] = Math.max(0, Math.min(255, g));
      albedo[idx + 2] = Math.max(0, Math.min(255, b));
      albedo[idx + 3] = 255;

      const rv = Math.max(150, Math.min(248, Math.round(225 - ridge * 35 + grain * 45)));
      rough[idx] = rough[idx + 1] = rough[idx + 2] = rv;
      rough[idx + 3] = 255;
    }
  }

  // Blends a color into the pixels around (cx, cy). distance(x, y): how far a pixel is outside the shape
  function paint(cx, cy, reach, [r, g, b], alpha, distance) {
    for (let y = Math.max(0, cy - reach); y <= Math.min(h - 1, cy + reach); y++) {
      for (let x = Math.max(0, cx - reach); x <= Math.min(w - 1, cx + reach); x++) {
        const k = alpha * THREE.MathUtils.clamp(0.5 - distance(x + 0.5 - cx, y + 0.5 - cy), 0, 1);
        const idx = (y * w + x) * 4;
        albedo[idx] += (r - albedo[idx]) * k;
        albedo[idx + 1] += (g - albedo[idx + 1]) * k;
        albedo[idx + 2] += (b - albedo[idx + 2]) * k;
      }
    }
  }

  // Fine pale-tan/silver spine areoles & tiny radiating needle tufts along every rib crest
  for (let i = 0; i < ribs; i++) {
    const rx = Math.round((i / ribs) * w);
    for (let y = 10; y < h - 10; y += 22) {
      const jy = y + ((i * 7) % 9);
      // Fuzzy tan areole cushion
      paint(rx, jy, 4, [218, 206, 178], 0.85, (x, y) => Math.hypot(x, y) - 2.3);
      // Fine radiating spines
      for (let s = 0; s < 5; s++) {
        const ang = (s / 5) * Math.PI * 2 + i * 0.4;
        const dirX = Math.cos(ang), dirY = Math.sin(ang);
        paint(rx, jy, 8, [236, 228, 204], 0.62, (x, y) => {
          const along = THREE.MathUtils.clamp(x * dirX + y * dirY, 0, 6.5);
          return Math.hypot(x - dirX * along, y - dirY * along) - 0.45;
        });
      }
      // Bump up heightfield at areole
      if (jy >= 0 && jy < h) heightField[jy * w + (rx % w)] = 1.0;
    }
  }

  // Compute tangent-space normal map from heightField
  const strength = 5.5;
  for (let y = 0; y < h; y++) {
    const ym = (y - 1 + h) % h;
    const yp = (y + 1) % h;
    for (let x = 0; x < w; x++) {
      const xm = (x - 1 + w) % w;
      const xp = (x + 1) % w;
      const dx = (heightField[y * w + xp] - heightField[y * w + xm]) * strength;
      const dy = (heightField[yp * w + x] - heightField[ym * w + x]) * strength;
      let nx = -dx, ny = -dy, nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1.0;
      nx /= len; ny /= len; nz /= len;
      const idx = (y * w + x) * 4;
      normals[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normals[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normals[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normals[idx + 3] = 255;
    }
  }

  function toTexture(pixels) {
    // The first row of the arrays is the top of the cactus, but textures start at the bottom
    const flipped = new Uint8Array(pixels.length);
    for (let y = 0; y < h; y++) flipped.set(pixels.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
    const tex = new THREE.DataTexture(flipped, w, h);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 1.5);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }
  const map = toTexture(albedo);
  map.colorSpace = THREE.SRGBColorSpace;
  const normalMap = toTexture(normals);
  const roughnessMap = toTexture(rough);

  return { map, normalMap, roughnessMap };
}

function getCactusMaterials() {
  if (!_cactusMat) {
    const { map, normalMap, roughnessMap } = createSaguaroPBRTextures();
    _cactusMat = new THREE.MeshStandardMaterial({
      map,
      normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap,
      roughness: 0.88,
      metalness: 0.0,
      color: 0xd8dfd0, // Dusty sunlit sage-grey tint
    });
    // Subtle sunlit spine-fuzz rim light via onBeforeCompile
    _cactusMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        `
        float rim = clamp(1.0 - dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
        rim *= rim * rim;
        #ifdef USE_FOG
          rim *= 1.0 - fogFactor; // haze hides it like everything else
        #endif
        gl_FragColor.rgb += vec3(0.24, 0.23, 0.16) * rim;
        #include <dithering_fragment>
        `
      );
    };

    _cactusMatDark = _cactusMat.clone();
    _cactusMatDark.color.setHex(0xbcc7b2);

    _flowerMat = new THREE.MeshStandardMaterial({
      color: 0xd65a73,
      roughness: 0.62,
      metalness: 0.0,
    });
    _flowerCenterMat = new THREE.MeshStandardMaterial({
      color: 0xeec66a,
      roughness: 0.7,
    });
    _shrubMat = new THREE.MeshStandardMaterial({
      color: 0x6b6f47,
      roughness: 0.94,
      metalness: 0.0,
    });
    _dryGrassMat = new THREE.MeshStandardMaterial({
      color: 0x9b8658,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
  }
  return {
    cactusMat: _cactusMat,
    cactusMatDark: _cactusMatDark,
    flowerMat: _flowerMat,
    flowerCenterMat: _flowerCenterMat,
    shrubMat: _shrubMat,
    dryGrassMat: _dryGrassMat,
  };
}

// Bakes a prop's many small parts into one mesh per material, so drawing it takes 2 or 3 steps instead of 20
function mergeProp(group) {
  group.updateMatrixWorld(true);
  const toGroup = group.matrixWorld.clone().invert();
  const batches = new Map();
  group.traverse((o) => {
    if (!o.isMesh) return;
    const key = `${o.material.uuid} ${o.castShadow} ${o.receiveShadow}`;
    if (!batches.has(key)) batches.set(key, { mesh: o, geometries: [] });
    batches.get(key).geometries.push(o.geometry.clone().applyMatrix4(toGroup.clone().multiply(o.matrixWorld)));
  });
  group.clear();
  for (const { mesh, geometries } of batches.values()) {
    const merged = new THREE.Mesh(mergeGeometries(geometries), mesh.material);
    merged.castShadow = mesh.castShadow;
    merged.receiveShadow = mesh.receiveShadow;
    group.add(merged);
  }
  return group;
}

// A soft dark patch for the ground under something that has no real shadow
export function createShadowDisc(width, depth) {
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), getPteroMaterials().shadowDiscMat);
  disc.rotation.x = -Math.PI * 0.5;
  return disc;
}

// Deeply pleated 18-rib Saguaro trunk with organic taper, subtle bend & rounded fluted crown
function createFlutedStem(radiusBottom, radiusTop, height, ribs = 18, bendX = 0) {
  const radialSegs = ribs * 2;
  const heightSegs = 14;
  const geo = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegs, heightSegs, false);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = (y + height * 0.5) / height;
    const r = Math.hypot(x, z);
    if (r > 0.001) {
      const ang = Math.atan2(z, x);
      // Deep sharp pleats
      const ridge = Math.pow(0.5 + 0.5 * Math.cos(ang * ribs), 1.4);
      const flute = 0.90 + 0.21 * ridge;
      // Organic swell in mid-trunk & natural rounded crown dome
      const swell = 1.0 + Math.sin(ny * Math.PI) * 0.07;
      const dome = ny > 0.88 ? Math.cos(((ny - 0.88) / 0.12) * Math.PI * 0.46) : 1.0;
      const f = flute * swell * dome;
      const bend = bendX * ny * ny;
      pos.setX(i, x * f + bend);
      pos.setZ(i, z * f);
    }
  }
  geo.translate(0, height * 0.5, 0);
  geo.computeVertexNormals();
  return geo;
}

// Fluted ribbed curved Saguaro arm!
function createFlutedArm(curve, armR, ribs = 12) {
  const tubularSegs = 16;
  const radialSegs = ribs * 2;
  const geo = new THREE.TubeGeometry(curve, tubularSegs, armR, radialSegs, false);
  const pos = geo.attributes.position;
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const vCenter = new THREE.Vector3();
  const vOffset = new THREE.Vector3();

  for (let t = 0; t <= tubularSegs; t++) {
    const u = t / tubularSegs;
    curve.getPointAt(u, vCenter);
    // Taper slightly near base joint and crown
    const taper = (u < 0.15 ? 0.72 + (u / 0.15) * 0.28 : 1.0) * (u > 0.86 ? Math.cos(((u - 0.86) / 0.14) * Math.PI * 0.42) : 1.0);
    for (let j = 0; j <= radialSegs; j++) {
      const idx = t * (radialSegs + 1) + j;
      const ang = (j / radialSegs) * Math.PI * 2;
      const ridge = Math.pow(0.5 + 0.5 * Math.cos(ang * ribs), 1.35);
      const flute = (0.91 + 0.19 * ridge) * taper;
      vOffset.set(
        pos.getX(idx) - vCenter.x,
        pos.getY(idx) - vCenter.y,
        pos.getZ(idx) - vCenter.z
      ).multiplyScalar(flute);
      pos.setXYZ(idx, vCenter.x + vOffset.x, vCenter.y + vOffset.y, vCenter.z + vOffset.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

// Smaller, more natural clustered desert cactus blossoms around crown rim
function createCrownFlowers(radius, yPos, count = 4) {
  const { flowerMat, flowerCenterMat } = getCactusMaterials();
  const group = new THREE.Group();
  group.position.y = yPos;
  const petalGeo = new THREE.DodecahedronGeometry(radius * 0.17, 0);
  const centerGeo = new THREE.SphereGeometry(radius * 0.075, 5, 4);
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.55;
    const dist = radius * (0.48 + Math.random() * 0.22);
    const f = new THREE.Mesh(petalGeo, flowerMat);
    f.position.set(Math.cos(a) * dist, 0.02 + Math.random() * 0.04, Math.sin(a) * dist);
    f.scale.set(1.0 + Math.random() * 0.25, 0.65, 1.0 + Math.random() * 0.25);
    f.rotation.y = a;
    group.add(f);
    const c = new THREE.Mesh(centerGeo, flowerCenterMat);
    c.position.set(Math.cos(a) * dist, 0.06 + Math.random() * 0.03, Math.sin(a) * dist);
    group.add(c);
  }
  return group;
}

export function createSaguaro(height = 2.6, withFlowers = true, armCount = 2) {
  const { cactusMat, cactusMatDark } = getCactusMaterials();
  const mat = Math.random() > 0.45 ? cactusMat : cactusMatDark;
  const group = new THREE.Group();

  const trunkR = Math.max(0.21, height * 0.09);
  const bendX = (Math.random() - 0.5) * 0.16;
  const trunkGeo = createFlutedStem(trunkR * 1.05, trunkR * 0.92, height, 18, bendX);
  const trunk = new THREE.Mesh(trunkGeo, mat);
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  group.add(trunk);

  // Subtle natural lean
  group.rotation.z = (Math.random() - 0.5) * 0.07;

  if (withFlowers) {
    const cf = createCrownFlowers(trunkR, height - trunkR * 0.05, 4 + Math.floor(Math.random() * 2));
    cf.position.x = bendX;
    group.add(cf);
  }

  for (let i = 0; i < armCount; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const armYaw = (Math.random() - 0.5) * 0.75; // Organic non-planar arm angle!
    const armY = height * (0.30 + i * 0.19 + Math.random() * 0.07);
    const armReach = trunkR * (2.1 + Math.random() * 1.0);
    const armUp = height * (0.24 + Math.random() * 0.19);
    const armR = trunkR * (0.68 + Math.random() * 0.12);
    const tipX = side * armReach * Math.cos(armYaw);
    const tipZ = side * armReach * Math.sin(armYaw);

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(bendX * (armY / height) * (armY / height), armY, 0),
      new THREE.Vector3(tipX * 0.58, armY - 0.04, tipZ * 0.58),
      new THREE.Vector3(tipX * 0.95, armY + armUp * 0.25, tipZ * 0.95),
      new THREE.Vector3(tipX, armY + armUp, tipZ),
    ]);
    const arm = new THREE.Mesh(createFlutedArm(curve, armR, 12), mat);
    arm.castShadow = true;
    arm.receiveShadow = true;
    group.add(arm);

    if (withFlowers && Math.random() > 0.2) {
      const af = createCrownFlowers(armR, armY + armUp - 0.02, 3);
      af.position.x = tipX;
      af.position.z = tipZ;
      group.add(af);
    }
  }

  return mergeProp(group);
}

export function createCactusCluster(scale = 1.0) {
  const group = new THREE.Group();
  const main = createSaguaro(2.05 * scale, true, 2);
  group.add(main);

  const side = createSaguaro(1.28 * scale, true, 1);
  side.position.set(0.65 * scale, 0, 0.28 * scale);
  side.rotation.y = 1.1;
  group.add(side);

  // Small ribbed barrel cactus at base
  const { cactusMatDark } = getCactusMaterials();
  const barrel = new THREE.Mesh(createFlutedStem(0.28 * scale, 0.24 * scale, 0.48 * scale, 14, 0), cactusMatDark);
  barrel.position.set(-0.52 * scale, 0, 0.34 * scale);
  barrel.castShadow = true;
  barrel.receiveShadow = true;
  group.add(barrel);
  const bf = createCrownFlowers(0.24 * scale, 0.46 * scale, 3);
  bf.position.x = -0.52 * scale;
  bf.position.z = 0.34 * scale;
  group.add(bf);

  return mergeProp(group);
}

// Richer Sonoran desert ground detail: prickly-pear paddles, cholla branches & dry desert grass/sagebrush
export function createDesertShrub(scale = 1.0) {
  const { shrubMat, dryGrassMat, cactusMatDark, flowerMat } = getCactusMaterials();
  const g = new THREE.Group();
  const variant = Math.random();

  if (variant < 0.45) {
    // Prickly-pear cactus cluster with small rose blooms
    const padGeo = new THREE.SphereGeometry(0.24 * scale, 7, 5);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(padGeo, cactusMatDark);
      const a = (i / 6) * Math.PI * 2 + Math.random() * 0.4;
      const r = (0.12 + Math.random() * 0.22) * scale;
      m.position.set(Math.cos(a) * r, (0.16 + Math.random() * 0.18) * scale, Math.sin(a) * r);
      m.scale.set(0.28, 1.15, 0.88);
      m.rotation.set((Math.random() - 0.5) * 0.55, a, (Math.random() - 0.5) * 0.5);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    if (Math.random() > 0.3) {
      const f = new THREE.Mesh(new THREE.DodecahedronGeometry(0.065 * scale, 0), flowerMat);
      f.position.set(0.08 * scale, 0.42 * scale, 0);
      g.add(f);
    }
  } else if (variant < 0.78) {
    // Spiky dry desert sagebrush / grass tuft
    const bladeGeo = new THREE.ConeGeometry(0.045 * scale, 0.58 * scale, 4);
    bladeGeo.translate(0, 0.29 * scale, 0);
    for (let i = 0; i < 11; i++) {
      const b = new THREE.Mesh(bladeGeo, i % 3 === 0 ? dryGrassMat : shrubMat);
      const a = (i / 11) * Math.PI * 2 + Math.random() * 0.3;
      b.position.set(Math.cos(a) * 0.12 * scale, 0, Math.sin(a) * 0.12 * scale);
      b.rotation.set((Math.random() - 0.5) * 0.9, a, 0.25 + Math.random() * 0.55);
      b.scale.y = 0.7 + Math.random() * 0.65;
      b.castShadow = true;
      g.add(b);
    }
  } else {
    // Branching desert cholla
    const segGeo = new THREE.CylinderGeometry(0.055 * scale, 0.065 * scale, 0.42 * scale, 7);
    segGeo.translate(0, 0.21 * scale, 0);
    const stem = new THREE.Mesh(segGeo, shrubMat);
    stem.castShadow = true;
    g.add(stem);
    for (let i = 0; i < 4; i++) {
      const br = new THREE.Mesh(segGeo, cactusMatDark);
      const a = (i / 4) * Math.PI * 2 + Math.random() * 0.4;
      br.position.set(0, (0.24 + Math.random() * 0.15) * scale, 0);
      br.rotation.set(0.45 + Math.random() * 0.35, a, 0);
      br.scale.setScalar(0.8);
      br.castShadow = true;
      g.add(br);
    }
  }
  return mergeProp(g);
}

export function createRockCluster(rockPrototypes, scale = 1.0) {
  const group = new THREE.Group();
  if (!rockPrototypes || rockPrototypes.length === 0) {
    const fallback = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.85 * scale, 1),
      new THREE.MeshStandardMaterial({ color: 0x9c7b5b, roughness: 0.92 })
    );
    fallback.position.y = 0.55 * scale;
    fallback.scale.set(1.3, 0.85, 1.1);
    fallback.castShadow = true;
    fallback.receiveShadow = true;
    group.add(fallback);
    return group;
  }

  const count = 2 + Math.floor(Math.random() * 2);
  for (let i = 0; i < count; i++) {
    const proto = rockPrototypes[Math.floor(Math.random() * rockPrototypes.length)];
    const rock = proto.clone();
    const s = (i === 0 ? 11.2 : 7.0 + Math.random() * 3.5) * scale;
    rock.scale.set(s * (0.9 + Math.random() * 0.3), s * (0.85 + Math.random() * 0.35), s * (0.9 + Math.random() * 0.3));
    const angle = (i / count) * Math.PI * 2 + Math.random() * 0.7;
    const dist = i === 0 ? 0 : (0.55 + Math.random() * 0.35) * scale;
    rock.position.set(Math.cos(angle) * dist, -0.05, Math.sin(angle) * dist);
    rock.rotation.y = Math.random() * Math.PI * 2;
    rock.castShadow = true;
    rock.receiveShadow = true;
    group.add(rock);
  }
  // The full rocks are too detailed to copy for every cluster; the phone versions aren't
  return rockPrototypes[0].geometry.index.count < 10000 ? mergeProp(group) : group;
}

function getPteroMaterials() {
  if (!_pteroBodyMat) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 128;
    const ctx = c.getContext('2d', CPU_CANVAS);
    const grad = ctx.createLinearGradient(0, 0, 256, 128);
    grad.addColorStop(0, '#785a40');
    grad.addColorStop(0.55, '#9e7c58');
    grad.addColorStop(1, '#543c2a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 128);
    ctx.strokeStyle = 'rgba(58, 38, 24, 0.45)';
    ctx.lineWidth = 2;
    for (let i = 0; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(0, 12 + i * 6);
      ctx.quadraticCurveTo(120, 10 + i * 14, 256, i * 18);
      ctx.stroke();
    }
    const wingTex = new THREE.CanvasTexture(c);
    wingTex.colorSpace = THREE.SRGBColorSpace;

    _pteroBodyMat = new THREE.MeshStandardMaterial({ color: 0x6b513c, roughness: 0.75, metalness: 0.04 });
    _pteroWingMat = new THREE.MeshStandardMaterial({ map: wingTex, roughness: 0.72, metalness: 0.02, side: THREE.DoubleSide });
    _pteroBeakMat = new THREE.MeshStandardMaterial({ color: 0x9c7b52, roughness: 0.55, metalness: 0.05 });

    const sc = document.createElement('canvas');
    sc.width = 64; sc.height = 64;
    const sctx = sc.getContext('2d', CPU_CANVAS);
    const sg = sctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    sg.addColorStop(0, 'rgba(15, 10, 5, 0.42)');
    sg.addColorStop(1, 'rgba(15, 10, 5, 0.0)');
    sctx.fillStyle = sg;
    sctx.fillRect(0, 0, 64, 64);
    const stex = new THREE.CanvasTexture(sc);
    _shadowDiscMat = new THREE.MeshBasicMaterial({ map: stex, transparent: true, depthWrite: false });
  }
  return { bodyMat: _pteroBodyMat, wingMat: _pteroWingMat, beakMat: _pteroBeakMat, shadowDiscMat: _shadowDiscMat };
}

export function createPterosaur(scale = 1.0, includeGroundShadow = false) {
  const { bodyMat, wingMat, beakMat } = getPteroMaterials();
  const root = new THREE.Group();
  const bodyRoot = new THREE.Group();
  bodyRoot.scale.setScalar(scale);
  root.add(bodyRoot);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.65, 6, 10), bodyMat);
  torso.rotation.x = Math.PI * 0.48;
  torso.castShadow = true;
  bodyRoot.add(torso);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.06, 0.52);
  bodyRoot.add(headGroup);

  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), bodyMat);
  skull.scale.set(0.85, 0.9, 1.4);
  headGroup.add(skull);

  const crestGeo = new THREE.ConeGeometry(0.11, 0.85, 5);
  crestGeo.rotateX(-Math.PI * 0.58);
  const crest = new THREE.Mesh(crestGeo, bodyMat);
  crest.position.set(0, 0.14, -0.42);
  crest.scale.set(0.45, 1.0, 1.0);
  crest.castShadow = true;
  headGroup.add(crest);

  const beakGeo = new THREE.ConeGeometry(0.09, 0.92, 6);
  beakGeo.rotateX(Math.PI * 0.5);
  const beak = new THREE.Mesh(beakGeo, beakMat);
  beak.position.set(0, -0.02, 0.52);
  beak.scale.set(0.75, 0.9, 1.0);
  beak.castShadow = true;
  headGroup.add(beak);

  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.022, 0.55, 5), bodyMat);
    leg.rotation.x = Math.PI * 0.46;
    leg.position.set(s * 0.12, -0.08, -0.58);
    bodyRoot.add(leg);
  }

  function buildWing(side) {
    const innerPivot = new THREE.Group();
    innerPivot.position.set(side * 0.16, 0.04, 0.14);

    const innerShape = new THREE.Shape();
    innerShape.moveTo(0, 0.22);
    innerShape.lineTo(side * 1.15, 0.16);
    innerShape.lineTo(side * 1.1, -0.48);
    innerShape.quadraticCurveTo(side * 0.45, -0.32, 0, -0.52);
    innerShape.closePath();
    const innerGeo = new THREE.ShapeGeometry(innerShape);
    innerGeo.rotateX(Math.PI * 0.5);
    const innerMesh = new THREE.Mesh(innerGeo, wingMat);
    innerMesh.castShadow = true;
    innerPivot.add(innerMesh);

    const spar1 = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.024, 1.18, 5), bodyMat);
    spar1.rotation.z = Math.PI * 0.5;
    spar1.position.set(side * 0.58, 0.01, 0.17);
    innerPivot.add(spar1);

    const outerPivot = new THREE.Group();
    outerPivot.position.set(side * 1.14, 0, 0.14);
    innerPivot.add(outerPivot);

    const outerShape = new THREE.Shape();
    outerShape.moveTo(0, 0.02);
    outerShape.lineTo(side * 1.35, -0.18);
    outerShape.quadraticCurveTo(side * 0.65, -0.55, 0, -0.62);
    outerShape.closePath();
    const outerGeo = new THREE.ShapeGeometry(outerShape);
    outerGeo.rotateX(Math.PI * 0.5);
    const outerMesh = new THREE.Mesh(outerGeo, wingMat);
    outerMesh.castShadow = true;
    outerPivot.add(outerMesh);

    return { innerPivot, outerPivot };
  }

  const leftWing = buildWing(-1);
  const rightWing = buildWing(1);
  bodyRoot.add(leftWing.innerPivot);
  bodyRoot.add(rightWing.innerPivot);

  let shadowDisc = null;
  if (includeGroundShadow) {
    shadowDisc = createShadowDisc(3.4 * scale, 2.2 * scale);
    root.add(shadowDisc);
  }

  root.userData = {
    bodyRoot, leftWing, rightWing, shadowDisc,
    flapPhase: Math.random() * Math.PI * 2,
    flapSpeed: 7.5 + Math.random() * 2.0,
  };
  return root;
}

export function animatePterosaur(ptero, dt, groundY = 0) {
  const u = ptero.userData;
  u.flapPhase += dt * u.flapSpeed;
  const f = Math.sin(u.flapPhase);
  const fLag = Math.sin(u.flapPhase - 0.65);
  u.leftWing.innerPivot.rotation.z = -f * 0.55;
  u.rightWing.innerPivot.rotation.z = f * 0.55;
  u.leftWing.outerPivot.rotation.z = -fLag * 0.42;
  u.rightWing.outerPivot.rotation.z = fLag * 0.42;
  u.bodyRoot.position.y = -f * 0.12;
  u.bodyRoot.rotation.x = f * 0.06;
  if (u.shadowDisc) u.shadowDisc.position.y = groundY - ptero.position.y + 0.03;
}

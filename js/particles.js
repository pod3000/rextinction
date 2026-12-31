import * as THREE from 'three';

// For canvases that become textures: kept in ordinary memory, because colors copied straight from one graphics
// surface to another can come out too bright on some phones
export const CPU_CANVAS = { willReadFrequently: true };

// Multi-lobe organic billowing dust cloud texture (guaranteed 0 alpha at all edges — zero blocky squares!)
function createDustCloudTexture() {
  const s = 256;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d', CPU_CANVAS);
  ctx.clearRect(0, 0, s, s);

  const lobes = [
    [128, 128, 86, 0.42],
    [98, 118, 66, 0.34],
    [156, 120, 64, 0.32],
    [122, 98, 58, 0.30],
    [138, 152, 60, 0.28],
    [88, 146, 52, 0.22],
    [166, 148, 50, 0.22],
  ];
  for (const [x, y, r, a] of lobes) {
    const g = ctx.createRadialGradient(x, y, r * 0.08, x, y, r);
    g.addColorStop(0.0, `rgba(242, 212, 170, ${a})`);
    g.addColorStop(0.45, `rgba(222, 186, 138, ${(a * 0.55).toFixed(3)})`);
    g.addColorStop(0.82, `rgba(202, 164, 116, ${(a * 0.14).toFixed(3)})`);
    g.addColorStop(1.0, 'rgba(190, 152, 106, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Soft edge feather mask so outer 16px is guaranteed 0 alpha
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(128, 128, 40, 128, 128, 122);
  mask.addColorStop(0.0, 'rgba(255,255,255,1)');
  mask.addColorStop(0.75, 'rgba(255,255,255,0.85)');
  mask.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, s, s);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Round alpha-feathered gravel/sand fleck texture (replaces square WebGL points!)
function createGravelFleckTexture() {
  const s = 64;
  const c = document.createElement('canvas');
  c.width = s; c.height = s;
  const ctx = c.getContext('2d', CPU_CANVAS);
  const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 26);
  g.addColorStop(0.0, 'rgba(92, 64, 38, 1.0)');
  g.addColorStop(0.55, 'rgba(116, 82, 48, 0.85)');
  g.addColorStop(0.85, 'rgba(130, 94, 56, 0.25)');
  g.addColorStop(1.0, 'rgba(130, 94, 56, 0.0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(32, 32, 28, 0, Math.PI * 2);
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class DustSystem {
  constructor(scene, maxPuffs = 110, maxSpecks = 180) {
    this.maxPuffs = maxPuffs;
    this.maxSpecks = maxSpecks;

    this.puffTex = createDustCloudTexture();
    this.puffs = [];
    this.puffGroup = new THREE.Group();
    scene.add(this.puffGroup);

    for (let i = 0; i < maxPuffs; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.puffTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        color: 0xebd0aa,
      });
      const sp = new THREE.Sprite(mat);
      sp.visible = false;
      this.puffGroup.add(sp);
      this.puffs.push({
        sprite: sp,
        mat,
        active: false,
        age: 0,
        life: 0.7,
        vx: 0, vy: 0, vz: 0,
        rotSpeed: 0,
        startScale: 0.6,
        endScale: 2.8,
        baseOpacity: 0.42,
      });
    }
    this.puffCursor = 0;

    // Round gravel & sand flecks (single Points draw call with circular alpha map!)
    this.speckTex = createGravelFleckTexture();
    this.speckPositions = new Float32Array(maxSpecks * 3);
    this.speckData = [];
    for (let i = 0; i < maxSpecks; i++) {
      this.speckPositions[i * 3 + 1] = -999;
      this.speckData.push({ active: false, age: 0, life: 0.55, vx: 0, vy: 0, vz: 0 });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.speckPositions, 3));
    const speckMat = new THREE.PointsMaterial({
      map: this.speckTex,
      color: 0x9e7850,
      size: 0.16,
      sizeAttenuation: true,
      transparent: true,
      alphaTest: 0.04,
      opacity: 0.88,
      depthWrite: false,
    });
    this.speckPoints = new THREE.Points(geo, speckMat);
    this.speckPoints.frustumCulled = false;
    scene.add(this.speckPoints);
    this.speckCursor = 0;
  }

  setTint(colorHex) {
    for (let i = 0; i < this.puffs.length; i++) {
      this.puffs[i].mat.color.setHex(colorHex);
    }
  }

  emitFootstep(x, y, z, worldSpeed, intensity = 1.0) {
    const puffCount = Math.max(2, Math.round(5 * intensity));
    for (let i = 0; i < puffCount; i++) {
      const p = this.puffs[this.puffCursor];
      this.puffCursor = (this.puffCursor + 1) % this.maxPuffs;
      p.active = true;
      p.age = 0;
      p.life = 0.55 + Math.random() * 0.45;
      p.sprite.position.set(
        x + (Math.random() - 0.5) * 0.7,
        y + 0.18 + Math.random() * 0.3,
        z + 0.25 + (Math.random() - 0.5) * 0.65
      );
      p.vx = (Math.random() - 0.5) * 2.2;
      p.vy = 0.85 + Math.random() * 1.45 * intensity;
      p.vz = worldSpeed * (0.48 + Math.random() * 0.32);
      p.mat.rotation = Math.random() * Math.PI * 2;
      p.rotSpeed = (Math.random() - 0.5) * 1.8;
      p.startScale = (0.65 + Math.random() * 0.45) * intensity;
      p.endScale = (2.6 + Math.random() * 1.4) * intensity;
      p.baseOpacity = Math.min(0.46, 0.30 * intensity);
      p.sprite.scale.setScalar(p.startScale);
      p.mat.opacity = 0;
      p.sprite.visible = true;
    }

    const speckCount = Math.round(14 * intensity);
    for (let i = 0; i < speckCount; i++) {
      const idx = this.speckCursor;
      this.speckCursor = (this.speckCursor + 1) % this.maxSpecks;
      const s = this.speckData[idx];
      s.active = true;
      s.age = 0;
      s.life = 0.38 + Math.random() * 0.42;
      s.vx = (Math.random() - 0.5) * 4.2;
      s.vy = 2.0 + Math.random() * 4.0 * intensity;
      s.vz = worldSpeed * (0.52 + Math.random() * 0.48);
      this.speckPositions[idx * 3] = x + (Math.random() - 0.5) * 0.55;
      this.speckPositions[idx * 3 + 1] = y + 0.08 + Math.random() * 0.22;
      this.speckPositions[idx * 3 + 2] = z + 0.2 + (Math.random() - 0.5) * 0.45;
    }
  }

  emitBurst(x, y, z, worldSpeed) {
    this.emitFootstep(x - 0.45, y, z, worldSpeed, 1.5);
    this.emitFootstep(x + 0.45, y, z, worldSpeed, 1.5);
  }

  update(dt) {
    for (let i = 0; i < this.maxPuffs; i++) {
      const p = this.puffs[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const t = p.age / p.life;
      p.sprite.position.x += p.vx * dt;
      p.sprite.position.y += p.vy * dt;
      p.sprite.position.z += p.vz * dt;
      p.vy *= 0.94;
      p.vx *= 0.97;
      p.mat.rotation += p.rotSpeed * dt;
      const easeOut = 1 - (1 - t) * (1 - t);
      const sc = p.startScale + (p.endScale - p.startScale) * easeOut;
      p.sprite.scale.setScalar(sc);
      // Smooth fade-in then long gentle billow fade-out
      const fadeIn = Math.min(1, t * 6.0);
      const fadeOut = (1 - t) * (1 - t);
      p.mat.opacity = p.baseOpacity * fadeIn * fadeOut;
    }

    let specksChanged = false;
    for (let i = 0; i < this.maxSpecks; i++) {
      const s = this.speckData[i];
      if (!s.active) continue;
      specksChanged = true;
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        this.speckPositions[i * 3 + 1] = -999;
        continue;
      }
      s.vy -= 15.5 * dt;
      this.speckPositions[i * 3] += s.vx * dt;
      this.speckPositions[i * 3 + 1] = Math.max(0.03, this.speckPositions[i * 3 + 1] + s.vy * dt);
      this.speckPositions[i * 3 + 2] += s.vz * dt;
    }
    if (specksChanged) {
      this.speckPoints.geometry.attributes.position.needsUpdate = true;
    }
  }

  reset() {
    for (const p of this.puffs) {
      p.active = false;
      p.sprite.visible = false;
    }
    for (let i = 0; i < this.maxSpecks; i++) {
      this.speckData[i].active = false;
      this.speckPositions[i * 3 + 1] = -999;
    }
    this.speckPoints.geometry.attributes.position.needsUpdate = true;
  }
}

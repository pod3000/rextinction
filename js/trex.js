import * as THREE from 'three';

const _axisZ = new THREE.Vector3(0, 0, 1);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisX = new THREE.Vector3(1, 0, 0);
const _qTmp = new THREE.Quaternion();
const _qTmp2 = new THREE.Quaternion();

// Canonical bone key -> prefix match (immune to Three.js GLTFLoader stripping dots from names!)
const BONE_KEYS = [
  'Spine', 'Spine1', 'Spine2',
  'Neck', 'Neck1', 'Neck2', 'Head', 'Jaw',
  'LeftArm', 'RightArm',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftBall',
  'RightUpLeg', 'RightLeg', 'RightFoot', 'RightBall',
  'Tail01', 'Tail02', 'Tail03', 'Tail04', 'Tail05', 'Tail06', 'Tail07', 'Tail08',
];

const ROAR_POSE_SECONDS = 2.1;
// Turn the head toward the chase camera and roll it so the open jaw is visible
const ROAR_TURN = 0.95;
const ROAR_ROLL = -0.9;

// How far into the roar pose to be: rear up, hold, settle back into the sprint
function roarEnvelope(t) {
  return THREE.MathUtils.smoothstep(t, 0, 0.4) * (1 - THREE.MathUtils.smoothstep(t, 1.5, ROAR_POSE_SECONDS));
}

export class TRexController {
  constructor() {
    this.root = new THREE.Group();
    this.model = null;
    this.bones = {};
    this.restQuat = {};
    this.runPhase = 0;
    this.duckBlend = 0;
    this.jumpBlend = 0;
    this.crashTime = 0;
    this.roarAmount = 0;
    this.roarTime = -1; // seconds into a milestone roar, -1 when not roaring
    this.roarShown = false;
    this.roarPose = 0;
    this.baseY = 0;
    this.boundCount = 0;
  }

  async load(gltfLoader, url = './assets/trex.glb') {
    const gltf = await gltfLoader.loadAsync(url);
    const model = gltf.scene;

    model.rotation.y = Math.PI;
    model.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(model);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const normScale = rawSize.y > 0.01 ? (3.35 / rawSize.y) : 2.0;
    model.scale.setScalar(normScale);

    model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        obj.frustumCulled = false;
        if (obj.material) {
          obj.material.color.setHex(0xefe6d8);
          obj.material.roughness = 0.84;
          obj.material.metalness = 0.02;
          obj.material.envMapIntensity = 0.9;
          obj.material.needsUpdate = true;
        }
      }
      if (obj.isBone) {
        // Match canonical keys regardless of GLTFLoader dot-sanitization (e.g. bn_LeftUpLeg45_45)
        for (const key of BONE_KEYS) {
          const rx = new RegExp('^bn_' + key + '(?:\\.|\\d|$)');
          if (rx.test(obj.name) && !this.bones[key]) {
            this.bones[key] = obj;
            this.restQuat[key] = obj.quaternion.clone();
            this.boundCount++;
          }
        }
      }
    });

    this.model = model;
    this.root.add(model);

    this.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    this.baseY = -box.min.y;
    model.position.y = this.baseY;

    return this;
  }

  _rotBone(key, dz, dy = 0, dx = 0) {
    const b = this.bones[key];
    const rq = this.restQuat[key];
    if (!b || !rq) return;
    b.quaternion.copy(rq);
    if (dz !== 0) {
      _qTmp.setFromAxisAngle(_axisZ, dz);
      b.quaternion.multiply(_qTmp);
    }
    if (dy !== 0) {
      _qTmp2.setFromAxisAngle(_axisY, dy);
      b.quaternion.multiply(_qTmp2);
    }
    if (dx !== 0) {
      _qTmp2.setFromAxisAngle(_axisX, dx);
      b.quaternion.multiply(_qTmp2);
    }
  }

  triggerRoar(amount = 1.0) {
    this.roarAmount = Math.max(this.roarAmount, amount);
  }

  // Full milestone roar. Jumping or ducking cancels it.
  startRoar() {
    this.roarTime = 0;
    this.roarShown = false;
  }

  reset() {
    this.runPhase = 0;
    this.duckBlend = 0;
    this.jumpBlend = 0;
    this.crashTime = 0;
    this.roarAmount = 0;
    this.roarTime = -1;
    this.roarPose = 0;
    if (this.model) {
      this.model.rotation.set(0, Math.PI, 0);
      this.model.position.set(0, this.baseY, 0);
    }
  }

  // Apply exact run pose for a given phase (used both live and for deterministic stride contact sheet!)
  applyRunPose(p, duckBlend = 0, jumpBlend = 0, laneTilt = 0) {
    const sinL = Math.sin(p);
    const cosL = Math.cos(p);
    const sinR = Math.sin(p + Math.PI);
    const cosR = Math.cos(p + Math.PI);

    // Heavy bipedal footfall body bob (lowest at mid-stance, highest at flight/push-off)
    const bounce = Math.pow(Math.abs(Math.sin(p)), 0.75) * 0.34 * (1 - jumpBlend);
    const duckDrop = duckBlend * 0.92;
    this.model.position.y = this.baseY + bounce - duckDrop;

    // Banking & dynamic pitch
    this.model.rotation.z = -laneTilt * 0.22 + Math.cos(p) * 0.045 * (1 - jumpBlend);
    this.model.rotation.y = Math.PI - laneTilt * 0.14;
    this.model.rotation.x = jumpBlend * 0.10 - duckBlend * 0.08;

    // Milestone roar: chest up, head thrown back and turned toward the camera, shaking
    const roar = this.roarPose;
    const roarShake = Math.sin(p * 3.3) * 0.07 * roar;
    const roarTurn = ROAR_TURN * roar + roarShake;

    // Predatory forward sprint lean + rhythmic spine bob
    const sprintLean = 0.22 + duckBlend * 0.44 - jumpBlend * 0.16;
    const stepBob = Math.sin(p * 2) * 0.065 * (1 - jumpBlend);
    const hipYaw = Math.cos(p) * 0.085 * (1 - jumpBlend);

    this._rotBone('Spine', sprintLean + stepBob - roar * 0.34, hipYaw);
    this._rotBone('Spine1', 0.08 + duckBlend * 0.14 + stepBob * 0.5 - roar * 0.12, hipYaw * 0.5);
    this._rotBone('Spine2', 0.06 + duckBlend * 0.12 - roar * 0.10, -hipYaw * 0.3);

    // Counter-bobbing neck & stabilized head
    this._rotBone('Neck', -0.10 - duckBlend * 0.18 - stepBob * 0.9 - roar * 0.20, -hipYaw * 0.65 + roarTurn * 0.4);
    this._rotBone('Neck1', -0.06 - duckBlend * 0.10 - stepBob * 0.5 - roar * 0.08, roarTurn * 0.3, ROAR_ROLL * roar * 0.35);
    this._rotBone('Neck2', -0.05 - duckBlend * 0.08, roarTurn * 0.3, ROAR_ROLL * roar * 0.35);
    this._rotBone('Head', -0.12 - duckBlend * 0.14 - stepBob * 0.6 - roar * 0.30, -hipYaw * 0.5 + roarTurn * 0.5, ROAR_ROLL * roar * 0.5);

    // Open roaring jaw during sprint (matching reference image!)
    const jawOpen = 0.34 + Math.max(0, Math.sin(p * 0.5)) * 0.12 + this.roarAmount * 0.28 + jumpBlend * 0.24 + roar * 0.6;
    this._rotBone('Jaw', jawOpen);

    // Tiny arms tucked and pumping counter to legs
    this._rotBone('LeftArm', 0.18 + sinR * 0.22);
    this._rotBone('RightArm', 0.18 + sinL * 0.22);

    // BIG, unmistakable alternating bipedal hind-leg stride!
    // Both LeftUpLeg and RightUpLeg share local -Z as world +X pitch axis:
    // Negative dz swings thigh FORWARD; positive dz drives thigh BACKWARD!
    const strideAmp = 0.78 * (1 - jumpBlend * 0.58);
    const jumpTuck = jumpBlend * 0.68;
    const duckFlex = duckBlend * 0.36;

    // Left leg: forward lift when sinL > 0, backward push-off when sinL < 0
    const lSwingForward = Math.max(0, sinL);
    const lPushBack = Math.max(0, -sinL);
    const lLift = Math.max(0, cosL); // peaks mid-swing to lift foot high off ground!
    const lHip = -sinL * strideAmp - jumpTuck - duckFlex;
    const lKnee = (lLift * 0.92 + lSwingForward * 0.35) * (1 - jumpBlend * 0.3) + jumpTuck * 0.95 + duckFlex * 0.75;
    const lAnkle = -(lLift * 0.68 + lPushBack * 0.42) - jumpTuck * 0.55 - duckFlex * 0.38;
    const lBall = lLift * 0.45 - lPushBack * 0.35;

    this._rotBone('LeftUpLeg', lHip);
    this._rotBone('LeftLeg', lKnee);
    this._rotBone('LeftFoot', lAnkle);
    this._rotBone('LeftBall', lBall);

    // Right leg: 180 degrees out of phase (sinR = -sinL) — true alternating sprint!
    const rSwingForward = Math.max(0, sinR);
    const rPushBack = Math.max(0, -sinR);
    const rLift = Math.max(0, cosR);
    const rHip = -sinR * strideAmp - jumpTuck - duckFlex;
    const rKnee = (rLift * 0.92 + rSwingForward * 0.35) * (1 - jumpBlend * 0.3) + jumpTuck * 0.95 + duckFlex * 0.75;
    const rAnkle = -(rLift * 0.68 + rPushBack * 0.42) - jumpTuck * 0.55 - duckFlex * 0.38;
    const rBall = rLift * 0.45 - rPushBack * 0.35;

    this._rotBone('RightUpLeg', rHip);
    this._rotBone('RightLeg', rKnee);
    this._rotBone('RightFoot', rAnkle);
    this._rotBone('RightBall', rBall);

    // Counter-balancing 8-bone sinusoidal tail whip
    for (let i = 1; i <= 8; i++) {
      const key = 'Tail0' + i;
      const waveY = Math.sin(p - i * 0.46) * (0.065 + i * 0.016);
      const waveZ = Math.sin(p * 2 - i * 0.48) * 0.042 - (i === 1 ? duckBlend * 0.30 : 0);
      this._rotBone(key, waveZ, waveY);
    }
  }

  update(dt, state, worldSpeed, laneTilt = 0, onFootstep = null) {
    if (!this.model) return;

    this.roarAmount = Math.max(0, this.roarAmount - dt * 2.2);

    const targetDuck = state === 'duck' ? 1 : 0;
    const targetJump = state === 'jump' ? 1 : 0;
    this.duckBlend += (targetDuck - this.duckBlend) * Math.min(1, dt * 14);
    this.jumpBlend += (targetJump - this.jumpBlend) * Math.min(1, dt * 12);

    if (state === 'gameover') {
      this.crashTime += dt;
      const t = Math.min(1, this.crashTime * 2.4);
      const shake = Math.sin(this.crashTime * 18) * Math.exp(-this.crashTime * 3.0) * 0.14;
      this.model.rotation.z = laneTilt * 0.3 + shake;
      this.model.rotation.x = -t * 0.16;
      this._rotBone('Spine', -0.22 * t, shake * 0.5);
      this._rotBone('Spine1', -0.14 * t);
      this._rotBone('Neck', -0.24 * t, shake);
      this._rotBone('Head', -0.20 * t);
      this._rotBone('Jaw', 0.48 * (1 - t * 0.25));
      this._rotBone('LeftUpLeg', 0.35 * t);
      this._rotBone('RightUpLeg', -0.35 * t);
      return;
    }

    if (state === 'idle') {
      this.runPhase += dt * 2.2;
      const breath = Math.sin(this.runPhase);
      const look = Math.sin(this.runPhase * 0.45) * 0.16;
      this.model.position.y = this.baseY;
      this.model.rotation.set(0, Math.PI, 0);

      this._rotBone('Spine', -0.05 + breath * 0.03);
      this._rotBone('Spine1', breath * 0.02);
      this._rotBone('Spine2', breath * 0.02);
      this._rotBone('Neck', 0.06 + breath * 0.03, look);
      this._rotBone('Neck1', 0.02, look * 0.5);
      this._rotBone('Head', -0.04, look * 0.6);
      this._rotBone('Jaw', 0.26 + Math.max(0, breath) * 0.14);

      this._rotBone('LeftUpLeg', 0.0);
      this._rotBone('LeftLeg', 0.0);
      this._rotBone('LeftFoot', 0.0);
      this._rotBone('LeftBall', 0.0);
      this._rotBone('RightUpLeg', 0.0);
      this._rotBone('RightLeg', 0.0);
      this._rotBone('RightFoot', 0.0);
      this._rotBone('RightBall', 0.0);

      for (let i = 1; i <= 8; i++) {
        this._rotBone('Tail0' + i, Math.sin(this.runPhase - i * 0.4) * 0.03, Math.sin(this.runPhase * 0.7 - i * 0.45) * 0.07);
      }
      return;
    }

    // Speed has no upper limit, but legs faster than this (about 5x) just flicker
    const strideFreq = Math.min(24, 7.4 + (worldSpeed - 17.5) * 0.24);
    const prevPhase = this.runPhase;
    this.runPhase += dt * strideFreq * (1 - this.jumpBlend * 0.55);

    // Sync footstep dust + camera micro-shake + thud to exact foot plant moments (phase = PI/2 and 3PI/2)
    if (state === 'run' || state === 'duck') {
      const plantNow = Math.floor((this.runPhase + Math.PI * 0.5) / Math.PI);
      const plantPrev = Math.floor((prevPhase + Math.PI * 0.5) / Math.PI);
      if (plantNow !== plantPrev && onFootstep) {
        onFootstep(plantNow % 2 === 0 ? -1 : 1);
      }
    }

    // A milestone reached mid-jump or mid-duck waits, and joins the roar partway on landing
    if (this.roarTime >= 0) {
      this.roarTime += dt;
      if (state === 'run') this.roarShown = true;
      if (this.roarTime > ROAR_POSE_SECONDS || (this.roarShown && state !== 'run')) this.roarTime = -1;
    }
    const roarTarget = this.roarTime >= 0 && state === 'run' ? roarEnvelope(this.roarTime) : 0;
    this.roarPose += (roarTarget - this.roarPose) * Math.min(1, dt * 16);

    this.applyRunPose(this.runPhase, this.duckBlend, this.jumpBlend, laneTilt);
  }
}

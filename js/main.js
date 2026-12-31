import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { RGBELoader } from 'three/addons/RGBELoader.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SoundEngine } from './audio.js';
import { DustSystem } from './particles.js';
import { createSaguaro, createCactusCluster, createRockCluster, createPterosaur, createShadowDisc, animatePterosaur } from './props.js';
import { TRexController } from './trex.js';
import { DesertEnvironment } from './environment.js';
import { Disasters } from './disasters.js';
import { Finale, paintTitleGlow } from './finale.js';
import { Leaderboard } from './leaderboard.js';
import { AutoQuality } from './autoquality.js';

const STORAGE_HI_KEY = 'dino_run_3d_hi_score_v1';
const LANES = [-3.2, 0, 3.2];
const BASE_SPEED = 17.5;
const GRAVITY = -38.0;
const JUMP_VEL = 17.2;
const FAST_FALL_GRAVITY = -92.0;
const MAX_START_DISTANCE = 99999;
const BLOOM = 0.18;
const HEAT_SHIMMER = 0.0012;
const ROAR_SECONDS = 3.0; // milestones closer together than this share one roar
const MAX_STEP = 0.05; // the longest stretch of game time worked out in one go

// Graphics levels, best first. HIGH is the first and LOW the third; AUTO moves between them on its own
const LEVELS = [
  { sharpness: 2, postFX: true, shadows: true },
  { sharpness: 1.5, postFX: false, shadows: true },
  { sharpness: 1, postFX: false, shadows: false },
  { sharpness: 0.7, postFX: false, shadows: false },
];
const LOW_LEVEL = 2;

const { lerp } = THREE.MathUtils;
const isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || window.matchMedia('(pointer: coarse)').matches;
const isMobile = isTouchDevice || window.innerWidth < 768;

// Custom Arizona Desert Grade + Subtle Vignette + Distant Horizon Heat Shimmer
const DesertGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uHeatStrength: { value: HEAT_SHIMMER },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uHeatStrength;
    varying vec2 vUv;
    void main() {
      vec2 uv = vUv;
      // Subtle desert heat shimmer band near the distant horizon (y ~ 0.44..0.60)
      float band = exp(-pow((uv.y - 0.52) / 0.09, 2.0));
      uv.x += sin(uv.y * 95.0 + uTime * 5.5) * uHeatStrength * band;

      vec4 tex = texture2D(tDiffuse, uv);
      vec3 col = tex.rgb;

      // Subtle warm Arizona desert grade (richer sunlit highlights, slight filmic contrast)
      col *= vec3(1.035, 1.005, 0.965);
      vec3 base = min(col, 1.0); // the curve turns negative on very bright fire and lightning
      col += (base * base * (3.0 - 2.0 * base) - base) * 0.14;

      // Soft cinematic vignette
      vec2 d = vUv - 0.5;
      float vig = 1.0 - dot(d, d) * 0.42;
      col *= clamp(vig, 0.72, 1.0);

      gl_FragColor = vec4(col, tex.a);
    }
  `,
};

// DOM refs
const canvas = document.getElementById('game-canvas');
const loadingScreen = document.getElementById('loading-screen');
const loadingStatus = document.getElementById('loading-status');
const hud = document.getElementById('hud');
const todPill = document.getElementById('tod-pill');
const fpsPill = document.getElementById('fps-pill');
const scoreVal = document.getElementById('score-val');
const hiScoreVal = document.getElementById('hi-score-val');
const milestoneToast = document.getElementById('milestone-toast');
const startScreen = document.getElementById('start-screen');
const startHi = document.getElementById('start-hi');
const startHiVal = document.getElementById('start-hi-val');
const pauseScreen = document.getElementById('pause-screen');
const gameoverScreen = document.getElementById('gameover-screen');
const gameoverTitle = gameoverScreen.querySelector('.gameover-title');
const finalScoreEl = document.getElementById('final-score');
const finalHiEl = document.getElementById('final-hi');
const finalSpeedEl = document.getElementById('final-speed');
const newRecordBadge = document.getElementById('new-record-badge');
const touchBar = document.getElementById('touch-bar');
const startAtInputs = document.querySelectorAll('.start-at-input');
const startAtNotes = document.querySelectorAll('.start-at-note');

const btnStart = document.getElementById('btn-start');
const btnRestart = document.getElementById('btn-restart');
const btnPause = document.getElementById('btn-pause');
const btnResume = document.getElementById('btn-resume');
const btnPauseRestart = document.getElementById('btn-pause-restart');
const btnSound = document.getElementById('btn-sound');
const btnQuality = document.getElementById('btn-quality');
const touchDuck = document.getElementById('touch-duck');
const touchJump = document.getElementById('touch-jump');

// Three.js Renderer
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: !isMobile,
  powerPreference: 'high-performance',
});
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.2, 440);

// Post-processing pipeline (auto-off on LOW quality or if FPS dips on mobile!)
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)),
  BLOOM, // gentle bloom on sun highlights
  0.45,
  0.86
);
const gradePass = new ShaderPass(DesertGradeShader);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(gradePass);
composer.addPass(outputPass);

// Core subsystems
const sound = new SoundEngine();
const dust = new DustSystem(scene, isMobile ? 70 : 120, isMobile ? 100 : 180);
const env = new DesertEnvironment(scene, renderer, isMobile);
const disasters = new Disasters({ scene, camera, renderer, env, sound, isMobile });
const finale = new Finale({ sound, veil: document.getElementById('finale-veil'), isMobile });
const trex = new TRexController();
const leaderboard = new Leaderboard({ autofocus: !isTouchDevice });

let gameState = 'loading'; // then start, playing, paused, gameover
let qualityMode = 'AUTO'; // AUTO | HIGH | LOW
let usePostFX = false;
const autoQuality = new AutoQuality({
  start: isMobile ? 1 : 0,
  low: LOW_LEVEL,
  lowest: LEVELS.length - 1,
  enough: isMobile ? 45 : 27,
  remember: isMobile,
  onChange: () => applyQuality(),
});

// Stand-ins for the real shadows on the levels without them
const trexShadow = createShadowDisc(3.4, 7);
trexShadow.position.set(0, 0.04, 0.4);
scene.add(trexShadow);
const shadowDiscs = [trexShadow];

function currentLevel() {
  return qualityMode === 'HIGH' ? 0 : qualityMode === 'LOW' ? LOW_LEVEL : autoQuality.level;
}

async function applyQuality() {
  const level = currentLevel();
  const { sharpness, postFX, shadows } = LEVELS[level];
  const pr = Math.min(window.devicePixelRatio || 1, sharpness);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (postFX) {
    composer.setPixelRatio(pr);
    composer.setSize(window.innerWidth, window.innerHeight);
    bloomPass.resolution.set(Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2));
  }
  disasters.setLite(level >= LOW_LEVEL);
  finale.setLite(level >= LOW_LEVEL);
  btnQuality.textContent = qualityMode === 'AUTO' && level >= LOW_LEVEL ? 'AUTO LOW' : qualityMode;

  if (gameState !== 'loading' && (postFX !== usePostFX || shadows !== env.sunLight.castShadow)) {
    await buildShaders(postFX, shadows);
    if (level !== currentLevel()) return; // changed again in the meantime
  }
  usePostFX = postFX;
  env.sunLight.castShadow = shadows;
  for (const disc of shadowDiscs) disc.visible = !shadows;
  autoQuality.rest(performance.now(), 700);
}

// Other shadow or post-processing settings need other shaders. Building them takes a phone seconds, so it happens
// in the background while the game carries on with the old ones.
async function buildShaders(postFX, shadows) {
  const { sunLight } = env;
  const before = sunLight.castShadow;
  const programs = [];
  renderer.setRenderTarget(postFX ? composer.renderTarget1 : null); // shaders for the screen and for post-processing differ
  sunLight.castShadow = shadows;
  for (const view of [{ scene, camera }, finale]) {
    for (const material of renderer.compile(view.scene, view.camera)) programs.push(renderer.properties.get(material).currentProgram);
  }
  sunLight.castShadow = before;
  renderer.setRenderTarget(null);
  while (!programs.every((program) => program.isReady())) {
    autoQuality.rest(performance.now(), 700);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// Obstacle Pool (zero GC allocations during gameplay)
const obstaclePools = { saguaro: [], cluster: [], rock: [], ptero: [] };
const activeObstacles = [];

function addShadowDisc(mesh, size) {
  const disc = createShadowDisc(size, size);
  disc.position.y = 0.05;
  disc.visible = !env.sunLight.castShadow;
  mesh.add(disc);
  shadowDiscs.push(disc);
}

function buildObstaclePools(rockPrototypes) {
  for (let i = 0; i < 10; i++) {
    const mesh = createSaguaro(2.25, true, i % 2 === 0 ? 2 : 1);
    addShadowDisc(mesh, 2);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.saguaro.push({
      type: 'saguaro', mesh, active: false, lane: 1,
      hw: 0.52, hd: 0.52, yMin: 0, yMax: 2.15, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 8; i++) {
    const mesh = createCactusCluster(0.92);
    addShadowDisc(mesh, 3.2);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.cluster.push({
      type: 'cluster', mesh, active: false, lane: 1,
      hw: 0.85, hd: 0.62, yMin: 0, yMax: 1.9, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 10; i++) {
    const mesh = createRockCluster(rockPrototypes, 0.92);
    addShadowDisc(mesh, 4);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.rock.push({
      type: 'rock', mesh, active: false, lane: 1,
      hw: 0.82, hd: 0.72, yMin: 0, yMax: 1.4, speedMult: 1.0,
    });
  }
  for (let i = 0; i < 6; i++) {
    const mesh = createPterosaur(0.95, true);
    mesh.visible = false;
    scene.add(mesh);
    obstaclePools.ptero.push({
      type: 'ptero', mesh, active: false, lane: 1,
      hw: 1.15, hd: 0.85, yMin: 1.88, yMax: 2.95, speedMult: 1.18,
    });
  }
}

function acquireObstacle(type) {
  const pool = obstaclePools[type];
  for (let i = 0; i < pool.length; i++) {
    if (!pool[i].active) {
      pool[i].active = true;
      pool[i].mesh.visible = true;
      activeObstacles.push(pool[i]);
      return pool[i];
    }
  }
  return null;
}

function clearObstacles() {
  for (let i = activeObstacles.length - 1; i >= 0; i--) {
    const o = activeObstacles[i];
    o.active = false;
    o.mesh.visible = false;
  }
  activeObstacles.length = 0;
}

// Game state
let distance = 0;
let startDistance = 0; // chosen in the menus, used by the next run
let runStartDistance = 0; // where the current run began
let highScore = 0;
try { highScore = parseInt(localStorage.getItem(STORAGE_HI_KEY) || '0', 10) || 0; } catch {}
let worldSpeed = BASE_SPEED;
let maxSpeedMult = 1.0;
let nextMilestone = 100;
let toastTimer = 0;

// Player physics
let targetLane = 1;
let playerX = 0;
let playerY = 0;
let playerVy = 0;
let isJumping = false;
let jumpBuffered = false;
let duckHeldKey = false;
let duckHeldTouch = false;
let duckSwipeTimer = 0;
let laneTilt = 0;
let spawnTimer = 1.4;
let camShake = 0;
let stepShake = 0;
let roarAge = Infinity; // seconds since the last milestone roar began
let introAngle = 0;
let elapsed = 0;
let strideCheckMode = false;

const _camTarget = new THREE.Vector3();
const _crashCam = new THREE.Vector3(); // where the camera was when the run ended
const _camLook = new THREE.Vector3();

let fpsFrames = 0;
let fpsAccum = 0;
let currentFps = 60;

function isDucking() {
  return !isJumping && (duckHeldKey || duckHeldTouch || duckSwipeTimer > 0);
}

function formatScore(n) {
  return String(Math.floor(n)).padStart(5, '0');
}

// The ranking server knows this curve too: change it in leaderboard/worker.js as well
function speedAt(meters) {
  return BASE_SPEED + meters * 0.0115;
}

function milestoneAfter(m) {
  return m + (m < 500 ? 100 : 250);
}

// The start and game over screens each have a field; keep them showing the same value
function setStartDistance(text, source = null) {
  const digits = text.replace(/\D/g, '');
  startDistance = Math.min(MAX_START_DISTANCE, parseInt(digits, 10) || 0);
  for (const input of startAtInputs) input.value = input === source ? digits : String(startDistance);
  for (const note of startAtNotes) note.classList.toggle('hidden', startDistance === 0);
}

function updateHighScoreUI() {
  hiScoreVal.textContent = formatScore(highScore);
  if (highScore > 0) {
    startHi.classList.remove('hidden');
    startHiVal.textContent = Math.floor(highScore).toString();
  }
}

function showToast(text) {
  milestoneToast.textContent = text;
  milestoneToast.classList.remove('hidden');
  toastTimer = 2.0;
}

function spawnWave() {
  const z = -98;
  const roll = Math.random();

  if (distance > 80 && roll < 0.27) {
    const lanesToUse = Math.random() < 0.45 ? [0, 1, 2] : [targetLane, (targetLane + 1) % 3];
    for (const ln of lanesToUse) {
      const o = acquireObstacle('ptero');
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 2.38, z - (ln === targetLane ? 0 : Math.random() * 4));
      }
    }
    return;
  }

  const types = ['saguaro', 'cluster', 'rock'];
  const pattern = Math.random();
  if (pattern < 0.42) {
    const t = types[Math.floor(Math.random() * types.length)];
    const o = acquireObstacle(t);
    if (o) {
      o.lane = targetLane;
      o.mesh.position.set(LANES[targetLane], 0, z);
      o.mesh.rotation.y = Math.random() * Math.PI * 2;
    }
  } else if (pattern < 0.78) {
    const openLane = Math.floor(Math.random() * 3);
    for (let ln = 0; ln < 3; ln++) {
      if (ln === openLane) continue;
      const t = types[Math.floor(Math.random() * types.length)];
      const o = acquireObstacle(t);
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 0, z + (Math.random() - 0.5) * 1.2);
        o.mesh.rotation.y = Math.random() * Math.PI * 2;
      }
    }
  } else {
    const t = Math.random() < 0.5 ? 'rock' : 'cluster';
    for (let ln = 0; ln < 3; ln++) {
      const o = acquireObstacle(t);
      if (o) {
        o.lane = ln;
        o.mesh.position.set(LANES[ln], 0, z);
        o.mesh.rotation.y = Math.random() * Math.PI * 2;
      }
    }
  }
}

function triggerJump(isKeyRepeat = false) {
  if (gameState !== 'playing') return;
  sound.unlock();
  if (isJumping) {
    // Save a mid-air press for the landing frame. Auto-repeat from holding the key isn't a new press.
    if (!isKeyRepeat) jumpBuffered = true;
    return;
  }
  jumpBuffered = false;
  isJumping = true;
  playerVy = JUMP_VEL;
  duckSwipeTimer = 0;
  trex.triggerRoar(0.85);
  sound.playJump();
  dust.emitBurst(playerX, 0, 0, worldSpeed);
}

function triggerDuckPulse() {
  if (gameState !== 'playing') return;
  sound.unlock();
  if (isJumping) playerVy = Math.min(playerVy, -14);
  else {
    duckSwipeTimer = 0.68;
    sound.playDuck();
  }
}

function shiftLane(dir) {
  if (gameState !== 'playing') return;
  sound.unlock();
  const next = Math.max(0, Math.min(2, targetLane + dir));
  if (next !== targetLane) targetLane = next;
}

function startGame() {
  sound.unlock();
  strideCheckMode = false;
  clearObstacles();
  dust.reset();
  trex.reset();

  for (const input of startAtInputs) input.blur();

  gameState = 'playing';
  runStartDistance = startDistance;
  leaderboard.startRun(runStartDistance === 0);
  distance = startDistance;
  worldSpeed = speedAt(distance);
  maxSpeedMult = worldSpeed / BASE_SPEED;
  nextMilestone = 100;
  while (nextMilestone <= distance) nextMilestone = milestoneAfter(nextMilestone);
  targetLane = 1;
  playerX = 0;
  playerY = 0;
  playerVy = 0;
  isJumping = false;
  jumpBuffered = false;
  duckHeldKey = false;
  duckHeldTouch = false;
  duckSwipeTimer = 0;
  laneTilt = 0;
  spawnTimer = 1.25;
  camShake = 0;
  stepShake = 0;

  trex.root.position.set(0, 0, 0);
  const todName = env.updateTimeOfDay(distance, dust);
  disasters.reset();
  if (finale.active) {
    finale.stop();
    document.body.classList.remove('finale');
    camera.position.set(3.65, 2.75, 7.5); // back from space
  }

  startScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameoverScreen.classList.add('hidden');
  hud.classList.remove('hidden');
  if (isTouchDevice) touchBar.classList.remove('hidden');
  scoreVal.textContent = formatScore(distance);
  todPill.textContent = `${todName} · ${maxSpeedMult.toFixed(1)}×`;
}

function triggerGameOver() {
  gameState = 'gameover';
  camShake = 0.6;
  sound.playCrash();
  dust.emitBurst(playerX, 0, 0, worldSpeed * 0.4);

  const finalDist = Math.floor(distance);
  let isNewRecord = false;
  // Only runs from 0 m count, otherwise a late start would be an instant record
  if (runStartDistance === 0 && finalDist > highScore) {
    highScore = finalDist;
    isNewRecord = true;
    try { localStorage.setItem(STORAGE_HI_KEY, String(highScore)); } catch {}
  }
  updateHighScoreUI();
  leaderboard.endRun(finalDist);

  finalScoreEl.textContent = String(finalDist);
  finalHiEl.textContent = String(Math.floor(highScore));
  finalSpeedEl.textContent = maxSpeedMult.toFixed(1);
  newRecordBadge.classList.toggle('hidden', !isNewRecord);

  touchBar.classList.add('hidden');
  milestoneToast.classList.add('hidden');
  document.body.classList.add('finale');
  _crashCam.copy(camera.position);
  finale.start(`#${env.fog.color.getHexString()}`); // the game over screen appears once the Earth has exploded
}

// Space or a tap during the finale skips ahead to the explosion; after that it starts a new run
function advanceGameOver() {
  if (finale.time < 0.8) return; // a late, panicked jump press isn't a request to skip
  if (!finale.exploded) finale.skip();
  else if (finale.titleReady && leaderboard.asking) leaderboard.focusEntry(); // don't lose a ranked run to a stray key
  else if (finale.titleReady) startGame();
}

function togglePause() {
  if (gameState === 'playing') {
    gameState = 'paused';
    sound.setRain(0); // picks up again on the next running frame
    pauseScreen.classList.remove('hidden');
    touchBar.classList.add('hidden');
  } else if (gameState === 'paused') {
    gameState = 'playing';
    pauseScreen.classList.add('hidden');
    if (isTouchDevice) touchBar.classList.remove('hidden');
  }
}

// Keyboard input
window.addEventListener('keydown', (e) => {
  if (leaderboard.boardOpen) {
    if (['Escape', 'Enter', ' '].includes(e.key)) { e.preventDefault(); leaderboard.closeBoard(); }
    return;
  }
  if (e.target.id === 'rank-name') return;
  // While typing a start distance, keys belong to the field; Enter or Space starts the run
  if (e.target instanceof HTMLInputElement) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      startGame();
    }
    return;
  }
  if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
    e.preventDefault();
    if (gameState === 'start') startGame();
    else if (gameState === 'gameover' && !e.repeat) advanceGameOver();
    else if (gameState === 'playing') triggerJump(e.repeat);
  } else if (e.code === 'ArrowDown' || e.code === 'KeyS') {
    e.preventDefault();
    if (!duckHeldKey && gameState === 'playing') {
      if (isJumping) playerVy = Math.min(playerVy, -14);
      else sound.playDuck();
    }
    duckHeldKey = true;
  } else if (e.code === 'ArrowLeft' || e.code === 'KeyA') {
    e.preventDefault(); shiftLane(-1);
  } else if (e.code === 'ArrowRight' || e.code === 'KeyD') {
    e.preventDefault(); shiftLane(1);
  } else if (e.code === 'KeyP' || e.code === 'Escape') {
    if (gameState === 'playing' || gameState === 'paused') togglePause();
  } else if (e.code === 'KeyR' && gameState === 'gameover') {
    startGame();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ArrowDown' || e.code === 'KeyS') duckHeldKey = false;
});

// Touch gestures
let touchStartX = 0, touchStartY = 0, touchHandled = false;
canvas.addEventListener('touchstart', (e) => {
  if (e.touches.length === 0) return;
  sound.unlock();
  touchStartX = e.touches[0].clientX;
  touchStartY = e.touches[0].clientY;
  touchHandled = false;
}, { passive: true });

canvas.addEventListener('touchmove', (e) => {
  if (touchHandled || e.touches.length === 0 || gameState !== 'playing') return;
  const dx = e.touches[0].clientX - touchStartX;
  const dy = e.touches[0].clientY - touchStartY;
  const absX = Math.abs(dx), absY = Math.abs(dy);
  if (Math.max(absX, absY) > 28) {
    touchHandled = true;
    if (absX > absY) shiftLane(dx > 0 ? 1 : -1);
    else if (dy > 0) triggerDuckPulse();
    else triggerJump();
  }
}, { passive: true });

canvas.addEventListener('touchend', () => {
  if (!touchHandled && gameState === 'playing') triggerJump();
}, { passive: true });

canvas.addEventListener('click', () => {
  if (gameState === 'gameover') advanceGameOver();
});

touchJump.addEventListener('pointerdown', (e) => { e.preventDefault(); triggerJump(); });
touchDuck.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  duckHeldTouch = true;
  if (isJumping) playerVy = Math.min(playerVy, -14);
  else sound.playDuck();
});
touchDuck.addEventListener('pointerup', () => { duckHeldTouch = false; });
touchDuck.addEventListener('pointercancel', () => { duckHeldTouch = false; });
touchDuck.addEventListener('pointerleave', () => { duckHeldTouch = false; });

btnStart.addEventListener('click', startGame);
btnRestart.addEventListener('click', startGame);
btnPause.addEventListener('click', togglePause);
btnResume.addEventListener('click', togglePause);
btnPauseRestart.addEventListener('click', startGame);

for (const input of startAtInputs) {
  input.addEventListener('focus', () => input.select());
  input.addEventListener('input', () => setStartDistance(input.value, input));
  input.addEventListener('blur', () => setStartDistance(input.value));
}

btnSound.addEventListener('click', () => {
  sound.unlock();
  sound.setMuted(!sound.muted);
  btnSound.textContent = sound.muted ? '🔇' : '🔊';
});

btnQuality.addEventListener('click', () => {
  qualityMode = qualityMode === 'AUTO' ? 'HIGH' : qualityMode === 'HIGH' ? 'LOW' : 'AUTO';
  if (qualityMode === 'AUTO') autoQuality.reset();
  applyQuality();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) sound.setRain(0); // frames stop in a background tab, so the rain would never end
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyQuality();
  paintTitleGlow(gameoverTitle);
});

// time: seconds on any steady clock. strength: 1 is a full roar.
function shakeCamera(time, strength) {
  if (strength <= 0.001) return;
  camera.rotateX((Math.sin(time * 83) + Math.sin(time * 127)) * 0.0035 * strength);
  camera.rotateZ((Math.sin(time * 71) + Math.sin(time * 109)) * 0.003 * strength);
}

function renderFrame() {
  const { inSpace } = finale;
  const shownScene = inSpace ? finale.scene : scene;
  const shownCamera = inSpace ? finale.camera : camera;
  if (usePostFX) {
    renderPass.scene = shownScene;
    renderPass.camera = shownCamera;
    bloomPass.strength = inSpace ? finale.bloom : BLOOM;
    gradePass.uniforms.uHeatStrength.value = inSpace ? 0 : HEAT_SHIMMER;
    gradePass.uniforms.uTime.value = elapsed;
    composer.render();
  } else {
    renderer.render(shownScene, shownCamera);
  }
}

let lastTime = performance.now();
let usualFrame = 1 / 60; // seconds per frame lately
let watchedState = '';

function tick(now) {
  requestAnimationFrame(tick);
  const real = Math.max(0, (now - lastTime) / 1000);
  lastTime = now;

  fpsFrames++;
  fpsAccum += real;
  if (fpsAccum >= 0.5) {
    currentFps = Math.round(fpsFrames / fpsAccum);
    fpsFrames = 0;
    fpsAccum = 0;
    fpsPill.textContent = `${currentFps} FPS`;
    fpsPill.classList.remove('hidden');
  }

  if (gameState !== watchedState) autoQuality.rest(now, 1200); // changing screens is always a little bumpy
  watchedState = gameState;
  if (qualityMode === 'AUTO' && (gameState === 'start' || gameState === 'playing')) autoQuality.frame(now);

  // A slow device draws few frames, but the game still has to run at full speed, so each frame covers more time.
  // After a one-off hitch the game waits instead: jumping ahead would run the player into things.
  usualFrame += (Math.min(real, 0.25) - usualFrame) * 0.1;
  const time = Math.min(real, THREE.MathUtils.clamp(usualFrame * 1.5, MAX_STEP, MAX_STEP * 3));
  const steps = Math.max(1, Math.ceil(time / MAX_STEP));
  elapsed += time;
  if (!strideCheckMode) for (let i = 0; i < steps; i++) update(time / steps);
  renderFrame();
}

function update(dt) {
  roarAge += dt;

  if (toastTimer > 0) {
    toastTimer -= dt;
    if (toastTimer <= 0) milestoneToast.classList.add('hidden');
  }

  if (gameState === 'start') {
    introAngle += dt * 0.22;
    env.update(dt, 0);
    trex.update(dt, 'idle', 0, 0, null);
    dust.update(dt);

    const cx = Math.sin(introAngle) * 3.4 + 3.6;
    const cz = Math.cos(introAngle) * 1.8 - 5.4;
    camera.fov = 48;
    camera.updateProjectionMatrix();
    camera.position.set(cx, 2.35, cz);
    camera.lookAt(0, 1.85, 0.2);
    return;
  }

  if (gameState === 'paused') return;

  if (gameState === 'playing') {
    worldSpeed = speedAt(distance);
    const speedMult = worldSpeed / BASE_SPEED;
    if (speedMult > maxSpeedMult) maxSpeedMult = speedMult;

    distance += worldSpeed * dt * 0.65;
    scoreVal.textContent = formatScore(distance);

    const todName = env.updateTimeOfDay(distance, dust);
    const todText = `${todName} · ${speedMult.toFixed(1)}×`;
    if (todPill.textContent !== todText) todPill.textContent = todText;
    disasters.update(dt, worldSpeed, distance, true);

    if (distance >= nextMilestone) {
      if (roarAge >= ROAR_SECONDS) {
        roarAge = 0;
        sound.playRoar();
        trex.startRoar();
      }
      showToast(`${nextMilestone} m!`);
      nextMilestone = milestoneAfter(nextMilestone);
    }

    const prevX = playerX;
    const prevY = playerY;
    const targetX = LANES[targetLane];
    const dx = targetX - playerX;
    playerX += dx * Math.min(1, dt * 13);
    laneTilt += (THREE.MathUtils.clamp(dx * 0.45, -1, 1) - laneTilt) * Math.min(1, dt * 10);

    if (isJumping) {
      const g = (duckHeldKey || duckHeldTouch) ? FAST_FALL_GRAVITY : GRAVITY;
      playerVy += g * dt;
      playerY += playerVy * dt;
      if (playerY <= 0) {
        playerY = 0;
        playerVy = 0;
        isJumping = false;
        stepShake = 0.22;
        sound.playLanding();
        if (jumpBuffered) triggerJump();
        else dust.emitBurst(playerX, 0, 0, worldSpeed);
      }
    }

    if (duckSwipeTimer > 0) duckSwipeTimer -= dt;
    trex.root.position.set(playerX, playerY, 0);
    trexShadow.position.x = playerX;
    trexShadow.scale.setScalar(1 / (1 + playerY * 0.25));

    const animState = isJumping ? 'jump' : (isDucking() ? 'duck' : 'run');
    trex.update(dt, animState, worldSpeed, laneTilt, (side) => {
      stepShake = Math.max(stepShake, 0.075);
      sound.playStep(side);
      dust.emitFootstep(playerX + side * 0.48, 0, 0.35, worldSpeed, 1.05);
    });

    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnWave();
      const minGap = Math.max(0.68, 1.55 - (worldSpeed - BASE_SPEED) * 0.032);
      spawnTimer = minGap + Math.random() * 0.65;
    }

    const pHeight = isDucking() ? 1.58 : 2.82;
    const pMinZ = -0.92;
    const pMaxZ = 0.85;

    for (let i = activeObstacles.length - 1; i >= 0; i--) {
      const o = activeObstacles[i];
      const move = worldSpeed * o.speedMult * dt;
      o.mesh.position.z += move;
      if (o.type === 'ptero') animatePterosaur(o.mesh, dt, 0);

      const ox = o.mesh.position.x;
      const oz = o.mesh.position.z;

      // At high speed an obstacle can jump right past the player in one frame, so check
      // along the way in steps of at most 1 m, not just where it ends up
      const steps = Math.max(1, Math.ceil(move));
      let hit = false;
      for (let s = 1; s <= steps && !hit; s++) {
        const k = s / steps;
        const z = oz - move * (1 - k);
        const px = prevX + (playerX - prevX) * k;
        const py = prevY + (playerY - prevY) * k;
        hit = px + 0.66 > ox - o.hw && px - 0.66 < ox + o.hw &&
          pMaxZ > z - o.hd && pMinZ < z + o.hd &&
          py + pHeight > o.yMin && py + 0.14 < o.yMax;
      }
      if (hit) {
        triggerGameOver();
        break;
      }

      if (oz > 18) {
        o.active = false;
        o.mesh.visible = false;
        activeObstacles.splice(i, 1);
      }
    }

    env.update(dt, worldSpeed);
    dust.update(dt);

    // Heroic lower, closer 3/4 chase camera (T. rex bigger in frame, open jaw & legs clearly visible, track readable!)
    const isPortrait = window.innerHeight > window.innerWidth;
    const camDist = isPortrait ? 11.4 : 7.5;
    const camHeight = (isPortrait ? 3.9 : 2.75) + playerY * 0.28 - (isDucking() ? 0.35 : 0);
    // An upright phone only sees a narrow strip, so there the camera follows the T. rex across the lanes more closely
    const camX = isPortrait ? playerX * 0.75 + 1.8 : playerX * 0.58 + 3.65;
    const lookX = isPortrait ? playerX * 0.5 - 0.35 : playerX * 0.32;

    // Speed-linked FOV kick + subtle footfall micro-shake
    const targetFov = (isPortrait ? 60 : 50) + Math.min(7.5, (speedMult - 1.0) * 6.5);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6);
      camera.updateProjectionMatrix();
    }

    stepShake = Math.max(0, stepShake - dt * 0.9);
    const sx = stepShake > 0 ? (Math.random() - 0.5) * stepShake * 0.35 : 0;
    const sy = stepShake > 0 ? (Math.random() - 0.5) * stepShake * 0.45 : 0;

    _camTarget.set(camX + sx, camHeight + sy, camDist);
    camera.position.lerp(_camTarget, Math.min(1, dt * 8.0));
    _camLook.set(lookX, 1.85 + playerY * 0.24, -7.2);
    camera.lookAt(_camLook);

    // The roar rattles the view for as long as it's loud
    shakeCamera(roarAge, THREE.MathUtils.smoothstep(roarAge, 0, 0.6) * (1 - THREE.MathUtils.smoothstep(roarAge, 1.3, 2.3)));
    shakeCamera(elapsed, disasters.shake * 1.4);
  } else if (gameState === 'gameover') {
    finale.update(dt);
    if (finale.titleReady && gameoverScreen.classList.contains('hidden')) {
      gameoverScreen.classList.remove('hidden');
      leaderboard.shown();
    }
    if (finale.inSpace) {
      sound.setRain(0);
      finale.frame(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
      return;
    }

    trex.update(dt, 'gameover', 0, laneTilt, null);
    env.updateTimeOfDay(distance, dust);
    disasters.update(dt, 0, distance, false);
    env.update(dt, 0);
    dust.update(dt);

    // Rocket straight up from the crash until the ground is lost in haze
    const climb = finale.climb ** 3;
    env.fog.density *= 1 + climb * 1.5;
    camera.position.lerpVectors(_crashCam, _camTarget.set(playerX, 170, -16), climb);
    camShake = Math.max(0, camShake - dt * 1.4);
    camera.position.x += (Math.random() - 0.5) * camShake * 0.5;
    camera.position.y += (Math.random() - 0.5) * camShake * 0.35;
    camera.lookAt(playerX * lerp(0.4, 1, climb), 1.7 * (1 - climb), lerp(-3.5, -20, climb));
    camera.rotateZ(climb * 0.6);
    shakeCamera(elapsed, disasters.shake);
  }
}

// Debug / verification hook
window.__DINO_DEBUG__ = {
  getState: () => ({
    gameState,
    distance: Math.floor(distance),
    highScore: Math.floor(highScore),
    worldSpeed: Number(worldSpeed.toFixed(2)),
    fps: currentFps,
    isJumping,
    isDucking: isDucking(),
    roarPose: Number(trex.roarPose.toFixed(2)),
    lane: targetLane,
    playerY: Number(playerY.toFixed(2)),
    activeObstacles: activeObstacles.length,
    todName: env.todName,
    boundBones: trex.boundCount,
    usePostFX,
    level: currentLevel(),
    shadows: env.sunLight.castShadow,
  }),
  startGame,
  triggerJump,
  setDuck: (v) => { duckHeldKey = !!v; },
  shiftLane,
  setDistance: (m) => { leaderboard.cancelRun(); distance = m; env.updateTimeOfDay(distance, dust); },
  spawnTestObstacle: (type, z = -12, lane = 1) => {
    leaderboard.cancelRun();
    const o = acquireObstacle(type);
    if (o) {
      o.lane = lane;
      o.mesh.position.set(LANES[lane], type === 'ptero' ? 2.38 : 0, z);
    }
    return !!o;
  },
  clearObstacles: () => { leaderboard.cancelRun(); clearObstacles(); },
  disasters,
  finale,
  renderer,
  scene,
  // Deterministic close-up side-3/4 stride contact sheet helper
  setStrideFrame: (phase) => {
    strideCheckMode = true;
    startScreen.classList.add('hidden');
    hud.classList.add('hidden');
    clearObstacles();
    trex.root.position.set(0, 0, 0);
    trex.applyRunPose(phase, 0, 0, 0);
    dust.emitFootstep(0, 0, 0.3, 18, 0.65);
    dust.update(0.14);
    camera.fov = 44;
    camera.updateProjectionMatrix();
    camera.position.set(6.2, 2.15, -1.6);
    camera.lookAt(0, 1.65, -0.35);
    renderFrame();
  },
  exitStrideCheck: () => {
    strideCheckMode = false;
    hud.classList.remove('hidden');
  },
};

// The exploding Earth's shaders take a couple of seconds to compile, so do it in the background
async function prepareFinale() {
  paintTitleGlow(gameoverTitle);
  await buildShaders(usePostFX, env.sunLight.castShadow);
  if (gameState !== 'start') return;
  finale.warmUp(() => {
    finale.frame(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
    renderFrame();
  });
}

async function boot() {
  const gltfLoader = new GLTFLoader();
  const rgbeLoader = new RGBELoader();
  const texLoader = new THREE.TextureLoader();

  try {
    loadingStatus.textContent = 'Loading T. rex & desert rocks…';
    const [_, rocksGltf] = await Promise.all([
      trex.load(gltfLoader, './assets/trex.glb'),
      gltfLoader.loadAsync(`./assets/rocks/${isMobile ? 'rocks_low' : 'namaqualand_rocks_01_1k'}.gltf`).catch(() => null),
      sound.loadSamples('./assets/audio/').catch((err) => console.warn('Some sounds are unavailable:', err)),
    ]);

    const rockPrototypes = [];
    let rockMat = null; // shared by all of them
    if (rocksGltf) {
      rocksGltf.scene.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          if (!rockMat) {
            rockMat = obj.material.clone();
            rockMat.color.setHex(0xb8865c);
            rockMat.roughness = 0.94;
            rockMat.metalness = 0.0;
          }
          obj.material = rockMat;
          rockPrototypes.push(obj);
        }
      });
    }

    loadingStatus.textContent = 'Loading Arizona sky, sand & mesas…';
    await env.loadAssets(rgbeLoader, texLoader, rockPrototypes);

    scene.add(trex.root);
    buildObstaclePools(rockPrototypes);
    updateHighScoreUI();
    applyQuality();

    gameState = 'start';
    loadingScreen.classList.add('hidden');
    startScreen.classList.remove('hidden');

    lastTime = performance.now();
    requestAnimationFrame(tick);
    prepareFinale();
    leaderboard.load();
  } catch (err) {
    console.error('Boot failed:', err);
    loadingStatus.textContent = 'Failed to load assets: ' + err.message;
  }
}

boot();

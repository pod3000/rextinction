// Web Audio sound engine. Everything is mixed from real recordings (see CREDITS.md).
const SAMPLES = {
  roar: { files: ['trex-roar'], volume: 0.8 },
  step: { files: ['step-1', 'step-2', 'step-3', 'step-4', 'step-5'], volume: 0.55 },
  land: { files: ['land-1', 'land-2'], volume: 0.85 },
  jump: { files: ['jump-1', 'jump-2', 'jump-3'], volume: 0.6 },
  duck: { files: ['duck-1', 'duck-2'], volume: 0.5 },
  crash: { files: ['crash-1'], volume: 0.9 },
  // Loaded after the start screen appears, since none of it is heard in the first few seconds
  thunderNear: { files: ['thunder-near-1', 'thunder-near-2', 'thunder-near-3'], volume: 1, late: true },
  thunderFar: { files: ['thunder-far-1', 'thunder-far-2'], volume: 0.8, late: true },
  eruption: { files: ['eruption-1'], volume: 0.85, late: true },
  meteor: { files: ['meteor-1', 'meteor-2'], volume: 0.6, late: true },
  impact: { files: ['impact-1', 'impact-2', 'impact-3'], volume: 0.95, late: true },
  rain: { files: ['rain'], volume: 0.3, late: true },
  finaleRise: { files: ['finale-rise'], volume: 0.8, late: true },
  finaleBoom: { files: ['finale-boom'], volume: 1, late: true },
};
const FOOT_PAN = 0.3;
const RAIN_LOOP = { start: 0.2, end: 12.2 }; // rain.mp3 repeats every 12 s, with spare audio at both ends

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.samples = {}; // name -> decoded variations
    this.lastPick = {};
    this.lastStepTime = 0;
    this.sampleGain = null;
    this.rainGain = null;
    this.rainLevel = 0;
    this.finaleGains = [];
  }

  async loadSamples(baseUrl) {
    // An offline context can decode before the player's first tap unlocks real audio
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const decoder = new OAC(1, 1, 44100);
    const load = async (file) => {
      const res = await fetch(`${baseUrl}${file}.mp3`);
      if (!res.ok) throw new Error(`${file}.mp3: HTTP ${res.status}`);
      return decoder.decodeAudioData(await res.arrayBuffer());
    };
    const loadGroup = (late) => Promise.all(Object.entries(SAMPLES)
      .filter(([, sample]) => Boolean(sample.late) === late)
      .map(async ([name, { files }]) => { this.samples[name] = await Promise.all(files.map(load)); }));
    await loadGroup(false);
    loadGroup(true).catch((err) => console.warn('Some weather sounds are unavailable:', err));
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.sampleGain = this.ctx.createGain();
    this.sampleGain.gain.value = this.muted ? 0 : 1;

    // Lets heavy, overlapping bass hits stay loud without distorting
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 4;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.12;
    this.sampleGain.connect(limiter).connect(this.ctx.destination);
  }

  setMuted(m) {
    this.muted = m;
    // The roar is long enough to be muted partway through
    if (this.sampleGain) this.sampleGain.gain.value = m ? 0 : 1;
  }

  // Plays a random variation, never the same one twice in a row, always to the end.
  // Returns its volume control, for the few sounds that may be cut short.
  // delay: seconds to wait. lastSeconds: play only the end of the recording, at its natural speed.
  _playSample(name, { volume = 1, pan = 0, delay = 0, lastSeconds = 0 } = {}) {
    const takes = this.samples[name];
    if (this.muted || !takes || !this.ctx || this.ctx.state !== 'running') return null;
    let pick = Math.floor(Math.random() * takes.length);
    if (takes.length > 1 && pick === this.lastPick[name]) pick = (pick + 1) % takes.length;
    this.lastPick[name] = pick;

    const src = this.ctx.createBufferSource();
    src.buffer = takes[pick];
    if (!lastSeconds) src.playbackRate.value = 0.94 + Math.random() * 0.12;
    const gain = this.ctx.createGain();
    gain.gain.value = SAMPLES[name].volume * volume;
    const panner = this.ctx.createStereoPanner();
    panner.pan.value = pan;
    src.connect(gain).connect(panner).connect(this.sampleGain);
    src.start(this.ctx.currentTime + delay, lastSeconds ? Math.max(0, src.buffer.duration - lastSeconds) : 0);
    return gain;
  }

  // side: -1 left foot, 1 right foot
  playStep(side) {
    if (!this.ctx) return;
    // Faster steps overlap, so soften them to keep a sprint from turning into a roar of its own
    const gap = this.ctx.currentTime - this.lastStepTime;
    this.lastStepTime = this.ctx.currentTime;
    this._playSample('step', { volume: Math.max(0.4, Math.min(1, gap / 0.35)), pan: side * FOOT_PAN });
  }

  playLanding() {
    this._playSample('land');
  }

  playJump() {
    this._playSample('jump');
  }

  playRoar() {
    this._playSample('roar');
  }

  playDuck() {
    this._playSample('duck');
  }

  playCrash() {
    this._playSample('crash');
  }

  playThunder(near, delay, pan, volume) {
    this._playSample(near ? 'thunderNear' : 'thunderFar', { delay, pan, volume });
  }

  playEruption(delay) {
    this._playSample('eruption', { delay });
  }

  // Swells for `seconds`, ending as the asteroid hits
  playMeteor(pan, seconds, volume) {
    this._playSample('meteor', { pan, volume, lastSeconds: seconds });
  }

  playImpact(volume, pan) {
    this._playSample('impact', { volume, pan });
  }

  // The Earth cracking open, swelling for `seconds` until the explosion
  playFinaleRise(seconds) {
    this.stopFinale();
    this.finaleGains = [this._playSample('finaleRise', { lastSeconds: seconds })];
  }

  playFinaleBoom() {
    this.stopFinale();
    this.finaleGains = [this._playSample('finaleBoom')];
  }

  // The explosion rumbles for ten seconds, too long to leave running under a new game
  stopFinale() {
    for (const gain of this.finaleGains) gain?.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
    this.finaleGains = [];
  }

  // level: 0 silent, 1 downpour, a little more in the worst storms. Cheap enough to call every frame.
  setRain(level) {
    if (!this.rainGain) {
      if (!level || !this.samples.rain || !this.ctx) return;
      const src = this.ctx.createBufferSource();
      src.buffer = this.samples.rain[0];
      src.loop = true;
      src.loopStart = RAIN_LOOP.start;
      src.loopEnd = RAIN_LOOP.end;
      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = 0;
      src.connect(this.rainGain).connect(this.sampleGain);
      src.start(0, RAIN_LOOP.start);
    }
    if (level === this.rainLevel) return;
    this.rainLevel = level;
    this.rainGain.gain.setTargetAtTime(level * SAMPLES.rain.volume, this.ctx.currentTime, 0.08);
  }
}

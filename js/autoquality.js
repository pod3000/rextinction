// Picks the graphics level for AUTO by watching the real frame rate. Level 0 looks best; each step down is faster.
const STORAGE_KEY = 'rextinction_graphics';
const REMEMBER_FOR = 24 * 60 * 60 * 1000; // then look again: the phone may just have been hot or low on battery
const WINDOW = 1000; // ms per measurement
const WORTHWHILE = 1.12; // a lower level has to be at least this much faster to be worth keeping

export class AutoQuality {
  // start: first level to try. low: the level LOW uses; below it only as a last resort. enough: frames per second worth keeping
  constructor({ start, low, lowest, enough, remember, onChange }) {
    Object.assign(this, { start, low, lowest, firstEnough: enough, remember, onChange });
    this.quietUntil = 0;
    this._begin(start, enough);
    if (!remember) return;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      const age = Date.now() - saved.at;
      if (age >= 0 && age < REMEMBER_FOR && saved.level >= start && saved.level <= lowest && saved.enough > 0) this._begin(saved.level, saved.enough);
    } catch {}
  }

  _begin(level, enough) {
    this.level = level;
    this.enough = enough;
    this.slow = []; // slow measurements in a row
    this.trial = null; // the level and speed before the latest step down, until it has proved itself
    this.frames = 0;
    this.since = 0;
    this.last = -Infinity;
  }

  // Forget what was learned and start from the top
  reset() {
    this._begin(this.start, this.firstEnough);
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
  }

  // Ignore the next frames, for when they say more about loading than about drawing
  rest(now, ms) {
    this.quietUntil = Math.max(this.quietUntil, now + ms);
  }

  // Call for every frame drawn. now: ms on the clock that requestAnimationFrame uses
  frame(now) {
    const gap = now - this.last;
    this.last = now;
    if (now < this.quietUntil || gap > 1000) { // over a second means the tab was hidden
      this.frames = 0;
      this.since = now;
      return;
    }
    this.frames++;
    const span = now - this.since;
    if (span < (this.trial ? WINDOW * 2 : WINDOW)) return;
    const fps = this.frames * 1000 / span;
    this.frames = 0;
    this.since = now;
    this._judge(fps);
  }

  _judge(fps) {
    if (this.trial) {
      const { level, fps: before } = this.trial;
      this.trial = null;
      if (fps < before * WORTHWHILE) {
        // It didn't help, so something else sets the pace, such as a battery saver holding the screen at 30.
        // Go back to the better picture, unless it was too slow to be that.
        this.enough = Math.min(this.enough, fps * 0.8);
        this._change(this.level === this.lowest || before >= 28 ? level : this.level);
        return;
      }
    }
    const enough = this.level < this.low ? this.enough : Math.min(this.enough, 30);
    if (fps >= enough || this.level >= this.lowest) {
      this.slow.length = 0;
      return;
    }
    this.slow.push(fps);
    if (this.slow.length < 2) return;
    this.trial = { level: this.level, fps: (this.slow[0] + this.slow[1]) / 2 };
    this._change(this.level + 1);
  }

  _change(level) {
    this.slow.length = 0;
    this.level = level;
    if (this.remember) {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ level, enough: this.enough, at: Date.now() })); } catch {}
    }
    this.onChange();
  }
}

// The world ranking: shows the top 100 and sends in new bests. The server is in leaderboard/.
// Everything here stays hidden while the server can't be reached, and the game plays on as usual.

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const API = LOCAL ? 'http://127.0.0.1:8787' : 'https://rextinction-scores.kaspod3000.workers.dev';
const PLACES = 100;
const TIMEOUT_MS = 8000;
const NO_NAME = '???'; // shown until the player types their letters

const store = {
  get(key) { try { return localStorage.getItem(`rextinction_${key}`) ?? ''; } catch { return ''; } },
  set(key, value) { try { localStorage.setItem(`rextinction_${key}`, value); } catch {} },
};

// A random id, so each player holds one place in the ranking. It says nothing about who they are.
function playerId() {
  let id = store.get('player');
  if (!id) {
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    id = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    store.set('player', id);
  }
  return id;
}

async function call(path, body) {
  const res = await fetch(API + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout?.(TIMEOUT_MS),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

const byId = (id) => document.getElementById(id);

export class Leaderboard {
  // autofocus: put the cursor in the name field by itself (on phones that would pop up the keyboard)
  constructor({ autofocus }) {
    this.autofocus = autofocus;
    this.top = null; // [{ name, score }], best first
    this.run = null; // the run being played, if it counts
    this.result = null; // the last run, if it may have earned a place: { token, score, rank }
    this.row = byId('rank-row');
    this.text = byId('rank-text');
    this.form = byId('rank-form');
    this.input = byId('rank-name');
    this.action = byId('btn-rank-action');
    this.board = byId('board-screen');

    this.form.addEventListener('submit', (e) => { e.preventDefault(); this._submitName(); });
    this.input.addEventListener('input', () => { this.input.value = this.input.value.toUpperCase().replace(/[^A-Z]/g, ''); });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { this.input.blur(); this._show('saved'); } });
    this.action.addEventListener('click', () => { if (this.state === 'failed') this._send(); else this._ask(); });
    for (const button of document.querySelectorAll('.open-board')) button.addEventListener('click', () => this.openBoard());
    byId('btn-board-close').addEventListener('click', () => this.closeBoard());
    this.board.addEventListener('click', (e) => { if (e.target === this.board) this.closeBoard(); });
    this._show('none');
  }

  // Waiting for the player to type their three letters
  get asking() { return this.state === 'asking'; }
  get boardOpen() { return !this.board.classList.contains('hidden'); }

  async load() {
    try { this._setTop((await call('/scores')).top); } catch (err) { console.warn('The world ranking is unavailable:', err); }
  }

  // The server notes when each run starts, so it can turn away distances nobody could have reached yet
  startRun(counts) {
    this._show('none');
    this.closeBoard();
    this.result = null;
    this.run = null;
    if (!counts) return;
    const run = { token: null };
    run.ready = call('/runs', {}).then(({ token, top }) => { run.token = token; this._setTop(top); }).catch(() => {});
    this.run = run;
  }

  // For runs that were helped along by the debug tools
  cancelRun() { this.run = null; }

  async endRun(score) {
    const { run } = this;
    if (!run) return;
    await run.ready;
    if (!run.token) return; // the server is unreachable
    if (score < 1 || score <= Number(store.get('best'))) return;
    if (this.top.filter((entry) => entry.score >= score).length >= PLACES) return;
    const result = { token: run.token, score, rank: null };
    if (this.run === run) this.result = result; // otherwise a new run has already begun: save this one quietly
    this._send(result); // before asking for letters, so the place shown is real and can't be lost
  }

  focusEntry() {
    if (this.asking) this.input.focus({ preventScroll: true });
  }

  // Call when the game over screen appears
  shown() {
    if (this.autofocus) this.focusEntry();
  }

  openBoard() {
    this.board.classList.remove('hidden');
    const list = byId('board-list');
    list.scrollTop = 0;
    list.focus();
    this.load(); // others may have scored since
  }

  closeBoard() { this.board.classList.add('hidden'); }

  _ask() {
    this.input.value = store.get('name');
    this._show('asking');
    this.shown();
    this.input.select();
  }

  _submitName() {
    if (this.input.value.length === 0) this._show('saved');
    else if (this.input.value.length < 3) this._show('asking', 'Type all 3 letters:');
    else {
      store.set('name', this.input.value);
      this.input.blur();
      this._send();
    }
  }

  async _send(result = this.result) {
    const name = store.get('name') || NO_NAME;
    if (this.result === result) this._show('sending');
    try {
      const { rank, top } = await call('/scores', { token: result.token, player: playerId(), name, score: result.score });
      store.set('best', String(result.score));
      this._setTop(top);
      if (this.result !== result) return;
      result.rank = rank;
      if (rank && name === NO_NAME) this._ask();
      else this._show(rank ? 'saved' : 'none');
    } catch (err) {
      if (this.result !== result) return;
      this._show(err.message === 'run' ? 'refused' : 'failed');
    }
  }

  _show(state, prompt = 'Your 3 letters:') {
    this.state = state;
    const place = this.result?.rank === 1 ? 'NEW WORLD RECORD' : `#${this.result?.rank} IN THE WORLD`;
    this.text.textContent = {
      asking: `${place}! ${prompt}`,
      sending: 'Saving your score…',
      saved: `${place} AS ${store.get('name') || NO_NAME}`,
      failed: "Couldn't save your world ranking.",
      refused: "This run couldn't be ranked.",
    }[state] ?? '';
    this.action.textContent = state === 'failed' ? 'TRY AGAIN' : 'CHANGE';
    this.row.classList.toggle('hidden', !this.text.textContent);
    this.form.classList.toggle('hidden', state !== 'asking');
    this.action.classList.toggle('hidden', state !== 'failed' && state !== 'saved');
  }

  _setTop(top) {
    this.top = top;
    document.body.classList.add('ranked');
    const best = top[0];
    byId('start-world-best').textContent = best ? `World Best: ${best.score} m by ${best.name}` : 'World Best: nobody yet';
    byId('final-world-best').textContent = best ? `${best.score} m` : '–';

    const name = store.get('name') || NO_NAME, score = Number(store.get('best'));
    const mine = top.findIndex((entry) => entry.name === name && entry.score === score);
    byId('board-list').replaceChildren(...top.map((entry, i) => {
      const item = document.createElement('li');
      if (i === mine) item.className = 'mine';
      for (const text of [`${i + 1}`, entry.name, `${entry.score} m`]) item.appendChild(document.createElement('span')).textContent = text;
      return item;
    }));
    byId('board-empty').classList.toggle('hidden', top.length > 0);
  }
}

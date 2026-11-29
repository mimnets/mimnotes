// Audio player: one queue (playlist) that keeps playing while you move around the app.
// Play/pause, previous/next, seek, ±10 s, speed, volume, shuffle, repeat (off / all / one),
// queue panel (jump, remove, clear), lock-screen and headset controls (Media Session).
// The queue, track, position, volume and speed are remembered on this device.
import { sync } from './core.js';
import { $, el, fill, icon, toast } from './ui.js';
import { devlog } from './devlog.js';

const KEY = 'mimnotes.player';
const RATES = [1, 1.25, 1.5, 1.75, 2, 0.75];
const audio = new Audio();
audio.preload = 'metadata';

const P = { queue: [], index: -1, shuffle: false, repeat: 'off', rate: 1, volume: 1, muted: false, open: false, history: [] };
export const playerEvents = new EventTarget(); // 'track': the current track or play state changed

const fileUrl = (id) => `/api/files/${encodeURIComponent(id)}`;

// ---------- log (⋯ → Logs): why it played, paused or stopped ----------
// A pause the app did not ask for (the phone, the browser, a call) is logged as a warning, and so is a
// play the browser refused (often: the app was in the background when the next track had to start).
let ourPause = false; // the next 'pause' event was asked for here (button, lock screen, stop)
const where = () => `${document.visibilityState === 'hidden' ? 'app in the background' : 'app open'}${navigator.onLine ? '' : ', offline'}`;
const plog = (level, msg) => devlog(level, `Player: ${msg}`);

function tryPlay(why) {
  const id = current();
  const p = audio.play();
  p?.catch((err) => {
    if (err?.name === 'AbortError' || err?.name === 'NotSupportedError') return; // replaced by a newer track; or the file failed (the 'error' line says why)
    plog('warn', `could not start "${titleOf(id)}" (${why}, ${where()}): ${err?.name || 'Error'}${err?.name === 'NotAllowedError' ? ' — the browser blocked playing without a tap (often because the app was in the background or the screen was locked)' : `: ${err?.message || ''}`}`);
  });
  return p;
}

function pauseHere(why) {
  if (audio.paused) return;
  ourPause = why;
  audio.pause();
}
const live = (id) => sync.get(id)?.type === 'file';
const current = () => P.queue[P.index] || null;
const titleOf = (id) => sync.get(id)?.title || 'Removed file';
const clock = (s) => {
  if (!Number.isFinite(s)) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// Where each track was left, so it carries on from there (also after closing the app or playing
// something else in between). A track that is played to the end starts from the beginning next
// time; closing the player (×) forgets all of them.
const POS_KEY = 'mimnotes.player.positions';
let positions = {};
try { positions = JSON.parse(localStorage.getItem(POS_KEY) || '{}') || {}; } catch { /* start again */ }
// The place a track is about to jump to: until it has, currentTime still reads 0.
let resumeAt = null;
const placeNow = () => (resumeAt && resumeAt.id === current() ? resumeAt.pos : audio.currentTime || 0);

function rememberPlace() {
  const id = current();
  if (!id) return;
  const t = placeNow();
  const nearEnd = Number.isFinite(audio.duration) && audio.duration > 0 && t > audio.duration - 5;
  if (t > 5 && !nearEnd) positions[id] = Math.round(t);
  else delete positions[id];
  const ids = Object.keys(positions);
  for (const old of ids.slice(0, Math.max(0, ids.length - 100))) delete positions[old]; // keep the last 100
  localStorage.setItem(POS_KEY, JSON.stringify(positions));
}

let lastSave = 0;
function save(force = false) {
  if (!force && Date.now() - lastSave < 2000) return;
  lastSave = Date.now();
  const { queue, index, shuffle, repeat, rate, volume, muted } = P;
  localStorage.setItem(KEY, JSON.stringify({ queue, index, shuffle, repeat, rate, volume, muted, pos: placeNow() }));
  rememberPlace();
}

const emit = () => playerEvents.dispatchEvent(new Event('track'));

// ---------- playing ----------

function load(i, { play = true, pos = 0 } = {}) {
  P.index = i;
  const id = current();
  if (!id) return;
  pos = pos || positions[id] || 0;
  resumeAt = pos > 0 ? { id, pos } : null;
  // #t= starts the download at that point; the seek below makes sure, once the length is known.
  audio.src = pos > 0 ? `${fileUrl(id)}#t=${Math.floor(pos)}` : fileUrl(id);
  audio.playbackRate = P.rate;
  if (pos > 0) {
    audio.addEventListener('loadedmetadata', () => {
      if (current() !== id) return;
      const end = Number.isFinite(audio.duration) ? audio.duration - 1 : pos;
      if (Math.abs(audio.currentTime - pos) > 1) audio.currentTime = Math.max(0, Math.min(pos, end));
      resumeAt = null;
    }, { once: true });
    if (play) toast(`Resuming "${titleOf(id)}" at ${clock(pos)}`);
  }
  if (play) {
    plog('info', `playing "${titleOf(id)}" (${i + 1} of ${P.queue.length}${P.shuffle ? ', shuffle' : ''}${P.repeat !== 'off' ? `, repeat ${P.repeat}` : ''}; ${where()})`);
    tryPlay('track start');
  }
  mediaSession();
  save(true);
  render();
  emit();
}

// Start a new queue from these file ids, at `start`.
export function playList(ids, start = 0, { shuffle = null } = {}) {
  const list = ids.filter(live);
  if (!list.length) return;
  if (shuffle !== null) P.shuffle = shuffle;
  P.queue = list;
  P.history = [];
  const first = P.shuffle && shuffle ? Math.floor(Math.random() * list.length) : Math.max(0, list.indexOf(ids[start]));
  load(first);
}

export function enqueue(id) {
  if (!live(id)) return;
  if (P.queue.includes(id)) return toast('Already in the queue');
  P.queue.push(id);
  if (P.index < 0) load(0, { play: false });
  save(true);
  render();
  toast(`Added to the queue: ${titleOf(id)}`);
}

export const nowPlaying = () => current();
export const isPlaying = () => !audio.paused && !!current();

export function togglePlay(id = null) {
  if (id && id !== current()) return;
  if (!current()) return;
  if (audio.paused) tryPlay('play pressed');
  else pauseHere('pause pressed');
}

function nextIndex() {
  const n = P.queue.length;
  if (!n) return -1;
  if (P.shuffle && n > 1) {
    let i;
    do i = Math.floor(Math.random() * n); while (i === P.index);
    return i;
  }
  if (P.index + 1 < n) return P.index + 1;
  return P.repeat === 'all' ? 0 : -1;
}

export function next(auto = false) {
  if (auto && P.repeat === 'one') {
    audio.currentTime = 0;
    tryPlay('repeat one');
    return;
  }
  const i = nextIndex();
  if (i < 0) {
    if (!auto) toast('End of the queue');
    else plog('info', `end of the queue (${P.queue.length} track${P.queue.length === 1 ? '' : 's'}, repeat off): stopped`);
    return;
  }
  P.history.push(P.index);
  load(i);
}

export function prev() {
  if (audio.currentTime > 3 || !P.queue.length) {
    audio.currentTime = 0;
    return;
  }
  const i = P.shuffle && P.history.length ? P.history.pop() : P.index - 1 >= 0 ? P.index - 1 : P.repeat === 'all' ? P.queue.length - 1 : 0;
  load(i);
}

const skip = (s) => { if (current()) audio.currentTime = Math.max(0, Math.min((audio.duration || 0), audio.currentTime + s)); };

function removeAt(i) {
  const playing = i === P.index;
  P.queue.splice(i, 1);
  P.history = [];
  if (!P.queue.length) return stop('the last track was removed from the queue');
  if (i < P.index) P.index--;
  if (playing) load(Math.min(i, P.queue.length - 1), { play: !audio.paused });
  else { save(true); render(); emit(); }
}

export function stop(why = 'closed') {
  if (current()) plog('info', `stopped: ${why}`);
  ourPause = why;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  P.queue = [];
  P.index = -1;
  P.open = false;
  P.history = [];
  resumeAt = null;
  positions = {}; // closing the player forgets where tracks were left
  localStorage.removeItem(POS_KEY);
  save(true);
  render();
  emit();
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
}

// ---------- events ----------

audio.addEventListener('ended', () => {
  const id = current();
  if (id && positions[id] !== undefined) { delete positions[id]; localStorage.setItem(POS_KEY, JSON.stringify(positions)); }
  next(true);
});
// Closing the app or switching away: write the exact place now (saves are otherwise every 2 s).
window.addEventListener('pagehide', () => save(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(true); });
audio.addEventListener('play', () => { render(); emit(); });
audio.addEventListener('pause', () => {
  // Not asked for here and not the end of a track: the system or the browser paused it.
  if (!ourPause && !audio.ended && current()) plog('warn', `paused by the phone or browser, not by a button (${where()}, at ${Math.round(audio.currentTime)} s of "${titleOf(current())}")`);
  else if (ourPause === 'lock screen / headset pause') plog('info', 'paused from the lock screen or headset');
  ourPause = false;
  render(); emit(); save(true);
});
// Slow or stuck loading: once per track, after 10 s of waiting.
let waitTimer = null;
audio.addEventListener('waiting', () => {
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => { if (!audio.paused && audio.readyState < 3) plog('warn', `waiting 10 s for "${titleOf(current())}" to load (${where()}; slow or dropped connection?)`); }, 10_000);
});
audio.addEventListener('playing', () => clearTimeout(waitTimer));
// The page being put to sleep (phones do this to background tabs) and woken.
document.addEventListener('visibilitychange', () => {
  if (!current() || audio.paused) return;
  plog('info', document.visibilityState === 'hidden' ? 'app went to the background while playing' : 'app is open again, still playing');
});
document.addEventListener('freeze', () => { if (current()) plog('warn', `the phone froze the app (${audio.paused ? 'paused' : 'was playing'})`); });
document.addEventListener('resume', () => { if (current()) plog('info', `the app was woken up again (${audio.paused ? 'paused' : 'playing'})`); });
audio.addEventListener('timeupdate', () => { if (!resumeAt) save(); updateTime(); });
audio.addEventListener('seeked', () => save(true));
audio.addEventListener('loadedmetadata', () => { updateTime(); positionState(); });
audio.addEventListener('ratechange', positionState);
audio.addEventListener('error', () => {
  if (!current() || !audio.getAttribute('src')) return;
  // Why: the media error, and what the server says about the file (401 = signed out, 404 = gone).
  const code = audio.error?.code;
  const what = { 1: 'loading was stopped', 2: 'network error', 3: 'the file could not be decoded', 4: 'format not supported or the file could not be loaded' }[code] || 'unknown error';
  const id = current();
  fetch(fileUrl(id), { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', headers: { 'X-Notes-App': '1' } })
    .then((r) => r.status, () => 'no answer')
    .then((st) => plog('error', `cannot play "${titleOf(id)}": ${what}${audio.error?.message ? ` (${audio.error.message})` : ''}; server: ${st === 200 || st === 206 ? 'file is there' : st === 401 ? '401 signed out' : st === 404 ? '404 file not found' : st} (${where()})`));
  toast(navigator.onLine ? `Cannot play “${titleOf(current())}”: skipped` : 'You are offline: music needs the server.');
  if (navigator.onLine && P.queue.length > 1) setTimeout(() => next(true), 800);
});

// Files deleted elsewhere drop out of the queue.
sync.addEventListener('change', () => {
  const gone = P.queue.filter((id) => !live(id));
  if (!gone.length) return render();
  const cur = current();
  plog('warn', `${gone.length} track${gone.length === 1 ? '' : 's'} left the queue (deleted, or not on this device any more)${gone.includes(cur) ? ', including the one playing' : ''}`);
  P.queue = P.queue.filter(live);
  if (!P.queue.length) return stop('every track in the queue was deleted');
  const at = P.queue.indexOf(cur);
  if (at >= 0) { P.index = at; save(true); render(); emit(); }
  else load(Math.min(P.index, P.queue.length - 1), { play: !audio.paused });
});

function mediaSession() {
  if (!('mediaSession' in navigator) || !current()) return;
  const item = sync.get(current());
  const folder = item?.parent ? sync.get(item.parent)?.title : '';
  navigator.mediaSession.metadata = new MediaMetadata({
    title: (item?.title || '').replace(/\.[A-Za-z0-9]{1,5}$/, ''),
    artist: folder || 'mimnotes',
    album: 'mimnotes',
    artwork: [{ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
}

function positionState() {
  try {
    if (Number.isFinite(audio.duration)) navigator.mediaSession?.setPositionState?.({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) });
  } catch { /* not supported */ }
}

if ('mediaSession' in navigator) {
  const on = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch { /* not supported */ } };
  on('play', () => { plog('info', 'play from the lock screen or headset'); tryPlay('lock screen / headset'); });
  on('pause', () => pauseHere('lock screen / headset pause'));
  on('previoustrack', prev);
  on('nexttrack', () => next());
  on('seekbackward', (d) => skip(-(d.seekOffset || 10)));
  on('seekforward', (d) => skip(d.seekOffset || 10));
  on('seekto', (d) => { audio.currentTime = d.seekTime; positionState(); });
}

// ---------- the bar ----------

let bar = null;

function updateTime() {
  if (!bar) return;
  const seek = bar.querySelector('.pl-seek');
  if (seek && !seek.matches(':active')) {
    seek.max = String(audio.duration || 0);
    seek.value = String(audio.currentTime || 0);
    seek.style.setProperty('--pct', `${audio.duration ? (audio.currentTime / audio.duration) * 100 : 0}%`);
  }
  const t = bar.querySelector('.pl-time');
  if (t) t.textContent = `${clock(audio.currentTime)} / ${clock(audio.duration)}`;
}

const btn = (ic, label, onclick, extra = {}) => el('button', { class: 'icon-btn', type: 'button', title: label, 'aria-label': label, onclick, ...extra }, icon(ic));

function render() {
  if (!bar) {
    bar = el('section', { id: 'player', class: 'player', 'aria-label': 'Audio player', hidden: true });
    document.body.append(bar);
  }
  const id = current();
  bar.hidden = !id;
  document.body.classList.toggle('has-player', !!id);
  if (!id) return fill(bar);
  const playing = !audio.paused;
  const repeatLabel = { off: 'Repeat: off', all: 'Repeat: all', one: 'Repeat: this track' }[P.repeat];
  const seek = el('input', {
    class: 'pl-seek', type: 'range', min: 0, step: 'any', 'aria-label': 'Position',
    max: String(audio.duration || 0), value: String(audio.currentTime || 0),
    oninput: (e) => { audio.currentTime = Number(e.target.value); updateTime(); },
  });
  const volume = el('input', {
    class: 'pl-volume', type: 'range', min: 0, max: 1, step: 0.05, value: String(P.muted ? 0 : P.volume), 'aria-label': 'Volume',
    oninput: (e) => { P.volume = Number(e.target.value); P.muted = P.volume === 0; audio.volume = P.volume; audio.muted = P.muted; save(true); bar.querySelector('.pl-mute').replaceChildren(icon(P.muted ? 'mute' : 'volume')); },
  });
  fill(bar,
    P.open ? queuePanel() : null,
    el('div', { class: 'pl-main' },
      el('div', { class: 'pl-info' },
        el('span', { class: 'pl-title', text: titleOf(id) }),
        el('span', { class: 'pl-sub' }, el('span', { class: 'pl-time' }), ` · ${P.index + 1} of ${P.queue.length}`),
      ),
      el('div', { class: 'pl-controls' },
        btn('prev', 'Previous', prev),
        btn('back10', 'Back 10 seconds', () => skip(-10), { class: 'icon-btn pl-wide' }),
        el('button', { class: 'icon-btn pl-play', type: 'button', title: playing ? 'Pause' : 'Play', 'aria-label': playing ? 'Pause' : 'Play', onclick: () => togglePlay() }, icon(playing ? 'pause' : 'play-solid')),
        btn('fwd10', 'Forward 10 seconds', () => skip(10), { class: 'icon-btn pl-wide' }),
        btn('next', 'Next', () => next()),
      ),
      el('div', { class: 'pl-extra' },
        btn('shuffle', P.shuffle ? 'Shuffle: on' : 'Shuffle: off', () => { P.shuffle = !P.shuffle; P.history = []; save(true); render(); }, { 'aria-pressed': String(P.shuffle), class: `icon-btn${P.shuffle ? ' on' : ''}` }),
        btn(P.repeat === 'one' ? 'repeat-one' : 'repeat', repeatLabel, () => { P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat]; save(true); render(); }, { class: `icon-btn${P.repeat !== 'off' ? ' on' : ''}` }),
        el('button', { class: 'pl-rate', type: 'button', title: 'Speed', 'aria-label': `Speed ${P.rate}×`, text: `${P.rate}×`, onclick: () => { P.rate = RATES[(RATES.indexOf(P.rate) + 1) % RATES.length]; audio.playbackRate = P.rate; save(true); render(); } }),
        el('button', { class: 'icon-btn pl-mute pl-wide', type: 'button', title: P.muted ? 'Unmute' : 'Mute', 'aria-label': P.muted ? 'Unmute' : 'Mute', onclick: () => { P.muted = !P.muted; audio.muted = P.muted; save(true); render(); } }, icon(P.muted ? 'mute' : 'volume')),
        el('span', { class: 'pl-wide' }, volume),
        btn('queue', P.open ? 'Hide the queue' : 'Show the queue', () => { P.open = !P.open; render(); }, { 'aria-expanded': String(P.open), class: `icon-btn${P.open ? ' on' : ''}` }),
        btn('close', 'Stop and clear the queue', () => stop('closed with ✕')),
      ),
    ),
    seek,
  );
  updateTime();
}

function queuePanel() {
  return el('div', { class: 'pl-queue' },
    el('div', { class: 'pl-queue-head' },
      el('strong', { text: `Queue · ${P.queue.length}` }),
      el('button', { class: 'linkish', type: 'button', text: 'Clear', onclick: () => stop('queue cleared') }),
    ),
    el('ol', { class: 'pl-list' },
      P.queue.map((qid, i) => el('li', { class: i === P.index ? 'on' : '' },
        el('button', { class: 'pl-item', type: 'button', onclick: () => { P.history.push(P.index); load(i); } },
          el('span', { class: 'pl-n', text: i === P.index && !audio.paused ? '▶' : String(i + 1) }),
          el('span', { class: 'pl-name', text: titleOf(qid) })),
        btn('close', `Remove ${titleOf(qid)} from the queue`, () => removeAt(i)),
      )),
    ),
  );
}

// Keep the current track in view when the queue opens.
const observer = new MutationObserver(() => bar?.querySelector('.pl-list li.on')?.scrollIntoView({ block: 'nearest' }));

// Restore the last queue (paused) once the item list has loaded.
export function restorePlayer() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* ignore */ }
  if (!saved) return render();
  Object.assign(P, {
    shuffle: !!saved.shuffle,
    repeat: ['off', 'all', 'one'].includes(saved.repeat) ? saved.repeat : 'off',
    rate: RATES.includes(saved.rate) ? saved.rate : 1,
    volume: Number.isFinite(saved.volume) ? saved.volume : 1,
    muted: !!saved.muted,
  });
  audio.volume = P.volume;
  audio.muted = P.muted;
  P.queue = (Array.isArray(saved.queue) ? saved.queue : []).filter(live);
  const at = P.queue.indexOf(saved.queue?.[saved.index]);
  if (P.queue.length) load(at >= 0 ? at : 0, { play: false, pos: at >= 0 ? saved.pos : 0 });
  else render();
  if (bar) observer.observe(bar, { childList: true });
}

// Signing out: stop and forget the queue on this device.
export function resetPlayer() {
  stop('signed out');
  localStorage.removeItem(KEY);
}

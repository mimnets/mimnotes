// Audio player: one queue (playlist) that keeps playing while you move around the app.
// Play/pause, previous/next, seek, ±10 s, speed, volume, shuffle, repeat (off / all / one),
// queue panel (jump, remove, clear), lock-screen and headset controls (Media Session).
// The queue, track, position, volume and speed are remembered on this device.
import { sync } from './core.js';
import { $, el, fill, icon, toast } from './ui.js';

const KEY = 'mimnotes.player';
const RATES = [1, 1.25, 1.5, 1.75, 2, 0.75];
const audio = new Audio();
audio.preload = 'metadata';

const P = { queue: [], index: -1, shuffle: false, repeat: 'off', rate: 1, volume: 1, muted: false, open: false, history: [] };
export const playerEvents = new EventTarget(); // 'track': the current track or play state changed

const fileUrl = (id) => `/api/files/${encodeURIComponent(id)}`;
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

let lastSave = 0;
function save(force = false) {
  if (!force && Date.now() - lastSave < 4000) return;
  lastSave = Date.now();
  const { queue, index, shuffle, repeat, rate, volume, muted } = P;
  localStorage.setItem(KEY, JSON.stringify({ queue, index, shuffle, repeat, rate, volume, muted, pos: audio.currentTime || 0 }));
}

const emit = () => playerEvents.dispatchEvent(new Event('track'));

// ---------- playing ----------

function load(i, { play = true, pos = 0 } = {}) {
  P.index = i;
  const id = current();
  if (!id) return;
  audio.src = fileUrl(id);
  audio.playbackRate = P.rate;
  if (pos) audio.addEventListener('loadedmetadata', () => { audio.currentTime = Math.min(pos, (audio.duration || pos) - 1); }, { once: true });
  if (play) audio.play().catch(() => {});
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
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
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
    audio.play().catch(() => {});
    return;
  }
  const i = nextIndex();
  if (i < 0) {
    if (!auto) toast('End of the queue');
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
  if (!P.queue.length) return stop();
  if (i < P.index) P.index--;
  if (playing) load(Math.min(i, P.queue.length - 1), { play: !audio.paused });
  else { save(true); render(); emit(); }
}

export function stop() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  P.queue = [];
  P.index = -1;
  P.open = false;
  P.history = [];
  save(true);
  render();
  emit();
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
}

// ---------- events ----------

audio.addEventListener('ended', () => next(true));
audio.addEventListener('play', () => { render(); emit(); });
audio.addEventListener('pause', () => { render(); emit(); save(true); });
audio.addEventListener('timeupdate', () => { updateTime(); save(); });
audio.addEventListener('loadedmetadata', () => { updateTime(); positionState(); });
audio.addEventListener('ratechange', positionState);
audio.addEventListener('error', () => {
  if (!current() || !audio.getAttribute('src')) return;
  toast(navigator.onLine ? `Cannot play “${titleOf(current())}”: skipped` : 'You are offline: music needs the server.');
  if (navigator.onLine && P.queue.length > 1) setTimeout(() => next(true), 800);
});

// Files deleted elsewhere drop out of the queue.
sync.addEventListener('change', () => {
  const gone = P.queue.filter((id) => !live(id));
  if (!gone.length) return render();
  const cur = current();
  P.queue = P.queue.filter(live);
  if (!P.queue.length) return stop();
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
  on('play', () => audio.play());
  on('pause', () => audio.pause());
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
        btn('close', 'Stop and clear the queue', stop),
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
      el('button', { class: 'linkish', type: 'button', text: 'Clear', onclick: stop }),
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
  stop();
  localStorage.removeItem(KEY);
}

// ⋯ → Appearance: theme, text size, fonts and line width, applied as CSS variables on <html>, so
// every page follows at once. Kept on the device (localStorage, read at start without waiting) and
// in the synced settings item, so every device gets the same look and backups include it.
import { sync } from './core.js';
import { $, el, fill } from './ui.js';

const KEY = 'mimnotes.look';
const AT = 'mimnotes.lookAt'; // when this device last changed or took the settings
export const SETTINGS_ID = 'mimnotessettings01';

// Font stacks use fonts already on the device (nothing is downloaded). "Keep-style" is the Roboto
// look of Google Keep: Roboto is built into Android and Chrome OS, with close fallbacks elsewhere.
const FONTS = {
  system: ['System', 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Bengali", sans-serif'],
  keep: ['Keep-style (Roboto)', 'Roboto, "Google Sans", "Product Sans", "Segoe UI", "Helvetica Neue", Arial, "Noto Sans Bengali", sans-serif'],
  readable: ['Easy to read', '"Atkinson Hyperlegible", Verdana, Tahoma, "Segoe UI", "Noto Sans", "Noto Sans Bengali", sans-serif'],
  serif: ['Book (serif)', 'Charter, "Iowan Old Style", "Palatino Linotype", Georgia, "Noto Serif", "Noto Serif Bengali", serif'],
  mono: ['Typewriter (mono)', 'ui-monospace, "Cascadia Code", "SF Mono", Consolas, "Noto Sans Bengali", monospace'],
};

const CHOICES = {
  theme: ['Theme', [['auto', 'Same as device'], ['light', 'Light'], ['sepia', 'Sepia (warm)'], ['dark', 'Dark']]],
  size: ['Text size', [['90', 'Small'], ['100', 'Normal'], ['112.5', 'Large'], ['125', 'Larger'], ['140', 'Huge']]],
  font: ['App font', Object.entries(FONTS).map(([k, [label]]) => [k, label])],
  read: ['Note font', [['serif', FONTS.serif[0]], ['app', 'Same as app'], ['keep', FONTS.keep[0]], ['readable', FONTS.readable[0]], ['mono', FONTS.mono[0]]]],
  write: ['Writing font', [['mono', FONTS.mono[0]], ['read', 'Same as note font']]],
  width: ['Note width', [['640', 'Narrow'], ['760', 'Normal'], ['1000', 'Wide'], ['1240', 'Extra wide'], ['full', 'Full width']]],
};

const DEFAULT = { theme: 'auto', size: '100', font: 'keep', read: 'serif', write: 'mono', width: '1000' };
// Calm, low-glare reading: warm paper, a very legible font, bigger text, shorter lines, more air.
const EASY = { theme: 'sepia', size: '112.5', font: 'readable', read: 'readable', write: 'read', width: '760' };

function load() {
  try { return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULT }; }
}

export function applyLook(look = load()) {
  const root = document.documentElement;
  const valid = (k) => (CHOICES[k][1].some(([v]) => v === look[k]) ? look[k] : DEFAULT[k]);
  const theme = valid('theme');
  if (theme === 'auto') delete root.dataset.theme; else root.dataset.theme = theme;
  root.style.fontSize = `${valid('size')}%`;
  const app = FONTS[valid('font')][1];
  const readKey = valid('read');
  const read = readKey === 'app' ? app : FONTS[readKey][1];
  root.style.setProperty('--font', app);
  root.style.setProperty('--read', read);
  root.style.setProperty('--write', valid('write') === 'read' ? read : FONTS.mono[1]);
  const width = valid('width');
  root.style.setProperty('--note-width', width === 'full' ? '100%' : `${width}px`);
  root.style.setProperty('--read-leading', Number(width) <= 760 ? '1.85' : '1.75'); // short lines: a bit more air
  // Phone status bar colour: the device's light/dark pair, or this theme's paper colour for both.
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.dataset.auto ||= m.content;
    m.content = theme === 'auto' ? m.dataset.auto : bg || m.dataset.auto;
  });
}

function keepLocal(look, at) {
  localStorage.setItem(KEY, JSON.stringify(look));
  localStorage.setItem(AT, String(at));
  applyLook(look);
  drawLookPanel();
}

function save(look) {
  keepLocal(look, Date.now());
  const s = sync.get(SETTINGS_ID);
  let all = {};
  try { all = JSON.parse(s?.body || '{}'); } catch { /* start again */ }
  sync.save({ id: SETTINGS_ID, type: 'settings', body: JSON.stringify({ ...all, look }) }).catch(() => {});
}

// Settings from another device, or from a restored backup on a device that has none of its own.
export function takeSynced() {
  const s = sync.get(SETTINGS_ID);
  if (!s) return;
  if (s.updatedAt <= Number(localStorage.getItem(AT) || 0)) return;
  let look;
  try { look = JSON.parse(s.body || '{}').look; } catch { return; }
  if (!look || typeof look !== 'object') return;
  if (JSON.stringify({ ...DEFAULT, ...look }) === JSON.stringify(load())) return localStorage.setItem(AT, String(s.updatedAt));
  keepLocal({ ...DEFAULT, ...look }, s.updatedAt);
}
sync.addEventListener('change', (e) => { if (!e.detail?.ids || e.detail.ids.includes(SETTINGS_ID)) takeSynced(); });


export function drawLookPanel() {
  const box = $('#lookPanel');
  if (!box) return;
  const look = load();
  const isEasy = Object.entries(EASY).every(([k, v]) => look[k] === v);
  const isDefault = Object.entries(DEFAULT).every(([k, v]) => look[k] === v);
  fill(box,
    el('div', { class: 'look-head' },
      el('strong', { text: 'Appearance' }),
      el('div', { class: 'row-btns' },
        isEasy ? null : el('button', { class: 'btn small', type: 'button', text: 'Easy on the eyes', title: 'Sepia, easy-to-read font, larger text, shorter lines', onclick: () => save({ ...EASY }) }),
        isDefault ? null : el('button', { class: 'linkish', type: 'button', text: 'Reset', onclick: () => save({ ...DEFAULT }) }))),
    el('div', { class: 'look-grid' },
      ...Object.entries(CHOICES).map(([k, [label, opts]]) => el('label', {},
        label,
        el('select', { onchange: (e) => save({ ...load(), [k]: e.target.value }) },
          opts.map(([v, text]) => el('option', { value: v, text, selected: look[k] === v })))))),
    el('p', { class: 'muted small', text: 'Saved on this device only.' }));
}

applyLook();
drawLookPanel();

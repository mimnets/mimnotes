// Bangla phonetic typing (Avro rules): type "amar sonar bangla" and each word turns into Bangla
// (আমার সোনার বাংলা) when you press space or Enter. On/off with the অ button or Ctrl+M; remembered per device.
// The converter is OmicronLab's jsAvroPhonetic (MPL 1.1), vendored unchanged in /vendor/avro-phonetic.js
// and loaded only when first switched on.
//
// Works with phone keyboards too: it only acts after a word is committed (never while the keyboard is
// still composing), so Gboard / SwiftKey suggestions are not disturbed. If you already type with a
// Bangla keyboard (Ridmik, Gboard Bangla), leave it off: Bangla letters are left alone anyway.

const KEY = 'mimnotes.bangla';
let enabled = localStorage.getItem(KEY) === '1';
let parser = null;
let loading = null;
const listeners = new Set();

function load() {
  if (parser) return Promise.resolve(parser);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/avro-phonetic.js';
      s.onload = () => {
        parser = window.OmicronLab?.Avro?.Phonetic || null;
        if (parser) resolve(parser);
        else reject(new Error('Bangla typing could not start'));
      };
      s.onerror = () => { loading = null; reject(new Error('Bangla typing could not load (offline?)')); };
      document.head.append(s);
    });
  }
  return loading;
}

export const isBangla = () => enabled;

export function onBanglaChange(fn) {
  listeners.add(fn);
}

export async function setBangla(on) {
  if (on) await load();
  enabled = on;
  localStorage.setItem(KEY, on ? '1' : '0');
  for (const fn of listeners) fn(on);
}

export const toggleBangla = () => setBangla(!enabled);

// Text boxes for writing only: never passwords, URLs, emails, or fields marked spellcheck="false"
// (secret names and values, keys, tags, pasted addresses) or data-bangla="off".
function writable(el) {
  if (!el || el.readOnly || el.disabled || el.dataset.bangla === 'off') return false;
  if (el.getAttribute('spellcheck') === 'false') return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  return (type === 'text' || type === 'search') && el.getAttribute('inputmode') !== 'url';
}

// Words left as they are: links, emails, code-looking text, and anything with no Latin letters or digits.
const SKIP = /:\/\/|^www\.|@|^`|[\\{}<>=_]|^#{1,6}$|^[-*+>|]$|^\d+\.$|^\[.?\]$/;

function convertBefore(el, end) {
  const text = el.value;
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  const word = text.slice(start, end);
  if (!word || !/[A-Za-z0-9]/.test(word) || SKIP.test(word)) return;
  // Keep Markdown around the word: "**amar**" → "**আমার**", "[[ami]]" → "[[আমি]]".
  const m = word.match(/^([*_~[(\]"'“‘]*)(.*?)([*_~\])"'”’,;:!?]*)$/);
  const [lead, core, tail] = m ? [m[1], m[2], m[3]] : ['', word, ''];
  if (!core || !/[A-Za-z0-9]/.test(core)) return;
  const out = parser.parse(core);
  if (out === core) return;
  const replacement = lead + out + tail;
  const caret = el.selectionStart;
  el.setSelectionRange(start, end);
  // execCommand keeps the browser's undo (Ctrl+Z) working; setRangeText is the fallback.
  const ok = document.execCommand && document.execCommand('insertText', false, replacement);
  if (!ok) el.setRangeText(replacement, start, end, 'end');
  const shift = replacement.length - word.length;
  el.setSelectionRange(caret + shift, caret + shift);
  if (!ok) el.dispatchEvent(new Event('input', { bubbles: true }));
}

document.addEventListener('input', (e) => {
  if (!enabled || !parser || e.isComposing) return;
  const el = e.target;
  if (!writable(el) || el.selectionStart !== el.selectionEnd) return;
  const pos = el.selectionStart;
  const typed = el.value[pos - 1];
  const committed = (e.inputType === 'insertText' && typeof e.data === 'string' && /\s$/.test(e.data))
    || e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph';
  if (!committed || !/\s/.test(typed || '')) return;
  convertBefore(el, pos - 1);
}, true);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'm' || e.key === 'M')) {
    e.preventDefault();
    toggleBangla().catch(() => {});
  }
});

if (enabled) load().catch(() => { enabled = false; });

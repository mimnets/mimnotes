// Layout: list width, hidden list, menu position, collapsible sidebar, Bangla typing button.
import { isBangla, onBanglaChange, toggleBangla } from './bangla.js';
import { toggleList } from './editor.js';
import { $, fill, icon, toast } from './ui.js';

// Every অ/A button shows the current state.
export function showBangla() {
  const on = isBangla();
  for (const b of document.querySelectorAll('.lang-btn')) {
    b.textContent = on ? 'অ' : 'A';
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Bangla typing is on: "amar" → আমার (Ctrl+M to turn off)' : 'Bangla typing (Ctrl+M)';
    b.setAttribute('aria-label', on ? 'Bangla typing on' : 'Bangla typing off');
  }
}

export async function switchBangla() {
  const field = document.activeElement;
  try {
    await toggleBangla();
  } catch (err) {
    toast(err.message);
  }
  if (field && field !== document.body && (field.tagName === 'TEXTAREA' || field.tagName === 'INPUT')) field.focus();
}

onBanglaChange((on) => {
  showBangla();
  toast(on ? 'Bangla typing on. Type "amar sonar bangla" and press space.' : 'Bangla typing off');
});

$('#banglaBtn').addEventListener('mousedown', (e) => e.preventDefault()); // keep the cursor in the text box

$('#banglaBtn').addEventListener('click', switchBangla);

document.addEventListener('mousedown', (e) => { if (e.target.closest?.('.lang-btn, .format-bar button')) e.preventDefault(); });

showBangla();

const LIST_MIN = 220;

const LIST_MAX = 620;

export function applyLayout() {
  const shell = $('#app');
  const width = Number(localStorage.getItem('mimnotes.listWidth')) || 320;
  shell.style.setProperty('--list-w', `${Math.min(LIST_MAX, Math.max(LIST_MIN, width))}px`);
  const hidden = localStorage.getItem('mimnotes.listHidden') === '1';
  shell.classList.toggle('list-hidden', hidden);
  const top = localStorage.getItem('mimnotes.topNav') === '1';
  shell.classList.toggle('top-nav', top);
  $('#layoutBtn').textContent = top ? 'Menu on the side' : 'Menu at top';
  const btn = $('#listBtn');
  if (btn) {
    const label = hidden ? 'Show the list' : 'Hide the list';
    fill(btn, icon('sidebar'));
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(hidden));
  }
}

$('#layoutBtn').addEventListener('click', () => {
  localStorage.setItem('mimnotes.topNav', localStorage.getItem('mimnotes.topNav') === '1' ? '0' : '1');
  applyLayout();
});

// Drag the divider to resize the list. Double-click (or Enter) hides/shows it; arrow keys resize.
(function listResizer() {
  const bar = $('#listResizer');
  let startX = 0;
  let startW = 0;
  const setWidth = (w) => {
    const clamped = Math.round(Math.min(LIST_MAX, Math.max(LIST_MIN, w)));
    localStorage.setItem('mimnotes.listWidth', String(clamped));
    $('#app').style.setProperty('--list-w', `${clamped}px`);
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || $('#app').classList.contains('list-hidden')) return;
    startX = e.clientX;
    startW = $('#listPane').getBoundingClientRect().width;
    bar.setPointerCapture(e.pointerId);
    bar.classList.add('dragging');
    document.body.classList.add('resizing');
  });
  bar.addEventListener('pointermove', (e) => {
    if (bar.hasPointerCapture(e.pointerId)) setWidth(startW + e.clientX - startX);
  });
  const end = (e) => {
    if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
    bar.classList.remove('dragging');
    document.body.classList.remove('resizing');
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
  bar.addEventListener('dblclick', toggleList);
  bar.addEventListener('keydown', (e) => {
    const w = $('#listPane').getBoundingClientRect().width;
    if (e.key === 'ArrowLeft') setWidth(w - 24);
    else if (e.key === 'ArrowRight') setWidth(w + 24);
    else if (e.key === 'Enter' || e.key === ' ') toggleList();
    else return;
    e.preventDefault();
  });
})();

applyLayout();

function applyRail() {
  const collapsed = localStorage.getItem('mimnotes.railCollapsed') === '1';
  $('#app').classList.toggle('rail-collapsed', collapsed);
  const btn = $('#railToggle');
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-expanded', String(!collapsed));
}

$('#railToggle').addEventListener('click', () => {
  const collapsed = localStorage.getItem('mimnotes.railCollapsed') === '1';
  localStorage.setItem('mimnotes.railCollapsed', collapsed ? '0' : '1');
  applyRail();
});

applyRail();

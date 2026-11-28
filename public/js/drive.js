// Google Drive backup set up from the app.
import { api } from './sync.js';
import { go } from './app.js';
import { $, ago, confirmDialog, el, fill, icon, toast } from './ui.js';

function describeDrive(d) {
  if (!d) return 'Unknown';
  if (!d.available) return 'Not available on this server';
  if (!d.connected) return 'Not connected';
  if (d.uploading) return 'Uploading…';
  if (d.lastError && (!d.lastUpload || d.lastErrorAt > d.lastUpload)) return `Upload problem: ${d.lastError}`;
  return d.lastUpload ? `Connected · last upload ${ago(Date.parse(d.lastUpload))}` : 'Connected · first upload soon';
}

export function showDriveInfo(d) {
  $('#driveInfo').textContent = describeDrive(d);
  $('#driveBtn').textContent = d?.connected ? 'Manage' : 'Set up';
}

$('#driveBtn').addEventListener('click', async () => {
  $('#menu').close();
  $('#driveDialog').showModal();
  fill($('#driveBody'), el('p', { class: 'muted', text: 'Checking…' }));
  try {
    renderDrive((await api.drive()).data);
  } catch (err) {
    renderDrive(null, err.message);
  }
});

$('#driveDialog').addEventListener('close', () => {
  if (driveFlow.started) api.driveCancel().catch(() => {});
  driveFlow.started = false;
});

const driveFlow = { started: false };

function renderDrive(d, error = '') {
  const body = $('#driveBody');
  const err = el('p', { class: 'error', role: 'alert', text: error, hidden: !error });
  if (!d) return fill(body, err);
  if (!d.available) {
    return fill(body, 
      el('p', { text: 'This server was built without rclone, which does the uploading.' }),
      el('p', { class: 'muted small', text: 'On the server, update and rebuild: git pull, then docker compose up -d --build. Then open this again.' }),
      err,
    );
  }
  if (d.connected) {
    const upload = el('button', { class: 'btn primary', type: 'button', text: d.uploading ? 'Uploading…' : 'Upload now', disabled: d.uploading, onclick: async () => {
      upload.disabled = true;
      upload.textContent = 'Uploading…';
      try { renderDrive((await api.driveUpload()).data); } catch (ex) { renderDrive(d, ex.message); }
    } });
    return fill(body, 
      el('p', { class: 'drive-ok' }, icon('task'), ` Connected. Backups go to the folder "${d.folder}" in your Google Drive.`),
      el('p', { class: 'muted small', text: describeDrive(d) }),
      el('p', { class: 'muted small', text: 'mimnotes can only see the files it puts there (Google "drive.file" access), not the rest of your Drive.' }),
      err,
      el('div', { class: 'row' },
        upload,
        el('button', { class: 'btn danger-text', type: 'button', text: 'Disconnect', onclick: async () => {
          if (!(await confirmDialog('Disconnect Google Drive?', 'New backups stop going to Drive. Files already there stay.', 'Disconnect'))) return;
          try { renderDrive((await api.driveDisconnect()).data); } catch (ex) { renderDrive(d, ex.message); }
        } }),
      ),
    );
  }

  // Not connected: three steps.
  const paste = el('input', { id: 'drivePaste', type: 'url', placeholder: 'http://127.0.0.1:53682/?state=…&code=…', autocomplete: 'off', spellcheck: false, 'aria-label': 'Address of the page Google opened' });
  const finish = el('button', { class: 'btn primary', type: 'button', text: 'Finish', disabled: true, onclick: async () => {
    finish.disabled = true;
    finish.textContent = 'Connecting…';
    try {
      const { data } = await api.driveFinish(paste.value);
      driveFlow.started = false;
      toast('Google Drive connected');
      renderDrive(data);
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      finish.disabled = false;
      finish.textContent = 'Finish';
    }
  } });
  paste.addEventListener('input', () => { finish.disabled = !paste.value.includes('code='); });
  paste.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!finish.disabled) finish.click(); } });
  const linkBox = el('div', { class: 'drive-link', hidden: true });
  const start = el('button', { class: 'btn primary', type: 'button', text: 'Open Google sign-in', onclick: async () => {
    // Open the window now (in the click), so pop-up blockers allow it; point it at Google once known.
    const win = window.open('', '_blank');
    start.disabled = true;
    start.textContent = 'Starting…';
    err.hidden = true;
    try {
      const { data } = await api.driveConnect();
      driveFlow.started = true;
      if (win) { win.opener = null; win.location.href = data.url; }
      fill(linkBox, el('a', { href: data.url, target: '_blank', rel: 'noopener noreferrer', text: 'Sign-in did not open? Tap here.' }));
      linkBox.hidden = false;
      start.textContent = 'Open it again';
      paste.focus();
    } catch (ex) {
      win?.close();
      err.textContent = ex.message;
      err.hidden = false;
      start.textContent = 'Open Google sign-in';
    } finally {
      start.disabled = false;
    }
  } });
  fill(body, 
    el('p', { class: 'muted small', text: 'Nightly backups (all notes, journal and links; secrets stay encrypted) are copied to a folder in your Google Drive. 30 days are kept.' }),
    el('ol', { class: 'drive-steps' },
      el('li', {}, el('strong', { text: 'Sign in to Google' }), el('div', { class: 'row' }, start), linkBox),
      el('li', {}, el('strong', { text: 'Press Allow.' }), ' Google then opens a page that ', el('em', { text: 'does not load' }), ' ("This site can\'t be reached"). That is expected.'),
      el('li', {}, el('strong', { text: 'Copy that page\'s address' }), ' from the address bar (it starts with http://127.0.0.1:53682) and paste it here:', paste),
    ),
    err,
    el('div', { class: 'row end' }, finish),
  );
}

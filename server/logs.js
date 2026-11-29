// The app's own log, shown in the app (⋯ → Logs) so problems can be seen without a terminal.
// Lines from the server (everything it prints) and from devices (uploads, errors in the page) are kept in
// DATA_DIR/logs.jsonl, one JSON object per line: { t, level: info|warn|error, source, msg }.
// Only the newest KEEP lines are kept; the file is rewritten when it grows past that.
import fs from 'node:fs';

const KEEP = 3000;
const MAX_MSG = 2000;
export const LEVELS = new Set(['info', 'warn', 'error']);

// A level for a server message: given at the start ("[error] …", "[warn] …", "[info] …", which is then
// removed), or else guessed from its words (most log() calls don't say).
export function splitLevel(msg) {
  const m = /^\[(info|warn|error)\] /.exec(msg);
  return m ? [m[1], msg.slice(m[0].length)] : [levelOf(msg), msg];
}

export function levelOf(msg) {
  if (/\b(fail(ed|s)?|error|could not|cannot|refused|denied|too large|cut off|stopped|stuck|full)\b/i.test(msg)) return 'error';
  if (/\b(skipped|warning|slow|retry|late|not found|expired)\b/i.test(msg)) return 'warn';
  return 'info';
}

export class Logs {
  constructor(file) {
    this.file = file;
    this.entries = [];
    this.lines = 0;
    try {
      const text = fs.readFileSync(file, 'utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        try { this.entries.push(JSON.parse(line)); } catch { /* a cut line */ }
      }
      this.entries = this.entries.slice(-KEEP);
      this.lines = text.split('\n').length;
    } catch { /* first start */ }
  }

  add(level, msg, source = 'server', t = Date.now()) {
    const e = { t, level: LEVELS.has(level) ? level : 'info', source: String(source).slice(0, 80), msg: String(msg).slice(0, MAX_MSG) };
    this.entries.push(e);
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
    try {
      if (++this.lines > KEEP * 1.5) {
        fs.writeFileSync(this.file, this.entries.map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 });
        this.lines = this.entries.length;
      } else {
        fs.appendFileSync(this.file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
      }
    } catch { /* the log must never break the app */ }
    return e;
  }

  // Newest last; at most `limit`.
  list(limit = 1000) {
    return this.entries.slice(-Math.min(Math.max(Number(limit) || 1000, 1), KEEP));
  }

  clear() {
    this.entries = [];
    this.lines = 0;
    try { fs.writeFileSync(this.file, '', { mode: 0o600 }); } catch { /* ignore */ }
  }
}

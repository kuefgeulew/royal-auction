'use strict';
/*
 * Durable JSON state with atomic replace (write temp file, fsync, rename) and group commit:
 * every mutation made in the same event-loop turn is written once, and callers are only
 * acknowledged after that write has reached disk.
 */
const fs = require('fs');
const path = require('path');

function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

class Store {
  constructor(dir, { fsync = true } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'state.json');
    this.tmp = path.join(dir, 'state.json.tmp');
    this.auditFile = path.join(dir, 'audit.log');
    this.fsync = fsync;
    this.pending = [];
    this.scheduled = false;
    this.getState = null;
    this.writes = 0;
    fs.mkdirSync(dir, { recursive: true });
  }

  load() {
    for (const f of [this.file, this.tmp]) {
      try {
        if (!fs.existsSync(f)) continue;
        const obj = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (obj && typeof obj === 'object') return obj;
      } catch (e) {
        console.error(`[store] could not read ${path.basename(f)}: ${e.message}`);
      }
    }
    return null;
  }

  writeNow(state) {
    const data = JSON.stringify(state);
    const fd = fs.openSync(this.tmp, 'w');
    try {
      fs.writeSync(fd, data);
      if (this.fsync) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(this.tmp, this.file); break; }
      catch (e) {
        // Windows antivirus/indexers can briefly lock the target file.
        if (attempt >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
        sleepSync(25 * (attempt + 1));
      }
    }
    this.writes++;
  }

  /** Returns a promise resolved once the current in-memory state is on disk. */
  commit() {
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      if (!this.scheduled) {
        this.scheduled = true;
        setImmediate(() => this.flush());
      }
    });
  }

  flush() {
    this.scheduled = false;
    const waiters = this.pending;
    this.pending = [];
    if (!waiters.length) return;
    try {
      this.writeNow(this.getState());
      waiters.forEach((w) => w.resolve());
    } catch (e) {
      console.error('[store] SAVE FAILED:', e.message);
      waiters.forEach((w) => w.reject(e));
    }
  }

  audit(entry) {
    try { fs.appendFileSync(this.auditFile, JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n'); }
    catch (e) { console.error('[store] audit write failed:', e.message); }
  }
}

module.exports = { Store };

// A simulated ncSender and grblHAL plasma and laser machine for the Plasma & Laser Control window.
//
// Serves plugin/config.html in a page shaped like an ncSender dialog and
// answers the HTTP API the window uses. The real plugin/commands.js runs
// behind it the way ncSender runs it: the export line stripped, settings
// built with buildInitialConfig, onRequest for the window, onGcodeProgramLoad
// when a program loads and onAfterJobEnd when a job ends.
// Controller output reaches the page the way ncSender's PluginDialog sends it:
// window.postMessage({ type: 'cnc-data', data }).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLUGIN_ID = 'com.gedasdev.plasmacontrol';

export // Copied from ncSender's src/NcSender.Client/src/components/PluginDialog.vue
// (scoped :deep rules, as Vue compiles them) and from PluginsTab.vue's page
// for the settings panel. Plugin windows must look right under both.
const HOST_DIALOG_CSS = `
.plugin-dialog-content[data-v-5f3a] h1, .plugin-dialog-content[data-v-5f3a] h2, .plugin-dialog-content[data-v-5f3a] h3,
.plugin-dialog-content[data-v-5f3a] h4, .plugin-dialog-content[data-v-5f3a] h5, .plugin-dialog-content[data-v-5f3a] h6 { margin-top: 0; color: var(--color-text-primary); }
.plugin-dialog-content[data-v-5f3a] p { margin: var(--gap-sm) 0; line-height: 1.5; }
.plugin-dialog-content[data-v-5f3a] pre { background: var(--color-surface-muted); padding: var(--gap-sm); border-radius: var(--radius-small); overflow-x: auto; font-family: 'JetBrains Mono', monospace; font-size: 0.85rem; }
.plugin-dialog-content[data-v-5f3a] button { background: var(--color-accent); color: white; border: none; padding: var(--gap-sm) var(--gap-md); border-radius: var(--radius-small); cursor: pointer; font-weight: 500; transition: opacity 0.2s ease; }
.plugin-dialog-content[data-v-5f3a] button:hover { opacity: 0.9; }`;
const HOST_SETTINGS_CSS = `
textarea, input[type="text"], input[type="number"] { background: var(--color-surface) !important; border: 1px solid var(--color-border) !important; border-radius: var(--radius-small) !important;
  color: var(--color-text-primary) !important; padding: 8px 12px !important; width: 100% !important; font-family: inherit !important; font-size: 14px !important; }
textarea:focus, input:focus { outline: none !important; border-color: var(--color-accent) !important; }
label { display: block; margin-bottom: 8px; font-weight: 500; color: var(--color-text-primary); }
h1, h2, h3, h4 { color: var(--color-text-primary); margin-top: 0; }`;

const THEME = `
:root { --color-bg:#12151c; --color-surface:#1f2430; --color-surface-muted:#262c3a; --color-border:#3a4254;
  --color-text-primary:#e6e9ef; --color-text-secondary:#9aa3b5; --color-accent:#4a90e2;
  --color-success:#43a047; --color-danger:#e53935; --radius-small:10px; --gap-sm:16px; --gap-md:24px; }
html,body { margin:0; min-height:100%; background:#12151c; font-family:-apple-system,'Segoe UI',sans-serif; }
.app-bar { height:44px; background:#181c25; border-bottom:1px solid #2b3140; color:#9aa3b5; display:flex; align-items:center; padding:0 16px; font-size:14px; }
.app-bar b { color:#e6e9ef; margin-right:18px; }
.backdrop { position:fixed; inset:44px 0 0 0; background:rgba(0,0,0,.45); display:flex; align-items:flex-start; justify-content:center; overflow:auto; }
.dlg { margin:20px 10px; width:1200px; max-width:calc(100vw - 20px); background:var(--color-surface); border:1px solid var(--color-border); border-radius:10px; box-shadow:0 20px 60px rgba(0,0,0,.6); }
.dlg-head { display:flex; justify-content:space-between; align-items:center; padding:10px 16px; border-bottom:1px solid var(--color-border); color:var(--color-text-primary); font-weight:600; }
`;

export const DEFAULT_FW = {
  '13': '0', '30': '1000', '31': '0', '32': '0', '350': '2', '351': '1.5', '352': '1', '356': '90', '357': '50', '358': '3', '359': '1', '360': '3',
  '366': '-1', '367': '0', '368': '1', '369': '2', '682': '50'
};

export const SAMPLE_LASER = [
  'G21 G90',
  '(Flange, 12 mm mild steel, oxygen)',
  'G0 X10 Y10',
  'M8',
  'M4 S1000',
  'G1 X60 Y10 F1900',
  'G1 X60 Y60',
  'G1 X10 Y60',
  'G1 X10 Y10',
  'M5',
  'M9',
  'M30'
].join('\n');

export const SAMPLE_PROGRAM = [
  'G21 G90',
  '(Bracket, 6 mm mild steel)',
  'G0 X10 Y10',
  'M3 S1000',
  'G1 X110 Y10 F1300',
  'G1 X110 Y60',
  'G1 X10 Y60',
  'G1 X10 Y10',
  'M5',
  'G0 X60 Y35',
  'M3 S1000',
  'G2 X60 Y35 I10 J0 F1300',
  'M5',
  'G0 X0 Y0',
  'M30'
].join('\n');

function loadPlugin() {
  const src = fs.readFileSync(path.join(ROOT, 'plugin', 'commands.js'), 'utf8').replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, '');
  return src;
}

export class Sim {
  constructor(opts = {}) {
    this.fw = Object.assign({}, DEFAULT_FW, opts.fw || {});
    for (const k of opts.dropSettings || []) delete this.fw[k];
    this.noPlugin = !!opts.noPlugin;
    if (this.noPlugin) for (const k of Object.keys(this.fw)) if (Number(k) >= 350) delete this.fw[k];
    this.uploads = [];
    this.uploadFails = false;
    this.connected = opts.connected !== false;
    this.status = opts.status || 'Idle';
    this.homed = opts.homed !== false;
    this.mpos = { x: 0, y: 0, z: -5 };
    this.wco = { x: 0, y: 0, z: -40 };
    this.plateMz = opts.plateMz === undefined ? -50 : opts.plateMz; // machine Z where the torch touches the plate
    this.pins = '';
    this.acc = '';
    this.thc = { volts: 0, letters: 'E' };
    this.job = opts.program === null ? null : { filename: 'bracket.nc', status: null, loadedAt: '2026-12-05T09:00:00Z', currentLine: 0 };
    this.programText = opts.program === null ? null : (opts.program || SAMPLE_PROGRAM);
    if (opts.filename && this.job) this.job.filename = opts.filename;
    this.sent = [];
    this.material = null;
    this.notices = [];
    this.storage = opts.storage === undefined ? null : JSON.parse(JSON.stringify(opts.storage));
    this.settings = opts.settings === undefined ? {} : opts.settings;
    this.pluginRunning = opts.pluginRunning !== false;
    this.clients = [];
    this.hasUpdate = !!opts.hasUpdate;
    this.updated = false;
    this.lastWrite = null;
    this.loadPluginEngine();
    if (this.programText !== null) this.runProgramLoad();
  }

  loadPluginEngine() {
    const self = this;
    this.ctx = {
      pluginContext: {
        storage: {
          get: () => (self.storage === null ? null : JSON.parse(JSON.stringify(self.storage))),
          set: (v) => { self.storage = JSON.parse(JSON.stringify(v)); return true; }
        },
        getProgram: () => (self.programText === null ? null : { text: self.programText, lineSec: self.lineSec(), stamp: String(self.job && self.job.loadedAt) }),
        getFirmwareSetting: (id) => { const v = self.fw[String(id).replace('$', '')]; return v === undefined || v === '' || !isFinite(Number(v)) ? null : Number(v); },
        getServerState: () => ({ machineStatus: self.status, jobStatus: self.job ? self.job.status : null, line: self.job ? self.job.currentLine : 0, connected: self.connected }),
        showNotice: (title, message, details) => { self.notices.push({ title, message, details }); },
        log: () => { throw new Error('pluginContext.log must not be used'); }
      },
      Date, Math, JSON
    };
    vm.createContext(this.ctx);
    vm.runInContext(loadPlugin(), this.ctx);
    this.cfg = this.ctx.buildInitialConfig(JSON.parse(JSON.stringify(this.settings)));
    this.ctx.onSettingsApplied(this.cfg, { reason: 'load' });
  }

  lineSec() {
    return this.programText.split(/\r\n|\r|\n/).map((l) => (/^\s*G0*[0-3](?![0-9.])/i.test(l) ? 2 : 0));
  }

  runProgramLoad() {
    this.programText = this.ctx.onGcodeProgramLoad(this.programText, { filename: this.job.filename }, this.cfg);
  }

  wpos() { return { x: this.mpos.x - this.wco.x, y: this.mpos.y - this.wco.y, z: this.mpos.z - this.wco.z }; }

  // full: the answer to 0x87. grblHAL sends A: only when it has changed or in
  // a full report, which ends in |FW:grblHAL.
  statusLine(full = true) {
    const f = (n) => n.toFixed(3);
    let s = '<' + this.status + '|MPos:' + f(this.mpos.x) + ',' + f(this.mpos.y) + ',' + f(this.mpos.z) + '|FS:0,0|WCO:' + f(this.wco.x) + ',' + f(this.wco.y) + ',' + f(this.wco.z);
    if (this.pins) s += '|Pn:' + this.pins;
    if (full) s += '|A:' + this.acc;
    if (!this.noPlugin && this.fw['350'] !== '0') s += '|THC:' + this.thc.volts.toFixed(1) + (this.thc.letters ? ',' + this.thc.letters : '');
    return s + (full ? '|FW:grblHAL' : '') + '>';
  }

  serverState() {
    const f = (o) => [o.x, o.y, o.z].map((n) => n.toFixed(3)).join(',');
    return {
      senderStatus: this.connected ? 'idle' : 'disconnected',
      machineState: { connected: this.connected, status: this.connected ? this.status : 'Unknown', homed: this.homed, Pn: this.pins, MPos: f(this.mpos), WPos: f(this.wpos()), WCO: f(this.wco) },
      jobLoaded: this.job ? { filename: this.job.filename, status: this.job.status, loadedAt: this.job.loadedAt, currentLine: this.job.currentLine } : null
    };
  }

  emit(type, payload) {
    const msg = 'data: ' + JSON.stringify(Object.assign({ type }, payload)) + '\n\n';
    for (const c of this.clients) c.write(msg);
  }

  data(line) { if (/^(error:|ALARM)/.test(line)) this.failed = true; this.emit('cnc-data', { data: line }); }

  // What ncSender's send-command does to a line before it goes out.
  ncsenderCase(cmd) {
    if (cmd.length === 1) return cmd;
    const preserve = cmd.startsWith('%') || cmd.includes('[') || /NCSENDER_PAUSE/i.test(cmd);
    return preserve ? cmd : cmd.toUpperCase();
  }

  command(raw) {
    let cmd = raw.trim();
    if (/^0x87$/i.test(cmd)) cmd = '\x87';
    if (!this.connected) return { status: 500, body: 'CNC controller is not connected' };
    const out = this.ncsenderCase(cmd);
    // Held back by ncSender itself, or refused by the controller: ncSender
    // answers 200 for both, with the outcome in the body.
    if (this.holdBack && this.holdBack.test(out)) return { status: 200, body: { status: 'skipped', reason: 'Command cancelled: not allowed during HOLD' } };
    this.sent.push(out);
    if (this.refuse && this.refuse.test(out)) { this.data('error:20'); return { status: 200, body: { status: 'error', error: { message: 'error:20' } } }; }
    this.failed = false;
    this.execute(out);
    return { status: 200, body: { status: this.failed ? 'error' : 'success' } };
  }

  execute(cmd) {
    if (cmd === '\x87' || cmd === '?') { this.data(this.statusLine(cmd !== '?')); return; }
    if (cmd === '$I') {
      ['[VER:1.1f.20251015:]', '[OPT:VNMSL,35,1024,3,0]', '[NEWOPT:ENUMS,RT+,HOME,PROBES=1' + (this.noPlugin ? '' : ',THC') + ']', '[FIRMWARE:grblHAL]',
        ...(this.noPlugin ? [] : ['[PLUGIN:PLASMA (Up/down) v0.27]']), '[AUX IO:4,4,1,0]', 'ok'].forEach((l) => this.data(l));
      return;
    }
    if (this.status === 'Alarm') { this.data('error:9'); return; }
    let m;
    if ((m = /^\$(\d+)=(.*)$/.exec(cmd))) {
      if (this.fw[m[1]] === undefined) { this.data('error:3'); return; }
      this.fw[m[1]] = m[2];
      this.data('ok');
      return;
    }
    if ((m = /^\((o=0,[^)]*)\)$/.exec(cmd))) {
      const params = {};
      m[1].split(',').forEach((p) => { const [k, v] = p.split('='); params[k] = v; });
      if (this.noPlugin) { this.data('ok'); return; }
      if (!params.ph || !params.pd || !params.ch || !params.fr) { this.data('error:36'); return; }
      this.material = params;
      this.data('[MSG:' + (params.na || 'No name') + ']');
      this.data('ok');
      return;
    }
    if (this.oldPrb && cmd === 'G21 G90') this.data('[PRB:0.000,0.000,-10.000:1]');
    if ((m = /^G38\.2 Z(-?[\d.]+) F([\d.]+)$/.exec(cmd))) {
      const targetM = Number(m[1]) + this.wco.z;
      if (targetM <= this.plateMz) {
        this.mpos.z = this.plateMz;
        const w = this.wpos();
        if (!this.noPrb) this.data('[PRB:' + this.mpos.x.toFixed(3) + ',' + this.mpos.y.toFixed(3) + ',' + this.mpos.z.toFixed(3) + ':1]');
        this.data('ok');
        void w;
      } else {
        this.mpos.z = targetM;
        this.status = 'Alarm';
        this.data('ALARM:5');
      }
      return;
    }
    if ((m = /^G10 L20 P0 Z(-?[\d.]+)$/.exec(cmd))) { this.wco.z = this.mpos.z - Number(m[1]); this.data('ok'); return; }
    if ((m = /^G0 Z(-?[\d.]+)$/.exec(cmd))) { this.mpos.z = Number(m[1]) + this.wco.z; this.data('ok'); return; }
    this.data('ok');
  }

  request(body) {
    if (!this.pluginRunning) return { status: 404, body: { error: "The plugin isn't running or takes no requests" } };
    const ans = this.ctx.onRequest(JSON.parse(JSON.stringify(body)));
    return { status: 200, body: JSON.parse(JSON.stringify(ans === undefined ? null : ans)) };
  }

  saveSettings(obj) {
    this.settings = obj;
    this.lastWrite = obj;
    this.loadPluginEngine();
  }

  loadTemp(content, filename) {
    this.programText = content;
    this.job = { filename, status: null, loadedAt: new Date().toISOString(), currentLine: 0 };
    this.runProgramLoad();
  }

  finishJob(status = 'completed', line = 0) {
    this.job.status = status;
    this.job.currentLine = line;
    this.ctx.onAfterJobEnd(this.cfg);
  }

  handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const send = (status, body, type) => {
      res.writeHead(status, { 'Content-Type': type || (typeof body === 'string' ? 'text/plain' : 'application/json'), 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = () => { try { return JSON.parse(raw || '{}'); } catch (e) { return null; } };
      const p = url.pathname;
      if (p === '/') {
        const html = fs.readFileSync(path.join(ROOT, 'plugin', 'config.html'), 'utf8').replace(/__SERVER_PORT__/g, String(this.port));
        // ncSender's own styles for plugin windows: the tools menu opens the
        // window in PluginDialog.vue, Settings > Plugins in a page of its own.
        const host = url.searchParams.get('host') === 'settings' ? HOST_SETTINGS_CSS : HOST_DIALOG_CSS;
        return send(200, `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${THEME}</style><style>${host}</style></head><body>
<div class="app-bar"><b>ncSender</b> Simulated machine</div><div class="backdrop"><div class="dlg"><div class="dlg-head">Plasma &amp; Laser Control <span>×</span></div><div id="dlg-body" class="plugin-dialog-content" data-v-5f3a>${html}</div></div></div>
<script>
(function(){ var es = new EventSource('/sim/stream'); es.onmessage = function(e){ var d = JSON.parse(e.data); window.postMessage(d, '*'); };
  window.__closed = false; window.addEventListener('message', function(e){ if (e.data && e.data.type === 'close-plugin-dialog') { window.__closed = true; var b = document.getElementById('dlg-body'); b.parentNode.removeChild(b); } });
  fetch('/api/server-state').then(function(r){return r.json();}).then(function(s){ window.postMessage({type:'server-state-update', state:s}, '*'); });
})();
</script></body></html>`, 'text/html');
      }
      if (p === '/sim/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(': hi\n\n');
        this.clients.push(res);
        res.on('close', () => { this.clients = this.clients.filter((c) => c !== res); });
        return;
      }
      if (p === '/api/server-state') return send(200, this.serverState());
      if (p === '/api/firmware') {
        const settings = {};
        if (this.connected || !url.searchParams.has('refresh')) for (const k of Object.keys(this.fw)) settings[k] = { value: this.fw[k] };
        return send(200, { settings });
      }
      if (p === '/api/send-command' && req.method === 'POST') {
        const b = json();
        if (!b || !b.command) return send(400, 'Command is required');
        const r = this.command(String(b.command));
        return send(r.status, r.body);
      }
      if (p === `/api/plugins/${PLUGIN_ID}/request` && req.method === 'POST') {
        const b = json();
        if (!b) return send(400, { error: 'Invalid JSON' });
        try { const r = this.request(b); return send(r.status, r.body); } catch (e) { return send(400, { error: String(e.message) }); }
      }
      if (p === `/api/plugins/${PLUGIN_ID}/settings`) {
        if (req.method === 'PUT') { const b = json(); if (!b) return send(400, { error: 'Invalid settings' }); this.saveSettings(b); return send(200, { success: true }); }
        return send(200, this.settings);
      }
      if (p === `/api/plugins/${PLUGIN_ID}/check-update`) return send(200, { hasUpdate: this.hasUpdate && !this.updated, currentVersion: '0.2.0', latestVersion: '0.3.0', releaseNotes: "## What's Changed\n\n### New Features\n- **Example**: a newer version." });
      if (p === `/api/plugins/${PLUGIN_ID}/update` && req.method === 'POST') { this.updated = true; return send(200, { success: true }); }
      if (p === '/api/gcode-files/load-temp' && req.method === 'POST') {
        const b = json();
        if (!b || b.content == null || b.filename == null) return send(400, 'Content and filename are required');
        this.loadTemp(b.content, b.filename);
        return send(200, { success: true });
      }
      // ncSender's upload: saves the file and loads it as the program.
      if (p === '/api/gcode-files' && req.method === 'POST') {
        const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(req.headers['content-type'] || '');
        if (!m) return send(400, { error: 'Form data required' });
        const parts = raw.split('--' + (m[1] || m[2]));
        let file = null;
        for (const part of parts) {
          const h = /Content-Disposition: form-data; name="file"; filename="([^"]*)"\r\n(?:[^\r\n]+\r\n)*\r\n([\s\S]*)\r\n$/i.exec(part);
          if (h) file = { name: h[1], content: h[2] };
        }
        if (!file || !file.content) return send(400, { error: 'No file provided' });
        if (this.uploadFails) return send(500, { error: 'Disk full' });
        this.uploads.push(file);
        this.loadTemp(file.content, file.name);
        return send(200, { success: true, path: file.name });
      }
      if (p === '/api/gcode-job' && req.method === 'POST') { this.jobStarted = true; return send(500, { error: 'A plugin must never start a job' }); }
      return send(404, { error: 'not found: ' + p });
    });
  }

  start() {
    return new Promise((resolve) => {
      this.server = http.createServer((q, r) => this.handle(q, r));
      this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve(this); });
    });
  }

  stop() {
    for (const c of this.clients) { try { c.end(); } catch (e) { /* gone */ } }
    return new Promise((r) => this.server.close(() => r()));
  }

  setState(patch) {
    Object.assign(this, patch);
    this.emit('server-state-update', { state: this.serverState() });
  }
}

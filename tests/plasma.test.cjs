/* Tests for Plasma Control: plugin/commands.js run the way ncSender runs it,
   the window's core logic (the PC-CORE block of plugin/config.html), and
   checks across the plugin files. Usage: node tests/plasma.test.cjs */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const COMMANDS = read('plugin/commands.js');
const HTML = read('plugin/config.html');
const MANIFEST = JSON.parse(read('plugin/manifest.json'));

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
const PLASMA_OFF = { slowStart: { length: 0, speed: 50 }, holeDiameter: 0, holeSpeed: 60 };
const plain = (o) => JSON.parse(JSON.stringify(o));

// commands.js as ncSender loads it: the export line stripped, run as a script.
function plugin(opts = {}) {
  let store = opts.storage === undefined ? null : plain(opts.storage);
  const notices = [];
  const state = Object.assign({ machineStatus: 'Idle', jobStatus: 'completed', line: 0 }, opts.state || {});
  const program = opts.program === undefined ? null : opts.program;
  const ctx = {
    pluginContext: {
      storage: { get: () => (store === null ? null : plain(store)), set: (v) => { store = plain(v); return true; } },
      getServerState: () => state,
      getProgram: () => program,
      showNotice: (t, m, d) => notices.push({ t, m, d }),
      log: () => { throw new Error('pluginContext.log must never be called'); }
    }
  };
  if (opts.fw) ctx.pluginContext.getFirmwareSetting = (id) => (opts.fw[id] === undefined ? null : opts.fw[id]);
  if (opts.brokenStorage) ctx.pluginContext.storage = { get: () => { throw new Error('disk'); }, set: () => { throw new Error('disk'); } };
  vm.createContext(ctx);
  vm.runInContext(COMMANDS.replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, ''), ctx);
  return { ctx, notices, state, store: () => store };
}

const core = /\/\* PC-CORE-START[\s\S]*?\/\* PC-CORE-END \*\//.exec(HTML);
assert(core, 'config.html has a PC-CORE block');
const sandbox = {};
vm.runInNewContext(core[0] + '\nthis.PC = PC;', sandbox);
const PC = sandbox.PC;

const PROGRAM = [
  'G21 G90', 'G0 X10 Y10', 'M3 S1000', 'G1 X110 Y10 F1300', 'G1 X110 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'M5',
  'G0 X60 Y35', 'M3', 'G2 X60 Y35 I10 J0', 'M5', 'G0 X0 Y0', 'M30'
].join('\n');

// ---------- files ----------

test('commands.js is ES5, never logs through the plugin context, exports its hooks', () => {
  const acorn = require('acorn');
  acorn.parse(COMMANDS.replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, ''), { ecmaVersion: 5 });
  assert(!/(ctx|pluginContext)\.log\(/.test(COMMANDS));
  assert(!/(ctx|pluginContext)\.log\(/.test(read('plugin/index.js')));
  for (const fn of ['buildInitialConfig', 'onGcodeProgramLoad', 'onAfterJobEnd', 'onRequest', 'onSettingsApplied']) {
    assert(new RegExp('export \\{[^}]*\\b' + fn + '\\b').test(COMMANDS), fn + ' exported');
  }
  // ncSender strips exactly this line; anything after it would break loading.
  assert(/export \{[^}]*\};?\s*$/.test(COMMANDS));
});

test('manifest: id, version, events, entry files and the window are in place', () => {
  assert.strictEqual(MANIFEST.id, 'com.gedasdev.plasmacontrol');
  assert(/^\d+\.\d+\.\d+(-beta\.\d+)?$/.test(MANIFEST.version));
  assert.deepStrictEqual(MANIFEST.events.slice().sort(), ['onAfterJobEnd', 'onGcodeProgramLoad']);
  for (const f of [MANIFEST.commands, MANIFEST.configUi, MANIFEST.entry, MANIFEST.icon]) assert(fs.existsSync(path.join(ROOT, 'plugin', f)), f);
  assert.strictEqual(MANIFEST.toolMenu[0].clientOnly, true);
  const [a, b, c] = MANIFEST.minAppVersion.split('.').map(Number);
  assert(a > 2 || (a === 2 && (b > 0 || c >= 225)), 'minAppVersion at least 2.0.225 (onRequest, getProgram, storage)');
  assert.deepStrictEqual(MANIFEST.permissions, [], 'no network or files permission is needed');
});

test('one version everywhere: manifest, code, README, release notes, registry entry', () => {
  const v = MANIFEST.version;
  assert(COMMANDS.includes("var PC_VERSION = '" + v + "'"), 'PC_VERSION');
  assert(read('README.md').includes('**Version ' + v + '**'), 'README');
  assert.strictEqual(JSON.parse(read('docs/registry-entry.json')).version, v, 'registry entry');
  const notes = read('latest_release.md');
  assert(notes.startsWith("## What's Changed"), 'release notes start like ncSender\'s');
  assert(!/`|\| ---|✅|🔥/.test(notes), 'release notes have no backticks, tables or emoji');
  for (const m of notes.matchAll(/\bv?(\d+\.\d+\.\d+)\b/g)) assert.strictEqual(m[1], v, 'version named in the notes');
  for (const pic of read('README.md').matchAll(/\]\((docs\/[^)]+|plugin\/[^)]+|icon\.png)\)/g)) assert(fs.existsSync(path.join(ROOT, pic[1])), 'README picture ' + pic[1]);
});

test('the window uses the plugin id from the manifest and never starts a job', () => {
  assert(HTML.includes("var PLUGIN_ID = '" + MANIFEST.id + "'"));
  assert(!/\/api\/gcode-job['"]/.test(HTML), 'no call to start a job');
  assert(!/\balert\(|\bconfirm\(|\bprompt\(/.test(HTML), 'no browser dialogs');
  // Everything the window sends goes through these calls; a new one must be looked at.
  const calls = [...new Set(HTML.match(/\b(send|sendLines)\([^;)\n]*/g) || [])].sort();
  assert.deepStrictEqual(calls, ["send('$I', true", "send('0x87', true", 'send(command, quiet', 'send(j.line, false', 'send(line, false', 'sendLines(lines', 'sendLines(lines.slice(0, 1', 'sendLines(lines.slice(1, 2', 'sendLines(lines.slice(2', 'sendLines(w.lines'].sort());
  // And none of what feeds them can switch on the torch or the laser.
  const fed = [].concat(PC.probeLines({ feed: 300, distance: 50 }, { x: 0, y: 0, z: 10 }, 1, 2), PC.settingWrites({ 32: '1', 30: '255', 350: '2', 367: '1' }, {}, 4).lines);
  fed.forEach((l) => assert(!/M0*[34](?![0-9.])/i.test(l), l));
  assert(/var lines = \[j\.line\]\.concat\(j\.focusLine \? \[j\.focusLine\] : \[\]\);/.test(HTML), 'Prepare laser cut sends only the material line and the focus line from commands.js');
});

// ---------- settings ----------

test('settings: empty, missing and nonsense settings give safe defaults', () => {
  const { ctx } = plugin();
  for (const raw of [undefined, null, {}, 'x', 42, { materials: 'no', probe: 7, selectedMaterialId: {}, checkOnLoad: 'x' }, { materials: [] }, { materials: [null, { feed: 'x' }] }, { materials: { length: 3 } }]) {
    const c = ctx.buildInitialConfig(raw);
    assert.strictEqual(c.materials.length, 5);
    assert.strictEqual(c.selectedMaterialId, 'ms-3');
    assert.strictEqual(c.checkOnLoad, true);
    assert.strictEqual(c.noticeOnLoad, false, 'notices are off by default');
    assert.deepStrictEqual(plain(c.probe), { feed: 300, distance: 50, switchOffset: 0, retract: 10 });
  }
});

test('settings: saved materials load unchanged, bad ones are dropped, ids stay unique', () => {
  const { ctx } = plugin();
  const saved = {
    machineName: 'Table', selectedMaterialId: 'ss-2',
    materials: [
      { id: 'ss-2', group: 'Stainless', thickness: 2, amps: 30, pierceHeight: 3, pierceDelay: 0.2, cutHeight: 1, feed: 3000, kerf: 1.2, cutVolts: 110, thc: false },
      { id: 'ss-2', group: 'Stainless', thickness: 3, amps: 40, pierceHeight: 3, pierceDelay: 0.3, cutHeight: 1, feed: 2000, kerf: 1.3, cutVolts: null, thc: true },
      { id: 'bad', group: 'X', feed: 'fast' }, null, 'x', { id: 'neg', pierceHeight: -1, pierceDelay: 0, cutHeight: 1, feed: 100 }
    ],
    probe: { feed: 200, distance: 30, switchOffset: 1.5, retract: 12 }
  };
  const c = plain(ctx.buildInitialConfig(saved));
  assert.strictEqual(c.materials.length, 2);
  // Kept as saved; the 0.4.0 program settings are added, off.
  assert.deepStrictEqual(c.materials[0], Object.assign({}, saved.materials[0], PLASMA_OFF));
  assert.notStrictEqual(c.materials[1].id, c.materials[0].id);
  assert.strictEqual(c.selectedMaterialId, 'ss-2');
  assert.deepStrictEqual(c.probe, saved.probe);
  assert.strictEqual(c.machineName, 'Table');
  // A save of what the window holds loads back the same.
  assert.deepStrictEqual(plain(ctx.buildInitialConfig(plain(c))), c);
});

// ---------- material line ----------

test('material line: LinuxCNC temporary material grblHAL reads, kept lower-case by ncSender', () => {
  const { ctx } = plugin();
  const m = ctx.buildInitialConfig({}).materials[1];
  const line = ctx.materialLine(m);
  assert.strictEqual(line, '(o=0,ph=3.8,pd=0.6,ch=1.5,fr=1300,kw=1.6,ca=45,th=1,na=[Mild steel 6 mm])');
  assert(line.includes('['), 'a "[" keeps ncSender from upper-casing the line');
  assert(line.length < 120);
  const odd = Object.assign({}, m, { group: 'Weird, (name) é', thc: false, kerf: 0, amps: 0, cutVolts: 118.25 });
  const l2 = ctx.materialLine(odd);
  assert(!/[(),][^,]*\(/.test(l2.slice(1, -1)), 'no brackets inside');
  assert.strictEqual((l2.match(/\(/g) || []).length, 1);
  assert.strictEqual((l2.match(/\)/g) || []).length, 1);
  assert(l2.includes('th=0') && l2.includes('cv=118.25') && !l2.includes('kw=') && !l2.includes('ca='));
  assert(/na=\[Weird name 6 mm\]/.test(l2), l2);
});

// ---------- program check ----------

test('program check: a good program, its pierces and its cut length', () => {
  const { ctx } = plugin();
  const mat = ctx.buildInitialConfig({}).materials[1];
  const r = plain(ctx.validateProgram(PROGRAM, mat));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.strictEqual(r.stats.pierces, 2);
  assert.strictEqual(r.stats.cutLengthMm, Math.round(300 + 2 * Math.PI * 10));
  assert.strictEqual(r.stats.cutFeed, 1300);
});

test('program check: finds what grblHAL or a plasma cut cannot use', () => {
  const { ctx } = plugin();
  const mat = ctx.buildInitialConfig({}).materials[0];
  const bad = ['G21', 'G41 D1', '(o=0,ph=3,pd=0.5,ch=1.5,fr=2000)', 'M190 P3', 'M6 T1', 'M4', 'G1 X10 F900 Z-1', 'M62 P1', 'G1 X20 Z-2', 'M5'].join('\n');
  const r = plain(ctx.validateProgram(bad, mat));
  assert.strictEqual(r.ok, false);
  assert(r.errors.some((e) => /G41\/G42\) on line 2/.test(e)));
  const w = r.warnings.join('\n');
  assert(/Material line on line 3 will be ignored/.test(w));
  assert(/M4 on line 6/.test(w));
  assert(/M6\) on line 5/.test(w));
  assert(/M62\/M64\) on line 8/.test(w));
  assert(/Z moves while the torch is on, on line 7, 9/.test(w));
  assert(/cuts at 900 mm\/min, but the material Mild steel 3 mm is set to 2500/.test(w));
  assert(r.info.some((i) => /M190 on line 4/.test(i)));
  assert(r.info.some((i) => /no M2 or M30/.test(i)));
  assert(plain(ctx.validateProgram('G0 X1\nG1 X2 F100', null)).errors.some((e) => /No torch-on/.test(e)));
  assert(plain(ctx.validateProgram('', null)).errors[0] === 'The program is empty.');
  assert(plain(ctx.validateProgram(null, null)).ok === false);
  // A material line written the way Prepare cut writes it is fine.
  assert(!plain(ctx.validateProgram('(o=0,ph=3,pd=0.5,ch=1.5,fr=2000,na=[X])\nM3\nG1 X5 F2000\nM5\nM30', null)).warnings.length);
  // Inch programs are compared in mm.
  const inch = plain(ctx.validateProgram('G20 G90\nM3\nG1 X1 F51.18\nM5\nM30', Object.assign({}, mat, { feed: 1300 })));
  assert.strictEqual(inch.stats.units, 'inch');
  assert.strictEqual(inch.stats.cutLengthMm, 25);
  assert.strictEqual(inch.stats.cutFeed, 1300);
  assert.strictEqual(inch.warnings.length, 0);
});

test('program check: comments and words inside them are not commands', () => {
  const { ctx } = plugin();
  const r = plain(ctx.validateProgram('(M3 G41 M6)\n; M4 here\nG0 X0 (M3)\nM3\nG1 X10 F2500\nM5 ; G42\nM30', null));
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.stats.pierces, 1);
  assert.deepStrictEqual(r.warnings, []);
});

test('program check: relative moves, inch-free arcs and a "[" after a ";" comment', () => {
  const { ctx } = plugin();
  const r = plain(ctx.validateProgram('G21 G91\nM3\nG1 X10 F2000\nG1 X10\nG1 Y5\nG90\nG1 X0 Y0\nM5\n(o=0,ph=1,pd=1,ch=1,fr=1) ; na=[x]\nM30', null));
  assert.strictEqual(r.stats.cutLengthMm, 25 + Math.round(Math.sqrt(20 * 20 + 5 * 5)), JSON.stringify(r.stats));
  assert.strictEqual(r.warnings.filter((w) => /Material line/.test(w)).length, 0, 'a "[" anywhere on the line keeps its case in ncSender');
  // G28/G53/G10/G92/G38 lines are not cut moves.
  const r2 = plain(ctx.validateProgram('M3\nG1 X10 F2000\nG53 G0 X500\nG10 L20 P0 X0\nG92 X0\nG38.2 Z-10 F100\nG28 X0\nG1 X20\nM5\nM30', null));
  assert.strictEqual(r2.stats.cutLengthMm, 20);
});

test('program check: programs over the size limit load unchanged, unchecked and uncounted', () => {
  const big = 'M3\nG1 X1 F2000\n' + 'X1\nX2\n'.repeat(20001) + 'M5\nM30';
  const lineSec = big.split('\n').map(() => 1);
  const p = plugin({ program: { text: big, lineSec }, state: { jobStatus: 'completed' } });
  const r = plain(p.ctx.validateProgram(big, null));
  assert(r.ok && /too large to check/.test(r.info[0]) && r.stats.pierces === null, JSON.stringify(r).slice(0, 200));
  assert.strictEqual(p.ctx.onGcodeProgramLoad(big, { filename: 'big.nc' }, p.ctx.buildInitialConfig({})), big);
  p.ctx.onAfterJobEnd({});
  assert.strictEqual(p.store().total.jobs, 0, 'not counted');
  const huge = 'M3\nG1 X1 F2000\n(' + 'x'.repeat(4000001) + ')\nM5';
  assert(/too large/.test(plain(p.ctx.validateProgram(huge, null)).info[0]));
  const atLimit = 'M3\nG1 F2000\n' + 'X1\nX2\n'.repeat(19997) + 'M5';
  assert.strictEqual(plain(p.ctx.validateProgram(atLimit, null)).stats.pierces, 1, 'just under the limit is checked');
});

// ---------- dry run ----------

test('dry run: torch commands out, aux outputs switched off, comments and line order kept', () => {
  const { ctx } = plugin();
  const src = 'M3 S1000 (M3 keep me)\nG1 X1 ; M4 note\nM62 P1\nM064 P2\nM30\nM300\nM03\nm4\nM5';
  const out = ctx.dryRunContent(src).split('\n');
  assert(ctx.isDryRunCopy(out.join('\n')));
  assert.strictEqual(out[1], 'M5');
  const body = out.slice(2);
  assert.strictEqual(body.length, src.split('\n').length);
  assert.strictEqual(body[0].trim(), 'S1000 (M3 keep me)');
  assert.strictEqual(body[1], 'G1 X1 ; M4 note');
  assert.strictEqual(body[2], 'M63 P1');
  assert.strictEqual(body[3], 'M65 P2');
  assert.strictEqual(body[4], 'M30');
  assert.strictEqual(body[5], 'M300');
  assert.strictEqual(body[6].trim(), '');
  assert.strictEqual(body[7].trim(), '');
  const r = plain(ctx.validateProgram(out.join('\n'), null));
  assert.strictEqual(r.dryRunCopy, true);
  assert.strictEqual(r.stats.pierces, 0);
  assert(r.info[0].includes('dry-run copy'));
  assert.strictEqual(r.errors.length, 0);
});

// ---------- hooks ----------

test('onGcodeProgramLoad: always hands back the program unchanged, never throws', () => {
  const inputs = [PROGRAM, '', 'G41\nM3', 'x'.repeat(10000), null, undefined, 12];
  for (const opts of [{}, { brokenStorage: true }]) {
    const { ctx, store } = plugin(opts);
    for (const p of inputs) {
      for (const s of [undefined, null, {}, ctx.buildInitialConfig({}), ctx.buildInitialConfig({ checkOnLoad: false })]) {
        assert.strictEqual(ctx.onGcodeProgramLoad(p, { filename: 'a.nc' }, s), p);
        assert.strictEqual(ctx.onGcodeProgramLoad(p, undefined, s), p);
      }
    }
    if (!opts.brokenStorage) assert.strictEqual(store().lastCheck.file, '');
  }
});

test('onGcodeProgramLoad: with the check turned off nothing is checked or stored', () => {
  const p = plugin();
  const cfg = p.ctx.buildInitialConfig({ checkOnLoad: false, noticeOnLoad: true });
  assert.strictEqual(p.ctx.onGcodeProgramLoad('G41\nG1 X1', { filename: 'a.nc' }, cfg), 'G41\nG1 X1');
  assert.strictEqual(p.store(), null);
  assert.strictEqual(p.notices.length, 0);
});

test('onGcodeProgramLoad: notice only when asked for, and only for real problems', () => {
  let p = plugin();
  p.ctx.onGcodeProgramLoad('G41\nG1 X1', { filename: 'a.nc' }, p.ctx.buildInitialConfig({}));
  assert.strictEqual(p.notices.length, 0, 'off by default');
  p = plugin();
  const cfg = p.ctx.buildInitialConfig({ noticeOnLoad: true });
  p.ctx.onGcodeProgramLoad(PROGRAM, { filename: 'a.nc' }, cfg);
  assert.strictEqual(p.notices.length, 0, 'a good program has no notice');
  p.ctx.onGcodeProgramLoad('G41\nG1 X1', { filename: 'b.nc' }, cfg);
  assert.strictEqual(p.notices.length, 1);
  assert.strictEqual(p.store().lastCheck.file, 'b.nc');
});

test('onAfterJobEnd: counts pierces and arc time up to where the job got', () => {
  const lineSec = PROGRAM.split('\n').map((l) => (/^G[0-3]\b/.test(l) ? 2 : 0));
  // Finished: two pierces; arc on for lines 4-7 and 11 (5 moves x 2 s).
  let p = plugin({ program: { text: PROGRAM, lineSec }, state: { jobStatus: 'completed', line: 14 } });
  p.ctx.onAfterJobEnd({});
  let u = p.store();
  assert.strictEqual(u.total.pierces, 2);
  assert.strictEqual(u.total.arcSec, 10);
  assert.strictEqual(u.total.jobs, 1);
  assert.strictEqual(u.consumables.electrode.pierces, 2);
  assert.strictEqual(u.history[0].completed, true);
  // Stopped at line 6: one pierce, lines 4-6 (3 moves).
  p = plugin({ program: { text: PROGRAM, lineSec }, state: { jobStatus: 'stopped', line: 6 } });
  p.ctx.onAfterJobEnd({});
  u = p.store();
  assert.strictEqual(u.total.pierces, 1);
  assert.strictEqual(u.total.arcSec, 6);
  assert.strictEqual(u.history[0].completed, false);
});

test('onAfterJobEnd: does nothing in Check mode, for a dry run, without a program, or with bad state', () => {
  const lineSec = PROGRAM.split('\n').map(() => 1);
  const cases = [
    { program: { text: PROGRAM, lineSec }, state: { machineStatus: 'Check', jobStatus: 'completed' } },
    { program: { text: '(Plasma Control dry run: torch commands removed)\nM5\nM3\nG1 X1\nM5', lineSec }, state: {} },
    { program: null, state: {} },
    { program: { text: PROGRAM, lineSec }, state: { jobStatus: 'stopped', line: 0 } },
    { program: { text: 'G0 X1\nG1 X2', lineSec: [1, 1] }, state: {} },
    { program: { text: 42 }, state: {} },
    { program: { text: PROGRAM, lineSec: 'nonsense' }, state: { jobStatus: 'stopped', line: 'x' } }
  ];
  for (const c of cases) {
    const p = plugin(c);
    p.ctx.onAfterJobEnd({});
    assert.strictEqual(p.store(), null, JSON.stringify(c.state));
  }
  const broken = plugin({ program: { text: PROGRAM, lineSec }, brokenStorage: true });
  broken.ctx.onAfterJobEnd({});
});

test('consumables: a limit is reported once, Replaced starts again, limits are kept', () => {
  const lineSec = PROGRAM.split('\n').map(() => 1);
  const storage = { total: { pierces: 0, arcSec: 0, jobs: 0 }, consumables: { electrode: { pierces: 398, arcSec: 0, limitPierces: 400, limitArcMin: 0 }, nozzle: { pierces: 0, arcSec: 0, limitPierces: 1000, limitArcMin: 0 } } };
  const p = plugin({ program: { text: PROGRAM, lineSec }, storage });
  p.ctx.onAfterJobEnd({});
  assert.strictEqual(p.notices.length, 1);
  assert(/Electrode/.test(p.notices[0].m));
  p.ctx.onAfterJobEnd({});
  assert.strictEqual(p.notices.length, 1, 'not again on the next job');
  let r = plain(p.ctx.onRequest({ action: 'hello' }));
  assert.strictEqual(r.usage.consumables.electrode.due, true);
  assert.strictEqual(r.usage.consumables.nozzle.due, false);
  r = plain(p.ctx.onRequest({ action: 'replaced', key: 'electrode' }));
  assert.strictEqual(r.usage.consumables.electrode.pierces, 0);
  assert.strictEqual(r.usage.consumables.electrode.limitPierces, 400);
  assert(r.usage.consumables.electrode.replacedAt > 0);
  r = plain(p.ctx.onRequest({ action: 'limits', key: 'nozzle', pierces: 250, arcMin: 'x' }));
  assert.strictEqual(r.usage.consumables.nozzle.limitPierces, 250);
  assert.strictEqual(r.usage.consumables.nozzle.limitArcMin, 0);
  // The history is capped.
  for (let i = 0; i < 30; i++) p.ctx.onAfterJobEnd({});
  assert.strictEqual(p.store().history.length, 20);
});

test('onRequest: every request, with missing and nonsense values, answers and never throws', () => {
  const p = plugin({ program: { text: PROGRAM, lineSec: [] } });
  p.ctx.buildInitialConfig({});
  const bodies = [undefined, null, 5, 'x', {}, { action: 'nope' }, { action: 'hello' }, { action: 'check' }, { action: 'check', materialId: 'zz' },
    { action: 'materialLine' }, { action: 'materialLine', materialId: 'ms-6' }, { action: 'materialLine', material: { feed: 'x' } }, { action: 'materialLine', material: 'x' },
    { action: 'dryRun' }, { action: 'replaced' }, { action: 'replaced', key: '__proto__' }, { action: 'limits', key: 'nozzle' }, { action: 'limits', key: 'x', pierces: -1 }];
  for (const b of bodies) {
    const r = p.ctx.onRequest(b);
    assert(r && typeof r.ok === 'boolean', JSON.stringify(b));
    JSON.stringify(r);
  }
  assert.strictEqual(p.ctx.onRequest({ action: 'materialLine', materialId: 'ms-6' }).line.indexOf('fr=1300') > 0, true);
  assert.strictEqual(p.ctx.onRequest({ action: 'materialLine', materialId: 'missing' }).ok, false);
  assert.strictEqual(p.ctx.onRequest({ action: 'dryRun' }).ok, true);
  const none = plugin({ program: null });
  assert.strictEqual(none.ctx.onRequest({ action: 'check' }).report, null);
  assert.strictEqual(none.ctx.onRequest({ action: 'dryRun' }).ok, false);
  const broken = plugin({ brokenStorage: true, program: { text: PROGRAM } });
  assert.strictEqual(broken.ctx.onRequest({ action: 'hello' }).ok, true);
  const thrower = plugin();
  thrower.ctx.pluginContext.getProgram = () => { throw new Error('boom'); };
  const tr = thrower.ctx.onRequest({ action: 'check' });
  assert.strictEqual(tr.ok, false);
  assert(/boom/.test(tr.error));
});

test('onRequest: the window gets the settings ncSender loaded, before onSettingsApplied runs', () => {
  const { ctx } = plugin();
  ctx.buildInitialConfig({ machineName: 'Mine', selectedMaterialId: 'ms-10' });
  const r = plain(ctx.onRequest({ action: 'hello' }));
  assert.strictEqual(r.config.machineName, 'Mine');
  assert.strictEqual(r.config.selectedMaterialId, 'ms-10');
  assert.strictEqual(r.version, MANIFEST.version);
});

// ---------- window core ----------

function fw(over, drop) {
  const s = { '13': '0', '32': '0', '350': '2', '351': '1.5', '352': '1', '358': '3', '366': '-1', '367': '0', '368': '1', '369': '2', '682': '50' };
  Object.assign(s, over || {});
  for (const k of drop || []) delete s[k];
  const settings = {};
  for (const k of Object.keys(s)) settings[k] = { value: s[k] };
  return { settings };
}

test('firmware: finds the plasma plugin, its mode and inputs, and what is missing', () => {
  let f = plain(PC.parseFirmware(fw()));
  assert(f.known && f.plugin);
  assert.strictEqual(f.modeName, 'Up/down');
  assert.deepStrictEqual(f.ports, { arcVoltage: -1, arcOk: 0, down: 1, up: 2 });
  assert.deepStrictEqual(f.problems, []);
  f = PC.parseFirmware(fw({}, ['350', '351', '352', '358', '366', '367', '368', '369', '682']));
  assert(f.known && !f.plugin && /no plasma settings/.test(f.problems[0]));
  assert(/Plasma mode is Off/.test(PC.parseFirmware(fw({ 350: '0' })).problems[0]));
  assert(/No arc ok input/.test(PC.parseFirmware(fw({ 367: '-1' })).problems.join()));
  assert(/no THC up input/.test(PC.parseFirmware(fw({ 369: '-1' })).problems.join()));
  assert(/no arc voltage input/.test(PC.parseFirmware(fw({ 350: '1' })).problems.join()));
  const lm = PC.parseFirmware(fw({ 32: '1', 13: '1' }));
  assert(/Laser mode is on/.test(lm.warnings[0]) && /inches/.test(lm.warnings[1]));
  for (const x of [null, undefined, {}, { settings: null }, { settings: {} }, { settings: 'x' }]) assert.strictEqual(PC.parseFirmware(x).known, false);
});

test('status: THC field, signals, lamps and THC state', () => {
  const t = plain(PC.parseThc('<Run|MPos:0,0,0|FS:1000,0|Pn:PE|THC:121.5,ATERU>'));
  assert.strictEqual(t.volts, 121.5);
  assert(t.signals.arcOk && t.signals.torchOn && t.signals.enabled && t.signals.active && t.signals.up && !t.signals.down);
  assert.strictEqual(PC.parseThc('<Idle|MPos:0,0,0>'), null);
  assert.strictEqual(PC.parseThc('<Idle|THC:0.0>').volts, 0);
  assert.strictEqual(PC.parseThc(null), null);
  const lamps = plain(PC.lamps(t, 'PE'));
  const by = {};
  lamps.forEach((l) => { by[l.key] = l.on; });
  assert.deepStrictEqual(by, { arcOk: true, torchOn: true, up: true, down: false, float: true, breakaway: false, estop: true, antiDive: false });
  assert(PC.lamps(null, null).every((l) => l.on === null), 'unknown, not off, without readings');
  assert.strictEqual(PC.thcState(t, PC.parseFirmware(fw())).text, 'Active');
  assert.strictEqual(PC.thcState(null, PC.parseFirmware(fw())).text, 'Offline');
  assert.strictEqual(PC.thcState(t, PC.parseFirmware(fw({ 350: '0' }))).text, 'Off');
  assert.strictEqual(PC.thcState(PC.parseThc('<Run|THC:99,AV>'), null).text, 'Anti-dive hold');
  assert.strictEqual(PC.statusField('<Idle|Pn:XZ|WCO:1,2,3>', 'Pn'), 'XZ');
});

test('$I answer: firmware, version, plasma plugin and aux inputs', () => {
  const i = plain(PC.parseInfo(['[VER:1.1f.20251015:]', '[OPT:VNMSL,35,1024,3,0]', '[NEWOPT:ENUMS,RT+,THC]', '[FIRMWARE:grblHAL]', '[PLUGIN:PLASMA (Up/down) v0.27]', '[AUX IO:4,4,1,0]', 'ok']));
  assert.deepStrictEqual(i, { firmware: 'grblHAL', version: '1.1f.20251015', plasma: 'PLASMA (Up/down) v0.27', thcOption: true, auxIn: 4, auxOut: 4, analogOut: 0 });
  assert.deepStrictEqual(plain(PC.parseInfo([])), { firmware: '', version: '', plasma: '', thcOption: false, auxIn: null, auxOut: null, analogOut: null });
});

test('acting on the machine: only connected, idle and without a job', () => {
  const m = (ms, job) => PC.machine({ machineState: ms, jobLoaded: job });
  assert.strictEqual(PC.canAct(m({ connected: true, status: 'Idle' })).ok, true);
  assert.strictEqual(PC.canAct(m({ connected: false, status: 'Idle' })).ok, false);
  for (const s of ['Run', 'Hold:0', 'Alarm', 'Check', 'Door:1', 'Home', 'Unknown']) assert.strictEqual(PC.canAct(m({ connected: true, status: s })).ok, false, s);
  for (const j of ['running', 'paused']) assert.strictEqual(PC.canAct(m({ connected: true, status: 'Idle' }, { status: j })).ok, false, j);
  assert.strictEqual(PC.canAct(m({ connected: true, status: 'Idle' }, { status: 'completed' })).ok, true);
  assert.strictEqual(PC.canAct(PC.machine(null)).ok, false);
  assert.strictEqual(PC.canAct(PC.machine({})).ok, false);
});

test('surface probe: absolute moves only, Z0 at the plate, then lift', () => {
  // Plasma: Z0 is the floating head travel above the trip point.
  const lines = PC.probeLines({ feed: 300, distance: 50 }, { x: 1, y: 2, z: 35 }, -1.5, 10);
  assert.deepStrictEqual(plain(lines), ['G21 G90', 'G38.2 Z-15 F300', 'G10 L20 P0 Z-1.5', 'G0 Z10']);
  assert(!lines.join(' ').includes('G91'), 'no relative mode left behind if the probe fails');
  assert.deepStrictEqual(plain(PC.probeLines({ feed: 100, distance: 20 }, { x: 0, y: 0, z: 0.1 }, 0, 5)), ['G21 G90', 'G38.2 Z-19.9 F100', 'G10 L20 P0 Z0', 'G0 Z5']);
  // Laser: the touch plate is on top of the material, so the trip point is Z = plate thickness.
  // The head always ends above the place where it touched.
  assert.deepStrictEqual(plain(PC.probeLines({ feed: 200, distance: 30 }, { x: 0, y: 0, z: 10 }, 1.5, 2.5)), ['G21 G90', 'G38.2 Z-20 F200', 'G10 L20 P0 Z1.5', 'G0 Z4']);
  for (const at of [-20, -1.5, 0, 0.5, 5, 15, 50]) for (const lift of [1, 5, 100]) assert(PC.liftTo(at, lift) - at >= lift && PC.liftTo(at, lift) >= lift, at + ' ' + lift);
  assert.strictEqual(PC.probeLines({ feed: 1, distance: 1 }, null, 0, 1), null);
});

test('controller settings: checked, only changes written, restart flagged', () => {
  assert.strictEqual(PC.checkSetting('352', '1.5').ok, true);
  assert.strictEqual(PC.checkSetting('352', 'abc').ok, false);
  assert.strictEqual(PC.checkSetting('352', '').ok, false);
  assert.strictEqual(PC.checkSetting('356', '50.5').ok, false);
  assert.strictEqual(PC.checkSetting('356', '101').ok, false);
  assert.strictEqual(PC.checkSetting('350', '4').ok, false);
  assert.strictEqual(PC.checkSetting('367', '-1').ok, true);
  assert.strictEqual(PC.checkSetting('367', '-2').ok, false);
  assert.strictEqual(PC.checkSetting('367', '4', 4).ok, false, 'only inputs the board has');
  assert.strictEqual(PC.checkSetting('367', '3', 4).ok, true);
  assert.strictEqual(PC.checkSetting('999', '1').ok, false);
  let w = plain(PC.settingWrites({ 352: '1.50', 351: '2', 367: '1' }, { 352: '1.5', 351: '1.5', 367: '0' }, 4));
  assert.deepStrictEqual(w.lines, ['$351=2', '$367=1']);
  assert.strictEqual(w.reboot, true);
  w = plain(PC.settingWrites({ 351: '2', 352: 'x' }, {}, null));
  assert.deepStrictEqual(w.lines, [], 'nothing is written while one value is wrong');
  assert.strictEqual(w.errors.length, 1);
  assert.strictEqual(PC.settingWrites({ 351: '2' }, { 351: '1' }).reboot, false);
  assert.strictEqual(PC.settingWrites({ 351: '1e3' }, {}).errors.length, 1, 'no exponent forms');
});

test('ready to cut: every failing check blocks, warnings only warn', () => {
  const ok = { machine: PC.machine({ machineState: { connected: true, status: 'Idle', homed: true } }), firmware: PC.parseFirmware(fw()),
    report: { ok: true, errors: [], warnings: [], info: [], stats: { pierces: 2, cutLengthMm: 363 } }, material: {}, materialName: 'Mild steel 6 mm', consumablesDue: [] };
  assert.strictEqual(PC.verdict(PC.readiness(ok)), 'pass');
  const variants = [
    [{ machine: PC.machine({ machineState: { connected: false } }) }, 'fail'],
    [{ machine: PC.machine({ machineState: { connected: true, status: 'Run', homed: true } }) }, 'fail'],
    [{ machine: PC.machine({ machineState: { connected: true, status: 'Idle', homed: true }, jobLoaded: { status: 'paused' } }) }, 'fail'],
    [{ firmware: PC.parseFirmware(fw({ 350: '0' })) }, 'fail'],
    [{ firmware: PC.parseFirmware(null) }, 'warn'],
    [{ firmware: PC.parseFirmware(fw({ 32: '1' })) }, 'warn'],
    [{ report: null }, 'fail'],
    [{ report: { ok: false, errors: ['x'], warnings: [], info: [], stats: {} } }, 'fail'],
    [{ report: { ok: true, errors: [], warnings: [], info: [], stats: {}, dryRunCopy: true } }, 'fail'],
    [{ report: { ok: true, errors: [], warnings: ['w'], info: [], stats: {} } }, 'warn'],
    [{ material: null }, 'fail'],
    [{ consumablesDue: ['Electrode'] }, 'warn'],
    [{ machine: PC.machine({ machineState: { connected: true, status: 'Idle', homed: false } }) }, 'warn']
  ];
  for (const [over, want] of variants) assert.strictEqual(PC.verdict(PC.readiness(Object.assign({}, ok, over))), want, JSON.stringify(over).slice(0, 80));
});

test('small helpers: material groups, durations, shares', () => {
  const g = plain(PC.groups([{ group: 'A', thickness: 6 }, { group: 'B', thickness: 1 }, { group: 'A', thickness: 3 }]));
  assert.deepStrictEqual(g.map((x) => x.name), ['A', 'B']);
  assert.deepStrictEqual(g[0].items.map((x) => x.thickness), [3, 6]);
  assert.strictEqual(PC.duration(0), '0 s');
  assert.strictEqual(PC.duration(65), '1 min 05 s');
  assert.strictEqual(PC.duration(3725), '1 h 02 min');
  assert.strictEqual(PC.duration(-5), '0 s');
  assert.strictEqual(PC.share(5, 0), null);
  assert.strictEqual(PC.share(500, 400), 1);
});

// ---------- laser (fiber, metal) ----------

const LASER = ['G21 G90', 'G0 X10 Y10', 'M8', 'M4 S1000', 'G1 X60 Y10 F1900', 'G1 X60 Y60', 'G1 X10 Y60', 'G1 X10 Y10', 'M5', 'M9', 'M30'].join('\n');

test('laser settings: tool, 1/1.5/3/6/12 kW starting sets, head, focus and gas valves load safely; 0.1.0 settings load unchanged', () => {
  const { ctx } = plugin();
  const c = plain(ctx.buildInitialConfig({}));
  assert.strictEqual(c.tool, 'laser', 'a new install opens on the laser (0.3.0)');
  assert.strictEqual(plain(ctx.buildInitialConfig({ materials: [{ id: 'a', group: 'Mild steel', thickness: 3, pierceHeight: 3.8, pierceDelay: 0.4, cutHeight: 1.5, feed: 2500 }] })).tool, 'plasma', 'plasma settings saved without a tool (0.1.0) stay on plasma');
  assert.strictEqual(plain(ctx.buildInitialConfig({ tool: 'plasma' })).tool, 'plasma');
  assert.strictEqual(c.laser.sourceKw, 6);
  assert.strictEqual(c.laserMaterials.length, 19);
  assert.strictEqual(c.laser.autofocus.method, 'off', 'auto focus is off by default');
  assert.deepStrictEqual(c.laser.gas, { O2: 'M8', N2: 'M7', Air: 'M7' });
  assert.strictEqual(c.laser.head, 'other');
  assert.strictEqual(plain(ctx.buildInitialConfig({ laser: { sourceKw: 3 } })).laserMaterials.length, 15);
  assert.strictEqual(plain(ctx.buildInitialConfig({ laser: { sourceKw: 12 } })).laserMaterials.length, 20);
  // Published rows, as written in the tables.
  const k12 = plain(ctx.laserDefaults(12));
  const ss10 = k12.find((m) => m.id === 'k12-stainless-steel-10');
  assert.deepStrictEqual([ss10.speed, ss10.gas, ss10.pressure, ss10.nozzle, ss10.focus, ss10.cutHeight], [6500, 'N2', 5, '5.0B', -1, 0.5]);
  const o2 = plain(ctx.laserDefaults(3)).find((m) => m.id === 'k3-mild-steel-o2-20');
  assert.deepStrictEqual([o2.speed, o2.pressure, o2.focus, o2.power], [500, 0.6, 4, 80], 'the 2400 W row keeps 80 % of 3 kW');
  for (const kw of [1, 1.5]) {
    const set = plain(ctx.buildInitialConfig({ laser: { sourceKw: kw } }));
    assert.strictEqual(set.laser.sourceKw, kw);
    assert(set.laserMaterials.every((m) => m.id.startsWith('k' + String(kw).replace('.', '_') + '-')), 'ids are kept as written');
    for (const metal of ['Mild steel air', 'Stainless steel air', 'Aluminium air']) assert(set.laserMaterials.some((m) => m.group === metal && m.gas === 'Air'), kw + ' ' + metal);
    for (const m of set.laserMaterials) {
      const up = plain(ctx.laserDefaults(kw === 1 ? 1.5 : 3)).filter((x) => x.thickness === m.thickness && x.group.split(' ')[0] === m.group.split(' ')[0] && (x.gas === 'O2') === (m.gas === 'O2'));
      for (const x of up) if (kw === 1.5 || x.gas === m.gas) assert(m.speed <= x.speed, m.id + ' is not faster than ' + x.id);
    }
  }
  for (const kw of [1, 1.5, 3, 6, 12]) for (const m of ctx.laserDefaults(kw)) assert.deepStrictEqual(plain(ctx.sanitizeLaserMaterial(m, 0)), plain(m), m.id);
  for (const raw of [{ tool: 'LASER' }, { laser: 'x' }, { laser: { sourceKw: 5, head: 'trumpf', autofocus: { method: 'laser', port: 99, axis: 'Z' }, gas: { O2: 'M9', N2: 'P99' } } }, { laserMaterials: 'x' }, { laserMaterials: [{ power: 50, speed: 1 }] }]) {
    const k = plain(ctx.buildInitialConfig(raw));
    assert.strictEqual(k.tool, 'laser', 'nonsense tool: a new install, laser');
    assert.strictEqual(k.laserMaterials.length, 19);
    assert.strictEqual(k.laser.sourceKw, 6);
    assert.strictEqual(k.laser.head, 'other');
    assert.strictEqual(k.laser.autofocus.method, 'off');
    assert.strictEqual(k.laser.autofocus.port, 0);
    assert.strictEqual(k.laser.autofocus.axis, 'A');
    assert.deepStrictEqual(k.laser.gas, { O2: 'M8', N2: 'M7', Air: 'M7' });
  }
  const saved = { tool: 'laser', selectedLaserId: 'x1', laserName: 'Fiber', laser: { sourceKw: 12, head: 'wsx', headModel: 'NC30A', autofocus: { method: 'axis', port: 2, axis: 'W', axisAtZero: 5, unitsPerMm: 2, minMm: -12, maxMm: 12, mmAt0V: -40, mmAt10V: 40, qAt0V: 0, qAt10V: 100 }, probeOffset: 0, retract: 8, gas: { O2: 'P3', N2: 'M7', Air: 'manual' } },
    laserMaterials: [{ id: 'x1', group: 'Copper', thickness: 2, power: 100, speed: 9000, gas: 'N2', pressure: 14, nozzle: '2.0S', focus: -1, cutHeight: 0.5, pierceHeight: 3, pierceDelay: 0.3, kerf: 0.15, thc: false, mode: 'M3' }] };
  const l = plain(ctx.buildInitialConfig(saved));
  // Everything saved by 0.2.0 is kept; the 0.3.0 settings are added, off.
  const OFF = { piercePower: 0, pierceStages: [], laserOnDelay: 0, extraBlow: 0, slowStart: { length: 0, speed: 50 }, slowStop: { length: 0, speed: 50 }, frequency: 0, duty: 100 };
  assert.deepStrictEqual(l.laserMaterials, saved.laserMaterials.map((m) => Object.assign({}, m, OFF)));
  assert.deepStrictEqual(l.laser, Object.assign({}, saved.laser, { output: 'auto', extraction: 'off', pressureOut: { method: 'off', port: 1, barAt0V: 0, barAt10V: 25, qAt0V: 0, qAt10V: 10 } }));
  assert.deepStrictEqual(plain(ctx.buildInitialConfig(l)), l, 'what the window saves loads back the same');
  const v010 = { machineName: 'Table', cutterName: 'Cutter', thcName: 'THC', selectedMaterialId: 'ms-6', checkOnLoad: false, noticeOnLoad: true,
    materials: [{ id: 'ms-6', group: 'Mild steel', thickness: 6, amps: 45, pierceHeight: 3.8, pierceDelay: 0.6, cutHeight: 1.5, feed: 1300, kerf: 1.6, cutVolts: null, thc: true }],
    probe: { feed: 200, distance: 40, switchOffset: 1, retract: 8 } };
  const o = plain(ctx.buildInitialConfig(v010));
  for (const k of Object.keys(v010)) assert.deepStrictEqual(o[k], k === 'materials' ? v010[k].map((m) => Object.assign({}, m, PLASMA_OFF)) : v010[k], k);
  assert.strictEqual(o.tool, 'plasma');
});

test('focus: 0-10 V on an analog output (Raytools) and a focus servo axis (WSX), refused outside the range', () => {
  const { ctx } = plugin();
  const analog = { method: 'analog', port: 1, mmAt0V: -22.5, mmAt10V: 22.5, qAt0V: 0, qAt10V: 10 };
  assert.strictEqual(ctx.focusLine(analog, 0).line, 'M68 E1 Q5');
  assert.strictEqual(ctx.focusLine(analog, -22.5).line, 'M68 E1 Q0');
  assert.strictEqual(ctx.focusLine(Object.assign({}, analog, { qAt10V: 255 }), 4.5).line, 'M68 E1 Q153');
  assert(/outside the head's range/.test(ctx.focusLine(analog, 23).error));
  assert(/same/.test(ctx.focusLine(Object.assign({}, analog, { mmAt10V: -22.5 }), 0).error));
  const axis = { method: 'axis', axis: 'W', axisAtZero: 5, unitsPerMm: 2, minMm: -10, maxMm: 10 };
  assert.strictEqual(ctx.focusLine(axis, -1.5).line, 'G53 G0 W2', 'machine coordinates, axis only');
  assert(/outside/.test(ctx.focusLine(axis, 11).error));
  assert(/scale is 0/.test(ctx.focusLine(Object.assign({}, axis, { unitsPerMm: 0 }), 0).error));
  assert.strictEqual(ctx.focusLine({ method: 'off' }, 3).line, null);
  assert.strictEqual(ctx.focusLine(null, 3).line, null);
  // The window's copy of the rule gives the same lines.
  for (const [af, f] of [[analog, 0], [analog, 4.5], [axis, -1.5], [axis, 11], [{ method: 'off' }, 1]]) {
    assert.strictEqual(PC.focusLine(af, f).line, ctx.focusLine(af, f).line);
    assert.strictEqual(!!PC.focusLine(af, f).error, !!ctx.focusLine(af, f).error);
  }
});

test('laser material line: pierce height, pierce delay, cut height and height control go to the plasma plugin; focus with it', () => {
  const p = plugin();
  const cfg = p.ctx.buildInitialConfig({ tool: 'laser', laser: { autofocus: { method: 'analog', port: 0, mmAt0V: -22.5, mmAt10V: 22.5, qAt0V: 0, qAt10V: 10 } } });
  const m = cfg.laserMaterials.find((x) => x.id === 'k6-mild-steel-o2-12');
  assert.strictEqual(p.ctx.laserMaterialLine(m), '(o=0,ph=5,pd=2,ch=0.8,fr=1900,th=1,na=[Mild steel O2 12 mm])');
  const r = plain(p.ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: m.id }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.focusLine, 'M68 E0 Q6.111', '+5 mm on a -22.5..+22.5 head: 27.5 / 45 of 10');
  p.ctx.buildInitialConfig({ tool: 'laser', laser: { autofocus: { method: 'analog', mmAt0V: -2, mmAt10V: 2 } } });
  assert(/outside/.test(p.ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: m.id }).error), 'nothing is sent with a focus the head cannot reach');
  assert.strictEqual(p.ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: 'nope' }).ok, false);
});

test('laser program check: a good metal program, its pierces, power and length', () => {
  const { ctx } = plugin();
  const cfg = ctx.buildInitialConfig({});
  const m = cfg.laserMaterials.find((x) => x.id === 'k6-mild-steel-o2-12');
  const r = plain(ctx.validateLaser(LASER, m, { sMax: 1000, laserMode: true, gas: cfg.laser.gas }));
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.deepStrictEqual(r.warnings, []);
  assert.strictEqual(r.stats.pierces, 1);
  assert.strictEqual(r.stats.cutLengthMm, 200);
  assert.strictEqual(r.stats.cutFeed, 1900);
  assert.strictEqual(r.stats.power, 100);
});

test('laser program check: finds what cuts wrong on metal', () => {
  const { ctx } = plugin();
  const cfg = ctx.buildInitialConfig({});
  const m = cfg.laserMaterials.find((x) => x.id === 'k6-mild-steel-o2-12');
  const bad = ['G21', 'M3 S1200', 'G1 X10 F4000', 'G1 X20 Z-1', 'S0', 'G1 X30', 'G0 X40', 'G41', 'M6', 'M5', 'M4 S0', 'G1 X50', 'M5'].join('\n');
  const r = plain(ctx.validateLaser(bad, m, { sMax: 1000, laserMode: false, gas: cfg.laser.gas }));
  assert.strictEqual(r.ok, false);
  const all = r.errors.concat(r.warnings).join('\n');
  assert(/S above the controller's highest value \(\$30 = 1000\) on line 2/.test(all), all);
  assert(/Rapid moves \(G0\) with the laser on, on line 7, and laser mode is off/.test(all));
  assert(/G41\/G42\) on line 8/.test(all));
  assert(/M3 \(constant power\) on line 2/.test(all));
  assert(/S0 on line 12,/.test(all), 'switched on with S0 is reported; S0 after cutting (line 6, a beam-off gap) is not: ' + all);
  assert(/Z moves while the laser is cutting, on line 4/.test(all));
  assert(/cut with oxygen, switched by M8, but the program cuts without it on line 3, 4, 6/.test(all));
  assert(/cuts at 4000 mm\/min, but the material Mild steel O2 12 mm is set to 1900 mm\/min/.test(all));
  // With laser mode on (or unknown) rapids are not an error.
  assert(!plain(ctx.validateLaser(bad, m, { sMax: 1000, laserMode: true })).errors.some((e) => /Rapid/.test(e)));
  assert(!plain(ctx.validateLaser(bad, m, { sMax: 1000 })).errors.some((e) => /Rapid/.test(e)));
  // Lowering from pierce height to cut height right after M3 is part of the pierce.
  const pierce = ['M8', 'G0 Z5', 'M4 S1000', 'G1 Z0.8 F500', 'G1 X10 F1900', 'M5', 'M9', 'M30'].join('\n');
  assert.strictEqual(plain(ctx.validateLaser(pierce, m, { sMax: 1000, laserMode: true, gas: cfg.laser.gas })).warnings.length, 0);
});

test('laser program check: gas on aux outputs and by hand, M9, and the pierce dwell without height control', () => {
  const { ctx } = plugin();
  const cfg = ctx.buildInitialConfig({});
  const n2 = cfg.laserMaterials.find((x) => x.id === 'k6-stainless-steel-3');
  const aux = ['M64 P2', 'M4 S1000', 'G1 X10 F15000', 'M65 P2', 'G1 X20', 'M5', 'M30'].join('\n');
  const onAux = plain(ctx.validateLaser(aux, n2, { sMax: 1000, gas: { O2: 'M8', N2: 'P2', Air: 'M7' } }));
  assert(onAux.warnings.some((w) => /switched by P2, but the program cuts without it on line 5\./.test(w)), JSON.stringify(onAux.warnings));
  assert(plain(ctx.validateLaser(aux, n2, { sMax: 1000, gas: { O2: 'M8', N2: 'P3', Air: 'M7' } })).warnings.some((w) => /line 3, 5/.test(w)), 'another aux output does not count');
  const manual = plain(ctx.validateLaser(aux, n2, { sMax: 1000, gas: { O2: 'M8', N2: 'manual', Air: 'M7' } }));
  assert(!manual.warnings.some((w) => /without it/.test(w)) && manual.info.some((i) => /switched by hand/.test(i)));
  const offAfter = ['M7', 'M4 S1000', 'G1 X10 F15000', 'M9', 'G1 X20', 'M5', 'M30'].join('\n');
  assert(plain(ctx.validateLaser(offAfter, n2, { sMax: 1000, gas: cfg.laser.gas })).warnings.some((w) => /without it on line 5\./.test(w)));
  // Height control off: the program must pierce with G4.
  const noThc = Object.assign({}, n2, { thc: false });
  const noDwell = ['M7', 'M4 S1000', 'G1 X10 F15000', 'M5', 'M30'].join('\n');
  assert(plain(ctx.validateLaser(noDwell, noThc, { sMax: 1000, gas: cfg.laser.gas })).warnings.some((w) => /No pierce dwell \(G4\) before cutting on line 3/.test(w)));
  const dwell = ['M7', 'M4 S1000', 'G4 P0.3', 'G1 X10 F15000', 'M5', 'M30'].join('\n');
  assert(!plain(ctx.validateLaser(dwell, noThc, { sMax: 1000, gas: cfg.laser.gas })).warnings.some((w) => /dwell/.test(w)));
  assert(!plain(ctx.validateLaser(noDwell, n2, { sMax: 1000, gas: cfg.laser.gas })).warnings.some((w) => /dwell/.test(w)), 'with height control the plugin pierces');
  const noS = plain(ctx.validateLaser(LASER, n2, {}));
  assert(noS.stats.power === null && noS.info.some((i) => /needs the controller's \$30/.test(i)));
  assert(/never fires the laser/.test(plain(ctx.validateLaser('G1 X1 F100', n2, { sMax: 1000 })).errors[0]));
  assert.strictEqual(plain(ctx.validateLaser('', n2, {})).errors[0], 'The program is empty.');
});

test('checkProgram: the chosen tool decides which check runs; $30 and $32 are kept for the load check', () => {
  const { ctx } = plugin();
  assert.strictEqual(ctx.checkProgram(LASER, ctx.buildInitialConfig({ tool: 'plasma' }), {}).tool, 'plasma');
  assert.strictEqual(ctx.checkProgram(LASER, ctx.buildInitialConfig({ tool: 'laser' }), { sMax: 1000 }).tool, 'laser');
  const p = plugin({ program: { text: LASER } });
  p.ctx.buildInitialConfig({ tool: 'laser' });
  const r = plain(p.ctx.onRequest({ action: 'check', sMax: 1000, laserMode: false }));
  assert.strictEqual(r.report.tool, 'laser');
  assert.strictEqual(p.store().sMax, 1000);
  assert.strictEqual(p.store().laserMode, false);
  assert.strictEqual(plain(p.ctx.onRequest({ action: 'check', tool: 'plasma' })).report.tool, 'plasma');
  p.ctx.onGcodeProgramLoad(LASER.replace('S1000', 'S2000').replace('G0 X10 Y10', 'G0 X10 Y10\nM4 S10\nG0 X1'), { filename: 'x.nc' }, p.ctx.buildInitialConfig({ tool: 'laser' }));
  const errs = p.store().lastCheck.report.errors.join();
  assert(/S above/.test(errs) && /Rapid moves/.test(errs), errs);
});

test('check: the material and laser settings the window sends win over settings ncSender has not reloaded yet', () => {
  const p = plugin({ program: { text: LASER } });
  const cfg = p.ctx.buildInitialConfig({ tool: 'laser', selectedLaserId: 'k6-mild-steel-o2-12' });
  const edited = Object.assign({}, cfg.laserMaterials.find((m) => m.id === 'k6-mild-steel-o2-12'), { gas: 'N2' });
  const r = plain(p.ctx.onRequest({ action: 'check', tool: 'laser', material: edited, laser: { gas: { O2: 'M8', N2: 'M7', Air: 'M7' } }, sMax: 1000 }));
  assert(r.report.warnings.some((w) => /nitrogen, switched by M7/.test(w)), JSON.stringify(r.report.warnings));
  const r2 = plain(p.ctx.onRequest({ action: 'check', tool: 'laser', laser: { gas: { O2: 'P3', N2: 'M7', Air: 'M7' } }, sMax: 1000 }));
  assert(r2.report.warnings.some((w) => /oxygen, switched by P3/.test(w)), JSON.stringify(r2.report.warnings));
  assert.strictEqual(plain(p.ctx.onRequest({ action: 'hello' })).config.laser.gas.O2, 'M8', 'the saved settings are not changed by a check');
  const pl = plain(p.ctx.onRequest({ action: 'check', tool: 'plasma', material: Object.assign({}, cfg.materials[0], { feed: 900 }) }));
  assert.strictEqual(pl.report.tool, 'plasma');
  assert(plain(p.ctx.onRequest({ action: 'check', tool: 'laser', material: 'junk', laser: 'junk' })).ok);
});

test('laser jobs count for the laser source only, plasma jobs never for it', () => {
  const lineSec = LASER.split('\n').map((l) => (/^G[0-3]\b/.test(l) ? 2 : 0));
  const p = plugin({ program: { text: LASER, lineSec }, storage: { consumables: { laser: { limitArcMin: 0.1 } } } });
  p.ctx.onAfterJobEnd(p.ctx.buildInitialConfig({ tool: 'laser' }));
  let u = p.store();
  assert.strictEqual(u.laserTotal.sec, 8);
  assert.strictEqual(u.consumables.laser.arcSec, 8);
  assert.strictEqual(u.consumables.electrode.arcSec, 0);
  assert.strictEqual(u.total.jobs, 0);
  assert.strictEqual(u.history[0].tool, 'laser');
  assert.strictEqual(p.notices.length, 1, 'the laser limit (6 s) is reached once');
  p.ctx.onAfterJobEnd(p.ctx.buildInitialConfig({ tool: 'plasma' }));
  u = p.store();
  assert.strictEqual(u.consumables.laser.arcSec, 8, 'a plasma job leaves the laser alone');
  assert.strictEqual(u.consumables.electrode.pierces, 1);
  const old = plugin({ storage: { total: { pierces: 5, arcSec: 9, jobs: 2 }, consumables: { electrode: { pierces: 5, arcSec: 9, limitPierces: 400, limitArcMin: 90 } }, history: [{ at: 1, file: 'a.nc', pierces: 5, arcSec: 9, completed: true }] } });
  const ou = plain(old.ctx.onRequest({ action: 'hello' })).usage;
  assert.strictEqual(ou.total.pierces, 5);
  assert.strictEqual(ou.history[0].tool, 'plasma');
  assert.deepStrictEqual(ou.laserTotal, { sec: 0, jobs: 0 });
});

test('dry run: copies from 0.1.0 are still known as dry runs', () => {
  const { ctx } = plugin();
  assert(ctx.isDryRunCopy('(Plasma Control dry run: torch commands removed)\nM5\nG1 X1'));
  assert(ctx.isDryRunCopy(ctx.dryRunContent(LASER)));
  assert(!/M0*[34](?![0-9.])/.test(ctx.dryRunContent(LASER).replace(/\([^)]*\)/g, '')), 'no M3 or M4 left');
});

test('window, laser: height control through the plasma plugin, lamps, power and readiness', () => {
  const lf = (o, drop) => PC.parseFirmware(fw(Object.assign({ 30: '1000', 31: '0', 32: '0' }, o), drop), 'laser');
  assert.deepStrictEqual(plain(lf().problems), []);
  assert.strictEqual(lf().sMax, 1000);
  assert(/laser's ready signal/.test(lf({ 367: '-1' }).problems[0]), 'arc ok must carry the laser ready signal');
  assert(/height UP input/.test(lf({ 369: '-1' }).problems.join()));
  assert(/height controller choose Up\/down/.test(lf({ 350: '0' }).problems[0]));
  assert(/lowest S/.test(lf({ 31: '1000' }).problems[0]));
  const noPlugin = lf({}, ['350', '351', '352', '358', '366', '367', '368', '369', '682']);
  assert.deepStrictEqual(plain(noPlugin.problems), []);
  assert(/No plasma plugin/.test(noPlugin.warnings.join()), 'without the plugin it is a warning for the laser');
  assert.deepStrictEqual(plain(PC.parseInfo(['[AUX IO:4,4,1,2]'])).analogOut, 2);
  const lamps = {};
  PC.laserLamps(PC.parseThc('<Run|THC:0,ATEU>'), { on: true, flood: true, mist: false }, 'D', 'M8').forEach((l) => { lamps[l.key] = l.on; });
  assert.deepStrictEqual(lamps, { laserOn: true, arcOk: true, up: true, down: false, air: true, antiDive: false, door: true, estop: false });
  assert.strictEqual(PC.laserLamps(null, { on: false, flood: true, mist: false }, '', 'M7')[4].on, false, 'gas follows the valve the material uses');
  assert.strictEqual(PC.laserLamps(null, { on: false, flood: true, mist: true }, '', 'P2')[4].on, null, 'an aux valve is not in the status report');
  assert(PC.laserLamps(null, null, null, 'manual').every((l) => l.on === null));
  assert.strictEqual(PC.powerS({ power: 80 }, 1000), 800);
  assert.strictEqual(PC.checkSetting('32', '1').ok, true);
  assert.strictEqual(PC.checkSetting('32', '2').ok, false);
  const base = { tool: 'laser', machine: PC.machine({ machineState: { connected: true, status: 'Idle', homed: true } }), firmware: lf(),
    report: { ok: true, errors: [], warnings: [], info: [], stats: { pierces: 1, cutLengthMm: 200 }, tool: 'laser' }, material: {}, materialName: 'Mild steel O2 12 mm', consumablesDue: [] };
  assert.strictEqual(PC.verdict(PC.readiness(base)), 'warn', 'laser mode is off: the laser is not loaded in ncSender');
  base.firmware = lf({ 32: '1' });
  assert.strictEqual(PC.verdict(PC.readiness(base)), 'pass');
  assert.strictEqual(PC.verdict(PC.readiness(Object.assign({}, base, { firmware: lf({ 367: '-1' }) }))), 'fail');
  assert.strictEqual(PC.verdict(PC.readiness(Object.assign({}, base, { focusError: 'Focus 30 mm is outside the head\'s range' }))), 'fail');
  assert.strictEqual(PC.verdict(PC.readiness(Object.assign({}, base, { report: Object.assign({}, base.report, { tool: 'plasma' }) }))), 'warn');
  assert(PC.readiness(base).some((c) => c.label === 'Laser and height control'));
});

test('dry run: M3 and M4 in every spelling grblHAL reads come out; other M codes stay', () => {
  const { ctx } = plugin();
  const body = (l) => ctx.dryRunContent(l).split('\n').slice(2).join('\n');
  for (const l of ['M3 S100', 'M03S100', 'M 3 S100', 'M3.0 S100', 'M4. S100', 'M 4', 'M\t3', 'm 03.00', 'N10M3', 'G1X5M4S100', 'M3M4', 'M8 M 3', 'M+3', 'M 0 4']) {
    const b = body(l + '\nG1 X10 F100');
    assert.strictEqual(plain(ctx.validateLaser(b, null, {})).stats.pierces, 0, l + ' => ' + b);
    assert(!/M[\s+0]*[34](?![\d])/i.test(b), l + ' => ' + b);
    assert.strictEqual(PC.firesIn(b), 0, 'the window agrees: ' + b);
  }
  for (const [l, want] of [['M64 P0', 'M65 P0'], ['M 64 P1', 'M65 P1'], ['M62.0 P2', 'M63 P2']]) assert.strictEqual(body(l), want);
  for (const l of ['M30', 'M 30', 'M5', 'M40', 'M8', 'M65 P3', '(M3 here)', 'G1 X1 ; then M 3', 'G3 X1 I1']) assert.strictEqual(body(l), l);
  const p = plugin({ program: { text: 'G21\nM[1+2] S100\nG1 X1 F100', stamp: '1' } });
  const r = plain(p.ctx.onRequest({ action: 'dryRun' }));
  assert(!r.ok && /works out an M code/.test(r.error), JSON.stringify(r));
  const c = plugin({ program: { text: 'G21 (M[3])\nM3\nG1 X1 F100 ; M#1', stamp: '1' } });
  assert.strictEqual(plain(c.ctx.onRequest({ action: 'dryRun' })).ok, true, 'in a comment it does not matter');
});

test('laser program check: a pierce without beam power in laser mode, and no pierce without the plasma plugin', () => {
  const { ctx } = plugin();
  const m = ctx.sanitizeLaserMaterial({ power: 100, speed: 5000, pierceHeight: 3, pierceDelay: 0.2, cutHeight: 0.8, gas: 'Air', thc: true }, 0);
  const w = (t, o) => plain(ctx.validateLaser('G21 G90\nM64 P0\n' + t + '\nG1 X50 F5000\nM5\nM2', m, Object.assign({ sMax: 1000, laserMode: true, plugin: false, gas: { Air: 'P0' } }, o))).warnings;
  const dark = /no power during the pierce on line/, none = /No pierce dwell.*The controller has no plasma plugin/;
  const OLD = 'G0 Z3\nM3 S1000\nG4 P0.2\nG1 Z0.8 F300\nM4 S1000', NEW = OLD.replace('M3', 'G1 F300 M3');
  assert(w(OLD).some((x) => dark.test(x)), 'a 0.4.0 program');
  assert.deepStrictEqual(w(NEW), []);
  assert.deepStrictEqual(w(OLD, { laserMode: false }), [], 'laser mode off: M3 fires in G0 too');
  assert.deepStrictEqual(w(OLD, { laserMode: null }), [], 'not known: not reported');
  assert(w('G0 Z3\nG1 F300\nM4 S1000\nG4 P0.2').some((x) => dark.test(x)), 'M4 standing still');
  assert(w('G0 Z0.8\nM4 S1000').some((x) => none.test(x)));
  assert.deepStrictEqual(w('G0 Z0.8\nM4 S1000', { plugin: null }), []);
  assert(w('G0 Z3\nM3 S1000', { plugin: true }).some((x) => dark.test(x)), 'the plasma plugin pierces, but in G0 the beam is off');
  assert(!w('G0 Z3\nG1 F300\nM3 S1000', { plugin: true }).some((x) => dark.test(x) || none.test(x)));
  assert(!w(OLD, { plugin: false }).some((x) => none.test(x)));
});

test('the plasma plugin state the window reports is kept for the check on load; nonsense is not', () => {
  const p = plugin({ program: { text: 'G21 G90\nM7\nG0 Z0.8\nM4 S1000\nG1 X50 F5000\nM5\nM2', stamp: '1' }, settings: { tool: 'laser' } });
  p.ctx.buildInitialConfig({ tool: 'laser' });
  const load = () => { p.ctx.onGcodeProgramLoad('G21 G90\nM7\nG0 Z0.8\nM4 S1000\nG1 X50 F5000\nM5\nM2', { filename: 'a.nc' }, null); return plain(p.ctx.loadUsage()); };
  assert.strictEqual(load().plugin, null);
  p.ctx.onRequest({ action: 'check', tool: 'laser', sMax: 1000, laserMode: true, plugin: false });
  const u = load();
  assert.strictEqual(u.plugin, false);
  assert(u.lastCheck.report.warnings.some((x) => /no plasma plugin/.test(x)));
  p.ctx.onRequest({ action: 'check', tool: 'laser', plugin: 'yes' });
  assert.strictEqual(load().plugin, false);
});

test('buttons: Close is a standard button, last in the top bar, above a question; no button is taller', () => {
  const head = /<header class="pc-head"[\s\S]*?<\/header>|<div class="pc-head"[\s\S]*?id="pc-close"[\s\S]*?<\/div>/.exec(HTML)[0];
  const buttons = head.match(/<button[^>]*>/g);
  assert(/class="pc-btn pc-close" id="pc-close"/.test(buttons[buttons.length - 1]), 'Close is the last button of the top bar');
  assert.strictEqual(HTML.match(/id="pc-close"/g).length, 1);
  const css = HTML.slice(0, HTML.indexOf('</style>'));
  for (const rule of css.match(/\.pc-close[^{]*\{[^}]*\}/g)) assert(!/height|padding|font/.test(rule), 'no size of its own: ' + rule);
  // Every rule is scoped to #pc-root (see the ncSender styles test).
  const z = (sel) => +new RegExp('#pc-root \\' + sel + ' ?\\{[^}]*z-index: (\\d+)').exec(css)[1];
  assert(z('.pc-close') > z('.pc-modal'), 'a question does not cover Close');
  for (const sel of ['.pc-btn', '.pc-go']) { const rule = new RegExp('\\n  #pc-root \\' + sel + ' ?\\{[^}]*\\}').exec(css)[0]; assert(/min-height: 44px; padding: 10px 16px/.test(rule) && /font-size: 0\.92rem/.test(rule), rule); }
});

test('ncSender styles: every style rule is scoped to #pc-root, so ncSender\'s dialog styles cannot repaint the window', () => {
  const css = HTML.slice(HTML.indexOf('<style>') + 7, HTML.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  css.replace(/([^{}]+)\{[^{}]*\}/g, (all, sel) => { selectors.push(sel.trim()); return all; });
  assert(selectors.length > 150, selectors.length);
  for (const sel of selectors) for (const part of sel.split(/,(?![^(]*\))/)) assert(/^\s*#pc-root\b/.test(part), 'not scoped: ' + part.trim());
  assert(!/(^|[\s,}])\.pc-root\b/.test(css), 'no .pc-root left as a selector');
  assert(/id="pc-root"/.test(HTML), 'the window root has the id');
  // The reset for what ncSender sets and the window does not.
  for (const el of ['button', 'p', 'label', 'pre']) assert(new RegExp('#pc-root ' + el + '\\{[^}]*revert').test(css), el);
});

test('dry run: codes straight after a comment come out; macros, split and calculated codes are refused', () => {
  const dry = (text) => plain(plugin({ program: { text, stamp: '1' } }).ctx.onRequest({ action: 'dryRun' }));
  const body = (text) => dry(text).content.split('\n').slice(2).join('\n');
  assert.strictEqual(body('(Pierce)M3 S1000'), '(Pierce) S1000');
  assert.strictEqual(body('(a)M64 P0'), '(a)M65 P0');
  assert.strictEqual(body('(M3)M03(M4)'), '(M3) (M4)');
  for (const t of ['G65 P100', 'g 65 P1', 'G1 X1\nM98 P2', 'o100 call', 'M(a)3', 'M(a)(b)3', 'M[3]', 'M#1', '#<m3>=1', 'M0#<x>4']) { const r = dry('G21\n' + t); assert(!r.ok && /No dry-run copy/.test(r.error), t); }
  for (const t of ['(#<a>)', '(G65 P1)', 'G1 X1 ; M98', 'M8 (air) M5', 'G650', 'M5 (off)\nM3 (on) S1']) assert(dry(t).ok, t);
});

test('dry run: 20,000 random lines, read back the way grblHAL does, never switch anything on', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const bits = ['M', 'm', 'M3', 'M4', 'M62', 'M64', 'M5', '3', '4', '0', '.', '+', ' ', '\t', '(a)', '(', '; ', '\n', 'P1', 'X1', 'M03', 'M3.0', 'G1', 'S1', '#<m3>'];
  let made = 0;
  const prog = { text: '', stamp: '1' };
  const { ctx } = plugin({ program: prog });
  for (let i = 0; i < 20000; i++) {
    prog.text = '';
    for (let k = 0; k < 7; k++) prog.text += bits[Math.floor(rnd() * bits.length)];
    const r = ctx.onRequest({ action: 'dryRun' });
    if (!r.ok) continue;
    made++;
    assert.strictEqual(PC.firesIn(r.content), 0, JSON.stringify(prog.text) + ' => ' + JSON.stringify(r.content));
  }
  assert(made > 10000, 'most lines still get a copy: ' + made);
  for (const t of ['M3', ' m 0 3', '(a)M4', 'G1 X1M62P1', 'M64 P0', 'M3.001', 'M(a)3', 'M#1', 'M0#<a>4']) assert.strictEqual(PC.firesIn('G21\n' + t), 2, t);
  for (const t of ['M30', 'M5', '(M3)', '; M4', 'M63 P1', 'M300']) assert.strictEqual(PC.firesIn(t), 0, t);
});

test('Prepare: the material and settings the window shows are used, and a bad one is refused', () => {
  const { ctx } = plugin();
  const cfg = ctx.buildInitialConfig({ tool: 'laser' });
  const lm = Object.assign(plain(cfg.laserMaterials[0]), { pierceDelay: 3.3, focus: 2 });
  const af = { method: 'axis', axis: 'A', axisAtZero: 10, unitsPerMm: 1, minMm: -5, maxMm: 5 };
  const a = plain(ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: lm.id, material: lm, laser: { autofocus: af } }));
  assert(a.ok && /pd=3\.3,/.test(a.line) && a.focusLine === 'G53 G0 A12', JSON.stringify(a));
  assert(plain(ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: lm.id })).ok, 'the id alone still works');
  for (const bad of [null, {}, Object.assign({}, lm, { speed: 'x' })]) assert(!ctx.onRequest({ action: 'materialLine', tool: 'laser', materialId: lm.id, material: bad }).ok, 'never the saved one instead');
  const pm = cfg.materials[0];
  assert(!ctx.onRequest({ action: 'materialLine', materialId: pm.id, material: { feed: 1 } }).ok);
  assert(/pd=2\.7,/.test(ctx.onRequest({ action: 'materialLine', material: Object.assign(plain(pm), { pierceDelay: 2.7 }) }).line));
});

test('program check: rapid moves with the torch on, arcs the controller refuses, and the stray circle of 0.5.0', () => {
  const { ctx } = plugin();
  const P = (t) => plain(ctx.validateProgram(t, null)), Z = (t) => plain(ctx.validateLaser(t, null, {}));
  assert(P('G21 G90\nM3\nG1 X50 F2000\nG0 X90\nM5').warnings.some((w) => /Rapid moves \(G0\) with the torch on, on line 4/.test(w)));
  assert(!P('G21 G90\nM3\nG0 Z5\nG1 X50 F2000\nM5\nG0 X90').warnings.some((w) => /Rapid/.test(w)));
  for (const check of [P, Z]) {
    const err = (t) => check('G21 G90\nG0 X0 Y0\nM3 S1\nG1 F300 X1\n' + t + '\nM5').warnings.some((w) => /error 33/.test(w));
    assert(err('G2 X11 Y0 I5.5 J0'), 'ends 5.5 and 4.5 from the center');
    assert(!err('G2 X11 Y0 I5 J0'));
    assert(!err('G2 X11.004 Y0 I5 J0'), 'inside grblHAL\'s tolerance');
    assert(!err('G53 G0 X5\nG2 X11 Y0 I5.5 J0'), 'after a machine-coordinate move the start is not known');
    assert(!err('G90.1\nG2 X11 Y0 I6 J0'), 'absolute centers are not judged');
    const full = 'G0 X0 Y0\nM3 S1\nG2 X0 Y0 I0 J0.75 F100\nM5';
    assert(check('(Made by Plasma & Laser Control 0.5.0)\n' + full).errors.some((e) => /Make this program again/.test(e)));
    assert(!check('(Other CAM)\n' + full).errors.length, 'a full circle from elsewhere is fine');
    const many = check('G0 X0 Y0\nM3 S1 F100\n' + 'G2 X1 Y0 I3 J0\nG2 X0 Y0 I3 J0\n'.repeat(40) + 'M5').warnings.find((w) => /error 33/.test(w));
    assert(/on line 3, 4, 5, 6, 7 and more\./.test(many), many);
  }
});

test('copies: plasma starts 10 mm apart, the laser 5 mm, and a saved gap is kept', () => {
  const { ctx } = plugin();
  const c = ctx.buildInitialConfig({});
  assert.deepStrictEqual([c.camPlasma.gapX, c.camPlasma.gapY, c.cam.gapX, c.cam.gapY], [10, 10, 5, 5]);
  const old = ctx.buildInitialConfig({ camPlasma: { gapX: 5, gapY: 0 } });
  assert.deepStrictEqual([old.camPlasma.gapX, old.camPlasma.gapY], [5, 0]);
});

test('release: a push never replaces the files of a version that is already published', () => {
  const w = require('fs').readFileSync(require('path').join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  const step = w.slice(w.indexOf('- name: Create or update release'), w.indexOf('- name: Announce on Discord'));
  const want = [/REBUILD: \$\{\{ github\.event_name == 'workflow_dispatch' && !inputs\.announce \}\}/, /if \[ "\$REBUILD" = "true" \]; then\s+gh release upload "\$TAG" dist\/\* --clobber/];
  if (!want.every((re) => re.test(step)) || step.split('--clobber').length !== 2) throw new Error('only Run workflow may build a published version again');
});

// ---------- 0.5.2 ----------

test('laser lamp: a status report without the A: field does not switch it off', () => {
  const on = PC.accessoriesAfter('<Run|MPos:0,0,0|FS:1000,1000|A:SF|FW:grblHAL>', null);
  assert.deepStrictEqual(plain(on), { on: true, flood: true, mist: false });
  assert.strictEqual(PC.accessoriesAfter('<Run|MPos:1,0,0|FS:1000,1000>', on), on, 'nothing has changed');
  assert.deepStrictEqual(plain(PC.accessoriesAfter('<Idle|MPos:1,0,0|A:|FW:grblHAL>', on)), { on: false, flood: false, mist: false });
  assert.deepStrictEqual(plain(PC.accessoriesAfter('<Idle|MPos:1,0,0|FS:0,0|FW:grblHAL>', on)), { on: false, flood: false, mist: false }, 'a full report without it');
  assert.strictEqual(PC.accessoriesAfter('<Idle|MPos:1,0,0|FS:0,0>', null), null, 'not known yet');
});

test('height control on for a laser material needs Up/down mode', () => {
  const fw = (mode) => PC.parseFirmware({ settings: { 30: '1000', 31: '0', 32: '1', 350: mode, 367: '0', 368: '1', 369: '2' } }, 'laser');
  const m = { connected: true, status: 'Idle', homed: true, jobStatus: null };
  const row = (mode, thc) => PC.readiness({ tool: 'laser', machine: m, firmware: fw(mode), report: null, material: { thc }, materialName: 'x' }).filter((c) => c.label === 'Height control');
  assert(/Arc ok mode/.test(row('3', true)[0].note) && row('3', true)[0].state === 'warn');
  assert(/Voltage mode/.test(row('1', true)[0].note));
  assert.strictEqual(row('2', true).length, 0);
  assert.strictEqual(row('3', false).length, 0);
  assert.strictEqual(PC.heightControlIssue(PC.parseFirmware(null, 'laser'), { thc: true }), null, 'not read yet');
});

test('a saved check that is damaged is left out, not shown', () => {
  for (const bad of [{ report: {} }, { report: null }, { report: { stats: 5, errors: [], warnings: [], info: [] } }, { report: { stats: {}, errors: 'x', warnings: [], info: [] } }, []]) {
    const h = plugin({ storage: { lastCheck: bad } }).ctx.onRequest({ action: 'hello' });
    assert(h.ok && h.lastCheck === null, JSON.stringify(bad));
  }
  const p = plugin({ program: { text: PROGRAM, lineSec: [] } });
  p.ctx.onRequest({ action: 'check', tool: 'plasma' });
  assert(plugin({ storage: p.store() }).ctx.onRequest({ action: 'hello' }).lastCheck.report.stats.pierces === 2, 'a good one stays');
});

test('program check: G52 and G43.1 set an offset, they are not moves', () => {
  const ctx = plugin().ctx, base = ['G21 G90 G0 X0 Y0', 'M3 S1000', 'G1 X100 Y0 F1300', 'M5', 'M2'];
  for (const w of ['G52 X500 Y500', 'G43.1 Z10']) {
    const r = ctx.validateProgram([...base.slice(0, 3), w, ...base.slice(3)].join('\n'), null);
    assert.strictEqual(r.stats.cutLengthMm, 100, w);
    assert.strictEqual(r.warnings.length, 0, w + r.warnings);
  }
});

// ---------- 0.6.0 ----------

test('full power: the output the laser is on, and the lower range until it is chosen', () => {
  const ctx = plugin().ctx;
  for (const [a, b, out, sMax, id] of [[1000, null, 'auto', 1000, '30'], [24000, 255, 'auto', 255, '730'], [255, 24000, 'auto', 255, '30'], [1000, 1000, 'auto', 1000, '30'],
    [24000, 255, 'main', 24000, '30'], [255, 24000, 'second', 24000, '730'], [1000, null, 'second', 1000, '30'], [null, 255, 'main', 255, '730'], [null, null, 'auto', null, '30'], [1000, 0, 'second', 1000, '30']]) {
    assert.deepStrictEqual(plain(ctx.fullPower(a, b, out)), { sMax, id }, [a, b, out].join());
    const settings = { 32: '1' };
    if (a !== null) settings[30] = String(a);
    if (b !== null) settings[730] = String(b);
    const fw = PC.parseFirmware({ settings }, 'laser', out);
    assert.deepStrictEqual([fw.sMax, fw.sId], [sMax, id], 'the window agrees: ' + [a, b, out].join());
  }
});

test('two outputs: asked once, right limits, right S in the program', () => {
  const fw = (output, more) => PC.parseFirmware({ settings: Object.assign({ 30: '24000', 31: '6000', 32: '1', 350: '2', 367: '0', 368: '1', 369: '2', 730: '1000', 731: '0' }, more) }, 'laser', output);
  assert(/two spindle outputs/.test(fw('auto').warnings.join()));
  assert.strictEqual(fw('second').warnings.length + fw('second').problems.length, 0);
  assert.strictEqual(fw('main').warnings.length, 0);
  assert.strictEqual(fw('second').sMin, 0);
  assert.strictEqual(fw('main').sMin, 6000);
  assert(/\$731 = 1000/.test(fw('second', { 731: '1000' }).problems.join()));
  assert(/controller has none/.test(PC.parseFirmware({ settings: { 30: '1000', 32: '1' } }, 'laser', 'second').warnings.join()));
  const cfg = plain(plugin().ctx.buildInitialConfig({ tool: 'laser' }));
  const m = Object.assign({}, cfg.laserMaterials[0], { power: 35 });
  assert.strictEqual(PC.programSetup(cfg, m, fw('auto'), 'x', 'laser').g.sMax, 1000);
  assert.strictEqual(PC.powerS(m, fw('second').sMax), 350);
});

test('settings without an output load as not chosen; nonsense too', () => {
  const ctx = plugin().ctx;
  for (const [v, want] of [[undefined, 'auto'], ['second', 'second'], ['main', 'main'], [7, 'auto'], [{}, 'auto'], ['730', 'auto']]) assert.strictEqual(ctx.sanitizeLaserConfig({ output: v }).output, want);
});

test('check on load: laser mode and full power as ncSender knows them now, not as last seen', () => {
  const rapid = 'G21 G90\nM8\nG0 X0 Y0\nM4 S1000\nG1 X50 F1900\nG0 X60\nG1 X90\nM5\nM2';
  const run = (storage, fw) => {
    const p = plugin({ storage, fw });
    const cfg = p.ctx.buildInitialConfig({ tool: 'laser' });
    assert.strictEqual(p.ctx.onGcodeProgramLoad(rapid, { filename: 'a.nc' }, cfg), rapid);
    return p.store().lastCheck.report.errors.join('|');
  };
  const seen = (laserMode) => ({ v: 1, sMax: 1000, laserMode, plugin: false });
  assert.strictEqual(run(seen(false), { 30: 1000, 32: 1 }), '', 'laser loaded since: no false alarm');
  assert(/Rapid moves/.test(run(seen(true), { 30: 1000, 32: 0 })), 'laser unloaded since: the danger is reported');
  assert(/\$730 = 255/.test(run(seen(true), { 30: 24000, 32: 1, 730: 255 })));
  assert(/Rapid moves/.test(run(seen(false), undefined)), 'an older ncSender: the saved values');
  assert(/Rapid moves/.test(run(seen(false), {})), 'not connected: the saved values');
  assert.strictEqual(run(seen(true), {}), '', 'not connected: laser mode is not taken as off');
});

// ---------- 0.6.1 ----------
const ROUTER = {
  plunge: 'G21 G90\nG0 Z5.08\nM3 S18000\nG0 X0 Y0\nG1 Z-6 F500\nG2 X0 Y0 I-20 J0 F2500\nG0 Z5.08\nG0 X60\nG1 Z-6 F500\nG1 X90 F2500\nG0 Z5.08\nM5\nM30',
  toolChange: 'G21 G90\nT10 M6\nS18000 M3\nG0 X0 Y0\nG0 Z20\nG1 X90 F2500\nM5\nM30',
  zeroOnTheBed: 'G21 G90\nG0 Z25\nM3 S18000\nG0 X0 Y0\nG1 Z12 F500\nG1 X90 F2500\nG0 Z25\nM5\nM30',
  inch: 'G20 G90\nG0 Z0.2\nM3 S18000\nG0 X0 Y0\nG1 Z-0.25 F20\nG1 X3 F100\nG0 Z0.2\nM5\nM30'
};
const REAL_LASER = {
  m4: 'G21 G90\nM8\nG0 X0 Y0\nG0 Z0.8\nM4 S18000\nG1 X50 F1900\nG0 X60\nG1 X90\nM5\nM2',
  m3: 'G21 G90\nM8\nG0 X0 Y0\nG0 Z8\nM3 S5000\nG4 P1\nG1 Z6 F500\nG1 X50 F1900\nM5\nM2',
  m4Plunging: 'G21 G90\nM8\nG0 X0 Y0\nM4 S18000\nG1 Z-1 F500\nG1 X50 F1900\nM5\nM2'
};
const loadIn = (text, fw, storage) => {
  const p = plugin({ fw, storage, program: { text, lineSec: text.split('\n').map((l) => (/^G[0-3]\b/.test(l) ? 2 : 0)) } }), cfg = p.ctx.buildInitialConfig({ tool: 'laser', noticeOnLoad: true });
  assert.strictEqual(p.ctx.onGcodeProgramLoad(text, { filename: 'a.nc' }, cfg), text);
  const report = p.store().lastCheck.report;
  p.ctx.onAfterJobEnd(cfg);
  return { notices: p.notices.length, report, sec: (p.store().laserTotal || { sec: 0 }).sec, p };
};

test('router programs with laser mode off: no notice and no laser time', () => {
  for (const k of Object.keys(ROUTER)) {
    const r = loadIn(ROUTER[k], { 30: 24000, 32: 0, 730: 1000 });
    assert.deepStrictEqual([k, r.notices, r.sec, r.report.router], [k, 0, 0, true]);
    assert(/looks like a router program/.test(r.report.info.join()), 'the window says why');
  }
});

test('laser programs are still warned about, also with laser mode off, and router programs with it on', () => {
  for (const k of Object.keys(REAL_LASER)) {
    const r = loadIn(REAL_LASER[k], { 30: 24000, 32: 0, 730: 1000 });
    assert(r.notices >= 1 && r.sec > 0 && !r.report.router && /S above/.test(r.report.errors.join()), k + JSON.stringify(r.report));
  }
  for (const k of Object.keys(ROUTER)) {
    const on = loadIn(ROUTER[k], { 30: 24000, 32: 1, 730: 1000 });
    assert(on.notices >= 1 && on.sec > 0 && !on.report.router, k + ': the laser is loaded, so this would burn');
    for (const fw of [undefined, {}]) { const old = loadIn(ROUTER[k], fw, { v: 1, sMax: 1000, sId: '730', laserMode: false, plugin: false }); assert(old.notices >= 1 && !old.report.router, k + ': a saved laser mode is not trusted'); }
  }
});

test('a plasma job is counted as before', () => {
  const p = plugin({ fw: { 30: 1000, 32: 0 }, program: { text: ROUTER.toolChange, lineSec: ROUTER.toolChange.split('\n').map(() => 1) } });
  p.ctx.onAfterJobEnd(p.ctx.buildInitialConfig({ tool: 'plasma' }));
  assert.strictEqual(p.store().total.jobs, 1);
});

test('laser mode off: Ready to cut says how to load the laser', () => {
  const row = (tool, v) => PC.readiness({ tool, machine: { connected: true, status: 'Idle', homed: true, jobStatus: null }, firmware: PC.parseFirmware({ settings: { 30: '1000', 32: v, 350: '2' } }, tool), report: null, material: {}, materialName: 'x' }).filter((c) => c.label === 'Laser mode');
  assert(row('laser', '0')[0].state === 'warn' && /hold the Laser button/.test(row('laser', '0')[0].note));
  assert.strictEqual(row('laser', '1').length, 0);
  assert.strictEqual(row('plasma', '0').length, 0);
});

console.log('\n' + passed + ' tests passed' + (process.exitCode ? ', some failed' : ''));

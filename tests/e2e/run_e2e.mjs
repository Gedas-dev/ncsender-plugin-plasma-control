// End-to-end checks of the real Plasma Control window, with the real
// plugin/commands.js behind it, against the simulated ncSender and machine
// in sim.mjs. Needs Playwright with Chromium.
// Usage: node tests/e2e/run_e2e.mjs [screenshot-folder]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Sim, SAMPLE_LASER } from './sim.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch (e) { playwright = createRequire('/opt/npm-tools/node_modules/')('playwright'); }
const { chromium } = playwright;

const SHOTS = process.argv[2] || null;
const results = [];
function check(name, cond, detail) {
  results.push([name, !!cond]);
  console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond ? '' : '  -> ' + JSON.stringify(detail)));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(50); }
  return false;
}

let browser;
async function open(simOpts = {}, viewport = { width: 1400, height: 950 }) {
  // The plasma checks below start with plasma saved; a new install opens on
  // the laser (checked on its own).
  simOpts = Object.assign({}, simOpts);
  if (simOpts.settings === undefined) simOpts.settings = { tool: 'plasma' };
  else if (simOpts.settings === 'fresh') simOpts.settings = {};
  const sim = await new Sim(simOpts).start();
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto('http://127.0.0.1:' + sim.port + '/' + (simOpts.host === 'settings' ? '?host=settings' : ''));
  await page.waitForFunction(() => document.getElementById('pc-version').textContent.indexOf('0.') > 0 || !document.getElementById('pc-offline').hidden, null, { timeout: 8000 });
  await sleep(400);
  return { sim, page, errors };
}
async function close(o) { await o.page.close(); await o.sim.stop(); }
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png') });
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent);
const nav = (page, name) => page.click('.pc-nav-btn[data-page="' + name + '"]');
async function modal(page, yes) {
  await page.waitForSelector('#pc-modal:not([hidden])', { timeout: 4000 });
  await page.click(yes ? '#pc-modal-yes' : '#pc-modal-no');
}
async function type(page, sel, value) {
  await page.fill(sel, '');
  await page.type(sel, String(value));
}

// Playwright's own Chromium, or the Chrome that is installed.
browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));

// ---------- the Cut page ----------
{
  const o = await open();
  const { page, sim } = o;
  await shot(page, 'cut');
  check('opens with no page errors', o.errors.length === 0, o.errors);
  check('cutting current of the first material', (await text(page, '#pc-t-amps')) === '45 A');
  await until(async () => (await text(page, '#pc-t-prog')) === '2 pierces');
  check('program tile counts the pierces', (await text(page, '#pc-t-prog')) === '2 pierces');
  check('program check warns that the program cuts slower than the material', /cuts at 1300 mm\/min/.test(await text(page, '#pc-check')));
  check('THC status is Offline without live readings', (await text(page, '#pc-t-thc')) === 'Offline');

  await page.click('.pc-chip[data-id="ms-6"]');
  await until(() => sim.lastWrite && sim.lastWrite.selectedMaterialId === 'ms-6');
  check('choosing 6 mm saves it', sim.lastWrite && sim.lastWrite.selectedMaterialId === 'ms-6', sim.lastWrite);
  await until(async () => !/cuts at 1300/.test(await text(page, '#pc-check')));
  check('the check runs again for the new material', /Nothing to fix/.test(await text(page, '#pc-check')));

  await type(page, '#pc-fr', '0');
  await sleep(900);
  check('a cutting speed of 0 is refused and not saved', (await page.$eval('#pc-fr', (e) => e.classList.contains('pc-invalid'))) && sim.cfg.materials[1].feed === 1300);
  await type(page, '#pc-fr', '1350');
  await until(() => sim.cfg.materials[1].feed === 1350);
  check('a good cutting speed is saved to the material', sim.cfg.materials[1].feed === 1350);
  await page.uncheck('#pc-thc');
  await until(() => sim.cfg.materials[1].thc === false);
  check('THC off is saved', sim.cfg.materials[1].thc === false);
  await page.check('#pc-thc');
  await until(() => sim.cfg.materials[1].thc === true);

  const before = sim.sent.length;
  await page.click('#pc-go');
  await modal(page, false);
  await sleep(300);
  check('Prepare, then Cancel, sends nothing', sim.sent.length === before);
  await page.click('#pc-go');
  await shot(page, 'prepare-confirm');
  await modal(page, true);
  await until(async () => /Ready/.test(await text(page, '#pc-cut-msg')), 5000);
  const line = sim.sent.find((l) => l.startsWith('('));
  check('Prepare sends the material line, lower-case as grblHAL needs', line === '(o=0,ph=3.8,pd=0.6,ch=1.5,fr=1350,kw=1.6,ca=45,th=1,na=[Mild steel 6 mm])', line);
  check('the controller took the material', sim.material && sim.material.fr === '1350' && sim.material.th === '1', sim.material);
  check('Prepare says to start with ncSender and to set the cutter current', /Set the cutter to 45 A, then press Start in ncSender/.test(await text(page, '#pc-cut-msg')));
  check('nothing but the material was sent', sim.sent.filter((l) => l !== '\x87' && l !== '$I').length === 1, sim.sent);
  await shot(page, 'prepared');

  // THC and I/O tests.
  sim.thc = { volts: 0, letters: 'E' };
  await page.click('#pc-test-thc');
  await until(async () => /THC answers/.test(await text(page, '#pc-cut-msg')));
  check('Test THC reads the THC field', /Arc voltage 0 V\. Signals on: THC enabled/.test(await text(page, '#pc-cut-msg')), await text(page, '#pc-cut-msg'));
  await page.click('#pc-test-io');
  await until(async () => /PLASMA/.test(await text(page, '#pc-cut-msg')));
  check('Test I/O reports the plasma plugin and the aux inputs', /PLASMA \(Up\/down\) v0\.27[\s\S]*Aux inputs: 4/.test(await text(page, '#pc-cut-msg')));
  check('no page errors on the Cut page', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- blocked: job running, machine moving ----------
{
  const o = await open({ status: 'Run' });
  const { page, sim } = o;
  sim.job.status = 'running';
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await sleep(300);
  const before = sim.sent.length;
  await page.click('#pc-go');
  await sleep(300);
  check('Prepare during a job refuses and sends nothing', /Not ready to cut/.test(await text(page, '#pc-cut-msg')) && sim.sent.length === before);
  check('Probe surface is disabled during a job', await page.$eval('#pc-probe', (e) => e.disabled));
  check('Dry run is disabled during a job', await page.$eval('#pc-dry', (e) => e.disabled));
  await nav(page, 'controller');
  await page.waitForSelector('[data-set="352"]');
  await page.fill('[data-set="352"]', '2');
  await page.dispatchEvent('[data-set="352"]', 'input');
  await page.click('#pc-c-write');
  await sleep(300);
  check('settings are not written during a job', /job is running/.test(await text(page, '#pc-c-msg')) && sim.fw['352'] === '1');
  check('no page errors while blocked', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- probing ----------
{
  const o = await open();
  const { page, sim } = o;
  await page.click('#pc-probe');
  await page.waitForSelector('#pc-modal:not([hidden])');
  const shown = await text(page, '#pc-modal-text');
  check('the probe confirmation shows the exact lines', /G38\.2 Z-15 F300/.test(shown) && /G10 L20 P0 Z0/.test(shown), shown);
  await shot(page, 'probe-confirm');
  await page.click('#pc-modal-yes');
  await until(async () => /Surface found/.test(await text(page, '#pc-cut-msg')), 6000);
  check('probe finds the plate and sets Z0 at its surface', /Surface found/.test(await text(page, '#pc-cut-msg')) && Math.abs(sim.wpos().z - 10) < 1e-6 && sim.wco.z === -50, sim.wco);
  check('probe used only absolute moves', !sim.sent.some((l) => /G91/.test(l)), sim.sent);
  await close(o);

  const m = await open({ plateMz: -500 });
  await m.page.click('#pc-probe');
  await modal(m.page, true);
  await until(async () => /controller stopped/.test(await text(m.page, '#pc-cut-msg')), 6000);
  check('a probe that touches nothing reports the alarm and leaves Z0 alone', /ALARM:5/.test(await text(m.page, '#pc-cut-msg')) && m.sim.wco.z === -40, await text(m.page, '#pc-cut-msg'));
  check('after the G38 alarm the G10 and lift lines are refused by the controller', m.sim.wco.z === -40);
  await m.page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await sleep(200);
  check('in Alarm, Probe surface is disabled', await m.page.$eval('#pc-probe', (e) => e.disabled));
  check('no page errors while probing', o.errors.length === 0 && m.errors.length === 0, o.errors.concat(m.errors));
  await close(m);

  const fin = await open({ fw: { 13: '1' } });
  await fin.page.click('#pc-probe');
  await sleep(200);
  check('probing refuses when positions are in inches', /\$13 = 0/.test(await text(fin.page, '#pc-cut-msg')) && fin.sim.sent.length === 0);
  await close(fin);
}

// ---------- dry run ----------
{
  const o = await open();
  const { page, sim } = o;
  await page.click('#pc-dry');
  await modal(page, true);
  await until(() => sim.programText.startsWith('(Plasma & Laser Control dry run'));
  check('dry run loads a copy without torch commands', sim.programText.startsWith('(Plasma & Laser Control dry run') && !/M0*3\b/.test(sim.programText.replace(/\(.*?\)/g, '')), sim.programText.slice(0, 120));
  check('the copy has the dry-run name', /^Dry run - bracket\.nc$/.test(sim.job.filename), sim.job.filename);
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await until(async () => /dry-run copy/.test(await text(page, '#pc-check')));
  check('the check says it is a dry-run copy', /dry-run copy/.test(await text(page, '#pc-check')));
  const before = sim.sent.length;
  await page.click('#pc-go');
  await sleep(300);
  check('Prepare refuses a dry-run copy', /dry-run copy/.test(await text(page, '#pc-cut-msg')) && sim.sent.length === before);
  check('Dry run is disabled for a dry-run copy', await page.$eval('#pc-dry', (e) => e.disabled));
  check('no page errors in the dry run', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- diagnostics and live readings ----------
{
  const o = await open();
  const { page, sim } = o;
  await nav(page, 'diagnostics');
  check('lamps are unknown before any reading', (await page.$$eval('.pc-lamp small', (e) => e.map((x) => x.textContent))).every((t) => t === 'unknown' || t === 'off'));
  sim.thc = { volts: 118.4, letters: 'ATERU' };
  sim.pins = 'E';
  await page.check('#pc-live');
  await until(async () => /118\.4 V/.test(await text(page, '#pc-t-volts')));
  const lamps = await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
  check('live: arc ok, torch on, THC up, e-stop on; down off', lamps.includes('Arc OK on') && lamps.includes('Torch ON on') && lamps.includes('THC UP on') && lamps.includes('THC DOWN off') && lamps.includes('Emergency stop on'), lamps);
  check('THC status shows Active', (await text(page, '#pc-t-thc')) === 'Active');
  await shot(page, 'diagnostics');
  await page.uncheck('#pc-live');
  await sleep(300);
  const n = sim.sent.filter((l) => l === '\x87').length;
  await sleep(2500);
  check('turning live readings off stops asking', sim.sent.filter((l) => l === '\x87').length === n);
  await page.check('#pc-live');
  await sleep(1200);
  await page.click('#pc-close');
  await sleep(300);
  const m2 = sim.sent.filter((l) => l === '\x87').length;
  await sleep(2500);
  check('closing the window stops live readings', await page.evaluate(() => window.__closed) && sim.sent.filter((l) => l === '\x87').length === m2);
  check('no page errors in diagnostics', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- controller page ----------
{
  const o = await open();
  const { page, sim } = o;
  await nav(page, 'controller');
  await page.waitForSelector('[data-set="352"]');
  check('controller: plugin found, Up/down, arc ok on input 0', (await text(page, '#pc-c-plugin')) === 'Found' && (await text(page, '#pc-c-mode')) === 'Up/down' && (await text(page, '#pc-c-arcok')) === 'Input 0');
  check('only the settings the controller has are listed', !(await page.$('[data-set="353"]')) && !!(await page.$('[data-set="682"]')));
  await shot(page, 'controller');
  await page.fill('[data-set="352"]', '');
  await page.dispatchEvent('[data-set="352"]', 'input');
  await page.click('#pc-c-write');
  await sleep(200);
  check('a wrong value is refused and nothing written', /enter a number/.test(await text(page, '#pc-c-msg')) && sim.fw['352'] === '1');
  await page.fill('[data-set="352"]', '2.5');
  await page.dispatchEvent('[data-set="352"]', 'input');
  await page.selectOption('[data-set="350"]', '1');
  check('the write button counts the changes', (await text(page, '#pc-c-write')) === 'Write 2 changes');
  await page.click('#pc-c-write');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('the confirmation lists the exact lines and the restart', /\$350=1[\s\S]*\$352=2\.5/.test(await text(page, '#pc-modal-text')) && /restarted/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /Written/.test(await text(page, '#pc-c-msg')), 5000);
  check('settings written to the controller', sim.fw['352'] === '2.5' && sim.fw['350'] === '1', sim.fw);
  await until(async () => (await text(page, '#pc-c-mode')) === 'Voltage');
  check('the page reads the settings again after writing', (await text(page, '#pc-c-mode')) === 'Voltage' && /no arc voltage input/.test(await text(page, '#pc-c-issues')));
  check('no page errors on the controller page', o.errors.length === 0, o.errors);
  await close(o);

  const np = await open({ noPlugin: true });
  await nav(np.page, 'controller');
  await sleep(300);
  check('without the plasma plugin: Missing, and why', (await text(np.page, '#pc-c-plugin')) === 'Missing' && /plasma plugin/.test(await text(np.page, '#pc-c-issues')));
  await nav(np.page, 'cut');
  await np.page.click('#pc-go');
  await sleep(300);
  check('without the plasma plugin Prepare refuses', /Not ready/.test(await text(np.page, '#pc-cut-msg')) && np.sim.sent.length === 0);
  await np.page.click('#pc-test-thc');
  await until(async () => /no THC field/.test(await text(np.page, '#pc-cut-msg')));
  check('Test THC says the THC field is missing', /no THC field/.test(await text(np.page, '#pc-cut-msg')));
  check('no page errors without the plugin', np.errors.length === 0, np.errors);
  await close(np);
}

// ---------- materials ----------
{
  const o = await open();
  const { page, sim } = o;
  await nav(page, 'materials');
  check('the library lists the five starting materials', (await page.$$('#pc-mat-rows tr')).length === 5);
  await page.fill('#pc-new-group', 'Stainless steel');
  await page.fill('#pc-new-thick', '3');
  await page.click('#pc-add');
  await until(() => sim.cfg.materials.length === 6);
  check('a new material is added and chosen', sim.cfg.materials.length === 6 && sim.cfg.selectedMaterialId === 'stainless-steel-3', sim.cfg.selectedMaterialId);
  await page.fill('#pc-new-group', 'stainless steel');
  await page.fill('#pc-new-thick', '3');
  await page.click('#pc-add');
  check('the same material twice is refused', /already in the library/.test(await text(page, '#pc-mat-msg')));
  await page.fill('#pc-new-group', '');
  await page.click('#pc-add');
  check('a material needs a name', /Give the material a name/.test(await text(page, '#pc-mat-msg')));
  await shot(page, 'materials');
  await page.click('[data-del="ms-12"]');
  await modal(page, false);
  check('Delete, then Cancel, keeps it', (await page.$$('#pc-mat-rows tr')).length === 6);
  await page.click('[data-del="ms-12"]');
  await modal(page, true);
  await until(() => sim.cfg.materials.length === 5);
  check('Delete removes it', !sim.cfg.materials.some((m) => m.id === 'ms-12'));
  await page.click('#pc-restore');
  await until(() => sim.cfg.materials.length === 6);
  check('the starting materials come back', sim.cfg.materials.some((m) => m.id === 'ms-12'));
  await page.click('#pc-mat-rows tr[data-id="ms-10"]');
  await until(() => sim.cfg.selectedMaterialId === 'ms-10');
  await nav(page, 'cut');
  check('a row click chooses the material on the Cut page', (await page.$eval('#pc-chips .pc-chip.active', (e) => e.textContent)) === '10mm');
  await page.selectOption('#pc-group', 'Stainless steel');
  await until(() => sim.cfg.selectedMaterialId === 'stainless-steel-3');
  check('the profile list switches material', sim.cfg.selectedMaterialId === 'stainless-steel-3');
  check('no page errors on the materials page', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- devices ----------
{
  const o = await open();
  const { page, sim } = o;
  await nav(page, 'devices');
  await page.fill('#pc-n-machine', 'Plasma table');
  await page.fill('#pc-n-thc', 'External THC');
  await page.fill('#pc-n-cutter', 'Air plasma 50 A');
  await until(() => sim.cfg.cutterName === 'Air plasma 50 A');
  check('names are saved', sim.cfg.machineName === 'Plasma table' && sim.cfg.thcName === 'External THC');
  await page.fill('#pc-p-off', '50');
  await sleep(900);
  check('a floating head travel out of range is refused', sim.cfg.probe.switchOffset === 0 && await page.$eval('#pc-p-off', (e) => e.classList.contains('pc-invalid')));
  await page.fill('#pc-p-off', '1.5');
  await until(() => sim.cfg.probe.switchOffset === 1.5);
  check('a good floating head travel is saved', sim.cfg.probe.switchOffset === 1.5);
  await page.uncheck('#pc-o-check');
  await until(() => sim.cfg.checkOnLoad === false);
  check('the load check can be turned off', sim.cfg.checkOnLoad === false);
  await shot(page, 'devices');
  await nav(page, 'cut');
  check('the Cut page header shows the names', (await text(page, '#pc-page-sub')) === 'Plasma table · External THC · Air plasma 50 A');
  check('no page errors on the devices page', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- consumables ----------
{
  const o = await open();
  const { page, sim } = o;
  sim.job.status = 'running';
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await sleep(200);
  sim.finishJob('completed', 15);
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await nav(page, 'consumables');
  await until(async () => (await text(page, '#pc-u-pierces')) === '2', 4000);
  check('a finished job is counted while the window is open', (await text(page, '#pc-u-pierces')) === '2' && /bracket\.nc/.test(await text(page, '#pc-u-hist')));
  await page.fill('[data-limit="electrode"][data-kind="pierces"]', '2');
  await page.dispatchEvent('[data-limit="electrode"][data-kind="pierces"]', 'change');
  await until(() => sim.storage.consumables.electrode.limitPierces === 2);
  await until(async () => /Electrode/.test(await text(page, '#pc-ready')));
  check('a consumable at its limit warns before the cut', /Consumables: Electrode reached the limit/.test(await text(page, '#pc-ready')));
  await shot(page, 'consumables');
  await page.click('[data-replaced="electrode"]');
  await modal(page, true);
  await until(() => sim.storage.consumables.electrode.pierces === 0);
  check('Replaced starts the count again', sim.storage.consumables.electrode.pierces === 0 && sim.storage.consumables.nozzle.pierces === 2);
  check('no page errors on the consumables page', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- plugin not running, no program, update ----------
{
  const o = await open({ pluginRunning: false });
  check('plugin not running: says so', !(await o.page.$eval('#pc-offline', (e) => e.hidden)) && /not running/.test(await text(o.page, '#pc-offline')));
  check('plugin not running: Prepare disabled', await o.page.$eval('#pc-go', (e) => e.disabled));
  check('no page errors with the plugin not running', o.errors.length === 0, o.errors);
  await close(o);

  const np = await open({ program: null, connected: false });
  check('no program, not connected: both shown', /No program/.test(await text(np.page, '#pc-check')) && /Controller connected: Connect/.test(await text(np.page, '#pc-ready')));
  await np.page.click('#pc-test-thc').catch(() => {});
  check('no page errors without program or controller', np.errors.length === 0, np.errors);
  await close(np);

  const up = await open({ hasUpdate: true });
  await until(async () => !(await up.page.$eval('#pc-upd', (e) => e.hidden)), 4000);
  check('a newer version shows the update banner', /0\.3\.0/.test(await text(up.page, '#pc-upd-text')));
  await up.page.click('#pc-upd-notes');
  check("What's new shows the notes", /Example/.test(await text(up.page, '#pc-upd-list')));
  await up.page.click('#pc-upd-go');
  await until(async () => /Updated to/.test(await text(up.page, '#pc-upd-text')));
  check('Update now updates', up.sim.updated && /Updated to/.test(await text(up.page, '#pc-upd-text')));
  check('no page errors in the update', up.errors.length === 0, up.errors);
  await close(up);
}

// ---------- laser (fiber, metal) ----------
{
  const lsettings = { tool: 'laser', selectedLaserId: 'k6-mild-steel-o2-12', laserName: 'Fiber 6 kW' };
  const o = await open({ program: SAMPLE_LASER, filename: 'flange.nc', settings: { selectedLaserId: 'k6-mild-steel-o2-12' } });
  const { page, sim } = o;
  await page.click('#pc-tool [data-tool="laser"]');
  await until(() => sim.lastWrite && sim.lastWrite.tool === 'laser');
  check('the Laser switch is saved', sim.cfg.tool === 'laser');
  check('laser tiles and the metal material card show, the plasma ones hide', await page.$eval('#pc-l-gas', (e) => !!e.offsetParent) && !(await page.$eval('#pc-t-amps', (e) => !!e.offsetParent)) && await page.$eval('#pc-lph', (e) => !!e.offsetParent) && !(await page.$eval('#pc-ph', (e) => !!e.offsetParent)));
  check('the gas tile: O2 0.6 bar, nozzle 1.2E, focus +5, M8', (await text(page, '#pc-l-gas')) === 'O2 0.6 bar' && /Nozzle 1\.2E, focus \+5 mm, M8/.test(await text(page, '#pc-l-gas-sub')));
  check('power: 100 % = S1000, 6 kW source, 1900 mm/min', /S1000 of S1000, 6 kW source, 1900 mm\/min/.test(await text(page, '#pc-l-power-sub')));
  await until(async () => /pierce/.test(await text(page, '#pc-l-prog')) || /start/.test(await text(page, '#pc-l-prog')));
  check('the program is checked for the laser and is clean', (await text(page, '#pc-l-prog')) === '1 start' && /Nothing to fix/.test(await text(page, '#pc-check')), await text(page, '#pc-check'));
  check('ready check names laser and height control', /Laser and height control: Highest S 1000, height control in Up\/down mode/.test(await text(page, '#pc-ready')));
  await shot(page, 'laser-cut');
  // Prepare: material line to the plasma plugin, nothing else.
  const before = sim.sent.length;
  await page.click('#pc-go');
  await page.waitForSelector('#pc-modal:not([hidden])');
  const conf = await text(page, '#pc-modal-text');
  check('the confirmation lists pierce, cut height, nozzle, focus on the head, gas and glasses', /Pierce 5 mm for 2 s · cut 0\.8 mm at 1900 mm\/min · height control on/.test(conf) && /Nozzle 1\.2E, focus \+5 mm on the head/.test(conf) && /Oxygen at 0\.6 bar, switched by M8/.test(conf) && /1070 nm/.test(conf), conf);
  await shot(page, 'laser-prepare');
  await page.click('#pc-modal-yes');
  await until(async () => /Ready\./.test(await text(page, '#pc-cut-msg')), 5000);
  const sentL = sim.sent.slice(before).filter((l) => l !== '\x87' && l !== '$I');
  check('Prepare laser cut sends only the material line', sentL.length === 1 && sentL[0] === '(o=0,ph=5,pd=2,ch=0.8,fr=1900,th=1,na=[Mild steel O2 12 mm])', sentL);
  check('the plasma plugin took the laser material', sim.material && sim.material.ph === '5' && sim.material.fr === '1900');

  // Controller page shows height-control and laser settings.
  await nav(page, 'controller');
  await page.waitForSelector('[data-set="32"]');
  check('the laser Controller page lists the plasma plugin and $30-$32', !!(await page.$('[data-set="350"]')) && !!(await page.$('[data-set="367"]')) && !!(await page.$('[data-set="30"]')) && !!(await page.$('[data-set="32"]')));
  check('the arc ok tile says laser ready', /Laser ready input/.test(await text(page, '[data-panel="controller"] .pc-tiles')));
  await shot(page, 'laser-controller');
  await page.selectOption('[data-set="32"]', '1');
  await page.click('#pc-c-write');
  await modal(page, true);
  await until(async () => /Written/.test(await text(page, '#pc-c-msg')), 5000);
  check('laser mode written', sim.fw['32'] === '1');

  // Material fields.
  await nav(page, 'cut');
  await page.fill('#pc-lp', '150');
  await sleep(800);
  check('power over 100 % is refused', sim.cfg.laserMaterials.find((m) => m.id === 'k6-mild-steel-o2-12').power === 100 && await page.$eval('#pc-lp', (e) => e.classList.contains('pc-invalid')));
  await page.fill('#pc-lp', '100');
  await page.fill('#pc-lnoz', '1.4E');
  await until(() => sim.cfg.laserMaterials.find((m) => m.id === 'k6-mild-steel-o2-12').nozzle === '1.4E');
  await page.selectOption('#pc-lgas', 'N2');
  await until(() => sim.cfg.laserMaterials.find((m) => m.id === 'k6-mild-steel-o2-12').gas === 'N2');
  await until(async () => /nitrogen, switched by M7/.test(await text(page, '#pc-check')));
  check('switching the gas to N2 flags the program that opens M8', /cut with nitrogen, switched by M7, but the program cuts without it/.test(await text(page, '#pc-check')));
  await page.selectOption('#pc-lgas', 'O2');
  await until(async () => /Nothing to fix/.test(await text(page, '#pc-check')));

  // Devices: 12 kW, WSX head with a focus axis, then Raytools with 0-10 V.
  await nav(page, 'devices');
  check('the laser card shows with the gas valves', await page.$eval('#pc-dev-laser', (e) => !!e.offsetParent) && (await page.$$('.pc-gas')).length === 3);
  await page.selectOption('#pc-l-kw', '12');
  await until(() => sim.cfg.laser.sourceKw === 12);
  check('the source power is saved and the materials are kept', sim.cfg.laser.sourceKw === 12 && sim.cfg.laserMaterials.length === 19 && /kept/.test(await text(page, '#pc-dev-msg')));
  await page.selectOption('#pc-l-head', 'wsx');
  await until(() => sim.cfg.laser.head === 'wsx');
  check('the WSX hint explains the focus servo', /servo drive/.test(await text(page, '#pc-head-hint')) && /Auto focus is off/.test(await text(page, '#pc-head-hint')));
  await page.selectOption('#pc-af-method', 'axis');
  await until(() => sim.cfg.laser.autofocus.method === 'axis');
  check('the axis fields show, the analog ones hide', await page.$eval('#pc-af-zero', (e) => !!e.offsetParent) && !(await page.$eval('#pc-af-q10', (e) => !!e.offsetParent)));
  await page.selectOption('#pc-af-axis', 'W');
  await page.fill('#pc-af-zero', '5');
  await until(() => sim.cfg.laser.autofocus.axis === 'W' && sim.cfg.laser.autofocus.axisAtZero === 5);
  await page.selectOption('.pc-gas[data-gas="O2"]', 'P3');
  await until(() => sim.cfg.laser.gas.O2 === 'P3');
  await shot(page, 'laser-devices');
  await nav(page, 'cut');
  await until(async () => /switched by P3/.test(await text(page, '#pc-check')));
  check('oxygen on aux output 3 flags the program that opens M8', /oxygen, switched by P3, but the program cuts without it/.test(await text(page, '#pc-check')));
  const b2 = sim.sent.length;
  await page.click('#pc-go');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('with a focus axis the confirmation shows G53 G0 W10', /focus \+5 mm \(G53 G0 W10\)/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /focusing/.test(await text(page, '#pc-cut-msg')), 5000);
  const sent2 = sim.sent.slice(b2).filter((l) => l !== '\x87' && l !== '$I');
  check('Prepare sends the material and the focus axis move', sent2.length === 2 && sent2[1] === 'G53 G0 W10', sent2);
  await nav(page, 'devices');
  await page.selectOption('#pc-l-head', 'raytools');
  await page.selectOption('#pc-af-method', 'analog');
  await page.fill('#pc-af-port', '1');
  await until(() => sim.cfg.laser.autofocus.method === 'analog' && sim.cfg.laser.autofocus.port === 1);
  check('the Raytools hint names the 0-10 V focus input', /0–10 V/.test(await text(page, '#pc-head-hint')));
  await page.fill('#pc-af-mm0', '-4');
  await page.fill('#pc-af-mm10', '4');
  await until(() => sim.cfg.laser.autofocus.mmAt10V === 4);
  await nav(page, 'cut');
  await sleep(300);
  check('a focus the head cannot reach fails the check before cutting', /Focus: Focus 5 mm is outside the head's range \(-4 to 4 mm\)/.test(await text(page, '#pc-ready')));
  const b3 = sim.sent.length;
  await page.click('#pc-go');
  await sleep(300);
  check('and Prepare sends nothing', /Not ready/.test(await text(page, '#pc-cut-msg')) && sim.sent.slice(b3).filter((l) => l !== '\x87').length === 0);
  await nav(page, 'devices');
  await page.fill('#pc-af-mm0', '-22.5');
  await page.fill('#pc-af-mm10', '22.5');
  await until(() => sim.cfg.laser.autofocus.mmAt0V === -22.5 && sim.cfg.laser.autofocus.mmAt10V === 22.5);
  await nav(page, 'cut');
  const b4 = sim.sent.length;
  await page.click('#pc-go');
  await modal(page, true);
  await until(async () => /focusing/.test(await text(page, '#pc-cut-msg')), 5000);
  const sent4 = sim.sent.slice(b4).filter((l) => l !== '\x87' && l !== '$I');
  check('with 0-10 V the focus goes out as M68 E1 Q6.111', sent4[1] === 'M68 E1 Q6.111', sent4);

  // Probing for the laser: probe offset, lift.
  sim.plateMz = -50;
  await page.click('#pc-probe');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('laser probe: Z0 at the probe offset, lift to 5', /G10 L20 P0 Z0[\s\S]*G0 Z5/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /Surface found/.test(await text(page, '#pc-cut-msg')), 6000);
  check('after probing the head is at Z5', Math.abs(sim.wpos().z - 5) < 1e-6);

  // Diagnostics: height control from the THC field, laser and gas from A:.
  await nav(page, 'diagnostics');
  sim.thc = { volts: 0, letters: 'ATERU' };
  sim.acc = 'CF';
  await page.check('#pc-live');
  await until(async () => /Laser ON on/.test((await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ')))).join('|')), 4000);
  const lamps = (await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim())));
  check('laser lamps: laser on, ready, height up, gas unknown on an aux valve', lamps.includes('Laser ON on') && lamps.includes('Laser ready (arc ok) on') && lamps.includes('Height UP on') && lamps.includes('Gas (aux 3) unknown') && lamps.length === 8, lamps);
  await shot(page, 'laser-diagnostics');
  await page.uncheck('#pc-live');

  // Materials: a material of your own, then the 12 kW starting set.
  await nav(page, 'materials');
  check('the laser library lists the 6 kW set', (await page.$$('#pc-lmat-rows tr')).length === 19);
  await page.fill('#pc-new-group', 'Copper');
  await page.fill('#pc-new-thick', '2');
  await page.click('#pc-add');
  await until(() => sim.cfg.laserMaterials.length === 20);
  check('a laser material is added to the laser library only', sim.cfg.laserMaterials.some((m) => m.group === 'Copper' && m.thickness === 2) && sim.cfg.materials.length === 5);
  await nav(page, 'devices');
  await page.click('#pc-l-kwload');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('the swap says how many starting materials go and that yours stay', /Replace the 19 starting materials with the 20 starting materials for a 12 kW source/.test(await text(page, '#pc-modal-text')) && /The material you added stays\./.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(() => sim.cfg.laserMaterials.length === 21);
  check('the 12 kW set replaces the 6 kW set, Copper stays', sim.cfg.laserMaterials.filter((m) => m.id.startsWith('k12-')).length === 20 && !sim.cfg.laserMaterials.some((m) => m.id.startsWith('k6-')) && sim.cfg.laserMaterials.some((m) => m.group === 'Copper'));
  check('12 kW, 12 mm mild steel O2: 3000 mm/min, 1.0 bar, 1.6SP, focus -10', (() => { const m = sim.cfg.laserMaterials.find((x) => x.id === 'k12-mild-steel-o2-12'); return m && m.speed === 3000 && m.pressure === 1 && m.nozzle === '1.6SP' && m.focus === -10; })());
  await nav(page, 'materials');
  await shot(page, 'laser-materials');

  // 1 and 1.5 kW, air on an aux output, and the extraction on M8.
  await nav(page, 'devices');
  for (const [kw, pre, count] of [['1', 'k1-', 17], ['1.5', 'k1_5-', 18]]) {
    await page.selectOption('#pc-l-kw', kw);
    await until(() => sim.cfg.laser.sourceKw === Number(kw));
    await page.click('#pc-l-kwload');
    await modal(page, true);
    await until(() => sim.cfg.laserMaterials.length === count + 1);
    check(kw + ' kW: its set replaces the one before, Copper stays, air materials are there', sim.cfg.laserMaterials.filter((m) => m.id.startsWith(pre)).length === count && sim.cfg.laserMaterials.some((m) => m.group === 'Copper') && sim.cfg.laserMaterials.some((m) => m.group === 'Stainless steel air' && m.gas === 'Air'), sim.cfg.laserMaterials.map((m) => m.id));
  }
  check('the extraction starts off and cannot be by hand', await page.$eval('#pc-l-extraction', (e) => e.value === 'off' && !Array.from(e.options).some((o) => o.value === 'manual') && e.options.length === 19));
  await page.selectOption('#pc-l-extraction', 'M8');
  await page.selectOption('.pc-gas[data-gas="Air"]', 'P0');
  await until(() => sim.cfg.laser.extraction === 'M8' && sim.cfg.laser.gas.Air === 'P0');
  await page.$eval('#pc-l-extraction', (e) => e.scrollIntoView({ block: 'center' }));
  await shot(page, 'laser-extraction');
  check('the extraction is saved', sim.settings.laser.extraction === 'M8');

  // Consumables.
  sim.job.status = 'running';
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await sleep(200);
  sim.cfg = sim.ctx.buildInitialConfig(JSON.parse(JSON.stringify(sim.settings)));
  sim.finishJob('completed', 0);
  await page.evaluate(() => fetch('/api/server-state').then((r) => r.json()).then((s) => window.postMessage({ type: 'server-state-update', state: s }, '*')));
  await nav(page, 'consumables');
  await until(async () => (await text(page, '#pc-u-lsec')) !== '0 s', 4000);
  check('a laser job counts laser time, not electrode or nozzle', (await text(page, '#pc-u-lsec')) === '8 s' && sim.storage.consumables.electrode.pierces === 0 && sim.storage.consumables.laser.arcSec === 8, sim.storage);
  check('only the laser source card shows', (await page.$$('[data-replaced]')).length === 1 && !!(await page.$('[data-replaced="laser"]')));
  await shot(page, 'laser-consumables');
  await page.click('#pc-tool [data-tool="plasma"]');
  await until(() => sim.cfg.tool === 'plasma');
  await nav(page, 'cut');
  check('switching back to plasma shows plasma again', await page.$eval('#pc-t-amps', (e) => !!e.offsetParent) && (await text(page, '#pc-go')) === 'Prepare plasma cut');
  check('no page errors in laser mode', o.errors.length === 0, o.errors);
  await close(o);

  const k = await open({ settings: lsettings, program: SAMPLE_LASER, fw: { 32: '0', 30: '255' } });
  check('a saved Laser choice opens in laser', (await k.page.getAttribute('#pc-root', 'data-tool')) === 'laser');
  await until(async () => /S above/.test(await text(k.page, '#pc-check')));
  check('S above $30 is an error (S1000 with $30 = 255)', /S above the controller's highest value \(\$30 = 255\)/.test(await text(k.page, '#pc-check')));
  check('no page errors reopening in laser', k.errors.length === 0, k.errors);
  await close(k);
  const np = await open({ settings: lsettings, program: SAMPLE_LASER, noPlugin: true });
  await sleep(300);
  check('laser without the plasma plugin: a warning, not a failure', /Laser and height control: No plasma plugin/.test(await text(np.page, '#pc-ready')));
  const b5 = np.sim.sent.length;
  await np.page.click('#pc-go');
  await sleep(300);
  check('and Prepare sends nothing but says what to set', /nothing was sent/.test(await text(np.page, '#pc-cut-msg')) && np.sim.sent.length === b5);
  await close(np);
  const old = await open({ settings: { machineName: 'Table', materials: [{ id: 'ms-3', group: 'Mild steel', thickness: 3, amps: 45, pierceHeight: 3.8, pierceDelay: 0.4, cutHeight: 1.5, feed: 2500, kerf: 1.5, cutVolts: null, thc: true }], selectedMaterialId: 'ms-3', checkOnLoad: true, noticeOnLoad: false, probe: { feed: 300, distance: 50, switchOffset: 0, retract: 10 } } });
  check('0.1.0 settings open in plasma with the 6 kW laser set added', (await old.page.getAttribute('#pc-root', 'data-tool')) === 'plasma' && old.sim.cfg.laserMaterials.length === 19 && old.sim.cfg.materials.length === 1);
  await close(old);
}

// ---------- the Program page: DXF to laser G-code ----------
{
  const DXF = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'bracket.dxf');
  const tmp = fs.mkdtempSync('/tmp/pc-e2e-');
  const o = await open({ settings: 'fresh', program: null });
  const { page, sim } = o;
  check('a new install opens on the laser, Laser first in the switch, with the Program page', await page.$eval('#pc-root', (e) => e.getAttribute('data-tool')) === 'laser' &&
    await page.$eval('#pc-tool button', (b) => b.getAttribute('data-tool')) === 'laser' && await page.isVisible('.pc-nav-btn[data-page="program"]'));
  await nav(page, 'program');
  check('before a drawing: preview empty, Load and Download off', await page.isVisible('#pc-g-empty') && await page.isDisabled('#pc-g-load') && await page.isDisabled('#pc-g-save'));
  await page.setInputFiles('#pc-g-file', DXF);
  await until(async () => /contours/.test(await text(page, '#pc-g-stats')));
  const stats1 = await text(page, '#pc-g-stats');
  check('the bracket drawing is read: 10 contours with the marking line, preview drawn', /^10 contours, 10 pierces/.test(stats1) && !(await page.isVisible('#pc-g-empty')), stats1);
  check('both layers are offered, both ticked', (await page.$$eval('#pc-g-layers input', (l) => l.map((i) => i.getAttribute('data-layer') + i.checked))).join() === 'CUTtrue,MARKtrue');
  await page.uncheck('#pc-g-layers input[data-layer="MARK"]');
  await until(async () => /^9 contours/.test(await text(page, '#pc-g-stats')));
  const warns = await page.$$eval('#pc-g-warns li', (l) => l.map((x) => x.textContent));
  check('leaving out the MARK layer: 9 contours, no open-path warning', /^9 contours/.test(await text(page, '#pc-g-stats')) && !warns.some((w) => /open path/.test(w)), warns);
  // Settings are saved with the plugin's settings.
  await page.selectOption('#pc-g-lt', 'arc');
  await page.fill('#pc-g-mjn', '2');
  await page.fill('#pc-g-li', '-5');
  await sleep(900);
  check('program settings are saved; a bad value is marked and not saved', sim.settings.cam && sim.settings.cam.leadType === 'arc' && sim.settings.cam.microJoints.count === 2 && sim.settings.cam.leadIn === 2 &&
    await page.$eval('#pc-g-li', (e) => e.classList.contains('pc-invalid')), sim.settings.cam);
  await page.fill('#pc-g-li', '3');
  await sleep(700);
  if (SHOTS) { await shot(page, 'program-1-settings'); await page.$eval('#pc-g-load', (e) => e.scrollIntoView()); await sleep(200); await shot(page, 'program-2-preview'); }
  // Load into ncSender.
  await page.click('#pc-g-load');
  await until(() => sim.uploads.length === 1);
  await until(async () => /saved in ncSender/.test(await text(page, '#pc-g-msg')));
  const up = sim.uploads[0];
  check('Load into ncSender uploads one file and loads it as the program; nothing starts', sim.uploads.length === 1 && up.name === 'bracket - Mild steel N2 air 1mm.nc' && sim.programText === up.content && !sim.jobStarted, up && up.name);
  check('the made program has the plugin material line, arc leads, micro-joints (S0) and M3 for the plugin, and ends with M2',
    /\(o=0,ph=3,pd=0.1,ch=1,fr=30000,th=1,na=\[Mild steel N2\/air 1 mm\]\)/.test(up.content) && /S0/.test(up.content) && /^G3 /m.test(up.content) && /^M2$/m.test(up.content) && !/^M4/m.test(up.content), up.content.slice(0, 600));
  await nav(page, 'cut');
  await until(async () => /9 starts/.test(await text(page, '#pc-l-prog')));
  const chk = await page.$$eval('#pc-ready li, .pc-ready li, [id^="pc-r-"]', (l) => l.map((x) => x.textContent).join(' | ')).catch(() => '');
  check('the plugin checks the loaded program: 9 starts, and it does not complain about its own M3', /9 starts/.test(await text(page, '#pc-l-prog')) && !/M3 \(constant power\)/.test(chk), chk);
  await nav(page, 'program');
  // A job running: nothing is loaded.
  sim.job.status = 'running';
  sim.setState({});
  await sleep(300);
  await page.click('#pc-g-load');
  await sleep(500);
  check('while a job runs, Load does nothing and says why', sim.uploads.length === 1 && /job is running/.test(await text(page, '#pc-g-msg')));
  sim.job.status = 'completed';
  sim.setState({});
  sim.uploadFails = true;
  await sleep(900);
  // The window may still see the job for a moment: try again until it does not.
  for (let i = 0; i < 5; i++) {
    await page.click('#pc-g-load');
    await until(async () => /Disk full|job is running/.test(await text(page, '#pc-g-msg')));
    if (/Disk full/.test(await text(page, '#pc-g-msg'))) break;
    await sleep(400);
  }
  check('an upload ncSender refuses is reported', /not loaded: Disk full/.test(await text(page, '#pc-g-msg')), await text(page, '#pc-g-msg'));
  sim.uploadFails = false;
  // Download.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#pc-g-save')]);
  const dlPath = path.join(tmp, 'dl.nc');
  await dl.saveAs(dlPath);
  check('Download gives the same program', dl.suggestedFilename() === 'bracket - Mild steel N2 air 1mm.nc' && fs.readFileSync(dlPath, 'utf8').length > 1000);
  // Files that are not DXF.
  fs.writeFileSync(path.join(tmp, 'part.svg'), '<svg/>');
  await page.setInputFiles('#pc-g-file', path.join(tmp, 'part.svg'));
  await sleep(300);
  const notDxf = await text(page, '#pc-g-msg');
  fs.writeFileSync(path.join(tmp, 'bin.dxf'), 'AutoCAD Binary DXF\r\n\x1a\x00rest');
  await page.setInputFiles('#pc-g-file', path.join(tmp, 'bin.dxf'));
  await sleep(300);
  check('a file that is not a DXF, or a binary DXF, is refused and the drawing kept', /not a DXF/.test(notDxf) && /binary DXF/.test(await text(page, '#pc-g-msg')) && /^9 contours/.test(await text(page, '#pc-g-stats')), notDxf);
  // Layer settings and pierce steps on the Cut page feed the program.
  await nav(page, 'cut');
  await page.click('#pc-layer summary');
  await page.fill('#pc-lssl', '3');
  await page.click('#pc-lstage-add');
  await page.click('#pc-lstage-add');
  await page.fill('#pc-lstages tr[data-i="1"] input[data-k="power"]', '70');
  await page.fill('#pc-lstages tr[data-i="0"] input[data-k="time"]', '99');
  await sleep(800);
  const lm = sim.settings.laserMaterials.find((m) => m.id === sim.settings.selectedLaserId);
  check('layer settings and pierce steps are saved with the material; a time over 30 s is not', lm.slowStart.length === 3 && lm.pierceStages.length === 2 && lm.pierceStages[1].power === 70 && lm.pierceStages[0].time !== 99 &&
    await page.$eval('#pc-lstages tr[data-i="0"] input[data-k="time"]', (e) => e.classList.contains('pc-invalid')), lm.pierceStages);
  await page.click('#pc-lstage-add');
  check('three pierce steps at most', await page.isDisabled('#pc-lstage-add') && (await page.$$('#pc-lstages tr[data-i]')).length === 3);
  if (SHOTS) { await page.$eval('#pc-layer', (e) => e.scrollIntoView()); await sleep(200); await shot(page, 'program-3-layer-settings'); }
  // A material added from this one gets its own copy of the slow start and pierce steps.
  const origId = sim.settings.selectedLaserId;
  await nav(page, 'materials');
  await page.fill('#pc-new-group', 'Copper');
  await page.fill('#pc-new-thick', '2');
  await page.click('#pc-add');
  await sleep(300);
  await nav(page, 'cut');
  await page.fill('#pc-lssl', '7');
  await page.fill('#pc-lstages tr[data-i="0"] input[data-k="height"]', '9');
  await sleep(800);
  const orig = sim.settings.laserMaterials.find((m) => m.id === origId), copper = sim.settings.laserMaterials.find((m) => m.group === 'Copper');
  check('a material added from another has its own slow start and pierce steps', copper && copper.slowStart.length === 7 && copper.pierceStages[0].height === 9 && orig.slowStart.length === 3 && orig.pierceStages[0].height !== 9, [orig && orig.slowStart, copper && copper.slowStart]);
  await nav(page, 'materials');
  await page.click('tr[data-id="' + origId + '"]');
  await nav(page, 'cut');
  await sleep(500);
  await page.click('#pc-lstages [data-del="2"]');
  await sleep(1200);
  const rowsLeft = (await page.$$('#pc-lstages tr[data-i]')).length;
  check('a pierce step can be removed', rowsLeft === 2 && sim.settings.laserMaterials.find((m) => m.id === sim.settings.selectedLaserId).pierceStages.length === 2, [rowsLeft, sim.settings.selectedLaserId, origId, sim.settings.laserMaterials.find((m) => m.id === sim.settings.selectedLaserId).pierceStages.length]);
  // Pressure valve and auto focus on the Devices page.
  await nav(page, 'devices');
  await page.selectOption('#pc-po-method', 'analog');
  await page.fill('#pc-po-port', '3');
  await page.fill('#pc-po-q10', '1000');
  await page.selectOption('#pc-af-method', 'analog');
  await page.fill('#pc-af-mm0', '2');
  await page.fill('#pc-af-mm10', '5');
  await sleep(800);
  check('the pressure valve settings are shown and saved', await page.isVisible('#pc-po-b10') && sim.settings.laser.pressureOut.method === 'analog' && sim.settings.laser.pressureOut.port === 3, sim.settings.laser.pressureOut);
  await nav(page, 'program');
  await sleep(600);
  const blocked = await page.$$eval('#pc-g-warns li', (l) => l.map((x) => x.textContent).join(' | '));
  check('a focus outside the head\'s range makes no program: Load is off and the reason shown', await page.isDisabled('#pc-g-load') && /outside the head's range.*was not made/.test(blocked), blocked);
  await nav(page, 'devices');
  await page.fill('#pc-af-mm0', '-20');
  await page.fill('#pc-af-mm10', '20');
  await sleep(700);
  await nav(page, 'program');
  await sleep(600);
  await page.click('#pc-g-load');
  await until(() => sim.uploads.length === 2);
  const up2 = sim.uploads[1] ? sim.uploads[1].content : '';
  check('with a pressure valve and auto focus the program sets both with M68 before each pierce', /^M68 E0 Q/m.test(up2) && /^M68 E3 Q480$/m.test(up2) && !/was not made/.test(await page.textContent('#pc-g-warns')), up2.slice(0, 900));
  if (SHOTS) await shot(page, 'program-4-loaded');
  check('Program page: no page errors', o.errors.length === 0, o.errors);
  // Switching to plasma keeps the Program page, with plasma's own settings.
  await page.click('#pc-tool [data-tool="plasma"]');
  await sleep(600);
  check('on plasma the Program page stays, with plasma settings: arc lead 5 mm, no micro-joints, cooling or laser plugin choice',
    await text(page, '#pc-page-title') === 'Program' && /plasma program/.test(await text(page, '#pc-page-sub')) && await page.inputValue('#pc-g-li') === '5' && await page.inputValue('#pc-g-lt') === 'arc' &&
    !(await page.isVisible('#pc-g-mjn')) && !(await page.isVisible('#pc-g-ca')) && !(await page.isVisible('#pc-g-plugin')) && !(await page.isVisible('#pc-g-mjh')));
  await page.click('#pc-tool [data-tool="laser"]');
  await sleep(400);
  check('back on the laser, its own settings are there again', await page.inputValue('#pc-g-li') === '3' && await page.isVisible('#pc-g-mjn'));
  await close(o);
  // Without the plasma plugin the program pierces and sets the height itself.
  const np = await open({ settings: 'fresh', noPlugin: true, program: null });
  await nav(np.page, 'program');
  await np.page.setInputFiles('#pc-g-file', DXF);
  await until(async () => /contours/.test(await text(np.page, '#pc-g-stats')));
  await np.page.click('#pc-g-load');
  await until(() => np.sim.uploads.length === 1);
  const t3 = np.sim.uploads[0] ? np.sim.uploads[0].content : '';
  const w3 = await np.page.$$eval('#pc-g-warns li', (l) => l.map((x) => x.textContent).join(' | '));
  check('no plasma plugin: the program pierces with G4, sets the cut height with G1 Z, no material line, and says the height is not followed',
    /^G4 P0.1$/m.test(t3) && /^G1 Z1 F300$/m.test(t3) && !/o=0/.test(t3) && /does not follow the sheet/.test(w3), w3);
  await close(np);
}

// ---------- the Program page on plasma ----------
{
  const DXF = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'bracket.dxf');
  const o = await open({ program: null });
  const { page, sim } = o;
  check('plasma shows the Program page too', await page.isVisible('.pc-nav-btn[data-page="program"]'));
  await page.click('#pc-player summary');
  await page.fill('#pc-phd', '12');
  await page.fill('#pc-phs', '55');
  await page.fill('#pc-pssl', '2');
  await page.fill('#pc-phs', '5');
  await sleep(800);
  const pm = sim.settings.materials.find((m) => m.id === sim.settings.selectedMaterialId);
  check('plasma program settings are saved with the material; a hole speed under 10 % is not', pm.holeDiameter === 12 && pm.holeSpeed === 55 && pm.slowStart.length === 2 && await page.$eval('#pc-phs', (e) => e.classList.contains('pc-invalid')), pm);
  if (SHOTS) { await page.$eval('#pc-player', (e) => e.scrollIntoView()); await sleep(200); await shot(page, 'program-5-plasma-settings'); }
  await nav(page, 'program');
  await page.setInputFiles('#pc-g-file', DXF);
  await until(async () => /contours/.test(await text(page, '#pc-g-stats')));
  await page.uncheck('#pc-g-layers input[data-layer="MARK"]');
  await until(async () => /^9 contours/.test(await text(page, '#pc-g-stats')));
  const w = await page.$$eval('#pc-g-warns li', (l) => l.map((x) => x.textContent).join(' | '));
  check('the plasma program: 9 contours, torch time, the cutter current to set, slower small holes', /torch time/.test(await text(page, '#pc-g-stats')) && /Set the cutter to \d+ A/.test(w) && /cut at 55 % of the speed/.test(w), w);
  if (SHOTS) { await page.$eval('#pc-g-load', (e) => e.scrollIntoView()); await sleep(200); await shot(page, 'program-6-plasma-preview'); }
  await page.click('#pc-g-load');
  await until(() => sim.uploads.length === 1);
  const t = sim.uploads[0] ? sim.uploads[0].content : '';
  check('the loaded plasma program has the plasma material line, M3, arc leads, a lift after each cut, and no laser codes',
    /^\(o=0,ph=[\d.]+,pd=[\d.]+,ch=[\d.]+,fr=\d+,kw=[\d.]+,ca=\d+,th=1,na=\[/m.test(t) && /^M3 S1000$/m.test(t) && /^G3 /m.test(t) && (t.match(/^M5\nG0 Z/gm) || []).length === 9 && !/M4|M[789]\b|M68/.test(t) && !sim.jobStarted, t.slice(0, 500));
  await nav(page, 'cut');
  await until(async () => /9 pierces|9 starts/.test(await page.textContent('#pc-ready')));
  const ready = await page.$$eval('#pc-ready li', (l) => l.map((x) => x.textContent).join(' | '));
  check('the plasma check passes the made program: 9 pierces, nothing to warn about', /9 pierces/.test(ready) && !/Z moves|M4|ignored/.test(ready), ready);
  check('plasma Program page: no page errors', o.errors.length === 0, o.errors);
  await close(o);
  const np = await open({ noPlugin: true, program: null });
  await nav(np.page, 'program');
  await np.page.setInputFiles('#pc-g-file', DXF);
  await sleep(1200);
  const w2 = await np.page.$$eval('#pc-g-warns li', (l) => l.map((x) => x.textContent).join(' | '));
  check('plasma without the plasma plugin: no program, and the reason', await np.page.isDisabled('#pc-g-load') && /need grblHAL's plasma plugin/.test(w2), w2);
  await close(np);
}

// ---------- ncSender's own styles do not change the window ----------
// ncSender paints every button in a plugin dialog blue, sets paragraph and
// heading margins, and on its settings page forces input styles with
// !important. The window must look the same under both.
for (const host of ['dialog', 'settings']) {
  const o = await open({ settings: { tool: 'laser' }, host });
  const { page } = o;
  await page.click('#pc-layer summary');
  await page.click('#pc-lstage-add');
  const st = await page.evaluate(() => {
    const cs = (sel, prop) => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : null; };
    return {
      toolOff: cs('#pc-tool [data-tool="plasma"]', 'backgroundColor'), toolOffColor: cs('#pc-tool [data-tool="plasma"]', 'color'),
      toolOn: cs('#pc-tool [data-tool="laser"]', 'backgroundColor'),
      nav: cs('.pc-nav-btn:not(.active)', 'backgroundColor'), navWeight: cs('.pc-nav-btn:not(.active)', 'fontWeight'),
      btn: cs('#pc-recheck', 'backgroundColor'), btnBorder: cs('#pc-recheck', 'borderTopStyle'), btnRadius: cs('#pc-recheck', 'borderTopLeftRadius'),
      chip: cs('.pc-chip:not(.active)', 'backgroundColor'), go: cs('#pc-go', 'backgroundImage'),
      noteMargin: cs('.pc-note', 'marginTop'), inputPad: cs('#pc-lpd', 'paddingLeft'), inputBorder: cs('#pc-lpd', 'borderTopStyle'), inputBg: cs('#pc-lpd', 'backgroundColor'),
      stagePad: cs('#pc-lstages input[data-k="height"]', 'paddingLeft'), fieldLabel: cs('.pc-field', 'marginBottom')
    };
  });
  const blue = 'rgb(74, 144, 226)';
  check('ncSender ' + host + ' styles: the inactive tool is not a blue button, buttons, chips and the side menu keep their own look',
    st.toolOff === 'rgba(0, 0, 0, 0)' && st.toolOffColor === 'rgb(154, 163, 181)' && st.toolOn === 'rgb(34, 211, 238)' && st.nav === 'rgba(0, 0, 0, 0)' && st.navWeight === '400' &&
    st.btn === 'rgb(38, 44, 58)' && st.btnBorder === 'solid' && st.btnRadius === '8px' && st.chip === 'rgb(38, 44, 58)' && /linear-gradient/.test(st.go), st);
  check('ncSender ' + host + ' styles: inputs, notes and labels keep their own spacing',
    st.inputPad === '10px' && st.inputBorder === 'solid' && st.inputBg === 'rgb(38, 44, 58)' && st.stagePad === '2px' && st.fieldLabel === '0px' && st.noteMargin === '0px', st);
  if (SHOTS) await shot(page, 'host-' + host);
  check('ncSender ' + host + ' styles: no page errors', o.errors.length === 0, o.errors);
  await close(o);
}

// ---------- every page at many screen sizes ----------
{
  const sizes = [[3840, 2160], [1920, 1080], [1366, 768], [1024, 768], [800, 1280], [390, 844], [844, 390], [360, 640]];
  let all = true;
  const bad = [];
  for (const [w, h] of sizes) {
    for (const tool of ['plasma', 'laser']) {
    const o = await open({ settings: { tool } }, { width: w, height: h });
    for (const p of ['cut', 'program', 'materials', 'controller', 'diagnostics', 'devices', 'consumables']) {
      await nav(o.page, p);
      if (p === 'cut') await o.page.click(tool === 'laser' ? '#pc-layer summary' : '#pc-player summary');
      if (p === 'program') { await o.page.setInputFiles('#pc-g-file', path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'bracket.dxf')); await until(async () => /contours/.test(await text(o.page, '#pc-g-stats'))); }
      await sleep(150);
      const m = await o.page.evaluate(() => {
        const r = document.getElementById('pc-root');
        const over = [];
        r.querySelectorAll('button, input, select, .pc-tile-value, .pc-nav-label, h3').forEach((el) => {
          if (!el.offsetParent) return;
          const b = el.getBoundingClientRect();
          const rb = r.getBoundingClientRect();
          if (b.right > rb.right + 1 || b.left < rb.left - 1) over.push((el.id || el.className || el.tagName) + ':' + Math.round(b.right) + '>' + Math.round(rb.right));
        });
        const tables = Array.from(r.querySelectorAll('.pc-table-wrap')).map((t) => t.scrollWidth > t.clientWidth);
        return { pageX: document.documentElement.scrollWidth > window.innerWidth + 1, over: over.slice(0, 5), tables };
      });
      // Close: in sight at the top right of the window, with nothing over it.
      const shut = await o.page.evaluate(() => {
        const c = document.getElementById('pc-close'), b0 = document.getElementById('pc-body');
        c.scrollIntoView({ block: 'nearest' }); b0.scrollTop = 0;
        const b = c.getBoundingClientRect(), h = c.parentElement.getBoundingClientRect();
        const hits = () => document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === c;
        const modal = document.getElementById('pc-modal');
        const plain = hits();
        modal.hidden = false;
        const asked = hits();
        modal.hidden = true;
        const other = document.getElementById('pc-go').offsetParent ? document.getElementById('pc-go').getBoundingClientRect().height : b.height;
        return { plain, asked, right: h.right - b.right < 30, top: b.top - h.top < 30, height: b.height, other };
      });
      if (!shut.plain || !shut.asked || !shut.right || !shut.top || shut.height < 44 || Math.abs(shut.height - shut.other) > 1) { all = false; bad.push([w, h, tool, p, 'Close', shut]); }
      if (m.pageX || m.over.length) { all = false; bad.push([w, h, tool, p, m]); }
      if (SHOTS && (w === 390 || w === 1366 || w === 3840)) await shot(o.page, 'size-' + w + 'x' + h + '-' + tool + '-' + p);
    }
    if (o.errors.length) { all = false; bad.push([w, h, tool, 'errors', o.errors]); }
    await close(o);
    }
  }
  check('every page, plasma and laser, fits from 4K to a small phone, no sideways scrolling, nothing outside the window, Close always in sight at the top right', all, bad);
}

// ---------- 0.5.1: what the window sends ----------
{
  const laserFw = { '32': '1', '350': '2' };
  const LP = 'G21 G90\nG0 X10 Y10\nM8\nM7\nG1 F300 M3 S1000\nG1 X60 Y10 F1900\nM5\nM9\nM2';
  const line = (o) => o.sim.sent.filter((l) => /^\(o=0/.test(l)).pop() || '';
  const l = await open({ fw: laserFw, program: LP, settings: { tool: 'laser' } });
  await l.page.fill('#pc-lpd', '3.3');
  await l.page.click('#pc-go');
  await modal(l.page, true);
  await until(() => line(l));
  check('Prepare laser cut sends a value typed a moment before', /pd=3\.3,/.test(line(l)), l.sim.sent);
  await close(l);
  const p = await open();
  await p.page.fill('#pc-pd', '2.7');
  await p.page.click('#pc-go');
  await modal(p.page, true);
  await until(() => line(p));
  check('Prepare plasma cut sends a value typed a moment before', /pd=2\.7,/.test(line(p)), p.sim.sent);
  await until(async () => /Ready/.test(await text(p.page, '#pc-cut-msg')));
  p.sim.holdBack = /^\(o=0/;
  await p.page.click('#pc-go');
  await modal(p.page, true);
  await until(async () => /Nothing was sent/.test(await text(p.page, '#pc-cut-msg')));
  check('a material that ncSender held back is not called ready', /Nothing was sent.*not allowed during HOLD/.test(await text(p.page, '#pc-cut-msg')), await text(p.page, '#pc-cut-msg'));
  await close(p);
}
for (const [name, set, want] of [
  ['refused by the controller', (s) => { s.refuse = /^G38/; }, /Z0 was not changed/],
  ['held back by ncSender', (s) => { s.holdBack = /^G38/; }, /not allowed during HOLD.*Z0 was not changed/]
]) {
  const o = await open();
  set(o.sim);
  await o.page.click('#pc-probe');
  await modal(o.page, true);
  await until(async () => /Z0 was not changed/.test(await text(o.page, '#pc-cut-msg')));
  await sleep(300);
  check('a probe ' + name + ': no G10, no lift, and the window says so', !o.sim.sent.some((l) => /^(G10|G0)/.test(l)) && o.sim.wco.z === -40 && want.test(await text(o.page, '#pc-cut-msg')), [o.sim.sent, await text(o.page, '#pc-cut-msg')]);
  await close(o);
}
{
  const o = await open();
  o.sim.noPrb = true;
  await o.page.click('#pc-probe');
  await modal(o.page, true);
  await sleep(2500);
  check('without a probe result nothing is zeroed and nothing lifts', !o.sim.sent.some((l) => /^(G10|G0)/.test(l)) && o.sim.wco.z === -40, o.sim.sent);
  await close(o);
  const r = await open({ plateMz: -500 });
  r.sim.oldPrb = true;
  await r.page.click('#pc-probe');
  await modal(r.page, true);
  await until(async () => /Z0 was not changed/.test(await text(r.page, '#pc-cut-msg')));
  check('an old probe result that the controller repeats is not taken for a touch', !r.sim.sent.some((l) => /^(G10|G0)/.test(l)) && r.sim.wco.z === -40 && /ALARM:5/.test(await text(r.page, '#pc-cut-msg')), [r.sim.sent, await text(r.page, '#pc-cut-msg')]);
  await close(r);
  const g = await open();
  g.sim.refuse = /^G10/;
  await g.page.click('#pc-probe');
  await modal(g.page, true);
  await until(async () => /probe again/.test(await text(g.page, '#pc-cut-msg')));
  check('a refused Z0 is not called found, and the torch is not lifted to a wrong height', /not every step/.test(await text(g.page, '#pc-cut-msg')) && !g.sim.sent.some((l) => /^G0/.test(l)), g.sim.sent);
  await close(g);
  const l = await open({ fw: { '32': '1' }, settings: { tool: 'laser', laser: { probeOffset: 15 } } });
  await l.page.click('#pc-probe');
  await modal(l.page, true);
  await until(async () => /Surface found/.test(await text(l.page, '#pc-cut-msg')));
  check('laser probe with a 15 mm offset lifts up, not down onto the sheet', Math.abs(l.sim.wpos().z - 20) < 1e-6 && /is at Z20/.test(await text(l.page, '#pc-cut-msg')), [l.sim.wpos(), l.sim.sent]);
  await close(l);
}
// ---------- 0.5.1: dry run ----------
for (const [name, program, loads] of [
  ['a torch command straight after a comment comes out', 'G21 G90\nG0 X0 Y0\n(Pierce)M3 S1000\nG1 X10 F1000\nM5\nM2', true],
  ['a program with a macro gets no dry-run copy', 'G21 G90\nM3 S1000\nG65 P100\nG1 X10 F1000\nM5\nM2', false]
]) {
  const o = await open({ program });
  const before = o.sim.programText;
  await o.page.click('#pc-dry');
  await modal(o.page, true);
  await until(async () => /copy (was not )?loaded/.test(await text(o.page, '#pc-cut-msg')));
  check('dry run: ' + name, loads ? /^Dry run - /.test(o.sim.job.filename) && !/M3/.test(o.sim.programText) : o.sim.programText === before && /macro/.test(await text(o.page, '#pc-cut-msg')), [o.sim.programText, await text(o.page, '#pc-cut-msg')]);
  await close(o);
}
{
  // Even if the plugin missed one, the window looks again before it loads it.
  const o = await open();
  const before = o.sim.programText, ask = o.sim.request.bind(o.sim);
  o.sim.request = (b) => (b.action === 'dryRun' ? { status: 200, body: { ok: true, content: '(dry)\nM5\nG21\n(Pierce)M3 S1000' } } : ask(b));
  await o.page.click('#pc-dry');
  await modal(o.page, true);
  await until(async () => /was not loaded/.test(await text(o.page, '#pc-cut-msg')));
  check('dry run: a copy that could still fire is never loaded', o.sim.programText === before && /line 2 could still switch the torch on/.test(await text(o.page, '#pc-cut-msg')), await text(o.page, '#pc-cut-msg'));
  await close(o);
}
// ---------- 0.5.1: the Program page ----------
{
  const pick = async (o, name, body) => { await nav(o.page, 'program'); await o.page.setInputFiles('#pc-g-file', { name, mimeType: 'text/plain', buffer: Buffer.from(body) }); await sleep(700); };
  const circle = '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n20\n0\nENDSEC\n0\nEOF';
  const o = await open({ connected: false });
  for (const k of Object.keys(o.sim.fw)) delete o.sim.fw[k];
  await o.page.reload();
  await sleep(900);
  await pick(o, 'ring.dxf', circle);
  const w = await text(o.page, '#pc-g-warns');
  check('a controller that has not been read: the page says so, and the program can be made', /has not been read yet/.test(w) && !/does not have it/.test(w) && !(await o.page.$eval('#pc-g-save', (e) => e.disabled)), w);
  await close(o);
  const s = await open({ fw: { '32': '1' }, settings: { tool: 'laser', laser: { autofocus: { method: 'analog', port: 1 }, pressureOut: { method: 'analog', port: 1 } } } });
  await pick(s, 'ring.dxf', circle);
  check('focus and gas pressure on one output: no program, with the reason', /both set on analog output 1/.test(await text(s.page, '#pc-g-warns')) && await s.page.$eval('#pc-g-load', (e) => e.disabled), await text(s.page, '#pc-g-warns'));
  check('and Ready to cut says it too', /both set on analog output 1/.test(await text(s.page, '#pc-ready')), await text(s.page, '#pc-ready'));
  await close(s);
}

// ---------- 0.5.2 ----------
{
  const o = await open({ fw: { '32': '1' }, settings: { tool: 'laser' } });
  const lamp = () => o.page.$$eval('#pc-lamps .pc-lamp', (l) => l[0].textContent);
  await nav(o.page, 'diagnostics');
  o.sim.acc = 'SM';
  await o.page.check('#pc-live');
  await until(async () => /Laser ON on/.test(await lamp()));
  let dark = 0;
  for (let i = 0; i < 12; i++) { o.sim.data(o.sim.statusLine(false)); await sleep(40); if (!/Laser ON on/.test(await lamp())) dark++; }
  check('the Laser ON lamp stays lit through the reports in between', dark === 0, dark);
  o.sim.acc = '';
  check('and goes out when the laser is off', await until(async () => /Laser ON off/.test(await lamp()), 3000), await lamp());
  await close(o);
}
{
  const o = await open();
  await o.page.click('#pc-probe');
  o.sim.mpos.z -= 6;
  o.sim.setState({});
  await sleep(200);
  await modal(o.page, true);
  await until(async () => /moved while the question was open/.test(await text(o.page, '#pc-cut-msg')), 3000);
  check('probe: jogged while the question was open, nothing is sent', /moved while/.test(await text(o.page, '#pc-cut-msg')) && !o.sim.sent.some((l) => /^G38/.test(l)), o.sim.sent);
  await o.page.click('#pc-probe');
  await modal(o.page, true);
  check('probe: asked again, it works from the new place', await until(async () => /Surface found/.test(await text(o.page, '#pc-cut-msg'))));
  await close(o);
}
{
  const o = await open({ fw: { '32': '1' }, settings: { tool: 'laser', laser: { sourceKw: 6 } } });
  const ids = () => o.sim.cfg.laserMaterials.map((m) => m.id);
  await nav(o.page, 'devices');
  await o.page.selectOption('#pc-l-kw', '1.5');
  await nav(o.page, 'materials');
  await o.page.click('#pc-restore');
  await until(() => ids().some((i) => /^k1_5-/.test(i)));
  check('Restore adds the starting materials of the power chosen now', ids().some((i) => /^k1_5-/.test(i)), ids());
  await o.page.fill('#pc-new-group', 'K6 tool steel');
  await o.page.fill('#pc-new-thick', '4');
  await o.page.click('#pc-add');
  await nav(o.page, 'devices');
  await o.page.click('#pc-l-kwload');
  await modal(o.page, true);
  await until(() => !ids().some((i) => /^k6-/.test(i)));
  check('a material of your own named K6 stays when another power is loaded', o.sim.cfg.laserMaterials.some((m) => m.group === 'K6 tool steel'), ids());

  await o.page.fill('#pc-p-lretract', '7');
  await o.page.fill('#pc-p-lretract', '500');
  const red = await o.page.$eval('#pc-p-lretract', (e) => e.classList.contains('pc-invalid'));
  await o.page.focus('#pc-l-hmodel');
  check('a refused value on the Devices page goes back to the one in use', red && (await o.page.$eval('#pc-p-lretract', (e) => e.value + e.classList.contains('pc-invalid'))) === '7false');
  await nav(o.page, 'program');
  await o.page.fill('#pc-g-cx', '99');
  await o.page.focus('#pc-g-cy');
  check('and on the Program page', (await o.page.$eval('#pc-g-cx', (e) => e.value)) === '1');

  await nav(o.page, 'controller');
  await o.page.fill('[data-set="358"]', '9');
  await nav(o.page, 'cut');
  await o.page.click('#pc-recheck');
  await sleep(500);
  await nav(o.page, 'controller');
  check('Check again keeps controller values that are not written yet', (await o.page.$eval('[data-set="358"]', (e) => e.value)) === '9' && /Write 1 change/.test(await text(o.page, '#pc-c-write')));
  o.sim.refuse = /^\$358/;
  await o.page.click('#pc-c-write');
  await modal(o.page, true);
  await until(async () => /Not all settings/.test(await text(o.page, '#pc-c-msg')));
  check('a refused setting is reported and stays to be corrected', /Not all settings/.test(await text(o.page, '#pc-c-msg')) && (await o.page.$eval('[data-set="358"]', (e) => e.value)) === '9', await text(o.page, '#pc-c-msg'));
  check('0.5.2: no page errors', o.errors.length === 0, o.errors);
  await close(o);
}
{
  // The window is closed right after Prepare, Probe or while an answer is on its way.
  for (const id of ['#pc-go', '#pc-probe', '#pc-test-io', '#pc-recheck']) {
    const o = await open();
    if (id === '#pc-probe') o.sim.noPrb = true;
    await o.page.click(id);
    if (id === '#pc-go' || id === '#pc-probe') await modal(o.page, true);
    await o.page.evaluate(() => window.postMessage({ type: 'close-plugin-dialog' }, '*'));
    await sleep(2600);
    check('closing the window right after ' + id + ' gives no page error', o.errors.length === 0, o.errors);
    await close(o);
  }
}
{
  const o = await open({ fw: { '32': '1' }, settings: { tool: 'laser' } });
  const line = (ly, a, b, c, d) => `0\nLINE\n8\n${ly}\n10\n${a}\n20\n${b}\n11\n${c}\n21\n${d}\n`;
  const sq = (ly, a, s) => line(ly, a, a, a + s, a) + line(ly, a + s, a, a + s, a + s) + line(ly, a + s, a + s, a, a + s) + line(ly, a, a + s, a, a);
  const body = '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n0\nLAYER\n2\nHELP\n70\n0\n62\n-3\n0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n' + sq('CUT', 0, 80) + sq('HELP', 20, 20) + '0\nENDSEC\n0\nEOF\n';
  await nav(o.page, 'program');
  await o.page.setInputFiles('#pc-g-file', { name: 'off.dxf', mimeType: 'text/plain', buffer: Buffer.from(body) });
  await until(async () => /^1 contour, 1 pierce, /.test(await text(o.page, '#pc-g-stats')));
  check('a layer switched off in the drawing starts unticked, and the page says so', /^1 contour, 1 pierce, /.test(await text(o.page, '#pc-g-stats')) && /HELP is switched off/.test(await text(o.page, '#pc-g-msg')) && !(await o.page.isChecked('[data-layer="HELP"]')), await text(o.page, '#pc-g-stats'));
  await shot(o.page, 'layer-off');
  await o.page.check('[data-layer="HELP"]');
  check('ticked, it is cut', await until(async () => /2 contours/.test(await text(o.page, '#pc-g-stats'))), await text(o.page, '#pc-g-stats'));
  await close(o);
}

// ---------- 0.6.1 ----------
{
  const o = await open({ fw: { '30': '24000', '32': '0', '730': '1000', '731': '0' }, settings: { tool: 'laser' }, program: 'G21 G90\nT10 M6\nG0 Z5\nM3 S18000\nG0 X0 Y0\nG1 Z-6 F500\nG1 X90 F2500\nG0 Z5\nM5\nM30' });
  check('router program: the Cut page says it is taken as a router job', await until(async () => /looks like a router program/.test(await text(o.page, '#pc-check')), 4000), await text(o.page, '#pc-check'));
  await o.page.$eval('#pc-check', (e) => e.scrollIntoView({ block: 'center' })); await shot(o.page, 'router-program');
  check('0.6.1: no page errors', o.errors.length === 0, o.errors);
  await close(o);
}
// ---------- 0.6.0 ----------
{
  const o = await open({ fw: { '30': '24000', '32': '0', '730': '1000', '731': '0' }, settings: { tool: 'laser' }, program: SAMPLE_LASER });
  await until(async () => /two spindle outputs/.test(await text(o.page, '#pc-ready')));
  check('two outputs: Ready to cut asks which one, and how to load the laser', /two spindle outputs/.test(await text(o.page, '#pc-ready')) && /hold the Laser button/.test(await text(o.page, '#pc-ready')), await text(o.page, '#pc-ready'));
  check('and the lower range is full power', /S1000 of S1000/.test(await text(o.page, '#pc-l-power-sub')), await text(o.page, '#pc-l-power-sub'));
  await nav(o.page, 'devices');
  await o.page.$eval('#pc-l-output', (e) => e.scrollIntoView({ block: 'center' }));
  await shot(o.page, 'laser-output');
  await o.page.selectOption('#pc-l-output', 'main');
  await until(() => o.sim.cfg.laser.output === 'main');
  await nav(o.page, 'cut');
  check('main output chosen: S24000 is full power, the program check follows', /of S24000/.test(await text(o.page, '#pc-l-power-sub')) && await until(async () => /4\.2/.test(await text(o.page, '#pc-check')), 3000), await text(o.page, '#pc-check'));
  await nav(o.page, 'devices');
  await o.page.selectOption('#pc-l-output', 'second');
  await until(() => o.sim.cfg.laser.output === 'second');
  await nav(o.page, 'controller');
  check('second output: the Controller page shows $730', /\$730/.test(await text(o.page, '#pc-c-smax-sub')) && (await text(o.page, '#pc-c-smax')) === 'S1000' && !!(await o.page.$('[data-set="730"]')));
  o.sim.fw['32'] = '1'; // ncSender loads the laser
  await nav(o.page, 'cut');
  await o.page.click('#pc-recheck');
  check('laser loaded in ncSender: Check again clears both warnings', await until(async () => !/hold the Laser button|two spindle/.test(await text(o.page, '#pc-ready')), 3000), await text(o.page, '#pc-ready'));
  check('0.6.0: no page errors', o.errors.length === 0, o.errors);
  await close(o);
}
{
  const o = await open({ fw: { '32': '1' }, settings: { tool: 'laser' } });
  await nav(o.page, 'devices');
  check('one output: nothing to choose', !(await o.page.isVisible('#pc-l-output')));
  await close(o);
}

await browser.close();
const failed = results.filter((r) => !r[1]);
console.log('\n' + (results.length - failed.length) + ' of ' + results.length + ' end-to-end checks passed');
process.exitCode = failed.length ? 1 : 0;

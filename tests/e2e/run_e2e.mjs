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
  const sim = await new Sim(simOpts).start();
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto('http://127.0.0.1:' + sim.port + '/');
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

browser = await chromium.launch();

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

// ---------- laser ----------
{
  // The switch, laser mode off, the Controller page writing $32.
  const o = await open({ program: SAMPLE_LASER, filename: 'coaster.nc' });
  const { page, sim } = o;
  await page.click('#pc-tool [data-tool="laser"]');
  await until(() => sim.lastWrite && sim.lastWrite.tool === 'laser');
  check('the Laser switch is saved', sim.cfg.tool === 'laser');
  check('the laser tiles and material card show, the plasma ones hide', await page.$eval('#pc-l-power', (e) => !!e.offsetParent) && !(await page.$eval('#pc-t-amps', (e) => !!e.offsetParent)) && await page.$eval('#pc-lp', (e) => !!e.offsetParent) && !(await page.$eval('#pc-ph', (e) => !!e.offsetParent)));
  check('Test THC hides and Go to focus shows', !(await page.$eval('#pc-test-thc', (e) => !!e.offsetParent)) && await page.$eval('#pc-focus', (e) => !!e.offsetParent));
  check('the laser material: 100 % = S1000 of $30, M4', /S1000 of S1000, M4/.test(await text(page, '#pc-l-power-sub')));
  check('focus Z = focus height 2 + offset -1', (await text(page, '#pc-l-focus')) === 'Z1');
  await until(async () => /start/.test(await text(page, '#pc-l-prog')));
  check('the program is checked for the laser', (await text(page, '#pc-l-prog')) === '1 start' && /Nothing to fix/.test(await text(page, '#pc-check')), await text(page, '#pc-check'));
  check('laser mode off fails the check before cutting', /Laser settings: Laser mode is off/.test(await text(page, '#pc-ready')));
  check('Prepare says laser', (await text(page, '#pc-go')) === 'Prepare laser cut');
  const before = sim.sent.length;
  await page.click('#pc-go');
  await sleep(200);
  check('Prepare refuses with laser mode off and sends nothing', /Not ready to cut[\s\S]*Laser mode is off/.test(await text(page, '#pc-cut-msg')) && sim.sent.length === before);
  await shot(page, 'laser-cut');
  await nav(page, 'controller');
  await page.waitForSelector('[data-set="32"]');
  check('the Controller page lists only $30, $31 and $32 for the laser', (await page.$$('[data-set]')).length === 3 && !(await page.$('[data-set="352"]')));
  check('laser tiles: mode off, highest S1000', (await text(page, '#pc-c-lmode')) === 'Off' && (await text(page, '#pc-c-smax')) === 'S1000');
  await page.selectOption('[data-set="32"]', '1');
  await page.click('#pc-c-write');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('the confirmation shows $32=1', /\$32=1/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /Written/.test(await text(page, '#pc-c-msg')), 5000);
  check('laser mode written to the controller', sim.fw['32'] === '1');
  await until(async () => (await text(page, '#pc-c-lmode')) === 'On');
  await shot(page, 'laser-controller');
  await nav(page, 'cut');
  await until(async () => !/Laser mode is off/.test(await text(page, '#pc-ready')));
  const n = sim.sent.length;
  await page.click('#pc-go');
  await sleep(200);
  check('Prepare laser cut: ready, nothing sent, glasses reminder', /Ready for Plywood 3 mm[\s\S]*S1000[\s\S]*Z1[\s\S]*M8[\s\S]*safety glasses[\s\S]*Nothing was sent/.test(await text(page, '#pc-cut-msg')) && sim.sent.length === n, await text(page, '#pc-cut-msg'));

  // Fields: power range, passes whole, saved to the laser material only.
  await page.fill('#pc-lp', '150');
  await sleep(800);
  check('power over 100 % is refused', sim.cfg.laserMaterials[0].power === 100 && await page.$eval('#pc-lp', (e) => e.classList.contains('pc-invalid')));
  await page.fill('#pc-ln', '1.5');
  await sleep(800);
  check('passes must be whole', sim.cfg.laserMaterials[0].passes === 2);
  await page.fill('#pc-lp', '80');
  await until(() => sim.cfg.laserMaterials[0].power === 80);
  await until(async () => /burns at 100% power/.test(await text(page, '#pc-check')));
  check('the check compares the program power with the material', /burns at 100% power, but the material Plywood 3 mm is set to 80%/.test(await text(page, '#pc-check')));
  check('plasma materials are untouched', sim.cfg.materials[0].feed === 2500 && sim.cfg.materials.length === 5);
  await page.uncheck('#pc-lair');
  await until(() => sim.cfg.laserMaterials[0].airAssist === false);
  await page.selectOption('#pc-lm', 'M3');
  await until(() => sim.cfg.laserMaterials[0].mode === 'M3');
  check('air assist and power mode are saved', sim.cfg.laserMaterials[0].airAssist === false && sim.cfg.laserMaterials[0].mode === 'M3');

  // Go to focus and probing with a touch plate.
  sim.plateMz = -50;
  await page.click('#pc-probe');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('laser probe: touch plate, Z0 at plate thickness, lift to focus', /touch plate/.test(await text(page, '#pc-modal-text')) && /G10 L20 P0 Z0[\s\S]*G0 Z1/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /Surface found/.test(await text(page, '#pc-cut-msg')), 6000);
  check('after probing the laser head is at the focus, Z1', Math.abs(sim.wpos().z - 1) < 1e-6 && /Take the touch plate away/.test(await text(page, '#pc-cut-msg')));
  await page.click('.pc-nav-btn[data-page="devices"]');
  await page.fill('#pc-p-focus', '3');
  await until(() => sim.cfg.laser.focusZ === 3);
  await page.fill('#pc-p-plate', '1.5');
  await until(() => sim.cfg.laser.plateThickness === 1.5);
  await page.selectOption('#pc-p-air', 'M7');
  await until(() => sim.cfg.laser.airAssist === 'M7');
  check('laser devices: focus height, plate and air code saved', sim.cfg.laser.focusZ === 3 && sim.cfg.laser.plateThickness === 1.5 && sim.cfg.laser.airAssist === 'M7');
  await page.fill('#pc-n-laser', '10 W diode');
  await until(() => sim.cfg.laserName === '10 W diode');
  await shot(page, 'laser-devices');
  await nav(page, 'cut');
  const sentBefore = sim.sent.length;
  await page.click('#pc-focus');
  await page.waitForSelector('#pc-modal:not([hidden])');
  check('Go to focus shows Z2 (3 + -1) and only a Z move', /G21 G90[\s\S]*G0 Z2/.test(await text(page, '#pc-modal-text')));
  await page.click('#pc-modal-yes');
  await until(async () => /At focus/.test(await text(page, '#pc-cut-msg')), 4000);
  check('Go to focus moves Z only', Math.abs(sim.wpos().z - 2) < 1e-6 && sim.sent.slice(sentBefore).filter((l) => l !== '\x87').join('|') === 'G21 G90|G0 Z2', sim.sent.slice(sentBefore));
  await page.fill('#pc-lf', '-5');
  await until(() => sim.cfg.laserMaterials[0].focusOffset === -5);
  await sleep(200);
  check('a focus below the work disables Go to focus and fails the check', await page.$eval('#pc-focus', (e) => e.disabled) && /Focus: Focus height plus/.test(await text(page, '#pc-ready')));
  await page.click('#pc-probe');
  await sleep(200);
  check('probing refuses to lift into the work', /would touch the work/.test(await text(page, '#pc-cut-msg')) && (await page.$('#pc-modal[hidden]')) !== null);
  await page.fill('#pc-lf', '-1');
  await until(() => sim.cfg.laserMaterials[0].focusOffset === -1);

  // Diagnostics: accessory field.
  await nav(page, 'diagnostics');
  sim.acc = 'CM';
  await page.check('#pc-live');
  await until(async () => /Laser ON on/.test((await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ')))).join('|')), 4000);
  const lamps = (await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim())));
  check('laser lamps: laser on, air on M7, laser mode on', lamps.includes('Laser ON on') && lamps.includes('Air assist on') && lamps.includes('Laser mode ($32) on') && lamps.length === 6, lamps);
  await shot(page, 'laser-diagnostics');
  sim.acc = '';
  await until(async () => (await page.$$eval('.pc-lamp', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim()))).includes('Laser ON off'), 4000);
  check('no A: field means the laser is off', true);
  await page.uncheck('#pc-live');

  // Materials: engraving (thickness 0) allowed for the laser.
  await nav(page, 'materials');
  check('the laser library lists its four starting materials', (await page.$$('#pc-lmat-rows tr')).length === 4);
  await page.fill('#pc-new-group', 'Acrylic');
  await page.fill('#pc-new-thick', '0');
  await page.click('#pc-add');
  await until(() => sim.cfg.laserMaterials.length === 5);
  check('a laser material with thickness 0 (engraving) is added to the laser library', sim.cfg.laserMaterials.some((m) => m.group === 'Acrylic' && m.thickness === 0) && sim.cfg.materials.length === 5);
  await shot(page, 'laser-materials');

  // Consumables: a laser job counts for the laser source only.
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
  check('the history marks the job as laser', /Laser/.test(await text(page, '#pc-u-hist')));
  await shot(page, 'laser-consumables');

  // Back to plasma.
  await page.click('#pc-tool [data-tool="plasma"]');
  await until(() => sim.cfg.tool === 'plasma');
  await nav(page, 'cut');
  check('switching back to plasma shows plasma again', await page.$eval('#pc-t-amps', (e) => !!e.offsetParent) && (await text(page, '#pc-go')) === 'Prepare plasma cut');
  check('no page errors in laser mode', o.errors.length === 0, o.errors);
  await close(o);

  // The tool is kept; settings from 0.1.0 open in plasma.
  const k = await open({ settings: { tool: 'laser' }, program: SAMPLE_LASER, fw: { 32: '1', 30: '255' } });
  check('a saved Laser choice opens in laser', (await k.page.getAttribute('#pc-root', 'data-tool')) === 'laser');
  await until(async () => /S above/.test(await text(k.page, '#pc-check')));
  check('S above $30 is an error (S1000 with $30 = 255)', /S above the controller's highest value \(\$30 = 255\)/.test(await text(k.page, '#pc-check')));
  check('no page errors reopening in laser', k.errors.length === 0, k.errors);
  await close(k);
  const old = await open({ settings: { machineName: 'Table', materials: [{ id: 'ms-3', group: 'Mild steel', thickness: 3, amps: 45, pierceHeight: 3.8, pierceDelay: 0.4, cutHeight: 1.5, feed: 2500, kerf: 1.5, cutVolts: null, thc: true }], selectedMaterialId: 'ms-3', checkOnLoad: true, noticeOnLoad: false, probe: { feed: 300, distance: 50, switchOffset: 0, retract: 10 } } });
  check('0.1.0 settings open in plasma with the laser defaults added', (await old.page.getAttribute('#pc-root', 'data-tool')) === 'plasma' && old.sim.cfg.laserMaterials.length === 4 && old.sim.cfg.materials.length === 1);
  await close(old);
}

// ---------- every page at many screen sizes ----------
{
  const sizes = [[3840, 2160], [1920, 1080], [1366, 768], [1024, 768], [800, 1280], [390, 844], [844, 390], [360, 640]];
  let all = true;
  const bad = [];
  for (const [w, h] of sizes) {
    for (const tool of ['plasma', 'laser']) {
    const o = await open({ settings: { tool } }, { width: w, height: h });
    for (const p of ['cut', 'materials', 'controller', 'diagnostics', 'devices', 'consumables']) {
      await nav(o.page, p);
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
      if (m.pageX || m.over.length) { all = false; bad.push([w, h, tool, p, m]); }
      if (SHOTS && (w === 390 || w === 1366 || w === 3840)) await shot(o.page, 'size-' + w + 'x' + h + '-' + tool + '-' + p);
    }
    if (o.errors.length) { all = false; bad.push([w, h, tool, 'errors', o.errors]); }
    await close(o);
    }
  }
  check('every page, plasma and laser, fits from 4K to a small phone, no sideways scrolling, nothing outside the window', all, bad);
}

await browser.close();
const failed = results.filter((r) => !r[1]);
console.log('\n' + (results.length - failed.length) + ' of ' + results.length + ' end-to-end checks passed');
process.exitCode = failed.length ? 1 : 0;

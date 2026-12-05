// End-to-end checks of the real Plasma Control window, with the real
// plugin/commands.js behind it, against the simulated ncSender and machine
// in sim.mjs. Needs Playwright with Chromium.
// Usage: node tests/e2e/run_e2e.mjs [screenshot-folder]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Sim } from './sim.mjs';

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
  await until(() => sim.programText.startsWith('(Plasma Control dry run'));
  check('dry run loads a copy without torch commands', sim.programText.startsWith('(Plasma Control dry run') && !/M0*3\b/.test(sim.programText.replace(/\(.*?\)/g, '')), sim.programText.slice(0, 120));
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
  check('a row click chooses the material on the Cut page', (await page.$eval('.pc-chip.active', (e) => e.textContent)) === '10mm');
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
  check('a newer version shows the update banner', /0\.2\.0/.test(await text(up.page, '#pc-upd-text')));
  await up.page.click('#pc-upd-notes');
  check("What's new shows the notes", /Example/.test(await text(up.page, '#pc-upd-list')));
  await up.page.click('#pc-upd-go');
  await until(async () => /Updated to/.test(await text(up.page, '#pc-upd-text')));
  check('Update now updates', up.sim.updated && /Updated to/.test(await text(up.page, '#pc-upd-text')));
  check('no page errors in the update', up.errors.length === 0, up.errors);
  await close(up);
}

// ---------- every page at many screen sizes ----------
{
  const sizes = [[3840, 2160], [1920, 1080], [1366, 768], [1024, 768], [800, 1280], [390, 844], [844, 390], [360, 640]];
  let all = true;
  const bad = [];
  for (const [w, h] of sizes) {
    const o = await open({}, { width: w, height: h });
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
      if (m.pageX || m.over.length) { all = false; bad.push([w, h, p, m]); }
      if (SHOTS && (w === 390 || w === 1366 || w === 3840)) await shot(o.page, 'size-' + w + 'x' + h + '-' + p);
    }
    if (o.errors.length) { all = false; bad.push([w, h, 'errors', o.errors]); }
    await close(o);
  }
  check('every page fits from 4K to a small phone, no sideways scrolling, nothing outside the window', all, bad);
}

await browser.close();
const failed = results.filter((r) => !r[1]);
console.log('\n' + (results.length - failed.length) + ' of ' + results.length + ' end-to-end checks passed');
process.exitCode = failed.length ? 1 : 0;

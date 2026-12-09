// Records docs/window.gif (and docs/discord.gif) from the real Plasma & Laser Control
// window against the simulated ncSender in sim.mjs. Needs Playwright and ffmpeg.
// Usage: node tests/e2e/record_gif.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Sim, SAMPLE_LASER } from './sim.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch (e) { playwright = createRequire('/opt/npm-tools/node_modules/')('playwright'); }
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-gif-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sim = await new Sim({ program: null, fw: { 32: '1' }, settings: { tool: 'laser', machineName: 'CNC table', thcName: 'External THC', cutterName: 'Air plasma 50 A', laserName: 'Fiber 6 kW', selectedLaserId: 'k6-stainless-steel-3', laser: { head: 'raytools', headModel: 'BM115' } } }).start();
const browser = await playwright.chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 880 } });
await page.goto('http://127.0.0.1:' + sim.port + '/');
await page.waitForFunction(() => document.getElementById('pc-version').textContent.indexOf('0.') > 0);
await sleep(700);

let n = 0;
async function frame(hold = 1) {
  for (let i = 0; i < hold; i++) {
    await page.screenshot({ path: path.join(DIR, 'f' + String(n++).padStart(4, '0') + '.png') });
  }
}
async function pointAt(sel) {
  const b = await (await page.$(sel)).boundingBox();
  await page.evaluate(([x, y]) => {
    let d = document.getElementById('rec-cursor');
    if (!d) { d = document.createElement('div'); d.id = 'rec-cursor'; d.style.cssText = 'position:fixed;width:22px;height:22px;border-radius:50%;background:rgba(255,255,255,.35);border:2px solid #fff;pointer-events:none;z-index:99;transition:all .25s'; document.body.appendChild(d); }
    d.style.left = (x - 11) + 'px'; d.style.top = (y - 11) + 'px';
  }, [b.x + b.width / 2, b.y + b.height / 2]);
  await sleep(300);
}
async function click(sel, hold = 2) { await pointAt(sel); await frame(1); await page.click(sel); await sleep(350); await frame(hold); }

const DXF = path.join(ROOT, 'tests', 'fixtures', 'bracket.dxf');
async function fill(sel, v, hold = 2) { await pointAt(sel); await page.fill(sel, String(v)); await sleep(500); await frame(hold); }
async function scrollTo(sel, hold = 2) { await page.$eval(sel, (e) => e.scrollIntoView({ block: 'center' })); await sleep(350); await frame(hold); }

await frame(3);
// The Program page: a DXF drawing becomes a laser program.
await click('.pc-nav-btn[data-page="program"]', 2);
await pointAt('#pc-g-open');
await frame(1);
await page.setInputFiles('#pc-g-file', DXF);
await sleep(700);
await frame(2);
await page.uncheck('#pc-g-layers input[data-layer="MARK"]');
await sleep(400);
await frame(1);
await page.selectOption('#pc-g-lt', 'arc');
await sleep(300);
await fill('#pc-g-li', 3, 1);
await fill('#pc-g-mjn', 2, 1);
await fill('#pc-g-ca', 100, 1);
await scrollTo('#pc-g-canvas', 5);
await scrollTo('#pc-g-load', 1);
await click('#pc-g-load', 4);
// Layer settings on the Cut page.
await click('.pc-nav-btn[data-page="cut"]', 2);
await scrollTo('#pc-layer', 1);
await click('#pc-layer summary', 1);
await fill('#pc-lssl', 2, 1);
await click('#pc-lstage-add', 1);
await click('#pc-lstage-add', 2);
await page.fill('#pc-lstages tr[data-i="0"] input[data-k="height"]', '6');
await page.fill('#pc-lstages tr[data-i="0"] input[data-k="power"]', '40');
await sleep(500);
await frame(3);
await page.$eval('#pc-body', (e) => { e.scrollTop = 0; });
await sleep(300);
await click('#pc-go', 4);
await click('#pc-modal-yes', 1);
await sleep(1900);
await frame(3);
sim.thc = { volts: 0, letters: 'ATERU' };
sim.acc = 'CF';
await click('.pc-nav-btn[data-page="diagnostics"]', 1);
await click('#pc-live', 1);
await sleep(1400);
await frame(3);
await page.uncheck('#pc-live');
await click('.pc-nav-btn[data-page="devices"]', 1);
await scrollTo('#pc-po-method', 3);
// The same drawing as a plasma program.
await click('#pc-tool [data-tool="plasma"]', 2);
await click('.pc-nav-btn[data-page="cut"]', 1);
await scrollTo('#pc-player', 1);
await click('#pc-player summary', 1);
await fill('#pc-phd', 15, 1);
await fill('#pc-phs', 60, 2);
await click('.pc-nav-btn[data-page="program"]', 2);
await scrollTo('#pc-g-canvas', 5);
await scrollTo('#pc-g-load', 1);
await click('#pc-g-load', 4);

await browser.close();
await sim.stop();

fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
const out = path.join(ROOT, 'docs', 'window.gif');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '2', '-i', path.join(DIR, 'f%04d.png'),
  '-vf', 'scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', out]);
fs.copyFileSync(out, path.join(ROOT, 'docs', 'discord.gif'));
console.log(out, Math.round(fs.statSync(out).size / 1024) + ' KB', n + ' frames');

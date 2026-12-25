// Records docs/window.gif (and docs/discord.gif) from the real Plasma & Laser Control
// window against the simulated ncSender in sim.mjs. Needs Playwright and ffmpeg
// (on the path, or named in FFMPEG).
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

const sim = await new Sim({ program: null, fw: { 30: '24000', 32: '1', 730: '1000', 731: '0' }, settings: { tool: 'laser', machineName: 'CNC table', thcName: 'External THC', cutterName: 'Air plasma 50 A', laserName: 'Fiber 1.5 kW', laser: { head: 'raytools', headModel: 'BM115' } } }).start();
const browser = await playwright.chromium.launch().catch(() => playwright.chromium.launch({ channel: 'chrome' }));
const page = await browser.newPage({ viewport: { width: 1280, height: 880 } });
await page.goto('http://127.0.0.1:' + sim.port + '/');
await page.waitForFunction(() => document.getElementById('pc-version').textContent.indexOf('0.') > 0);
// The owner's ncSender colours.
await page.addStyleTag({ content: ':root, body { --color-accent: #4090f7 !important; --color-surface: #1c222d !important; --color-surface-muted: #222a37 !important; --color-background: #090b0f !important; }' });
await sleep(700);

// A pill naming the feature on show.
async function caption(t) {
  await page.evaluate((x) => {
    let c = document.getElementById('rec-caption');
    if (!c) { c = document.createElement('div'); c.id = 'rec-caption'; c.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);background:#4090f7;color:#fff;font:600 17px -apple-system,Segoe UI,sans-serif;padding:9px 20px;border-radius:20px;pointer-events:none;z-index:98;white-space:nowrap'; document.body.appendChild(c); }
    c.textContent = x;
  }, t);
}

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

// The power of the source and its materials, air and the extraction.
await caption('Starting materials for 1 to 12 kW lasers');
await frame(3);
await click('.pc-nav-btn[data-page="devices"]', 2);
await scrollTo('#pc-l-kw', 1);
await pointAt('#pc-l-kw');
await page.selectOption('#pc-l-kw', '1.5');
await sleep(500);
await frame(3);
await caption('Laser on either spindle output');
await pointAt('#pc-l-output');
await page.selectOption('#pc-l-output', 'second');
await sleep(500);
await frame(3);
await caption('Starting materials for 1 to 12 kW lasers');
await scrollTo('#pc-l-kwload', 1);
await click('#pc-l-kwload', 2);
await click('#pc-modal-yes', 3);
await caption('Gas valves and fume extraction');
await scrollTo('#pc-l-extraction', 1);
await page.selectOption('.pc-gas[data-gas="Air"]', 'P0');
await frame(1);
await pointAt('#pc-l-extraction');
await page.selectOption('#pc-l-extraction', 'M8');
await sleep(500);
await frame(3);
await caption('Cutting with compressed air');
await click('.pc-nav-btn[data-page="cut"]', 1);
await pointAt('#pc-lgroup');
await page.selectOption('#pc-lgroup', { label: 'Stainless steel air' });
await sleep(600);
await frame(4);
await caption('Programs from a DXF drawing');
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
await caption('Pierce steps and slow start');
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
await caption('Prepare: checks first, never fires');
await click('#pc-go', 4);
await click('#pc-modal-yes', 1);
await sleep(1900);
await frame(3);
await caption('Live laser and height signals');
sim.thc = { volts: 0, letters: 'ATERU' };
sim.acc = 'CF';
await click('.pc-nav-btn[data-page="diagnostics"]', 1);
await click('#pc-live', 1);
await sleep(1400);
await frame(3);
await page.uncheck('#pc-live');
// The same drawing as a plasma program.
await caption('The same for a plasma table');
await click('#pc-tool [data-tool="plasma"]', 2);
await click('.pc-nav-btn[data-page="cut"]', 1);
await scrollTo('#pc-player', 1);
await click('#pc-player summary', 1);
await fill('#pc-phd', 15, 1);
await fill('#pc-phs', 60, 2);
await caption('Copies, with lead-ins that keep clear of each part');
await click('.pc-nav-btn[data-page="program"]', 1);
await fill('#pc-g-cx', 3, 1);
await fill('#pc-g-cy', 2, 3);
await scrollTo('#pc-g-canvas', 9);
await scrollTo('#pc-g-load', 2);
await click('#pc-g-load', 8);

await browser.close();
await sim.stop();

fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
const out = path.join(ROOT, 'docs', 'window.gif');
execFileSync(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '2', '-i', path.join(DIR, 'f%04d.png'),
  '-vf', 'scale=880:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', out]);
fs.copyFileSync(out, path.join(ROOT, 'docs', 'discord.gif'));
console.log(out, Math.round(fs.statSync(out).size / 1024) + ' KB', n + ' frames');

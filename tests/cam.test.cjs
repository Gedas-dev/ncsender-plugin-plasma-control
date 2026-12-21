/* Tests for the program maker: the PC-CAM block of plugin/config.html (DXF to
   laser G-code), the window's program setup (PC-CORE) and the plugin's
   settings for it (commands.js). Every made program is replayed and checked
   by the plugin's own laser check. Usage: node tests/cam.test.cjs */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const HTML = read('plugin/config.html');
const COMMANDS = read('plugin/commands.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); process.exitCode = 1; }
}
const plain = (o) => JSON.parse(JSON.stringify(o));
const near = (a, b, tol, what) => assert(Math.abs(a - b) <= tol, (what || '') + ' ' + a + ' is not ' + b + ' within ' + tol);

const camSrc = /\/\* PC-CAM-START[\s\S]*?\/\* PC-CAM-END \*\//.exec(HTML);
const coreSrc = /\/\* PC-CORE-START[\s\S]*?\/\* PC-CORE-END \*\//.exec(HTML);
assert(camSrc && coreSrc, 'config.html has PC-CORE and PC-CAM blocks');
const box = {};
vm.runInNewContext(coreSrc[0] + '\n' + camSrc[0] + '\nthis.PC = PC; this.CAM = CAM;', box);
const { CAM, PC } = box;

function plugin() {
  const ctx = { pluginContext: { storage: { get: () => null, set: () => true }, getServerState: () => ({}), getProgram: () => null, showNotice: () => {}, log: () => { throw new Error('no log'); } } };
  vm.createContext(ctx);
  vm.runInContext(COMMANDS.replace(/^export\s*\{[^}]*\}\s*;?\s*$/m, ''), ctx);
  return ctx;
}
const P = plugin();

// ---------- DXF helpers ----------
function dxf(ents, opts = {}) {
  const hdr = opts.units === undefined ? [] : ['9', '$INSUNITS', '70', String(opts.units)];
  return ['0', 'SECTION', '2', 'HEADER', ...hdr, '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS', ...(opts.blocks || []).flat(), '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES', ...ents.flat(), '0', 'ENDSEC', '0', 'EOF'].map(String).join(opts.crlf ? '\r\n' : '\n');
}
const L = (a, b, c, d, ly = 'CUT') => ['0', 'LINE', '8', ly, '10', a, '20', b, '11', c, '21', d];
const C = (x, y, r, ly = 'CUT', ex) => ['0', 'CIRCLE', '8', ly, '10', x, '20', y, '40', r].concat(ex ? ['230', ex] : []);
const A = (x, y, r, a1, a2) => ['0', 'ARC', '8', 'CUT', '10', x, '20', y, '40', r, '50', a1, '51', a2];
const SQ = (a, b, s) => [L(a, b, a + s, b), L(a + s, b, a + s, b + s), L(a + s, b + s, a, b + s), L(a, b + s, a, b)];
function LW(pts, closed = true) {
  const e = ['0', 'LWPOLYLINE', '8', 'CUT', '90', pts.length, '70', closed ? 1 : 0];
  for (const p of pts) e.push('10', p[0], '20', p[1], '42', p[2] || 0);
  return e;
}
const L_SHAPE = [L(0, 0, 60, 0), L(60, 0, 60, 20), L(60, 20, 25, 20), L(25, 20, 25, 45), A(20, 45, 5, 0, 90), L(20, 50, 0, 50), L(0, 50, 0, 0)];
const BRACKET = read('tests/fixtures/bracket.dxf');

// ---------- G-code replay ----------
function replay(text) {
  let x = 0, y = 0, z = 0, s = 0, on = false, maxRadErr = 0;
  const errs = [], contours = [], rapidsOn = [];
  let cur = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\([^)]*\)/g, '').trim();
    if (!l) continue;
    const w = {};
    l.replace(/([A-Z])(-?[\d.]+)/g, (_, k, v) => { (w[k] = w[k] || []).push(+v); });
    const G = w.G || [], M = w.M || [];
    if (w.S) s = w.S[0];
    if (M.includes(3) || M.includes(4)) { if (!on) { cur = { pts: [[x, y]], area: 0, moves: [], pierce: [x, y], z }; contours.push(cur); } on = true; }
    if (M.includes(5)) on = false;
    if (G.includes(53)) continue;
    const nx = w.X ? w.X[0] : x, ny = w.Y ? w.Y[0] : y;
    const mot = G.find((g) => g >= 0 && g <= 3);
    if (w.Z && mot === undefined) errs.push('Z without a motion word: ' + l);
    if (w.Z) z = w.Z[0];
    if (!(w.X || w.Y)) continue;
    if (mot === undefined) { errs.push('modal move: ' + l); continue; }
    if (mot === 0 && on) rapidsOn.push(i + 1);
    if ((mot === 2 || mot === 3) && on) {
      const cx = x + w.I[0], cy = y + w.J[0];
      const r1 = Math.hypot(x - cx, y - cy), r2 = Math.hypot(nx - cx, ny - cy);
      maxRadErr = Math.max(maxRadErr, Math.abs(r1 - r2));
      let a1 = Math.atan2(y - cy, x - cx), a2 = Math.atan2(ny - cy, nx - cx);
      let sw = mot === 3 ? a2 - a1 : a1 - a2;
      while (sw <= 1e-9) sw += 2 * Math.PI;
      const n = 32;
      for (let k = 1; k <= n; k++) { const a = a1 + (mot === 3 ? 1 : -1) * sw * k / n; cur.pts.push([cx + r1 * Math.cos(a), cy + r1 * Math.sin(a)]); }
      cur.moves.push({ x, y, nx, ny, s, f: w.F ? w.F[0] : null, len: r1 * sw });
    } else if (mot === 1 && on) {
      cur.pts.push([nx, ny]);
      cur.moves.push({ x, y, nx, ny, s, f: w.F ? w.F[0] : null, len: Math.hypot(nx - x, ny - y) });
    }
    x = nx; y = ny;
  }
  for (const c of contours) { let a = 0; const n = c.pts.length; for (let i = 0; i < n; i++) { const p = c.pts[i], q = c.pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; } c.area = a / 2; }
  return { errs, contours, rapidsOn, maxRadErr };
}

const MAT = { group: 'Mild steel O2', thickness: 6, power: 80, speed: 3000, gas: 'O2', pressure: 0.6, nozzle: '1.2E', focus: 3, cutHeight: 0.8, pierceHeight: 4, pierceDelay: 0.8, kerf: 0.3, thc: true, mode: 'M4',
  piercePower: 0, pierceStages: [], laserOnDelay: 0, extraBlow: 0, slowStart: { length: 0, speed: 50 }, slowStop: { length: 0, speed: 50 }, frequency: 0, duty: 100 };
function mat(patch) { return Object.assign(plain(MAT), patch || {}); }
function make(text, planOpts, m, g) {
  const r = CAM.readDxf(text, {});
  const p = CAM.plan(r.els, Object.assign({ kerf: (m || MAT).kerf, leadIn: 2 }, planOpts || {}));
  const out = CAM.gcode(p, m || MAT, Object.assign({ sMax: 1000, plugin: false, gasSwitch: 'M8' }, g || {}));
  return { r, p, out, rp: replay(out.text) };
}
// The plugin's own laser check, as ncSender runs it when the program loads.
function pluginCheck(text, m, laserMode = true, gas = { O2: 'M8', N2: 'M7', Air: 'M7' }) {
  return plain(P.validateLaser(text, P.sanitizeLaserMaterial(m, 0), { sMax: 1000, laserMode, gas }));
}

// ---------- reading DXF ----------

test('DXF: lines, arcs, circles, bulged polylines, old POLYLINE/VERTEX, CR LF line ends', () => {
  const t = dxf([L(0, 0, 10, 0), A(0, 0, 5, 0, 90), C(1, 2, 3), LW([[0, 0, 0], [10, 0, 1], [10, 10, 0]], false),
    ['0', 'POLYLINE', '8', 'CUT', '66', '1', '70', '1'], ['0', 'VERTEX', '8', 'CUT', '10', 0, '20', 0], ['0', 'VERTEX', '8', 'CUT', '10', 5, '20', 0], ['0', 'VERTEX', '8', 'CUT', '10', 5, '20', 5], ['0', 'SEQEND']], { crlf: true });
  const r = CAM.readDxf(t);
  assert.deepStrictEqual(plain(r.warnings), []);
  const kinds = r.els.map((e) => e.t).join('');
  assert.strictEqual(kinds, 'LAAALALLL', kinds);
  const bulge = r.els[5];
  near(bulge.r, 5, 1e-9, 'a bulge of 1 is a half circle');
  near(bulge.cx, 10, 1e-9); near(bulge.cy, 5, 1e-9);
  assert.strictEqual(bulge.ccw, true);
  near(CAM.sweepOf(bulge), Math.PI, 1e-9);
  const neg = CAM.bulgeEl(0, 0, 10, 0, -1);
  assert.strictEqual(neg.ccw, false); near(neg.cy, 0, 1e-9);
  const big = CAM.bulgeEl(0, 0, 10, 0, 2);
  assert(CAM.sweepOf(big) > Math.PI, 'a bulge over 1 is more than a half circle');
  near(Math.hypot(big.x1 - big.cx, big.y1 - big.cy), big.r, 1e-9); near(Math.hypot(big.x2 - big.cx, big.y2 - big.cy), big.r, 1e-9);
});

test('DXF: ellipses and splines become short lines on the true curve; blocks are placed, scaled and turned', () => {
  const E = ['0', 'ELLIPSE', '8', 'CUT', '10', 50, '20', 50, '11', 20, '21', 0, '40', 0.5, '41', 0, '42', 2 * Math.PI];
  let p = CAM.plan(CAM.readDxf(dxf([E])).els, { leadIn: 0 });
  assert.strictEqual(p.cuts.length, 1); assert(p.cuts[0].closed);
  near(CAM.pathLength(p.cuts[0].path), Math.PI * (3 * 30 - Math.sqrt(70 * 50)), 0.05, 'ellipse length');
  const SP = ['0', 'SPLINE', '8', 'CUT', '70', 8, '71', 3, ...[0, 0, 0, 0, 1, 1, 1, 1].flatMap((k) => ['40', k]), ...[[0, 0], [10, 20], [30, 20], [40, 0]].flatMap(([x, y]) => ['10', x, '20', y])];
  p = CAM.plan(CAM.readDxf(dxf([SP, L(40, 0, 0, 0)])).els, { leadIn: 0, origin: 'drawing' });
  assert(p.cuts[0].closed, 'the spline and the line close');
  near(Math.max(...CAM.flatten(p.cuts[0].path, 0.01).map((q) => q[1])), 15, 1e-6, 'a cubic Bezier with these points peaks at 15');
  const blk = [['0', 'BLOCK', '8', '0', '2', 'SQ', '70', 0, '10', 0, '20', 0], ...SQ(0, 0, 10), C(5, 5, 2), ['0', 'ENDBLK']];
  const ins = (x) => ['0', 'INSERT', '8', '0', '2', 'SQ', '10', x, '20', 0, '41', 2, '42', 2, '50', 90];
  const r = CAM.readDxf(dxf([ins(100), ins(200), ['0', 'INSERT', '8', '0', '2', 'NOPE', '10', 0, '20', 0]], { blocks: blk }));
  assert(r.warnings.some((w) => /NOPE/.test(w)), 'an undefined block is reported');
  p = CAM.plan(r.els, { leadIn: 0, origin: 'drawing' });
  assert.strictEqual(p.cuts.map((c) => (c.hole ? 'H' : 'O') + CAM.pathLength(c.path).toFixed(2)).join(' '), 'H25.13 O80.00 H25.13 O80.00');
  assert.deepStrictEqual(plain(p.box), { x0: 80, y0: 0, x1: 200, y1: 20 });
});

test('DXF: units from the drawing or chosen, mirrored entities, layers, entities that are not cut', () => {
  let r = CAM.readDxf(dxf([C(1, 1, 0.5)], { units: 1 }));
  assert.strictEqual(r.units, 'in');
  near(CAM.pathLength(r.els), Math.PI * 25.4, 1e-9, 'inches become millimetres');
  r = CAM.readDxf(dxf([C(1, 1, 0.5)], { units: 1 }), { units: 'mm' });
  near(CAM.pathLength(r.els), Math.PI, 1e-9, 'a chosen unit wins over the drawing');
  r = CAM.readDxf(dxf([C(1, 1, 0.5)]), { units: 'in' });
  near(CAM.pathLength(r.els), Math.PI * 25.4, 1e-9);
  assert.strictEqual(CAM.readDxf(dxf([C(0, 0, 1)])).units, null, 'no $INSUNITS: unknown');
  assert.strictEqual(CAM.readDxf(dxf([C(0, 0, 1)], { units: 4 })).units, 'mm');
  r = CAM.readDxf(dxf([C(10, 0, 1, 'CUT', -1), A(10, 0, 5, 0, 90).concat(['230', -1])]));
  near(r.els[0].cx, -10, 1e-9, 'extrusion -1 mirrors X');
  const arc = r.els[2];
  near(arc.cx, -10, 1e-9); near(arc.x1, -10, 1e-9); near(arc.y1, 5, 1e-9); near(arc.x2, -15, 1e-9); near(arc.y2, 0, 1e-9);
  r = CAM.readDxf(dxf([C(0, 0, 5, 'CUT'), C(20, 0, 5, 'TEXT')]), { skipLayers: { TEXT: true } });
  assert.deepStrictEqual(plain(r.layers), { CUT: 2, TEXT: 2 });
  assert.strictEqual(r.els.length, 2);
  r = CAM.readDxf(dxf([['0', 'TEXT', '8', '0', '1', 'hi'], ['0', 'HATCH', '8', '0'], ['0', 'MTEXT', '8', '0'], ['0', 'MTEXT', '8', '0'], C(0, 0, 1)]));
  assert.strictEqual(r.warnings.length, 3);
  assert(r.warnings.some((w) => /^2 MTEXT entities were not cut/.test(w)));
});

test('DXF: empty, broken and hostile input never throws and cuts nothing made up', () => {
  const bad = ['', 'garbage', '0\nSECTION', '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\nx\n20\n\n0\nENDSEC', '0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n40\n-5\n0\nARC\n40\n3\n0\nLWPOLYLINE\n70\n1\n0\nENDSEC',
    dxf([['0', 'SPLINE', '8', 'CUT', '71', 3, '40', 0, '10', 1, '20', 1]]), dxf([['0', 'INSERT', '2', 'SELF', '10', 0, '20', 0]], { blocks: [['0', 'BLOCK', '2', 'SELF'], ['0', 'INSERT', '2', 'SELF'], ['0', 'ENDBLK']] }),
    null, undefined, 42, '0\nSECTION\n2\nENTITIES\n' + '0\nLINE\n10\n1e308\n20\n1e308\n11\n-1e308\n21\n0\n'.repeat(3) + '0\nENDSEC'];
  for (const t of bad) {
    const r = CAM.readDxf(t);
    const p = CAM.plan(r.els, { kerf: 0.2, leadIn: 2 });
    const g = CAM.gcode(p, MAT, { sMax: 1000, gasSwitch: 'M8' });
    assert(typeof g.text === 'string');
    assert(!/NaN|Infinity|undefined/.test(g.text), 'no NaN in: ' + String(JSON.stringify(t)).slice(0, 60) + '\n' + g.text);
  }
  const self = CAM.readDxf(bad[6]);
  assert(self.warnings.some((w) => /nested too deep/.test(w)), 'a block that holds itself stops');
  // Random bytes and random pairs.
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const words = ['0', 'LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'SECTION', 'ENTITIES', 'ENDSEC', '10', '20', '11', '21', '40', '42', '50', '51', '70', 'INSERT', 'BLOCK', '2', 'SPLINE', 'ELLIPSE', '-1', '1e9', 'nan', ''];
  for (let k = 0; k < 300; k++) {
    const n = Math.floor(rnd() * 120);
    const t = Array.from({ length: n }, () => (rnd() < 0.5 ? words[Math.floor(rnd() * words.length)] : String(Math.round((rnd() - 0.5) * 200)))).join('\n');
    const r = CAM.readDxf('0\nSECTION\n2\nENTITIES\n' + t);
    const g = CAM.gcode(CAM.plan(r.els, { kerf: rnd() * 0.5, leadIn: rnd() * 5, leadType: ['line', 'arc', 'none'][k % 3], overcut: rnd() - 0.5, copiesX: 1 + (k % 2) }), MAT, { sMax: 1000, gasSwitch: 'M8', microJoints: { count: k % 3, width: 0.3 }, cooling: { angle: (k % 2) * 90, delay: 0.2 } });
    assert(!/NaN|Infinity|undefined/.test(g.text), 'fuzz ' + k);
  }
});

// ---------- contours ----------

test('contours: pieces in any order and direction are joined; gaps under the tolerance close, larger ones stay open', () => {
  const shuffled = [L(10, 0, 10, 10), L(0, 0, 10, 0), L(0, 10, 10, 10), L(0, 10, 0, 0)];
  let p = CAM.plan(CAM.readDxf(dxf(shuffled)).els, { leadIn: 0 });
  assert.strictEqual(p.cuts.length, 1); assert(p.cuts[0].closed);
  near(CAM.pathLength(p.cuts[0].path), 40, 1e-9);
  p = CAM.plan(CAM.readDxf(dxf([L(0, 0, 10, 0), L(10.03, 0, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)])).els, { leadIn: 0, joinTol: 0.05 });
  assert(p.cuts[0].closed, 'a 0.03 mm gap closes at 0.05 mm');
  p = CAM.plan(CAM.readDxf(dxf([L(0, 0, 10, 0), L(10.3, 0, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)])).els, { leadIn: 0, joinTol: 0.05 });
  assert(p.cuts.every((c) => !c.closed), 'a 0.3 mm gap stays open');
  assert(/open path/.test(p.warnings[0]));
  p = CAM.plan(CAM.readDxf(dxf([L(0, 0, 10, 0), L(10.3, 0, 10, 10), L(10, 10, 0, 10), L(0, 10, 0, 0)])).els, { leadIn: 0, openPaths: 'skip' });
  assert.strictEqual(p.cuts.length, 0);
  assert(/will not be cut/.test(p.warnings[0]));
});

test('kerf: outside contours grow and holes shrink by half the kerf; corners round outside, trim inside', () => {
  const k = 0.3, d = k / 2;
  const base = CAM.pathLength(CAM.plan(CAM.readDxf(dxf(L_SHAPE)).els, { leadIn: 0 }).cuts[0].path);
  near(base, 217.85398, 1e-4);
  const p = CAM.plan(CAM.readDxf(dxf(L_SHAPE)).els, { kerf: k, leadIn: 0 });
  // Offset of a closed curve: convex turning adds d per radian (2.5 pi here),
  // the one 90 degree inside corner takes 2 d tan(45).
  near(CAM.pathLength(p.cuts[0].path), base + d * (2.5 * Math.PI - 2), 1e-6, 'L shape');
  const h = CAM.plan(CAM.readDxf(dxf([...SQ(0, 0, 50), C(25, 25, 5)])).els, { kerf: k, leadIn: 0 });
  const hole = h.cuts.find((c) => c.hole), outer = h.cuts.find((c) => !c.hole);
  near(CAM.pathLength(hole.path), 2 * Math.PI * (5 - d), 1e-9, 'hole');
  near(CAM.pathLength(outer.path), 200 + 2 * Math.PI * d, 1e-9, 'square');
  // Every piece joins the next, and arcs keep their radius.
  for (const c of h.cuts) for (let i = 1; i < c.path.length; i++) near(Math.hypot(c.path[i].x1 - c.path[i - 1].x2, c.path[i].y1 - c.path[i - 1].y2), 0, 1e-9, 'joint');
  // The slot of the bracket (a bulged polyline) shrinks the same way.
  const s = CAM.plan(CAM.readDxf(dxf([LW([[75, 15, 0], [95, 15, 1], [95, 25, 0], [75, 25, 1]])])).els, { kerf: k, leadIn: 0 });
  near(CAM.pathLength(s.cuts[0].path), 40 + 2 * Math.PI * (5 + d), 1e-9, 'a lone slot is a part, so it grows');
  // A detail smaller than the kerf is reported, never silently made up.
  const tiny = CAM.plan(CAM.readDxf(dxf([...SQ(0, 0, 50), C(25, 25, 0.1)])).els, { kerf: 0.4, leadIn: 0 });
  assert(tiny.warnings.some((w) => /smaller than the kerf/.test(w)));
});

test('direction and order: outside clockwise, holes counter-clockwise; holes first, a part in a hole before that hole, open lines first', () => {
  const t = dxf([...SQ(0, 0, 100), ...SQ(20, 20, 60), ...SQ(40, 40, 20), C(50, 50, 3), L(0, -10, 50, -10)]);
  const { p, rp } = make(t, { kerf: 0.2 });
  assert.strictEqual(p.cuts.map((c) => (c.closed ? (c.hole ? 'H' : 'O') : 'open')).join(' '), 'open H O H O');
  near(CAM.pathLength(p.cuts[2].path), 80 + 2 * Math.PI * 0.1, 1e-6, 'the island part (20 mm) comes before the 60 mm hole');
  const closed = rp.contours.slice(1);
  assert.deepStrictEqual(closed.map((c) => Math.sign(c.area)), [1, -1, 1, -1], 'holes counter-clockwise (positive), parts clockwise');
  // Bracket: every hole before the outline, the washer in the window before the window.
  const b = make(BRACKET, { skipLayers: undefined });
  const kinds = b.p.cuts.map((c) => (c.closed ? (c.hole ? 'H' : 'O') : 'open'));
  assert.strictEqual(kinds[0], 'open');
  assert.strictEqual(kinds[kinds.length - 1], 'O', 'the bracket outline is last');
  const outlineAt = kinds.lastIndexOf('O');
  assert.strictEqual(b.p.cuts.filter((c) => c.hole).length, 7);
  assert(outlineAt === b.p.cuts.length - 1);
  // Rows: lower parts first.
  const rows = CAM.plan(CAM.readDxf(dxf([...SQ(0, 0, 10), ...SQ(50, 0, 10), ...SQ(0, 50, 10), ...SQ(50, 50, 10)])).els, { order: 'rows', leadIn: 0 });
  const ys = rows.cuts.map((c) => Math.min(...c.path.map((e) => e.y1)));
  assert(ys[0] < 25 && ys[1] < 25 && ys[2] > 25 && ys[3] > 25, 'row by row: ' + ys);
});

test('leads: on the scrap side, line or arc or none; small holes get a shorter lead or none; overcut, tab and lead-out', () => {
  const t = dxf([...SQ(0, 0, 50), C(25, 25, 10)]);
  for (const type of ['line', 'arc']) {
    const { p } = make(t, { leadIn: 3, leadType: type, kerf: 0 });
    const hole = p.cuts.find((c) => c.hole), outer = p.cuts.find((c) => !c.hole);
    near(Math.hypot(hole.pierce[0] - 25, hole.pierce[1] - 25), type === 'line' ? 7 : Math.hypot(3, 7), 1e-6, type + ' hole lead starts inside the hole');
    assert(outer.pierce[1] < 0 || outer.pierce[0] < 0 || outer.pierce[0] > 50 || outer.pierce[1] > 50, type + ': outer lead starts outside the part ' + outer.pierce);
    near(CAM.pathLength(outer.lead), type === 'line' ? 3 : 3 * Math.PI / 2, 1e-9);
    // The lead arrives along the cut (no corner at the start of the cut).
    const tl = CAM.tangent(outer.lead[outer.lead.length - 1], true), tc = CAM.tangent(outer.path[0], false);
    if (type === 'arc') near(tl[0] * tc[0] + tl[1] * tc[1], 1, 1e-9, 'arc lead is tangent');
  }
  const none = make(t, { leadType: 'none', kerf: 0 }).p;
  assert(none.cuts.every((c) => c.lead.length === 0));
  const small = make(dxf([...SQ(0, 0, 50), C(25, 25, 1.5)]), { leadIn: 5, kerf: 0 }).p;
  const sh = small.cuts.find((c) => c.hole);
  assert(CAM.pathLength(sh.lead) <= 3 * 0.4 + 1e-9, 'the lead stays inside a 3 mm hole');
  assert(small.warnings.some((w) => /shortened/.test(w)));
  const tinyHole = make(dxf([...SQ(0, 0, 50), C(25, 25, 0.2)]), { leadIn: 5, kerf: 0 }).p;
  assert.strictEqual(tinyHole.cuts.find((c) => c.hole).lead.length, 0);
  assert(tinyHole.warnings.some((w) => /pierced on the line/.test(w)));
  const oc = make(dxf(SQ(0, 0, 50)), { leadIn: 0, kerf: 0, overcut: 1 }).p.cuts[0];
  near(CAM.pathLength(oc.path), 201, 1e-9, 'overcut');
  const tab = make(dxf(SQ(0, 0, 50)), { leadIn: 0, kerf: 0, overcut: -1.5 }).p.cuts[0];
  near(CAM.pathLength(tab.path), 198.5, 1e-9, 'a negative overcut leaves a tab');
  const lo = make(dxf(SQ(0, 0, 50)), { leadIn: 0, kerf: 0, leadOut: 2 }).p.cuts[0];
  near(CAM.pathLength(lo.out), 2, 1e-9, 'lead-out');
});

// ---------- G-code ----------

test('program: replays cleanly, never moves rapid with the beam on, arcs are exact, passes the plugin\'s own laser check', () => {
  const cases = [
    ['bracket, plasma plugin', BRACKET, {}, mat(), { plugin: true, materialLine: PC.laserLine(MAT, 4, 0.8) }],
    ['bracket, no plugin, height control off', BRACKET, {}, mat({ thc: false }), { plugin: false }],
    ['L, arc leads, micro-joints, cooling, slow start/stop', dxf(L_SHAPE), { leadType: 'arc', overcut: 0.5 }, mat({ slowStart: { length: 3, speed: 40 }, slowStop: { length: 2, speed: 60 } }), { microJoints: { count: 3, width: 0.4 }, cooling: { angle: 100, delay: 0.3 } }],
    ['2 x 3 copies, three pierce steps', dxf([...SQ(0, 0, 30), C(15, 15, 5)]), { copiesX: 2, copiesY: 3 }, mat({ thc: false, pierceStages: [{ height: 6, time: 0.5, power: 40, pressure: null, focus: null }, { height: 4, time: 0.5, power: 70, pressure: null, focus: null }, { height: 2, time: 0.2, power: 90, pressure: null, focus: null }] }), {}]
  ];
  for (const [name, text, po, m, g] of cases) {
    const { out, rp, p } = make(text, po, m, g);
    assert.deepStrictEqual(rp.errs, [], name);
    assert.deepStrictEqual(rp.rapidsOn, [], name + ': rapid with the beam on');
    assert(rp.maxRadErr < 1e-3, name + ' arc radius ' + rp.maxRadErr);
    assert.strictEqual(rp.contours.length, p.cuts.length, name + ': one pierce per contour');
    for (const c of rp.contours) for (let i = 1; i < c.moves.length; i++) near(Math.hypot(c.moves[i].x - c.moves[i - 1].nx, c.moves[i].y - c.moves[i - 1].ny), 0, 1e-3, name + ' continuity');
    const chk = pluginCheck(out.text, m);
    assert.deepStrictEqual(chk.errors, [], name + ': ' + JSON.stringify(chk));
    assert.deepStrictEqual(chk.warnings.filter((w) => !/far from the material|Z moves/.test(w)), [], name + ': ' + JSON.stringify(chk.warnings));
    assert(!/NaN|undefined|Infinity/.test(out.text), name);
    assert(/^M2$/m.test(out.text) && /^M9$/m.test(out.text), name + ': ends with the gas off');
  }
});

test('program: power, speed, slow start and stop, micro-joints (outside only unless asked), cooling points', () => {
  const m = mat({ power: 60, slowStart: { length: 3, speed: 40 }, slowStop: { length: 2, speed: 50 } });
  const { rp } = make(dxf(SQ(0, 0, 50)), { kerf: 0, leadIn: 2 }, m, { sMax: 255, microJoints: { count: 4, width: 0.5 } });
  const c = rp.contours[0];
  const cutS = 153;
  const on = c.moves.filter((v) => v.s === cutS), off = c.moves.filter((v) => v.s === 0);
  near(on.reduce((a, v) => a + v.len, 0) + off.reduce((a, v) => a + v.len, 0), 202, 1e-6, 'lead + square');
  near(off.reduce((a, v) => a + v.len, 0), 2, 1e-6, 'four 0.5 mm micro-joints with the beam off');
  let acc = 0, f = 3000;
  for (const v of c.moves) { if (v.f !== null) f = v.f; const mid = acc + v.len / 2; if (mid < 3) assert.strictEqual(f, 1200, 'slow start'); else if (mid > 200) assert.strictEqual(f, 1500, 'slow stop'); else assert.strictEqual(f, 3000); acc += v.len; }
  const holes = make(dxf([...SQ(0, 0, 50), C(25, 25, 8)]), { kerf: 0 }, mat(), { microJoints: { count: 2, width: 0.5 } });
  assert.strictEqual(holes.out.stats.joints, 2, 'micro-joints only on the outside by default');
  const holes2 = make(dxf([...SQ(0, 0, 50), C(25, 25, 8)]), { kerf: 0 }, mat(), { microJoints: { count: 2, width: 0.5, holes: true } });
  assert.strictEqual(holes2.out.stats.joints, 4);
  const cool = make(dxf(L_SHAPE), { kerf: 0, leadIn: 0 }, mat(), { cooling: { angle: 100, delay: 0.4 } });
  assert.strictEqual(cool.out.stats.cooling, 5, 'the five 90 degree corners; the fillet and the tangent joints are not sharp');
  assert.strictEqual((cool.out.text.match(/^S0\nG4 P0.4$/gm) || []).length, 5);
  const none = make(dxf(L_SHAPE), { kerf: 0, leadIn: 0 }, mat(), { cooling: { angle: 0, delay: 0.4 } });
  assert.strictEqual(none.out.stats.cooling, 0);
});

test('program: pierce with and without the plasma plugin, pierce steps, laser-on delay, extra blow, gas on M8, M7, aux or by hand', () => {
  const one = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat({ piercePower: 50, laserOnDelay: 0.2, extraBlow: 1.5 }), { plugin: false, gasSwitch: 'P3' });
  const t = one.out.text;
  assert(/^M64 P3\nG4 P1.5\nG0 Z4\nG1 F300 M3 S500\nG4 P0.8\nG1 Z0.8 F300\nS800\nG4 P0.2\nM4 S800$/m.test(t), t);
  assert(/^M65 P3$/m.test(t));
  const plug = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat(), { plugin: true, materialLine: PC.laserLine(MAT, 4, 0.8), gasSwitch: 'M7' });
  const pt = plug.out.text;
  assert(pt.includes('(o=0,ph=4,pd=0.8,ch=0.8,fr=3000,kw=0.3,th=1,na=[Mild steel O2 6 mm])'));
  assert(pt.includes("(M3 throughout: grblHAL's plasma plugin pierces and runs the height control.)"));
  assert(!/^G4 P0.8$/m.test(pt), 'the plugin waits the first pierce delay itself');
  assert(!/^G1 Z/m.test(pt), 'no Z moves: the plugin sets the height');
  assert(!/^M4/m.test(pt), 'M3 throughout with the plugin');
  assert(/^M7$/m.test(pt) && /^M9$/m.test(pt));
  const hand = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat(), { gasSwitch: 'manual' }).out.text;
  assert(!/^M[789]$|M6[45]/m.test(hand), 'gas by hand: no gas codes');
  const steps = mat({ thc: false, pierceStages: [{ height: 6, time: 0.5, power: 40, pressure: 0.8, focus: 4 }, { height: 4, time: 0.3, power: 70, pressure: 0.6, focus: 3 }] });
  const st = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, steps, { focus: (mm) => PC.focusLine({ method: 'analog', port: 2, mmAt0V: -10, mmAt10V: 10, qAt0V: 0, qAt10V: 1000 }, mm), pressure: (bar) => PC.pressureLine({ method: 'analog', port: 3, barAt0V: 0, barAt10V: 25, qAt0V: 0, qAt10V: 1000 }, bar) }).out.text;
  assert(/^M68 E2 Q700\nM68 E3 Q32\nM8\nG0 Z6\nG1 F300 M3 S400\nG4 P0.5\nG1 Z4 F300\nM68 E2 Q650\nM68 E3 Q24\nS700\nG4 P0.3\nG1 Z0.8 F300\nM68 E2 Q650\nM68 E3 Q24\nM4 S800$/m.test(st) || /^M68 E2 Q700\nM68 E3 Q32\nM8\nG0 Z6\nG1 F300 M3 S400\nG4 P0.5\nG1 Z4 F300\nM68 E2 Q650\nM68 E3 Q24\nS700\nG4 P0.3\nG1 Z0.8 F300\nM4 S800$/m.test(st), st.split('\n').slice(0, 30).join('\n'));
});

test('program: auto focus on an axis moves with G1 while the beam is on; a focus or pressure out of range makes no program', () => {
  const af = { method: 'axis', axis: 'W', axisAtZero: 10, unitsPerMm: 1, minMm: -5, maxMm: 5 };
  const steps = mat({ focus: 2, pierceStages: [{ height: 5, time: 0.5, power: 50, pressure: null, focus: 4 }] });
  const r = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, steps, { focus: (mm) => PC.focusLine(af, mm) });
  assert(/^G53 G0 W14$/m.test(r.out.text), 'before the pierce: G0');
  assert(/^G53 G1 W12 F3000$/m.test(r.out.text), 'after the pierce, beam on: G1');
  assert(r.rp.rapidsOn.length === 0);
  const bad = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat({ focus: 9 }), { focus: (mm) => PC.focusLine(af, mm) });
  assert(bad.out.error && /outside the head's range/.test(bad.out.error));
  assert(bad.out.notes.some((n) => /was not made/.test(n)));
  const badP = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat({ pressure: 30 }), { pressure: (bar) => PC.pressureLine({ method: 'analog', port: 3, barAt0V: 0, barAt10V: 25, qAt0V: 0, qAt10V: 10 }, bar) });
  assert(badP.out.error && /outside the valve's range/.test(badP.out.error));
});

// ---------- the window's setup ----------

test('setup: the window\'s material line equals the plugin\'s; settings decide plugin use, focus, pressure and the file name', () => {
  for (const m of P.laserDefaults(6).concat(P.laserDefaults(12))) assert.strictEqual(PC.laserLine(m, m.pierceHeight, m.pierceDelay), P.laserMaterialLine(m), m.id);
  const odd = P.sanitizeLaserMaterial({ group: 'Brass (C26)', thickness: 1.25, power: 90, speed: 6000, pierceHeight: 2.5, pierceDelay: 0.15, cutHeight: 0.7, kerf: 0.15 }, 0);
  assert.strictEqual(PC.laserLine(odd, odd.pierceHeight, odd.pierceDelay), P.laserMaterialLine(odd));
  const cfg = plain(P.buildInitialConfig({}));
  const m = cfg.laserMaterials[0];
  let s = PC.programSetup(cfg, m, { plugin: true, sMax: 255 }, '0.3.0');
  assert.strictEqual(s.plugin, true); assert.strictEqual(s.g.sMax, 255); assert(s.g.materialLine.startsWith('(o=0,'));
  assert.strictEqual(s.g.focus, null, 'focus by hand: no focus lines');
  assert.strictEqual(s.g.pressure, null, 'pressure by hand');
  s = PC.programSetup(cfg, m, { plugin: false, sMax: null });
  assert.strictEqual(s.plugin, false); assert.strictEqual(s.g.sMax, 1000); assert.strictEqual(s.g.sMaxKnown, false);
  cfg.cam.usePlugin = 'no';
  assert.strictEqual(PC.programSetup(cfg, m, { plugin: true }).plugin, false);
  cfg.cam.usePlugin = 'yes';
  assert.strictEqual(PC.programSetup(cfg, m, { plugin: false }).plugin, true);
  const st = Object.assign(plain(m), { pierceStages: [{ height: 5, time: 1, power: 50, pressure: 2, focus: 3 }] });
  s = PC.programSetup(cfg, st, {});
  assert.strictEqual(s.mat.pierceStages[0].focus, null, 'no auto focus: step focus dropped');
  assert.strictEqual(s.mat.pierceStages[0].pressure, null, 'no pressure valve: step pressure dropped');
  assert.strictEqual(s.plan.kerf, m.kerf);
  assert.strictEqual(PC.programSetup(cfg, null, {}).error, 'Choose a laser material on the Cut page first.');
  assert.strictEqual(PC.programName('C:\\parts\\Bracket #2 (rev A).DXF', { group: 'Stainless steel', thickness: 3 }), 'Bracket 2 rev A - Stainless steel 3mm.nc');
  assert.strictEqual(PC.programName('', null), 'drawing.nc');
  assert.strictEqual(PC.programName('...dxf', null), 'laser program.nc');
});

test('settings: 0.2.0 laser materials load with every layer setting off; program settings take only sane values', () => {
  const old = { tool: 'laser', laserMaterials: [{ id: 'a', group: 'Mild steel', thickness: 3, power: 100, speed: 4000, gas: 'O2', pressure: 0.6, nozzle: '1.2E', focus: 3, cutHeight: 0.8, pierceHeight: 4, pierceDelay: 0.3, kerf: 0.2, thc: true, mode: 'M4' }] };
  const c = plain(P.buildInitialConfig(old));
  const m = c.laserMaterials[0];
  assert.deepStrictEqual([m.piercePower, m.pierceStages, m.laserOnDelay, m.extraBlow, m.slowStart, m.slowStop, m.frequency, m.duty], [0, [], 0, 0, { length: 0, speed: 50 }, { length: 0, speed: 50 }, 0, 100]);
  for (const k of ['power', 'speed', 'gas', 'pressure', 'nozzle', 'focus', 'cutHeight', 'pierceHeight', 'pierceDelay', 'kerf', 'thc', 'mode']) assert.deepStrictEqual(m[k], old.laserMaterials[0][k], k);
  assert.deepStrictEqual(c.cam, { leadIn: 2, leadType: 'line', leadOut: 0, overcut: 0, microJoints: { count: 0, width: 0.3, holes: false }, cooling: { angle: 0, delay: 0.5 }, smallHole: 0, openPaths: 'cut', order: 'nearest', origin: 'lowerLeft', joinTol: 0.05, units: 'auto', usePlugin: 'auto', copiesX: 1, copiesY: 1, gapX: 5, gapY: 5 });
  assert.deepStrictEqual(c.laser.pressureOut, { method: 'off', port: 1, barAt0V: 0, barAt10V: 25, qAt0V: 0, qAt10V: 10 });
  const junk = plain(P.buildInitialConfig({ cam: { leadIn: -1, leadType: 'zigzag', microJoints: { count: 'x', width: 99 }, cooling: null, copiesX: 1e9, usePlugin: true, units: 'cm' }, laser: { pressureOut: { method: 'magic', port: 99 } },
    laserMaterials: [{ id: 'b', group: 'X', power: 50, speed: 100, cutHeight: 1, pierceHeight: 2, pierceDelay: 0, pierceStages: [{ height: 0, time: 1, power: 1 }, 'x', { height: 3, time: 1, power: 50, pressure: 'hi', focus: 99 }, {}, { height: 1, time: 0, power: 10 }, { height: 1, time: 0, power: 10 }, { height: 1, time: 0, power: 10 }], slowStart: { length: -3, speed: 0 }, duty: 0 }] }));
  assert.deepStrictEqual([junk.cam.leadIn, junk.cam.leadType, junk.cam.microJoints, junk.cam.copiesX, junk.cam.usePlugin, junk.cam.units], [2, 'line', { count: 0, width: 0.3, holes: false }, 1, 'auto', 'auto']);
  assert.strictEqual(junk.laser.pressureOut.method, 'off'); assert.strictEqual(junk.laser.pressureOut.port, 1);
  const jm = junk.laserMaterials[0];
  assert.deepStrictEqual(jm.pierceStages, [{ height: 3, time: 1, power: 50, pressure: null, focus: null }, { height: 1, time: 0, power: 10, pressure: null, focus: null }, { height: 1, time: 0, power: 10, pressure: null, focus: null }], 'bad steps dropped, three at most');
  assert.deepStrictEqual(jm.slowStart, { length: 0, speed: 50 });
  assert.strictEqual(jm.duty, 100);
  for (const set of [1, 1.5, 3, 6, 12]) for (const d of plain(P.laserDefaults(set))) assert.deepStrictEqual([d.pierceStages, d.slowStart, d.laserOnDelay], [[], { length: 0, speed: 50 }, 0], 'starting materials have the layer settings off');
});

// ---------- plasma ----------

test('plasma: the program sends the plasma material line, fires with M3, holds no Z while cutting, lifts after each cut and passes the plasma check', () => {
  const cfg = plain(P.buildInitialConfig({ tool: 'plasma' }));
  assert.deepStrictEqual([cfg.camPlasma.leadIn, cfg.camPlasma.leadType, cfg.cam.leadIn, cfg.cam.leadType], [5, 'arc', 2, 'line'], 'plasma keeps its own lead settings');
  for (const m of cfg.materials) {
    assert.strictEqual(PC.plasmaLine(m), P.materialLine(m), 'window and plugin write the same line: ' + m.id);
    const st = PC.programSetup(cfg, m, { plugin: true }, '0.4.0', 'plasma');
    const r = CAM.readDxf(BRACKET, { skipLayers: { MARK: true } });
    const p = CAM.plan(r.els, st.plan);
    const g = CAM.gcode(p, st.mat, st.g);
    const t = g.text;
    assert(t.includes(P.materialLine(m)), m.id);
    assert(!/M4|M[789]\b|M6[2-5]|M68|G53/.test(t), 'no laser, gas, aux or focus codes: ' + m.id);
    assert(!t.includes('M3 throughout'), 'the laser marker is not needed');
    const rp = replay(t);
    assert.deepStrictEqual(rp.errs, []); assert.deepStrictEqual(rp.rapidsOn, []);
    assert.strictEqual(rp.contours.length, 9);
    for (const c of rp.contours) assert.strictEqual(c.z, m.pierceHeight, 'fired at the pierce height');
    assert.strictEqual((t.match(/^M5\nG0 Z/gm) || []).length, 9, 'the torch lifts after every cut');
    const chk = plain(P.validateProgram(t, m));
    assert.deepStrictEqual([chk.errors, chk.warnings], [[], []], m.id + ' ' + JSON.stringify(chk));
    assert.strictEqual(chk.stats.pierces, 9);
  }
  // The laser lifts after every cut too, with the plugin and without.
  for (const plugin of [true, false]) {
    const lt = make(dxf([...SQ(0, 0, 20), C(10, 10, 4)]), { kerf: 0 }, mat(), { plugin, materialLine: plugin ? PC.laserLine(MAT, 4, 0.8) : null }).out.text;
    assert.strictEqual((lt.match(/^M5\nG0 Z9$/gm) || []).length, 2, 'laser lift, plugin ' + plugin);
  }
});

test('plasma: small holes at their own speed, slow start; no plasma plugin, no program', () => {
  const cfg = plain(P.buildInitialConfig({ tool: 'plasma' }));
  const m = Object.assign(cfg.materials.find((x) => x.thickness === 6), { holeDiameter: 15, holeSpeed: 60, slowStart: { length: 3, speed: 50 } });
  const st = PC.programSetup(cfg, m, { plugin: true }, '', 'plasma');
  const p = CAM.plan(CAM.readDxf(dxf([...SQ(0, 0, 100), C(20, 20, 5), C(60, 50, 12)])).els, st.plan);
  const g = CAM.gcode(p, st.mat, st.g);
  assert.strictEqual(g.stats.slowHoles, 1, 'only the 10 mm hole is under 15 mm');
  const rp = replay(g.text);
  const feeds = rp.contours.map((c) => { let f = null; const out = []; let acc = 0; for (const v of c.moves) { if (v.f !== null) f = v.f; out.push([acc + v.len / 2, f]); acc += v.len; } return out; });
  const small = rp.contours.findIndex((c) => Math.abs(c.pierce[0] - 20) < 6 && Math.abs(c.pierce[1] - 20) < 6);
  for (let i = 0; i < rp.contours.length; i++) for (const [mid, f] of feeds[i]) {
    const full = i === small ? m.feed * 0.6 : m.feed;
    assert.strictEqual(f, Math.round(mid < 3 ? Math.min(full, m.feed * 0.5) : full), 'contour ' + i + ' at ' + mid);
  }
  assert.strictEqual(PC.programSetup(cfg, m, { plugin: false }, '', 'plasma').error.indexOf('need grblHAL\'s plasma plugin') > 0, true);
  assert(!PC.programSetup(cfg, m, null, '', 'plasma').error, 'not read yet: made, with a warning on the page');
  assert.strictEqual(PC.programSetup(cfg, null, {}, '', 'plasma').error, 'Choose a plasma material on the Cut page first.');
  const junk = plain(P.buildInitialConfig({ camPlasma: { leadIn: 99, leadType: 'x' }, materials: [{ id: 'a', group: 'X', pierceHeight: 3, pierceDelay: 0.5, cutHeight: 1.5, feed: 1000, holeDiameter: -4, holeSpeed: 500, slowStart: 'fast' }] }));
  assert.deepStrictEqual([junk.camPlasma.leadIn, junk.camPlasma.leadType], [5, 'arc']);
  assert.deepStrictEqual([junk.materials[0].holeDiameter, junk.materials[0].holeSpeed, junk.materials[0].slowStart], [0, 60, { length: 0, speed: 50 }]);
});

test('speed: a drawing of 2,000 holes is read, planned and made in a few seconds', () => {
  const ents = [...SQ(0, 0, 1000)];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 50; j++) ents.push(C(12 + i * 24.5, 10 + j * 19.6, 4));
  const t0 = Date.now();
  const { out, p } = make(dxf(ents), { kerf: 0.2 });
  const ms = Date.now() - t0;
  assert.strictEqual(p.cuts.length, 2001);
  assert.strictEqual(out.stats.pierces, 2001);
  assert(ms < 8000, ms + ' ms');
  const tr = CAM.trace(out.text);
  assert.strictEqual(tr.pierce.length, 2001);
  // The Jint check (tests/jint) loads this made program in the real engine.
  const heavy = make(dxf(ents), { kerf: 0.2, leadType: 'arc', overcut: 0.3 }, mat({ slowStart: { length: 2, speed: 40 }, slowStop: { length: 1, speed: 60 } }), { microJoints: { count: 2, width: 0.3, holes: true }, cooling: { angle: 120, delay: 0.2 } });
  fs.writeFileSync(path.join(ROOT, 'tests', 'jint', 'made-program.nc'), heavy.out.text);
  assert(heavy.out.text.split('\n').length < 40000, 'under the plugin\'s line limit: ' + heavy.out.text.split('\n').length);
});

// ---------- what the laser really gives ----------

// grblHAL in laser mode ($32 = 1), from gcode.c: the laser has no power while
// the motion mode is G0, also standing still after M3, and none with M4 while
// standing still. Returns the beam power (S) during every dwell with the laser on.
function dwellPower(text) {
  let motion = 0, s = 0, spindle = 5, held = 0;
  const out = [];
  for (const raw of text.split('\n')) {
    const l = raw.replace(/\([^)]*\)/g, '');
    const g = /G([0123])(?!\d)/.exec(l), sw = /S([\d.]+)/.exec(l), m = /M([345])(?!\d)/.exec(l);
    const before = motion, s0 = s;
    if (g) motion = +g[1];
    if (sw) s = +sw[1];
    if (spindle !== 5 && (s !== s0 || /[XYZ]/.test(l) || (motion > 0) !== (before > 0))) held = motion > 0 && spindle === 3 ? s : 0;
    if (m) { spindle = +m[1]; held = motion > 0 && spindle === 3 ? s : 0; }
    const d = /G4 P([\d.]+)/.exec(l);
    if (d && spindle !== 5) out.push([+d[1], held]);
  }
  return out;
}

test('pierce: in laser mode the beam has its power during every pierce step and the laser-on delay', () => {
  assert.deepStrictEqual(dwellPower('G0 Z4\nM3 S500\nG4 P1\nG1 Z1 F300\nG4 P2\nM4 S500\nG4 P3'), [[1, 0], [2, 500], [3, 0]], 'the model: no power after G0 or in M4 at a standstill');
  const steps = mat({ thc: false, laserOnDelay: 0.2, pierceStages: [{ height: 4, time: 0.5, power: 40 }, { height: 4, time: 0.3, power: 70 }] });
  for (const mode of ['M3', 'M4']) {
    const one = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat({ thc: false, mode, piercePower: 50 })).out.text;
    assert.deepStrictEqual(dwellPower(one), [[0.8, 500]], mode);
    const t = make(dxf([...SQ(0, 0, 20), ...SQ(40, 0, 20)]), { kerf: 0 }, Object.assign({}, steps, { mode })).out.text;
    const want = [[0.5, 400], [0.3, 700], [0.2, mode === 'M4' ? 800 : 700]];
    assert.deepStrictEqual(dwellPower(t), want.concat(want), mode);
    assert.strictEqual(replay(t).rapidsOn.length, 0);
  }
  // With the plasma plugin the controller pierces: M3 must come in G1.
  const plug = make(dxf(SQ(0, 0, 20)), { kerf: 0 }, mat(), { plugin: true, materialLine: PC.laserLine(MAT, 4, 0.8) }).out.text;
  assert(/^G0 Z4\nG1 F300 M3 S800$/m.test(plug), plug);
});

test('extraction: on before the first move, off at the end; never on the gas output; off by default', () => {
  const x = (g, m) => make(dxf(SQ(0, 0, 20)), { kerf: 0 }, m || mat(), g).out.text;
  assert(!/M[789]\b/.test(x({ gasSwitch: 'P0' })), 'off by default');
  const t = x({ gasSwitch: 'P0', extraction: 'M8' });
  assert(t.indexOf('\nM8\n') > 0 && t.indexOf('\nM8\n') < t.indexOf('G0 Z'), t);
  assert(/M65 P0\nM9\nG0 Z/.test(t), t);
  assert.strictEqual((x({ gasSwitch: 'M7', extraction: 'M8' }).match(/^M9$/gm) || []).length, 1, 'one M9 ends both');
  assert(/M9\nM65 P2\nG0 Z/.test(x({ gasSwitch: 'M7', extraction: 'P2' })));
  const cfg = plain(P.buildInitialConfig({ tool: 'laser', laser: { extraction: 'M8', gas: { O2: 'M8', Air: 'P0' } } }));
  assert.strictEqual(PC.programSetup(cfg, mat({ gas: 'Air' }), { plugin: false }, 'x', 'laser').g.extraction, 'M8');
  assert(/both switched by M8/.test(PC.programSetup(cfg, mat({ gas: 'O2' }), { plugin: false }, 'x', 'laser').error));
  assert.strictEqual(plain(P.buildInitialConfig({ laser: {} })).laser.extraction, 'off');
  for (const bad of ['manual', 'M9', 'P16', 5, null]) assert.strictEqual(plain(P.buildInitialConfig({ laser: { extraction: bad } })).laser.extraction, 'off');
  const plasma = PC.programSetup(cfg, plain(P.buildInitialConfig({})).materials[0], { plugin: true }, 'x', 'plasma');
  assert(!/^M[789]$/m.test(CAM.gcode(CAM.plan(CAM.readDxf(dxf(SQ(0, 0, 50)), {}).els, plasma.plan), plasma.mat, plasma.g).text), 'not in plasma programs');
});

test('1 and 1.5 kW with air: every starting material makes a program that passes the laser check, with and without the plugin', () => {
  for (const sourceKw of [1, 1.5]) {
  const cfg = plain(P.buildInitialConfig({ tool: 'laser', laser: { sourceKw, gas: { Air: 'P0', O2: 'P1', N2: 'P2' }, extraction: 'M8' } }));
  assert(cfg.laserMaterials.filter((m) => m.gas === 'Air').length >= 7);
  const gas = cfg.laser.gas;
  for (const m of cfg.laserMaterials) for (const plugin of [true, false]) {
    const st = PC.programSetup(cfg, m, { plugin, sMax: 1000 }, 'x', 'laser');
    const text = CAM.gcode(CAM.plan(CAM.readDxf(BRACKET, {}).els, st.plan), st.mat, st.g).text;
    const r = plain(P.validateLaser(text, m, { sMax: 1000, laserMode: true, plugin, gas }));
    assert.deepStrictEqual([r.errors, r.warnings], [[], []], m.id + ' plugin ' + plugin);
  }
  }
});


// ---------- 0.5.1 ----------
const Q = Math.tan(Math.PI / 8);
const rect = (x, y, w, h) => LW([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const BASE = { kerf: 1.5, leadIn: 5, leadType: 'arc', gapX: 10, gapY: 10 };
const PM = { power: 100, speed: 2000, pierceHeight: 3, pierceDelay: 0.3, cutHeight: 1.5 };
function cutOut(ents, o = {}, d = {}) {
  const r = CAM.readDxf(dxf(ents, d), {});
  const p = CAM.plan(r.els, Object.assign({}, BASE, o));
  return { r, p, text: CAM.gcode(p, PM, { tool: 'plasma', plugin: true, sMax: 1000 }).text };
}
// The arcs of a program as the controller sees them: a full circle where the
// end is the start, and the ones grblHAL refuses with error 33.
function arcs(text) {
  let x = 0, y = 0;
  const out = { full: 0, bad: 0, n: 0 };
  for (const l of text.split('\n')) {
    const w = {};
    l.replace(/\([^)]*\)/g, '').replace(/([A-Z])(-?[\d.]+)/g, (_, k, v) => { w[k] = +v; });
    if (w.X === undefined) continue;
    if (w.G === 2 || w.G === 3) {
      const r1 = Math.hypot(w.I, w.J), d = Math.abs(r1 - Math.hypot(w.X - x - w.I, w.Y - y - w.J));
      out.n++;
      if (w.X === x && w.Y === y) out.full++;
      if (d > 0.005 && (d > 0.5 || d > 0.001 * r1)) out.bad++;
    }
    x = w.X; y = w.Y;
  }
  return out;
}
// How far the cut goes into material it must leave: every point of every cut
// against every outline, with the parts found by counting outlines around it.
function intrusion(text, polys, kerf) {
  const seg = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
  const holds = (p, q) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) if ((q[i][1] > p[1]) !== (q[j][1] > p[1]) && p[0] < (q[j][0] - q[i][0]) * (p[1] - q[i][1]) / (q[j][1] - q[i][1]) + q[i][0]) c = !c; return c; };
  let worst = 0;
  for (const s of CAM.trace(text).cut) for (let i = 0; i + 1 < s.length; i++) {
    const n = Math.max(1, Math.ceil(Math.hypot(s[i + 1][0] - s[i][0], s[i + 1][1] - s[i][1])));
    for (let k = 0; k < n; k++) {
      const p = [s[i][0] + (s[i + 1][0] - s[i][0]) * k / n, s[i][1] + (s[i + 1][1] - s[i][1]) * k / n];
      let d = Infinity, around = 0;
      for (const q of polys) { if (holds(p, q)) around++; for (let z = 0; z < q.length; z++) d = Math.min(d, seg(p, q[z], q[(z + 1) % q.length])); }
      worst = Math.max(worst, around % 2 ? kerf / 2 + d : kerf / 2 - d);
    }
  }
  return worst;
}

test('rounded corners at 3 to 6 decimals never become a full circle or an arc the controller refuses', () => {
  for (const dec of [3, 4, 5, 6]) for (const kerf of [0, 0.1, 0.4, 1.5]) for (let k = 0; k < 25; k++) {
    const f = (v) => +v.toFixed(dec), a = k * 1.7, r = 3 + k * 0.5;
    const R = (x, y) => [f(x * Math.cos(a) - y * Math.sin(a)), f(x * Math.sin(a) + y * Math.cos(a))];
    const pts = [[40 - r, 20], [r - 40, 20], [-40, 20 - r], [-40, r - 20], [r - 40, -20], [40 - r, -20], [40, r - 20], [40, 20 - r]];
    const poly = LW(pts.map((p, i) => [...R(...p), i % 2 ? f(Q) : 0]));
    const deg = (v) => f((v + a) * 180 / Math.PI), H = Math.PI / 2;
    const loose = [L(...R(r - 40, -20), ...R(40 - r, -20)), L(...R(40, r - 20), ...R(40, 20 - r)), L(...R(40 - r, 20), ...R(r - 40, 20)), L(...R(-40, 20 - r), ...R(-40, r - 20)),
      A(...R(40 - r, 20 - r), r, deg(0), deg(H)), A(...R(r - 40, 20 - r), r, deg(H), deg(2 * H)), A(...R(r - 40, r - 20), r, deg(2 * H), deg(3 * H)), A(...R(40 - r, r - 20), r, deg(3 * H), deg(4 * H))];
    for (const e of [[poly], loose]) {
      const m = cutOut(e, { kerf }), got = arcs(m.text);
      assert.deepStrictEqual([got.full, got.bad, m.p.cuts.length, m.p.cuts[0].closed], [0, 0, 1, true], dec + ' decimals, kerf ' + kerf + ', ' + k + '\n' + m.text);
      assert(got.n >= 4, 'the corners are still arcs');
      for (const el of m.p.cuts[0].path) assert(CAM.lenOf(el) > 5e-4, 'no joint of less than a micron in the path');
    }
  }
});

test('the writer: hardly bent arcs go out as lines, big ones in two halves, uneven ones are fitted', () => {
  const one = (e) => CAM.gcode({ cuts: [{ path: [e], lead: [], out: [], closed: false, pierce: [e.x1, e.y1] }] }, PM, { tool: 'plasma', plugin: true }).text;
  const arc = (r, a, b, ccw) => ({ t: 'A', cx: 0, cy: 0, r, x1: r * Math.cos(a), y1: r * Math.sin(a), x2: r * Math.cos(b), y2: r * Math.sin(b), ccw });
  assert.strictEqual(arcs(one(arc(0.75, 0, 1e-5, true))).n, 0, 'nothing to cut');
  assert(/G1 X0\.75 Y0\.0075/.test(one(arc(0.75, 0, 0.01, true))), one(arc(0.75, 0, 0.01, true)));
  const full = arcs(one(arc(10, 0, 2 * Math.PI, true)));
  assert.deepStrictEqual([full.n, full.full], [2, 0], 'a circle in two halves');
  const off = arc(5, 0, 2, true); off.x2 += 0.05;
  assert.strictEqual(arcs(one(off)).bad, 0);
});

test('gaps within the joining distance close without a bad arc or a lost shape', () => {
  for (const g of [0.001, 0.01, 0.02, 0.04]) for (const kerf of [0, 0.2, 1.5]) {
    const box = [L(50, 5, 50, 50), L(50, 50, 0, 50)];
    for (const e of [[L(0, 0, 45 - g, 0), A(45, 5, 5, 270, 0), ...box, L(0, 50, 0, 0)], [L(0, g, 45, g), A(45, 5, 5, 270, 0), ...box, L(0, 50, 0, g)],
      [A(50, 50, 10, 0, 180), A(50, 50 + g, 10, 180, 0)], [A(50, 50, 10, 0, 359.9)]]) {
      const m = cutOut(e, { kerf }), got = arcs(m.text);
      assert.deepStrictEqual([got.full, got.bad, m.p.cuts.length, m.p.cuts[0].closed], [0, 0, 1, true], g + ' ' + kerf + '\n' + m.text);
      assert(!m.p.warnings.some((w) => /cleanly/.test(w)), m.p.warnings.join());
    }
  }
  const n = 400, dots = cutOut([LW(Array.from({ length: n }, (_, i) => [Math.cos(i / n * 2 * Math.PI), Math.sin(i / n * 2 * Math.PI)]))], { kerf: 0 });
  assert.strictEqual(dots.p.cuts.length, 1, 'lines shorter than the joining distance are one outline');
});

test('lead-ins never pierce or cut into another part, its copy, or the part itself', () => {
  const polysOf = (m, o) => { const own = CAM.chain(m.r.els, 0.05).map((c) => CAM.flatten(c.els, 0.01)), out = [], b = m.p.box, nx = o.copiesX || 1, ny = o.copiesY || 1, W = (b.x1 - b.x0 + o.gapX) / nx, H = (b.y1 - b.y0 + o.gapY) / ny; for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (const q of own) out.push(q.map((v) => [v[0] + i * W, v[1] + j * H])); return out; };
  const U = LW([[0, 0], [46, 0], [46, 90], [25, 90], [25, 6], [20, 6], [20, 102], [0, 90]]);
  const cases = [[[rect(0, 0, 50, 50)], { copiesX: 3, copiesY: 3, gapX: 5, gapY: 5 }], [[rect(0, 0, 100, 40)], { copiesX: 2, copiesY: 2, gapX: 5, gapY: 5 }], [[rect(0, 0, 20, 50), rect(25, 0, 20, 50)], {}], [[U], {}],
    [[rect(0, 0, 100, 100), rect(30, 30, 40, 40), rect(36, 36, 28, 28)], {}], [[C(20, 20, 20), C(64, 20, 20)], { copiesX: 2, copiesY: 2, gapX: 4, gapY: 4 }]];
  for (const [e, extra] of cases) for (const leadType of ['arc', 'line']) for (const kerf of [0, 0.2, 1.5]) {
    const o = Object.assign({}, BASE, extra, { leadType, kerf, leadOut: 2, origin: 'drawing' });
    const m = cutOut(e, o), deep = intrusion(m.text, polysOf(m, o), kerf);
    assert(deep < 0.06, JSON.stringify([e.length, extra, leadType, kerf, deep, m.p.warnings]));
    assert(!m.p.warnings.some((w) => /goes into the other part/.test(w)), m.p.warnings.join());
  }
  // Room all around: the full lead-in, where it always was.
  for (const kerf of [0, 0.1, 1.5]) for (const leadType of ['arc', 'line']) {
    const c = cutOut([rect(0, 0, 50, 40)], { kerf, leadType }).p.cuts[0];
    near(CAM.pathLength(c.lead), leadType === 'arc' ? 5 * Math.PI / 2 : 5, 1e-6, 'lead');
    near(c.lead[0].y2, 40 + kerf / 2, 1e-6, 'starts at the middle of the long side');
  }
  // Small holes keep the lead-in they have room for.
  for (const kerf of [0, 0.3, 1.5, 2]) for (const leadType of ['arc', 'line']) for (const r of kerf < 1 ? [1, 1.5, 2, 2.5, 3, 4, 7] : [2, 2.5, 3, 4, 7]) {
    const m = cutOut([rect(0, 0, 60, 60), C(30, 30, r)], { kerf, leadType }), hole = m.p.cuts[0], room = 2 * (r - kerf / 2);
    const want = Math.min(5, room * (leadType === 'arc' ? 0.25 : 0.4));
    near(CAM.pathLength(hole.lead), want * (leadType === 'arc' ? Math.PI / 2 : 1), 0.03, 'hole ' + r + ' kerf ' + kerf + ' ' + leadType);
    assert(!m.p.warnings.some((w) => /no room/.test(w)), m.p.warnings.join());
  }
  // The pierce makes a wider hole than the cut: a whole kerf from a neighbour.
  for (const c of cutOut([rect(0, 0, 50, 20), rect(0, 27.5, 50, 20)], { kerf: 2, leadType: 'line', origin: 'drawing' }).p.cuts) assert(c.pierce[1] < -1.9 || c.pierce[1] > 49.4 || c.pierce[0] < -1.9 || c.pierce[0] > 51.9 || (c.pierce[1] > 21.9 && c.pierce[1] < 25.6), c.pierce.join());
  // Half a millimetre apart, without kerf: no lead-in that starts in the neighbour.
  for (const leadType of ['arc', 'line']) {
    const o = Object.assign({}, BASE, { kerf: 0, leadIn: 2, leadType, origin: 'drawing' }), m = cutOut([rect(0, 0, 50, 20), rect(0, 20.5, 50, 20)], o);
    assert(intrusion(m.text, polysOf(m, o), 0) < 0.06, 'close neighbours, ' + leadType);
  }
  // A lead-out beside a neighbour is shortened or left out.
  const stack = { leadType: 'none', leadOut: 5, kerf: 1.5, gapX: 3, gapY: 3, copiesY: 3, origin: 'drawing' }, st = cutOut([rect(0, 0, 50, 20)], stack);
  assert(intrusion(st.text, polysOf(st, stack), 1.5) < 0.06, 'lead-out');
  const none = cutOut([rect(0, 0, 50, 50)], { copiesX: 3, copiesY: 3, gapX: 1.6, gapY: 1.6 });
  assert(none.p.cuts.some((c) => !c.lead.length) && none.p.warnings.some((w) => /no room for a lead-in/.test(w)), none.p.warnings.join());
});

test('lines drawn twice are cut once; parts that touch are kept, with a warning', () => {
  const closed = (m) => plain(m.p.cuts.map((c) => [c.closed, Math.round(c.length * 10) / 10]));
  const sq = closed(cutOut(SQ(0, 0, 50)));
  for (const e of [[...SQ(0, 0, 50), L(0, 0, 50, 0)], [L(0, 0, 50, 0), ...SQ(0, 0, 50)], [...SQ(0, 0, 50), L(50, 0, 0, 0)], [...SQ(0, 0, 50), ...SQ(0, 0, 50)], SQ(0, 0, 50).flatMap((l) => [l, l, l]), [...SQ(0, 0, 50), rect(0, 0, 50, 50)]]) {
    const m = cutOut(e);
    assert.deepStrictEqual(closed(m), sq);
    assert(m.p.warnings.some((w) => /drawn twice/.test(w)), m.p.warnings.join());
  }
  assert.strictEqual(cutOut([...SQ(0, 0, 100), C(50, 50, 10), C(50, 50, 10)]).p.cuts.length, 2);
  for (const e of [[...SQ(0, 0, 50), ...SQ(50, 0, 50)], [...SQ(0, 0, 50), ...SQ(50, 50, 50)], [...SQ(50, 50, 50), ...SQ(0, 0, 50)]]) {
    const m = cutOut(e);
    assert.deepStrictEqual(closed(m), [...sq, ...sq]);
    assert(m.p.warnings.some((w) => /More than two lines meet .*X50 Y/.test(w)) && m.p.warnings.some((w) => /goes into the other part/.test(w)), m.p.warnings.join());
  }
  assert.strictEqual(cutOut(Array.from({ length: 9 }, (_, i) => SQ(i % 3 * 20, Math.floor(i / 3) * 20, 20)).flat()).p.cuts.filter((c) => c.closed).length, 9);
  // A loose line at a corner does not cost the part, and a divider drawn
  // twice is still cut once.
  const tail = cutOut([L(-20, -20, 0, 0), ...SQ(0, 0, 50)]);
  assert.deepStrictEqual(closed(tail).filter((c) => c[0]), sq);
  assert.strictEqual(tail.p.cuts.length, 2);
  assert.strictEqual(cutOut([L(10, 10, 40, 10), L(40, 10, 10, 10)]).p.cuts.length, 1);
  assert.strictEqual(cutOut([...SQ(0, 0, 50), ...SQ(60, 0, 50)]).p.warnings.length, 0);
});

test('blocks: uneven scale, mirrored inserts, arrays and layer 0', () => {
  const block = (...e) => [['0', 'BLOCK', '8', '0', '2', 'B', '70', 0, '10', 0, '20', 0], ...e, ['0', 'ENDBLK']];
  const ins = (x, ...more) => ['0', 'INSERT', '8', 'MARK', '2', 'B', '10', x, '20', 0, ...more];
  const els = (i, b, o) => CAM.readDxf(dxf([i], { blocks: b }), o || {});
  const box = (r) => { const p = CAM.flatten(r.els, 0.01); return [Math.min(...p.map((v) => v[0])), Math.max(...p.map((v) => v[0])), Math.min(...p.map((v) => v[1])), Math.max(...p.map((v) => v[1]))].map((v) => Math.round(v * 100) / 100 + 0); };
  const tri = block(L(0, 0, 30, 0, '0'), L(30, 0, 0, 10, '0'), L(0, 10, 0, 0, '0'));
  assert.deepStrictEqual(box(els(ins(100), tri)), [100, 130, 0, 10]);
  assert.deepStrictEqual(box(els(ins(-100, '230', -1), tri)), [70, 100, 0, 10]);
  const ring = block(C(0, 0, 10, '0'));
  const wide = els(ins(0, '41', 2, '42', 1), ring);
  assert.deepStrictEqual(box(wide), [-20, 20, -10, 10]);
  for (const e of wide.els) assert(e.t === 'L' && Math.abs(Math.hypot(e.x1 / 20, e.y1 / 10) - 1) < 1e-6);
  assert.strictEqual(els(ins(0, '41', -2, '42', 2), ring).els[0].t, 'A', 'evenly scaled circles stay arcs');
  assert.deepStrictEqual(box(els(ins(0, '70', 3, '71', 2, '44', 50, '45', 25), tri)), [0, 130, 0, 35]);
  assert.strictEqual(els(ins(0, '70', 3, '71', 2, '44', 50, '45', 25), tri).els.length, 18);
  assert.deepStrictEqual(plain(els(ins(0), tri).layers), { MARK: 3 });
  assert.strictEqual(els(ins(0), tri, { skipLayers: { MARK: true } }).els.length, 0);
  assert.deepStrictEqual(plain(els(ins(0), block(C(0, 0, 5, 'HOLES'))).layers), { HOLES: 2 }, 'a named layer stays');
});

test('paper space is left out, and curves keep their tolerance in inch drawings', () => {
  const border = LW([[0, 0], [420, 0], [420, 297], [0, 297]]); border.splice(2, 0, '67', 1);
  const m = cutOut([...SQ(10, 10, 50), border]);
  assert.strictEqual(m.p.cuts.length, 1);
  assert(m.r.warnings.some((w) => /1 shape on a paper-space layout/.test(w)));
  const E = (a, b, n) => ['0', 'ELLIPSE', '8', '0', '10', 0, '20', 0, '11', a, '21', 0, '40', b / a, '41', 0, '42', n || 2 * Math.PI];
  for (const [units, a, b] of [[4, 127, 63.5], [1, 5, 2.5]]) {
    const r = CAM.readDxf(dxf([E(a, b)], { units }), {}), s = units === 1 ? 25.4 : 1;
    for (const e of r.els) assert((1 - Math.hypot((e.x1 + e.x2) / 2 / (a * s), (e.y1 + e.y2) / 2 / (b * s))) * b * s < 0.011, 'units ' + units);
  }
  const q = CAM.readDxf(dxf([[...E(20, 10, Math.PI / 2), '230', -1]]), {});
  assert(q.els.every((e) => e.y2 <= 1e-9), 'a mirrored ellipse runs the other way');
});

test('program setup: an unread controller is not a missing plugin; focus and pressure need their own output', () => {
  const cfg = plain(P.buildInitialConfig({}));
  const unread = PC.parseFirmware(null, 'plasma');
  assert(!PC.programSetup(cfg, cfg.materials[0], unread, 'x', 'plasma').error);
  assert(/does not have it/.test(PC.programSetup(cfg, cfg.materials[0], PC.parseFirmware({ settings: { 30: '1000' } }, 'plasma'), 'x', 'plasma').error));
  cfg.laser.autofocus.method = 'analog'; cfg.laser.autofocus.port = 1;
  cfg.laser.pressureOut.method = 'analog'; cfg.laser.pressureOut.port = 1;
  assert(/both set on analog output 1/.test(PC.programSetup(cfg, cfg.laserMaterials[0], unread, 'x', 'laser').error));
  cfg.laser.pressureOut.port = 2;
  assert(!PC.programSetup(cfg, cfg.laserMaterials[0], unread, 'x', 'laser').error);
});

// ---------- 0.5.2 ----------

function table(layers) { return ['0', 'SECTION', '2', 'TABLES', '0', 'TABLE', '2', 'LAYER', ...layers.flatMap(([n, color, flags]) => ['0', 'LAYER', '2', n, '70', flags, '62', color]), '0', 'ENDTAB', '0', 'ENDSEC', ''].join('\n'); }

test('layers that are off or frozen in the drawing are named; hidden shapes are not cut', () => {
  const text = table([['CUT', 7, 0], ['OFF', -7, 0], ['ICE', 7, 1], ['LOCK', 7, 4]]) + dxf([...SQ(0, 0, 50), C(10, 10, 3, 'OFF'), C(30, 30, 3, 'ICE'), C(40, 40, 3, 'LOCK')]);
  assert.deepStrictEqual(Object.keys(CAM.readDxf(text, {}).hidden).sort(), ['ICE', 'OFF']);
  assert.deepStrictEqual(Object.keys(CAM.readDxf(dxf(SQ(0, 0, 5)), {}).hidden), [], 'no layer table');
  const h = CAM.readDxf(dxf([...SQ(0, 0, 50), [...C(10, 10, 3), '60', 1], [...C(30, 30, 3), '60', 0]]), {});
  assert.strictEqual(h.els.length, 6);
  assert(h.warnings.some((w) => /1 shape is hidden/.test(w)));
});

test('laser time follows the slow start, slow stop and slow holes', () => {
  const g = { sMax: 1000, plugin: false, gasSwitch: 'manual', microJoints: { count: 0, width: 0 }, cooling: { angle: 0, delay: 0 }, retract: 5 };
  const mat = { power: 100, speed: 1200, pierceHeight: 3, pierceDelay: 0, cutHeight: 1, mode: 'M4', gas: 'Air' };
  const run = (m, gg) => CAM.gcode(CAM.plan(SQ(0, 0, 50).map((e) => ({ t: 'L', x1: +e[5], y1: +e[7], x2: +e[9], y2: +e[11] })), { kerf: 0, leadIn: 0, leadType: 'none' }), { ...mat, ...m }, { ...g, ...gg });
  near(run({}).stats.time, 10, 1e-6, '200 mm at 1200 mm/min');
  near(run({ slowStart: { length: 20, speed: 50 } }).stats.time, 11, 1e-6, 'the first 20 mm at half speed');
  near(run({ slowStart: { length: 20, speed: 50 }, slowStop: { length: 20, speed: 25 } }).stats.time, 14, 1e-6);
  near(run({ extraBlow: 9 }, { cooling: { angle: 120, delay: 2 } }).stats.time, 10, 1e-6, 'the beam is off while gas blows and corners cool');
  assert(!/F0(\s|$)/m.test(run({ speed: 10, slowStart: { length: 20, speed: 1 } }).text), 'never F0');
});

console.log('\n' + passed + ' tests passed' + (process.exitCode ? ', some failed' : ''));

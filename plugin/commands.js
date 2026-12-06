/*
 * Plasma & Laser Control for ncSender: the part that runs inside ncSender.
 *
 * ES5 only: ncSender runs this file in its own JavaScript engine.
 * No logging through pluginContext.log: it has crashed the packaged app.
 *
 * What it does:
 * - checks every program as it loads, for the plasma torch or the laser,
 *   whichever the window has chosen (torch or beam on/off, cutter
 *   compensation, material lines ncSender would upper-case, power and speed
 *   against the material), and leaves the program itself unchanged;
 * - counts pierces and arc-on time (plasma) or beam-on time (laser) when a
 *   job ends, for the consumables;
 * - answers the Plasma & Laser Control window (onRequest).
 * It never moves the machine, never fires the torch or the laser and never
 * starts a job.
 */

var PC_VERSION = '0.2.0';
var STORAGE_VERSION = 1;
var HISTORY_MAX = 20;
var DRY_RUN_HEADER = '(Plasma & Laser Control dry run: torch and laser commands removed)';
// Dry-run copies made by version 0.1.0 start with this line.
var DRY_RUN_HEADER_OLD = '(Plasma Control dry run: torch commands removed)';

var CONSUMABLE_KEYS = ['electrode', 'nozzle', 'laser'];
var CONSUMABLE_NAMES = { electrode: 'Electrode', nozzle: 'Nozzle', laser: 'Laser source' };
var CONSUMABLE_TOOL = { electrode: 'plasma', nozzle: 'plasma', laser: 'laser' };
var DEFAULT_LIMITS = { electrode: { pierces: 400, arcMin: 90 }, nozzle: { pierces: 400, arcMin: 90 }, laser: { pierces: 0, arcMin: 0 } };
var AIR_CODES = ['M8', 'M7', 'none'];

// Starting points for a 45-50 A air plasma on mild steel. Every cutter has
// its own cut chart; the window says so next to these numbers.
var DEFAULT_MATERIALS = [
  { id: 'ms-3', group: 'Mild steel', thickness: 3, amps: 45, pierceHeight: 3.8, pierceDelay: 0.4, cutHeight: 1.5, feed: 2500, kerf: 1.5, cutVolts: null, thc: true },
  { id: 'ms-6', group: 'Mild steel', thickness: 6, amps: 45, pierceHeight: 3.8, pierceDelay: 0.6, cutHeight: 1.5, feed: 1300, kerf: 1.6, cutVolts: null, thc: true },
  { id: 'ms-8', group: 'Mild steel', thickness: 8, amps: 50, pierceHeight: 3.8, pierceDelay: 0.8, cutHeight: 1.5, feed: 900, kerf: 1.7, cutVolts: null, thc: true },
  { id: 'ms-10', group: 'Mild steel', thickness: 10, amps: 50, pierceHeight: 4.5, pierceDelay: 1.0, cutHeight: 1.5, feed: 650, kerf: 1.8, cutVolts: null, thc: true },
  { id: 'ms-12', group: 'Mild steel', thickness: 12, amps: 50, pierceHeight: 4.5, pierceDelay: 1.2, cutHeight: 1.5, feed: 500, kerf: 1.9, cutVolts: null, thc: true }
];

// Starting points for a 10 W diode laser. Laser sources differ a lot (a CO2
// tube cuts many times faster); the window says so next to these numbers.
// power is a share of $30, the controller's highest S. focusOffset moves the
// focus below the surface (negative) or above it.
var DEFAULT_LASER_MATERIALS = [
  { id: 'ply-3', group: 'Plywood', thickness: 3, power: 100, speed: 300, passes: 2, airAssist: true, focusOffset: -1, mode: 'M4' },
  { id: 'mdf-3', group: 'MDF', thickness: 3, power: 100, speed: 250, passes: 2, airAssist: true, focusOffset: -1, mode: 'M4' },
  { id: 'card-2', group: 'Cardboard', thickness: 2, power: 70, speed: 900, passes: 1, airAssist: true, focusOffset: 0, mode: 'M4' },
  { id: 'eng-wood', group: 'Wood engraving', thickness: 0, power: 30, speed: 3000, passes: 1, airAssist: false, focusOffset: 0, mode: 'M4' }
];

var CFG = null;

// ---------- settings ----------

function num(v, def, min, max) {
  var n = (typeof v === 'number') ? v : (typeof v === 'string' && v !== '' ? Number(v) : NaN);
  if (!isFinite(n)) return def;
  if (min !== undefined && n < min) return def;
  if (max !== undefined && n > max) return def;
  return n;
}

function text(v, def, maxLen) {
  if (typeof v !== 'string') return def;
  var s = v.replace(/[\u0000-\u001f]/g, ' ').replace(/^\s+|\s+$/g, '');
  return s.length > maxLen ? s.substring(0, maxLen) : s;
}

function copyMaterial(m) {
  var out = {};
  for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) out[k] = m[k];
  return out;
}

function sanitizeMaterial(m, i) {
  if (!m || typeof m !== 'object') return null;
  var feed = num(m.feed, NaN, 1, 50000);
  var ph = num(m.pierceHeight, NaN, 0.1, 50);
  var pd = num(m.pierceDelay, NaN, 0, 30);
  var ch = num(m.cutHeight, NaN, 0.1, 50);
  if (!isFinite(feed) || !isFinite(ph) || !isFinite(pd) || !isFinite(ch)) return null;
  var id = text(m.id, '', 40);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) id = 'm-' + i;
  var volts = num(m.cutVolts, null, 1, 400);
  return {
    id: id,
    group: text(m.group, 'Material', 40) || 'Material',
    thickness: num(m.thickness, 0, 0, 200),
    amps: num(m.amps, 0, 0, 400),
    pierceHeight: ph,
    pierceDelay: pd,
    cutHeight: ch,
    feed: feed,
    kerf: num(m.kerf, 0, 0, 20),
    cutVolts: volts,
    thc: m.thc !== false
  };
}

function sanitizeLaserMaterial(m, i) {
  if (!m || typeof m !== 'object') return null;
  var power = num(m.power, NaN, 0.1, 100);
  var speed = num(m.speed, NaN, 1, 100000);
  if (!isFinite(power) || !isFinite(speed)) return null;
  var id = text(m.id, '', 40);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) id = 'l-' + i;
  return {
    id: id,
    group: text(m.group, 'Material', 40) || 'Material',
    thickness: num(m.thickness, 0, 0, 200),
    power: power,
    speed: speed,
    passes: Math.round(num(m.passes, 1, 1, 50)),
    airAssist: m.airAssist !== false,
    focusOffset: num(m.focusOffset, 0, -50, 50),
    mode: m.mode === 'M3' ? 'M3' : 'M4'
  };
}

function sanitizeMaterials(list, clean) {
  if (Object.prototype.toString.call(list) !== '[object Array]') return null;
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length && out.length < 200; i++) {
    var m = (clean || sanitizeMaterial)(list[i], i);
    if (!m) continue;
    while (seen[m.id]) m.id = m.id + 'x';
    seen[m.id] = true;
    out.push(m);
  }
  return out.length ? out : null;
}

var buildInitialConfig = function (raw) {
  if (!raw || typeof raw !== 'object') raw = {};
  var mats = sanitizeMaterials(raw.materials);
  if (!mats) {
    mats = [];
    for (var i = 0; i < DEFAULT_MATERIALS.length; i++) mats.push(copyMaterial(DEFAULT_MATERIALS[i]));
  }
  var selected = text(raw.selectedMaterialId, '', 40);
  var found = false;
  for (var j = 0; j < mats.length; j++) if (mats[j].id === selected) found = true;
  if (!found) selected = mats.length ? mats[0].id : '';
  var probe = raw.probe && typeof raw.probe === 'object' ? raw.probe : {};
  var lmats = sanitizeMaterials(raw.laserMaterials, sanitizeLaserMaterial);
  if (!lmats) {
    lmats = [];
    for (var li = 0; li < DEFAULT_LASER_MATERIALS.length; li++) lmats.push(copyMaterial(DEFAULT_LASER_MATERIALS[li]));
  }
  var lsel = text(raw.selectedLaserId, '', 40);
  var lfound = false;
  for (var lj = 0; lj < lmats.length; lj++) if (lmats[lj].id === lsel) lfound = true;
  if (!lfound) lsel = lmats.length ? lmats[0].id : '';
  var laser = raw.laser && typeof raw.laser === 'object' ? raw.laser : {};
  var cfg = {
    tool: raw.tool === 'laser' ? 'laser' : 'plasma',
    machineName: text(raw.machineName, '', 80),
    cutterName: text(raw.cutterName, '', 60),
    thcName: text(raw.thcName, '', 60),
    laserName: text(raw.laserName, '', 60),
    materials: mats,
    selectedMaterialId: selected,
    laserMaterials: lmats,
    selectedLaserId: lsel,
    laser: {
      focusZ: num(laser.focusZ, 2, 0, 100),
      plateThickness: num(laser.plateThickness, 0, 0, 50),
      airAssist: AIR_CODES.indexOf(laser.airAssist) >= 0 ? laser.airAssist : 'M8'
    },
    checkOnLoad: raw.checkOnLoad !== false,
    noticeOnLoad: raw.noticeOnLoad === true,
    probe: {
      feed: num(probe.feed, 300, 10, 3000),
      distance: num(probe.distance, 50, 1, 300),
      switchOffset: num(probe.switchOffset, 0, 0, 20),
      retract: num(probe.retract, 10, 1, 100)
    }
  };
  // ncSender calls this once with the saved settings when it loads the
  // plugin; onSettingsApplied follows later, from a queue.
  CFG = cfg;
  return cfg;
};

function selectedLaserMaterial(cfg) {
  if (!cfg || !cfg.laserMaterials) return null;
  for (var i = 0; i < cfg.laserMaterials.length; i++) if (cfg.laserMaterials[i].id === cfg.selectedLaserId) return cfg.laserMaterials[i];
  return null;
}

function selectedMaterial(cfg) {
  if (!cfg || !cfg.materials) return null;
  for (var i = 0; i < cfg.materials.length; i++) if (cfg.materials[i].id === cfg.selectedMaterialId) return cfg.materials[i];
  return null;
}

function findMaterial(cfg, id) {
  if (!cfg || !cfg.materials) return null;
  for (var i = 0; i < cfg.materials.length; i++) if (cfg.materials[i].id === id) return cfg.materials[i];
  return null;
}

function findLaserMaterial(cfg, id) {
  if (!cfg || !cfg.laserMaterials) return null;
  for (var i = 0; i < cfg.laserMaterials.length; i++) if (cfg.laserMaterials[i].id === id) return cfg.laserMaterials[i];
  return null;
}

// ---------- material line for grblHAL ----------

function fmt(n) {
  var s = (Math.round(n * 1000) / 1000).toFixed(3);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

function materialName(m) {
  var name = m.group + (m.thickness ? ' ' + fmt(m.thickness) + ' mm' : '');
  name = name.replace(/[^A-Za-z0-9 ._\/-]/g, '').replace(/\s+/g, ' ');
  return name.substring(0, 40);
}

// grblHAL's plasma plugin reads a LinuxCNC temporary material from a comment
// "(o=0,ph=..,pd=..,ch=..,fr=..)". It only knows a lower-case "o=", and
// ncSender upper-cases every line it sends unless the line holds a "[". The
// name is written in square brackets so the line goes out as written.
function materialLine(m) {
  var parts = ['o=0', 'ph=' + fmt(m.pierceHeight), 'pd=' + fmt(m.pierceDelay), 'ch=' + fmt(m.cutHeight), 'fr=' + fmt(m.feed)];
  if (m.kerf > 0) parts.push('kw=' + fmt(m.kerf));
  if (m.cutVolts) parts.push('cv=' + fmt(m.cutVolts));
  if (m.amps > 0) parts.push('ca=' + fmt(m.amps));
  parts.push('th=' + (m.thc ? '1' : '0'));
  parts.push('na=[' + materialName(m) + ']');
  return '(' + parts.join(',') + ')';
}

// ---------- program reading ----------
//
// ncSender stops a plugin call that allocates more than 100 MB in total, and
// a call here holds the lock every command waits on. So the program is read
// in place, line by line, with one reused record per line. Measured in Jint
// at its 100 MB limit: about 360 bytes a line for ordinary programs and up to
// 1.6 KB for long arc lines, so 40,000 lines stay well inside it (about 2 s).
// Longer programs are not read.

var MAX_SCAN_CHARS = 4000000;
var MAX_SCAN_LINES = 40000;

function newMachine() {
  return { x: 0, y: 0, z: 0, motion: 0, abs: true, inch: false, feed: 0, torch: false, s: 0, mist: false, flood: false };
}

function newEvent() {
  return { line: 0, torchOn: false, torchOff: false, programEnd: false, moved: false, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, i: 0, j: 0, hasIJ: false, zWord: false,
    comp: false, m3: false, m4: false, m6: false, m190: false, auxOn: false, materialComment: false, bracket: false, sWord: false };
}

// Reads every line (or up to `last`), keeping a modal state, and calls
// visit(st, ev) after each one. Returns false when the program is too large.
// Each line is taken out once and walked with small indexes, numbers are read
// with parseFloat and G and M codes compared as whole tenths: in Jint every
// larger number is a new object, and that is what fills the 100 MB.
function scanProgram(content, last, visit) {
  if (content.length > MAX_SCAN_CHARS) return false;
  var count = 1, q = -1;
  while ((q = content.indexOf('\n', q + 1)) >= 0) if (++count > MAX_SCAN_LINES) return false;
  var st = newMachine();
  var ev = newEvent();
  var len = content.length;
  var pos = 0;
  var lineNo = 0;
  while (pos <= len) {
    var end = content.indexOf('\n', pos);
    if (end < 0) end = len;
    lineNo++;
    if (last > 0 && lineNo > last) break;
    if (lineNo > MAX_SCAN_LINES) return false;
    var line = content.substring(pos, end);
    pos = end + 1;
    ev.line = lineNo; ev.torchOn = false; ev.torchOff = false; ev.programEnd = false; ev.moved = false; ev.hasIJ = false; ev.zWord = false;
    ev.i = 0; ev.j = 0; ev.comp = false; ev.m3 = false; ev.m4 = false; ev.m6 = false; ev.m190 = false; ev.auxOn = false; ev.materialComment = false; ev.sWord = false;
    ev.bracket = line.indexOf('[') >= 0;
    var wx = 0, wy = 0, wz = 0, hx = false, hy = false, hz = false, axis = false, nonModal = false;
    var newMotion = -1, newAbs = st.abs, newInch = st.inch;
    var n = line.length;
    var k = 0;
    while (k < n) {
      var c = line.charCodeAt(k);
      if (c === 40) { // (
        var close = line.indexOf(')', k + 1);
        if (close < 0) close = n;
        if (/^\s*[oO]\s*=\s*[0-3]/.test(line.substring(k + 1, close))) ev.materialComment = true;
        k = close + 1;
        continue;
      }
      if (c === 59) break; // ;
      if (c >= 97 && c <= 122) c -= 32;
      if (c < 65 || c > 90) { k++; continue; }
      var p = k + 1;
      while (p < n && line.charCodeAt(p) === 32) p++;
      var s0 = p;
      var ch = line.charCodeAt(p);
      if (ch === 45 || ch === 43) p++;
      while (p < n) {
        ch = line.charCodeAt(p);
        if ((ch >= 48 && ch <= 57) || ch === 46) p++; else break;
      }
      k = p;
      if (p === s0) continue;
      var val = parseFloat(line.substring(s0, p));
      if (val !== val) continue;
      if (c === 71 || c === 77) {
        var t = Math.round(val * 10);
        if (c === 71) { // G, in tenths
          if (t === 0 || t === 10 || t === 20 || t === 30) newMotion = t / 10;
          else if (t === 900) newAbs = true;
          else if (t === 910) newAbs = false;
          else if (t === 200) newInch = true;
          else if (t === 210) newInch = false;
          else if (t >= 410 && t < 430) ev.comp = true;
          else if (t === 100 || t === 280 || t === 300 || t === 530 || t === 920 || (t >= 380 && t < 390)) nonModal = true;
        } else { // M
          if (t === 30 || t === 40) { ev.torchOn = true; if (t === 40) ev.m4 = true; else ev.m3 = true; }
          else if (t === 50) ev.torchOff = true;
          else if (t === 20 || t === 300) ev.programEnd = true;
          else if (t === 60) ev.m6 = true;
          else if (t === 1900) ev.m190 = true;
          else if (t === 620 || t === 640) ev.auxOn = true;
          else if (t === 70) st.mist = true;
          else if (t === 80) st.flood = true;
          else if (t === 90) { st.mist = false; st.flood = false; }
        }
      } else if (c === 70) st.feed = val;
      else if (c === 83) { st.s = val; ev.sWord = true; }
      else if (c === 88) { wx = val; hx = true; axis = true; }
      else if (c === 89) { wy = val; hy = true; axis = true; }
      else if (c === 90) { wz = val; hz = true; axis = true; ev.zWord = true; }
      else if (c === 73) { ev.i = val; ev.hasIJ = true; }
      else if (c === 74) { ev.j = val; ev.hasIJ = true; }
    }
    if (newMotion >= 0) st.motion = newMotion;
    st.abs = newAbs;
    st.inch = newInch;
    if (ev.torchOn) st.torch = true;
    if (ev.torchOff) st.torch = false;
    if (axis && !nonModal) {
      var tx = hx ? (st.abs ? wx : st.x + wx) : st.x;
      var ty = hy ? (st.abs ? wy : st.y + wy) : st.y;
      var tz = hz ? (st.abs ? wz : st.z + wz) : st.z;
      ev.moved = true;
      ev.fx = st.x; ev.fy = st.y; ev.fz = st.z;
      ev.tx = tx; ev.ty = ty; ev.tz = tz;
      st.x = tx; st.y = ty; st.z = tz;
    }
    if (ev.programEnd) { st.torch = false; st.mist = false; st.flood = false; }
    visit(st, ev);
  }
  return true;
}

function moveLength(motion, ev) {
  var dx = ev.tx - ev.fx;
  var dy = ev.ty - ev.fy;
  if ((motion === 2 || motion === 3) && ev.hasIJ) {
    var cx = ev.fx + ev.i;
    var cy = ev.fy + ev.j;
    var r = Math.sqrt(ev.i * ev.i + ev.j * ev.j);
    var a0 = Math.atan2(ev.fy - cy, ev.fx - cx);
    var a1 = Math.atan2(ev.ty - cy, ev.tx - cx);
    var sweep = a1 - a0;
    if (motion === 2) { while (sweep >= 0) sweep -= 2 * Math.PI; }
    else { while (sweep <= 0) sweep += 2 * Math.PI; }
    return Math.abs(sweep) * r;
  }
  return Math.sqrt(dx * dx + dy * dy);
}

function isDryRunCopy(content) {
  if (typeof content !== 'string') return false;
  var head = content.substring(0, DRY_RUN_HEADER.length + 4);
  return head.indexOf(DRY_RUN_HEADER) >= 0 || head.indexOf(DRY_RUN_HEADER_OLD) >= 0;
}

// The first few line numbers of a finding, and how many there are.
function newHits() { return { lines: [], count: 0 }; }
function hit(h, line) { h.count++; if (h.lines.length < 5) h.lines.push(line); }
function lineNumbers(h) {
  var shown = h.lines.join(', ');
  return h.count > h.lines.length ? shown + ' and ' + (h.count - h.lines.length) + ' more' : shown;
}

// ---------- program check ----------

function validateProgram(content, material) {
  var report = { ok: true, errors: [], warnings: [], info: [], stats: { lines: 0, pierces: 0, cutLengthMm: 0, units: 'mm', cutFeed: null }, dryRunCopy: false };
  if (typeof content !== 'string' || !/\S/.test(content)) {
    report.ok = false;
    report.errors.push('The program is empty.');
    return report;
  }
  report.dryRunCopy = isDryRunCopy(content);
  var comp = newHits(), m4 = newHits(), m6 = newHits(), upperMaterial = newHits(), m190 = newHits(), zDuringCut = newHits(), auxOn = newHits();
  var hasMotion = false, sawInch = false, ended = false, lines = 0, pierces = 0, cut = 0;
  var feeds = [], feedLens = [];
  var wasOn = false;
  var read = scanProgram(content, 0, function (st, ev) {
    lines = ev.line;
    if (ev.materialComment && !ev.bracket) hit(upperMaterial, ev.line);
    if (ev.comp) hit(comp, ev.line);
    if (ev.m4) hit(m4, ev.line);
    if (ev.m6) hit(m6, ev.line);
    if (ev.m190) hit(m190, ev.line);
    if (ev.auxOn) hit(auxOn, ev.line);
    if (st.inch) sawInch = true;
    if (ev.torchOn && !wasOn) pierces++;
    if (ev.programEnd) ended = true;
    if (ev.moved) {
      hasMotion = true;
      if (st.torch && st.motion !== 0) {
        var len = moveLength(st.motion, ev) * (st.inch ? 25.4 : 1);
        cut += len;
        if (st.feed > 0) {
          var f = Math.round(st.feed * (st.inch ? 25.4 : 1));
          var at = -1;
          for (var n = 0; n < feeds.length; n++) if (feeds[n] === f) { at = n; break; }
          if (at < 0 && feeds.length < 64) { feeds.push(f); feedLens.push(0); at = feeds.length - 1; }
          if (at >= 0) feedLens[at] += len;
        }
        if (ev.zWord && Math.abs(ev.tz - ev.fz) > 1e-6) hit(zDuringCut, ev.line);
      }
    }
    wasOn = st.torch;
  });
  if (!read) {
    report.info.push('The program is too large to check (over ' + MAX_SCAN_LINES + ' lines or ' + Math.round(MAX_SCAN_CHARS / 1000000) + ' MB). It was not checked, and its pierces will not be counted.');
    report.stats.pierces = null;
    report.stats.cutLengthMm = null;
    return report;
  }
  report.stats.lines = lines;
  report.stats.pierces = pierces;
  report.stats.cutLengthMm = Math.round(cut);
  if (sawInch) report.stats.units = 'inch';
  var best = null, bestLen = -1;
  for (var i = 0; i < feeds.length; i++) if (feedLens[i] > bestLen) { bestLen = feedLens[i]; best = feeds[i]; }
  report.stats.cutFeed = best;

  if (report.dryRunCopy) report.info.push('This is a dry-run copy: the torch commands were taken out, so the torch will not fire.');
  else if (pierces === 0) report.errors.push('No torch-on command (M3) was found, so this program never fires the torch.');
  if (!hasMotion) report.errors.push('The program has no moves.');
  if (comp.count) report.errors.push('Cutter compensation (G41/G42) on line ' + lineNumbers(comp) + ': grblHAL does not support it. Apply the kerf in your CAM program instead.');
  if (m4.count) report.warnings.push('M4 on line ' + lineNumbers(m4) + ': grblHAL\'s plasma plugin expects M3 to fire the torch.');
  if (m6.count) report.warnings.push('Tool change (M6) on line ' + lineNumbers(m6) + ': a plasma program should not ask for a tool change.');
  if (upperMaterial.count) report.warnings.push('Material line on line ' + lineNumbers(upperMaterial) + ' will be ignored: ncSender sends it in capitals and grblHAL only reads a lower-case "o=". Use Prepare cut in Plasma Control instead, or put the material name in square brackets, as in na=[Mild steel].');
  if (m190.count) report.info.push('The program picks its own material with M190 on line ' + lineNumbers(m190) + '. That material replaces the one sent from Plasma Control, and it must exist on the controller.');
  if (auxOn.count) report.warnings.push('Aux output switched on (M62/M64) on line ' + lineNumbers(auxOn) + '. If your torch is wired to an aux output, a dry run switches it off instead.');
  if (zDuringCut.count) report.warnings.push('Z moves while the torch is on, on line ' + lineNumbers(zDuringCut) + '. With torch height control on, the controller moves Z too.');
  if (!ended && !report.dryRunCopy) report.info.push('The program has no M2 or M30 at the end.');
  if (material && best && !report.dryRunCopy) {
    var ratio = best / material.feed;
    if (ratio > 1.25 || ratio < 0.75) {
      report.warnings.push('The program cuts at ' + best + ' mm/min, but the material ' + materialName(material) + ' is set to ' + fmt(material.feed) + ' mm/min.');
    }
  }
  report.ok = report.errors.length === 0;
  return report;
}

// ---------- laser program check ----------

// opts.sMax: the controller's highest S ($30), when the window knows it.
// opts.air: 'M8', 'M7' or 'none', the code that switches the air assist.
function validateLaser(content, material, opts) {
  opts = opts || {};
  var sMax = typeof opts.sMax === 'number' && opts.sMax > 0 ? opts.sMax : null;
  var air = AIR_CODES.indexOf(opts.air) >= 0 ? opts.air : 'M8';
  var report = { ok: true, errors: [], warnings: [], info: [], stats: { lines: 0, pierces: 0, cutLengthMm: 0, units: 'mm', cutFeed: null, power: null, sMaxUsed: null }, dryRunCopy: false, tool: 'laser' };
  if (typeof content !== 'string' || !/\S/.test(content)) {
    report.ok = false;
    report.errors.push('The program is empty.');
    return report;
  }
  report.dryRunCopy = isDryRunCopy(content);
  var comp = newHits(), m3 = newHits(), m6 = newHits(), zDuringBeam = newHits(), noAir = newHits(), overS = newHits(), zeroS = newHits();
  var hasMotion = false, sawInch = false, ended = false, lines = 0, starts = 0, cut = 0, sHigh = 0;
  var feeds = [], feedLens = [], powers = [], powerLens = [];
  var wasOn = false;
  function tally(keys, lens, key, len) {
    var at = -1;
    for (var n = 0; n < keys.length; n++) if (keys[n] === key) { at = n; break; }
    if (at < 0 && keys.length < 64) { keys.push(key); lens.push(0); at = keys.length - 1; }
    if (at >= 0) lens[at] += len;
  }
  var read = scanProgram(content, 0, function (st, ev) {
    lines = ev.line;
    if (ev.comp) hit(comp, ev.line);
    if (ev.m3) hit(m3, ev.line);
    if (ev.m6) hit(m6, ev.line);
    if (st.inch) sawInch = true;
    if (ev.torchOn && !wasOn) starts++;
    if (ev.programEnd) ended = true;
    if (ev.sWord && st.s > sHigh) sHigh = st.s;
    if (ev.sWord && sMax !== null && st.s > sMax + 1e-6) hit(overS, ev.line);
    if (ev.moved) {
      hasMotion = true;
      if (st.torch && st.motion !== 0) {
        var len = moveLength(st.motion, ev) * (st.inch ? 25.4 : 1);
        cut += len;
        if (st.feed > 0) tally(feeds, feedLens, Math.round(st.feed * (st.inch ? 25.4 : 1)), len);
        tally(powers, powerLens, st.s, len);
        if (st.s <= 0) hit(zeroS, ev.line);
        if (ev.zWord && Math.abs(ev.tz - ev.fz) > 1e-6) hit(zDuringBeam, ev.line);
        if (air !== 'none' && !(air === 'M8' ? st.flood : st.mist)) hit(noAir, ev.line);
      }
    }
    wasOn = st.torch;
  });
  if (!read) {
    report.info.push('The program is too large to check (over ' + MAX_SCAN_LINES + ' lines or ' + Math.round(MAX_SCAN_CHARS / 1000000) + ' MB). It was not checked, and its laser time will not be counted.');
    report.stats.pierces = null;
    report.stats.cutLengthMm = null;
    return report;
  }
  report.stats.lines = lines;
  report.stats.pierces = starts;
  report.stats.cutLengthMm = Math.round(cut);
  if (sawInch) report.stats.units = 'inch';
  var best = null, bestLen = -1, i;
  for (i = 0; i < feeds.length; i++) if (feedLens[i] > bestLen) { bestLen = feedLens[i]; best = feeds[i]; }
  report.stats.cutFeed = best;
  var bestS = null;
  bestLen = -1;
  for (i = 0; i < powers.length; i++) if (powerLens[i] > bestLen) { bestLen = powerLens[i]; bestS = powers[i]; }
  report.stats.sMaxUsed = sHigh;
  if (bestS !== null && sMax !== null) report.stats.power = Math.round(bestS / sMax * 1000) / 10;

  if (report.dryRunCopy) report.info.push('This is a dry-run copy: the laser commands were taken out, so the laser will not fire.');
  else if (starts === 0) report.errors.push('No laser-on command (M3 or M4) was found, so this program never fires the laser.');
  if (!hasMotion) report.errors.push('The program has no moves.');
  if (comp.count) report.errors.push('Cutter compensation (G41/G42) on line ' + lineNumbers(comp) + ': grblHAL does not support it. Apply the kerf in your CAM program instead.');
  if (overS.count) report.errors.push('S above the controller\'s highest value ($30 = ' + fmt(sMax) + ') on line ' + lineNumbers(overS) + '. The laser runs at full power there, whatever the program meant.');
  if (m3.count && material && material.mode === 'M4' && !report.dryRunCopy) report.warnings.push('M3 (constant power) on line ' + lineNumbers(m3) + '. The material is set to M4 (dynamic power), which lowers the power as the machine slows, so corners do not burn deeper.');
  if (zeroS.count) report.warnings.push('The laser is switched on with S0 on line ' + lineNumbers(zeroS) + ', so those moves do not burn.');
  if (m6.count) report.warnings.push('Tool change (M6) on line ' + lineNumbers(m6) + ': a laser program should not ask for a tool change.');
  if (zDuringBeam.count) report.warnings.push('Z moves while the laser is on, on line ' + lineNumbers(zDuringBeam) + '. That moves the focus during the cut.');
  if (noAir.count && material && material.airAssist && !report.dryRunCopy) report.warnings.push('The material wants air assist, but the program cuts without ' + air + ' on line ' + lineNumbers(noAir) + '. Without air, cuts char and the lens gets dirty.');
  if (!ended && !report.dryRunCopy) report.info.push('The program has no M2 or M30 at the end.');
  if (sMax === null && !report.dryRunCopy && starts) report.info.push('The power check needs the controller\'s $30. Open Plasma & Laser Control with the controller connected.');
  if (material && !report.dryRunCopy) {
    if (best) {
      var ratio = best / material.speed;
      if (ratio > 1.25 || ratio < 0.75) report.warnings.push('The program moves at ' + best + ' mm/min while the laser is on, but the material ' + materialName(material) + ' is set to ' + fmt(material.speed) + ' mm/min.');
    }
    if (report.stats.power !== null && Math.abs(report.stats.power - material.power) > 15) {
      report.warnings.push('The program burns at ' + fmt(report.stats.power) + '% power, but the material ' + materialName(material) + ' is set to ' + fmt(material.power) + '%.');
    }
  }
  report.ok = report.errors.length === 0;
  return report;
}

// What the window and the load check use: the plasma or the laser check.
function checkProgram(content, cfg, opts) {
  if (cfg && cfg.tool === 'laser') {
    var lm = opts && opts.materialId ? findLaserMaterial(cfg, opts.materialId) : selectedLaserMaterial(cfg);
    return validateLaser(content, lm, { sMax: opts && opts.sMax, air: cfg.laser ? cfg.laser.airAssist : 'M8' });
  }
  var pm = opts && opts.materialId ? findMaterial(cfg, opts.materialId) : selectedMaterial(cfg);
  var r = validateProgram(content, pm);
  r.tool = 'plasma';
  return r;
}

// ---------- dry run ----------

// M3/M4 come out; an aux output switched on (M62/M64) is switched off
// instead (M63/M65), so its P word still belongs to a command. Comments are
// matched first and handed back as they are. One pass over the program.
function dryRunContent(content) {
  var body = content.replace(/\([^)\r\n]*\)?|;[^\r\n]*|(^|[^A-Za-z])[Mm]0*(62|64|3|4)(?![0-9.])/gm, function (all, before, code) {
    if (code === undefined) return all;
    if (code === '62') return before + 'M63';
    if (code === '64') return before + 'M65';
    return before + ' ';
  });
  return DRY_RUN_HEADER + '\nM5\n' + body;
}

// ---------- consumables ----------

function blankUsage() {
  var c = {};
  for (var i = 0; i < CONSUMABLE_KEYS.length; i++) {
    var k = CONSUMABLE_KEYS[i];
    c[k] = { pierces: 0, arcSec: 0, replacedAt: null, limitPierces: DEFAULT_LIMITS[k].pierces, limitArcMin: DEFAULT_LIMITS[k].arcMin, warned: false };
  }
  return { v: STORAGE_VERSION, total: { pierces: 0, arcSec: 0, jobs: 0 }, laserTotal: { sec: 0, jobs: 0 }, consumables: c, history: [], lastCheck: null, sMax: null };
}

function loadUsage() {
  var u = null;
  try { u = pluginContext.storage.get(); } catch (e) { u = null; }
  var base = blankUsage();
  if (!u || typeof u !== 'object') return base;
  if (u.total && typeof u.total === 'object') {
    base.total.pierces = num(u.total.pierces, 0, 0);
    base.total.arcSec = num(u.total.arcSec, 0, 0);
    base.total.jobs = num(u.total.jobs, 0, 0);
  }
  if (u.laserTotal && typeof u.laserTotal === 'object') {
    base.laserTotal.sec = num(u.laserTotal.sec, 0, 0);
    base.laserTotal.jobs = num(u.laserTotal.jobs, 0, 0);
  }
  if (u.consumables && typeof u.consumables === 'object') {
    for (var i = 0; i < CONSUMABLE_KEYS.length; i++) {
      var k = CONSUMABLE_KEYS[i];
      var s = u.consumables[k];
      if (!s || typeof s !== 'object') continue;
      base.consumables[k].pierces = num(s.pierces, 0, 0);
      base.consumables[k].arcSec = num(s.arcSec, 0, 0);
      base.consumables[k].replacedAt = typeof s.replacedAt === 'number' ? s.replacedAt : null;
      base.consumables[k].limitPierces = num(s.limitPierces, DEFAULT_LIMITS[k].pierces, 0, 100000);
      base.consumables[k].limitArcMin = num(s.limitArcMin, DEFAULT_LIMITS[k].arcMin, 0, 100000);
      base.consumables[k].warned = s.warned === true;
    }
  }
  if (u.history && typeof u.history.length === 'number') {
    for (var h = 0; h < u.history.length && base.history.length < HISTORY_MAX; h++) {
      var e = u.history[h];
      if (e && typeof e === 'object') base.history.push({ at: num(e.at, 0, 0), file: text(e.file, '', 120), pierces: num(e.pierces, 0, 0), arcSec: num(e.arcSec, 0, 0), completed: e.completed === true, tool: e.tool === 'laser' ? 'laser' : 'plasma' });
    }
  }
  if (u.lastCheck && typeof u.lastCheck === 'object') base.lastCheck = u.lastCheck;
  base.sMax = num(u.sMax, null, 1, 1000000);
  return base;
}

function saveUsage(u) {
  try { pluginContext.storage.set(u); } catch (e) { /* storage is best effort */ }
}

// Pierces (laser starts) and torch (beam) seconds of lines 1..upto (all
// lines when upto is 0), with lineSec[i] the time of line i + 1.
function countUsage(content, lineSec, upto) {
  var pierces = 0, arcSec = 0, wasOn = false;
  var hasSec = !!lineSec && typeof lineSec === 'object' && typeof lineSec.length === 'number';
  var read = scanProgram(content, upto > 0 ? upto : 0, function (st, ev) {
    if (ev.torchOn && !wasOn) pierces++;
    if (st.torch && hasSec) {
      var sec = lineSec[ev.line - 1];
      if (typeof sec === 'number' && isFinite(sec) && sec > 0) arcSec += sec;
    }
    wasOn = st.torch;
  });
  return { pierces: pierces, arcSec: Math.round(arcSec * 10) / 10, read: read };
}

function overLimit(c) {
  return (c.limitPierces > 0 && c.pierces >= c.limitPierces) || (c.limitArcMin > 0 && c.arcSec >= c.limitArcMin * 60);
}

// A plasma job counts for the electrode and the nozzle, a laser job for the
// laser source only.
function addUsage(u, used, file, completed, now, tool) {
  tool = tool === 'laser' ? 'laser' : 'plasma';
  if (tool === 'laser') {
    u.laserTotal.sec += used.arcSec;
    u.laserTotal.jobs += 1;
  } else {
    u.total.pierces += used.pierces;
    u.total.arcSec += used.arcSec;
    u.total.jobs += 1;
  }
  var due = [];
  for (var i = 0; i < CONSUMABLE_KEYS.length; i++) {
    var key = CONSUMABLE_KEYS[i];
    if (CONSUMABLE_TOOL[key] !== tool) continue;
    var c = u.consumables[key];
    c.pierces += used.pierces;
    c.arcSec += used.arcSec;
    if (overLimit(c) && !c.warned) {
      c.warned = true;
      due.push(CONSUMABLE_NAMES[key]);
    }
  }
  u.history.unshift({ at: now, file: text(file, '', 120), pierces: used.pierces, arcSec: used.arcSec, completed: completed, tool: tool });
  if (u.history.length > HISTORY_MAX) u.history.length = HISTORY_MAX;
  return due;
}

// ---------- ncSender hooks ----------

function onSettingsApplied(settings) {
  CFG = settings;
}

function onGcodeProgramLoad(content, context, settings) {
  try {
    var cfg = settings || CFG || buildInitialConfig({});
    if (!cfg.checkOnLoad) return content;
    var u = loadUsage();
    var report = checkProgram(content, cfg, { sMax: u.sMax });
    var file = context && context.filename ? String(context.filename) : '';
    u.lastCheck = { at: Date.now(), file: text(file, '', 120), report: report };
    saveUsage(u);
    if (cfg.noticeOnLoad && !report.ok && typeof pluginContext.showNotice === 'function') {
      pluginContext.showNotice('Plasma & Laser Control', 'This program has problems for a ' + (cfg.tool === 'laser' ? 'laser' : 'plasma') + ' cut. Open Plasma & Laser Control to see them.', { Problem: report.errors[0] });
    }
  } catch (e) { /* the program loads unchanged whatever happens here */ }
  return content;
}

function onAfterJobEnd(settings) {
  try {
    var st = pluginContext.getServerState();
    if (!st || st.machineStatus === 'Check') return;
    var prog = pluginContext.getProgram();
    if (!prog || typeof prog.text !== 'string' || isDryRunCopy(prog.text)) return;
    var completed = st.jobStatus === 'completed';
    var upto = completed ? 0 : num(st.line, 0, 0);
    if (!completed && upto === 0) return;
    var used = countUsage(prog.text, prog.lineSec, upto);
    if (!used.read || (used.pierces === 0 && used.arcSec === 0)) return;
    var cfg = settings && settings.tool ? settings : (CFG || {});
    var u = loadUsage();
    var due = addUsage(u, used, (u.lastCheck && u.lastCheck.file) || '', completed, Date.now(), cfg.tool);
    saveUsage(u);
    if (due.length && typeof pluginContext.showNotice === 'function') {
      pluginContext.showNotice('Plasma & Laser Control', 'Time to check the ' + (cfg.tool === 'laser' ? 'laser' : 'consumables') + ': ' + due.join(' and ') + ' reached the limit you set.', {});
    }
  } catch (e) { /* counting never gets in the way of a job */ }
}

function publicUsage(u) {
  var c = {};
  for (var i = 0; i < CONSUMABLE_KEYS.length; i++) {
    var k = CONSUMABLE_KEYS[i];
    var s = u.consumables[k];
    c[k] = { name: CONSUMABLE_NAMES[k], tool: CONSUMABLE_TOOL[k], pierces: s.pierces, arcSec: s.arcSec, replacedAt: s.replacedAt, limitPierces: s.limitPierces, limitArcMin: s.limitArcMin, due: overLimit(s) };
  }
  return { total: u.total, laserTotal: u.laserTotal, consumables: c, history: u.history };
}

function handleRequest(p) {
  var cfg = CFG || buildInitialConfig({});
  var action = p && typeof p.action === 'string' ? p.action : '';
  var u;
  if (action === 'hello') {
    u = loadUsage();
    return { ok: true, version: PC_VERSION, config: cfg, defaults: DEFAULT_MATERIALS, laserDefaults: DEFAULT_LASER_MATERIALS, usage: publicUsage(u), lastCheck: u.lastCheck };
  }
  if (action === 'check') {
    var prog = pluginContext.getProgram();
    u = loadUsage();
    var sMax = num(p.sMax, null, 1, 1000000);
    if (sMax !== null) u.sMax = sMax;
    if (!prog || typeof prog.text !== 'string') { saveUsage(u); return { ok: true, report: null }; }
    var tool = p.tool === 'laser' || p.tool === 'plasma' ? p.tool : cfg.tool;
    var view = { tool: tool, materials: cfg.materials, selectedMaterialId: cfg.selectedMaterialId, laserMaterials: cfg.laserMaterials, selectedLaserId: cfg.selectedLaserId, laser: cfg.laser };
    var report = checkProgram(prog.text, view, { materialId: p.materialId ? String(p.materialId) : '', sMax: u.sMax });
    u.lastCheck = { at: Date.now(), file: (u.lastCheck && u.lastCheck.file) || '', report: report };
    saveUsage(u);
    return { ok: true, report: report, stamp: prog.stamp };
  }
  if (action === 'materialLine') {
    var m = sanitizeMaterial(p.material, 0) || findMaterial(cfg, String(p.materialId || ''));
    if (!m) return { ok: false, error: 'That material is missing a pierce height, pierce delay, cut height or cutting speed.' };
    return { ok: true, line: materialLine(m), name: materialName(m) };
  }
  if (action === 'dryRun') {
    var pr = pluginContext.getProgram();
    if (!pr || typeof pr.text !== 'string') return { ok: false, error: 'No program is loaded.' };
    if (isDryRunCopy(pr.text)) return { ok: false, error: 'The loaded program is already a dry-run copy.' };
    return { ok: true, content: dryRunContent(pr.text) };
  }
  if (action === 'replaced') {
    var key = String(p.key || '');
    if (CONSUMABLE_KEYS.indexOf(key) < 0) return { ok: false, error: 'Unknown consumable.' };
    u = loadUsage();
    u.consumables[key].pierces = 0;
    u.consumables[key].arcSec = 0;
    u.consumables[key].warned = false;
    u.consumables[key].replacedAt = Date.now();
    saveUsage(u);
    return { ok: true, usage: publicUsage(u) };
  }
  if (action === 'limits') {
    var k2 = String(p.key || '');
    if (CONSUMABLE_KEYS.indexOf(k2) < 0) return { ok: false, error: 'Unknown consumable.' };
    u = loadUsage();
    var c = u.consumables[k2];
    c.limitPierces = Math.round(num(p.pierces, c.limitPierces, 0, 100000));
    c.limitArcMin = Math.round(num(p.arcMin, c.limitArcMin, 0, 100000));
    c.warned = overLimit(c) && c.warned;
    saveUsage(u);
    return { ok: true, usage: publicUsage(u) };
  }
  return { ok: false, error: 'Unknown request.' };
}

function onRequest(p) {
  try {
    return handleRequest(p);
  } catch (e) {
    return { ok: false, error: 'Plasma & Laser Control could not answer: ' + (e && e.message ? e.message : String(e)) };
  }
}

export { buildInitialConfig, onSettingsApplied, onGcodeProgramLoad, onAfterJobEnd, onRequest, validateProgram, validateLaser, checkProgram, materialLine, materialName, dryRunContent, countUsage, sanitizeMaterial, sanitizeLaserMaterial, loadUsage, addUsage, isDryRunCopy };

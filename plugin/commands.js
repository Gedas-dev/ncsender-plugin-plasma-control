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

var PC_VERSION = '0.6.1';
var STORAGE_VERSION = 1;
var HISTORY_MAX = 20;
var DRY_RUN_HEADER = '(Plasma & Laser Control dry run: torch and laser commands removed)';
// Dry-run copies made by version 0.1.0 start with this line.
var M3_FOR_PLUGIN = '(M3 throughout: grblHAL\'s plasma plugin pierces and runs the height control.)';
var DRY_RUN_HEADER_OLD = '(Plasma Control dry run: torch commands removed)';

var CONSUMABLE_KEYS = ['electrode', 'nozzle', 'laser'];
var CONSUMABLE_NAMES = { electrode: 'Electrode', nozzle: 'Nozzle', laser: 'Laser source' };
var CONSUMABLE_TOOL = { electrode: 'plasma', nozzle: 'plasma', laser: 'laser' };
var DEFAULT_LIMITS = { electrode: { pierces: 400, arcMin: 90 }, nozzle: { pierces: 400, arcMin: 90 }, laser: { pierces: 0, arcMin: 0 } };

// Starting points for a 45-50 A air plasma on mild steel. Every cutter has
// its own cut chart; the window says so next to these numbers.
var DEFAULT_MATERIALS = [
  { id: 'ms-3', group: 'Mild steel', thickness: 3, amps: 45, pierceHeight: 3.8, pierceDelay: 0.4, cutHeight: 1.5, feed: 2500, kerf: 1.5, cutVolts: null, thc: true },
  { id: 'ms-6', group: 'Mild steel', thickness: 6, amps: 45, pierceHeight: 3.8, pierceDelay: 0.6, cutHeight: 1.5, feed: 1300, kerf: 1.6, cutVolts: null, thc: true },
  { id: 'ms-8', group: 'Mild steel', thickness: 8, amps: 50, pierceHeight: 3.8, pierceDelay: 0.8, cutHeight: 1.5, feed: 900, kerf: 1.7, cutVolts: null, thc: true },
  { id: 'ms-10', group: 'Mild steel', thickness: 10, amps: 50, pierceHeight: 4.5, pierceDelay: 1.0, cutHeight: 1.5, feed: 650, kerf: 1.8, cutVolts: null, thc: true },
  { id: 'ms-12', group: 'Mild steel', thickness: 12, amps: 50, pierceHeight: 4.5, pierceDelay: 1.2, cutHeight: 1.5, feed: 500, kerf: 1.9, cutVolts: null, thc: true }
];

// Starting points for a 1, 1.5, 3, 6 or 12 kW fiber laser cutting metal, from the
// published Raycus / IPG cutting tables for those powers: speed (the slower
// end of each published range), gas, pressure, nozzle, focus and cut height.
// Rows the tables give at lower power (2400 W at 3 kW) keep that power.
// Pierce height and pierce delay are not in the tables: they follow the rule
// in pierceFor() and must be tuned on test cuts. power is a share of $30.
// Row: [group, gas, thickness, speed m/min, bar, nozzle, focus, cut height, power %]
// The 1 and 1.5 kW rows follow published cutting tables for a Raycus RFL-C1000
// and RFL-C1500S, which give no focus: those are the 3 kW ones. They have no
// air rows either. Those use the nitrogen speed and pressure, or the slower
// end of a published air range for that power where that is lower.
var LASER_TABLES = {
  1: [
    ['Mild steel air', 'Air', 1, 12, 10, '1.5S', 0, 0.6, 100],
    ['Mild steel N2', 'N2', 1, 18, 10, '1.5S', 0, 0.6, 100],
    ['Mild steel O2', 'O2', 3, 3, 0.6, '1.0D', 4, 1, 100],
    ['Mild steel O2', 'O2', 8, 1.1, 0.6, '1.5D', 4, 1, 100],
    ['Mild steel O2', 'O2', 10, 0.8, 0.6, '2.5D', 4, 1, 100],
    ['Stainless steel air', 'Air', 1, 18, 12, '1.5S', 0, 0.6, 100],
    ['Stainless steel air', 'Air', 2, 6, 14, '2.0S', 0, 0.5, 100],
    ['Stainless steel air', 'Air', 3, 3, 16, '3.0S', -0.5, 0.5, 100],
    ['Stainless steel N2', 'N2', 1, 20, 12, '1.5S', 0, 0.6, 100],
    ['Stainless steel N2', 'N2', 2, 6, 14, '2.0S', 0, 0.5, 100],
    ['Stainless steel N2', 'N2', 3, 3, 16, '3.0S', -0.5, 0.5, 100],
    ['Aluminium air', 'Air', 1, 18, 12, '1.5S', 0, 0.6, 100],
    ['Aluminium air', 'Air', 2, 5, 14, '2.0S', 0, 0.5, 100],
    ['Aluminium air', 'Air', 3, 1.5, 16, '3.0S', -1, 0.5, 100],
    ['Aluminium N2', 'N2', 1, 18, 12, '1.5S', 0, 0.6, 100],
    ['Aluminium N2', 'N2', 2, 5, 14, '2.0S', 0, 0.5, 100],
    ['Aluminium N2', 'N2', 3, 1.5, 16, '3.0S', -1, 0.5, 100]
  ],
  1.5: [
    ['Mild steel air', 'Air', 1, 15, 12, '1.5S', 0, 0.5, 100],
    ['Mild steel N2', 'N2', 1, 22, 12, '1.5S', 0, 0.5, 100],
    ['Mild steel O2', 'O2', 3, 3.6, 0.6, '1.0D', 4, 1, 100],
    ['Mild steel O2', 'O2', 8, 1.2, 0.6, '1.5D', 4, 1, 100],
    ['Mild steel O2', 'O2', 10, 1, 0.6, '2.0D', 4, 1, 100],
    ['Mild steel O2', 'O2', 12, 0.8, 0.6, '2.5D', 4, 1, 100],
    ['Stainless steel air', 'Air', 1, 18, 12, '1.5S', 0, 0.5, 100],
    ['Stainless steel air', 'Air', 2, 8, 14, '2.0S', 0, 0.5, 100],
    ['Stainless steel air', 'Air', 3, 4.5, 16, '2.5S', -0.5, 0.5, 100],
    ['Stainless steel N2', 'N2', 1, 25, 12, '1.5S', 0, 0.5, 100],
    ['Stainless steel N2', 'N2', 2, 8, 14, '2.0S', 0, 0.5, 100],
    ['Stainless steel N2', 'N2', 3, 4.5, 16, '2.5S', -0.5, 0.5, 100],
    ['Aluminium air', 'Air', 1, 18, 12, '1.5S', 0, 0.5, 100],
    ['Aluminium air', 'Air', 2, 6, 14, '2.0S', 0, 0.5, 100],
    ['Aluminium air', 'Air', 3, 2.5, 15, '2.5S', -1, 0.5, 100],
    ['Aluminium N2', 'N2', 1, 18, 12, '1.5S', 0, 0.5, 100],
    ['Aluminium N2', 'N2', 2, 6, 14, '2.0S', 0, 0.5, 100],
    ['Aluminium N2', 'N2', 3, 2.5, 15, '2.5S', -1, 0.5, 100]
  ],
  3: [
    ['Mild steel N2/air', 'N2', 1, 28, 10, '1.5S', 0, 1, 100],
    ['Mild steel N2/air', 'N2', 2, 16, 10, '2.0S', 0, 0.5, 100],
    ['Mild steel O2', 'O2', 6, 2.2, 0.6, '1.2D', 4, 0.8, 100],
    ['Mild steel O2', 'O2', 10, 1, 0.6, '1.2D', 4, 0.8, 100],
    ['Mild steel O2', 'O2', 12, 0.9, 0.6, '3.0D', 4, 0.8, 80],
    ['Mild steel O2', 'O2', 20, 0.5, 0.6, '4.0D', 4, 0.8, 80],
    ['Stainless steel', 'N2', 1, 28, 10, '1.5S', 0, 0.8, 100],
    ['Stainless steel', 'N2', 2, 18, 12, '2.0S', 0, 0.5, 100],
    ['Stainless steel', 'N2', 3, 7, 12, '2.5S', -0.5, 0.5, 100],
    ['Stainless steel', 'N2', 6, 2, 14, '3.0S', -3, 0.5, 100],
    ['Stainless steel', 'N2', 10, 0.5, 16, '4.0S', -6, 0.5, 100],
    ['Aluminium', 'N2', 1, 25, 12, '1.5S', 0, 0.8, 100],
    ['Aluminium', 'N2', 2, 15, 12, '2.0S', 0, 0.5, 100],
    ['Aluminium', 'N2', 3, 7, 14, '2.0S', -1, 0.5, 100],
    ['Aluminium', 'N2', 6, 1.5, 16, '3.0S', -3.5, 0.5, 100]
  ],
  6: [
    ['Mild steel N2/air', 'N2', 1, 30, 12, '1.5S', 0, 1, 100],
    ['Mild steel N2/air', 'N2', 2, 20, 12, '2.0S', -1, 0.5, 100],
    ['Mild steel N2/air', 'N2', 3, 12, 14, '2.0S', -1.5, 0.5, 100],
    ['Mild steel N2/air', 'N2', 6, 4.5, 16, '3.5S', -3, 0.5, 100],
    ['Mild steel O2', 'O2', 12, 1.9, 0.6, '1.2E', 5, 0.8, 100],
    ['Mild steel O2', 'O2', 20, 0.6, 0.6, '1.6S', 13, 0.3, 100],
    ['Stainless steel', 'N2', 1, 30, 10, '1.5S', 0, 0.8, 100],
    ['Stainless steel', 'N2', 2, 25, 12, '2.0S', -1, 0.5, 100],
    ['Stainless steel', 'N2', 3, 15, 12, '2.5S', -1.5, 0.5, 100],
    ['Stainless steel', 'N2', 6, 4.5, 15, '3.0S', -3, 0.5, 100],
    ['Stainless steel', 'N2', 10, 1.5, 15, '3.5S', -6, 0.5, 100],
    ['Stainless steel', 'N2', 12, 1, 16, '3.5S', -7.5, 0.5, 100],
    ['Stainless steel', 'N2', 20, 0.2, 20, '5.0S', -12, 0.3, 100],
    ['Aluminium', 'N2', 1, 35, 12, '1.5S', 0, 1, 100],
    ['Aluminium', 'N2', 2, 20, 12, '2.0S', -1, 0.5, 100],
    ['Aluminium', 'N2', 3, 14, 14, '2.5S', -1.5, 0.5, 100],
    ['Aluminium', 'N2', 6, 3.5, 16, '3.0S', -3, 0.5, 100],
    ['Aluminium', 'N2', 10, 1, 18, '3.5S', -4.5, 0.5, 100],
    ['Aluminium', 'N2', 12, 0.6, 18, '4.0S', -5, 0.5, 100]
  ],
  12: [
    ['Mild steel N2/air', 'N2', 1, 50, 12, '1.5S', 0, 1, 100],
    ['Mild steel N2/air', 'N2', 2, 40, 12, '2.0S', 0, 0.5, 100],
    ['Mild steel N2/air', 'N2', 3, 30, 13, '2.0S', 0, 0.5, 100],
    ['Mild steel N2/air', 'N2', 6, 10, 13, '2.5S', 0, 0.5, 100],
    ['Mild steel N2/air', 'N2', 10, 5, 13, '4.0S', -3, 0.5, 100],
    ['Mild steel O2', 'O2', 12, 3, 1, '1.6SP', -10, 1.5, 100],
    ['Mild steel O2', 'O2', 20, 1.3, 0.6, '1.6E', 8, 0.8, 100],
    ['Stainless steel', 'N2', 1, 50, 10, '2.0S', 0, 1, 100],
    ['Stainless steel', 'N2', 2, 40, 12, '2.0S', 0, 0.5, 100],
    ['Stainless steel', 'N2', 3, 30, 13, '2.0S', 0, 0.5, 100],
    ['Stainless steel', 'N2', 6, 13, 8, '3.5B', 0, 0.5, 100],
    ['Stainless steel', 'N2', 10, 6.5, 5, '5.0B', -1, 0.5, 100],
    ['Stainless steel', 'N2', 12, 5, 6, '6.0B', -4, 0.5, 100],
    ['Stainless steel', 'N2', 20, 1.2, 6, '7.0B', -11, 0.3, 100],
    ['Aluminium', 'N2', 1, 45, 12, '2.0S', 0, 0.8, 100],
    ['Aluminium', 'N2', 2, 30, 12, '2.0S', -1, 0.5, 100],
    ['Aluminium', 'N2', 3, 20, 12, '2.0S', -1, 0.5, 100],
    ['Aluminium', 'N2', 6, 10, 14, '2.5S', -3, 0.5, 100],
    ['Aluminium', 'N2', 10, 4, 14, '5.0B', -5, 0.5, 100],
    ['Aluminium', 'N2', 12, 2, 16, '5.0B', -5, 0.5, 100]
  ]
};
var LASER_POWERS = [1, 1.5, 3, 6, 12];

// Pierce height and delay grow with thickness; the tables do not give them.
function pierceFor(t) {
  return {
    height: t <= 3 ? 3 : t <= 6 ? 4 : t <= 12 ? 5 : 6,
    delay: t <= 1 ? 0.1 : t <= 2 ? 0.2 : t <= 3 ? 0.3 : t <= 6 ? 0.8 : t <= 10 ? 1.5 : t <= 12 ? 2 : 4
  };
}

function laserDefaults(kw) {
  var rows = LASER_TABLES[kw] || LASER_TABLES[6];
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var pierce = pierceFor(r[2]);
    out.push({
      id: 'k' + String(kw).replace('.', '_') + '-' + r[0].toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + r[2],
      group: r[0], thickness: r[2], power: r[8], speed: Math.round(r[3] * 1000), gas: r[1], pressure: r[4], nozzle: r[5], focus: r[6],
      cutHeight: r[7], pierceHeight: pierce.height, pierceDelay: pierce.delay, kerf: 0, thc: true, mode: 'M4'
    });
    // Fill in the 0.3.0 layer settings at their off values.
    out[out.length - 1] = sanitizeLaserMaterial(out[out.length - 1], i);
  }
  return out;
}

var GASES = ['O2', 'N2', 'Air'];
var HEADS = ['raytools', 'wsx', 'other'];
// off: focus set by hand on the head. analog: a 0-10 V focus input (Raytools
// BM111, BM114S, BM115 through their focus controller) on a grblHAL analog
// output. axis: a focus servo on a grblHAL axis (WSX NC30 and similar, whose
// focus lens is driven by a servo drive).
var FOCUS_METHODS = ['off', 'analog', 'axis'];
var FOCUS_AXES = ['A', 'B', 'C', 'U', 'V', 'W'];
// How each gas is switched: M8 (flood), M7 (mist), an aux output P0-P15
// (M64/M65), or by hand.
var GAS_SWITCHES = ['M8', 'M7', 'manual', 'P0', 'P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12', 'P13', 'P14', 'P15'];
var EXTRACTION_SWITCHES = ['off'];
for (var gsi = 0; gsi < GAS_SWITCHES.length; gsi++) if (GAS_SWITCHES[gsi] !== 'manual') EXTRACTION_SWITCHES.push(GAS_SWITCHES[gsi]);
var DEFAULT_GAS = { O2: 'M8', N2: 'M7', Air: 'M7' };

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

// The starting plasma materials, with the 0.4.0 settings filled in, off.
function plasmaDefaults() {
  var out = [];
  for (var i = 0; i < DEFAULT_MATERIALS.length; i++) out.push(sanitizeMaterial(DEFAULT_MATERIALS[i], i));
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
    thc: m.thc !== false,
    // 0.4.0, for programs made on the Program page. Off unless set.
    slowStart: sanitizeSlow(m.slowStart),
    holeDiameter: num(m.holeDiameter, 0, 0, 200),
    holeSpeed: num(m.holeSpeed, 60, 10, 100)
  };
}

function sanitizeLaserMaterial(m, i) {
  if (!m || typeof m !== 'object') return null;
  var power = num(m.power, NaN, 0.1, 100);
  var speed = num(m.speed, NaN, 1, 100000);
  var ph = num(m.pierceHeight, NaN, 0.1, 50);
  var pd = num(m.pierceDelay, NaN, 0, 30);
  var ch = num(m.cutHeight, NaN, 0.1, 50);
  if (!isFinite(power) || !isFinite(speed) || !isFinite(ph) || !isFinite(pd) || !isFinite(ch)) return null;
  var id = text(m.id, '', 40);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) id = 'l-' + i;
  return {
    id: id,
    group: text(m.group, 'Material', 40) || 'Material',
    thickness: num(m.thickness, 0, 0, 200),
    power: power,
    speed: speed,
    gas: GASES.indexOf(m.gas) >= 0 ? m.gas : 'N2',
    pressure: num(m.pressure, 0, 0, 40),
    nozzle: text(m.nozzle, '', 8).replace(/[^A-Za-z0-9.]/g, ''),
    focus: num(m.focus, 0, -30, 30),
    cutHeight: ch,
    pierceHeight: ph,
    pierceDelay: pd,
    kerf: num(m.kerf, 0, 0, 5),
    thc: m.thc !== false,
    mode: m.mode === 'M3' ? 'M3' : 'M4',
    // 0.3.0, the layer settings of Raytools 2DCutAhead. All off unless set.
    piercePower: num(m.piercePower, 0, 0, 100),
    pierceStages: sanitizeStages(m.pierceStages),
    laserOnDelay: num(m.laserOnDelay, 0, 0, 10),
    extraBlow: num(m.extraBlow, 0, 0, 30),
    slowStart: sanitizeSlow(m.slowStart),
    slowStop: sanitizeSlow(m.slowStop),
    frequency: num(m.frequency, 0, 0, 100000),
    duty: num(m.duty, 100, 1, 100)
  };
}

// Up to three pierce steps, each with its own height, time, power and,
// optionally, gas pressure and focus. None: one pierce at the pierce height
// for the pierce delay.
function sanitizeStages(list) {
  var out = [];
  if (Object.prototype.toString.call(list) !== '[object Array]') return out;
  for (var i = 0; i < list.length && out.length < 3; i++) {
    var st = list[i];
    if (!st || typeof st !== 'object') continue;
    var h = num(st.height, NaN, 0.1, 50), t = num(st.time, NaN, 0, 30), pw = num(st.power, NaN, 1, 100);
    if (!isFinite(h) || !isFinite(t) || !isFinite(pw)) continue;
    out.push({ height: h, time: t, power: pw, pressure: num(st.pressure, null, 0, 40), focus: num(st.focus, null, -30, 30) });
  }
  return out;
}

function sanitizeSlow(v) {
  if (!v || typeof v !== 'object') return { length: 0, speed: 50 };
  return { length: num(v.length, 0, 0, 100), speed: num(v.speed, 50, 1, 100) };
}

var LEAD_TYPES = ['line', 'arc', 'none'];
// Settings for making programs from drawings (the Make program page).
// Plasma leads are longer and curved, so plasma keeps its own settings.
var CAM_DEFAULTS = { leadIn: 2, leadType: 'line' };
// A 5 mm arc lead-in needs about 7.5 mm of scrap, so copies start 10 mm apart.
var CAM_DEFAULTS_PLASMA = { leadIn: 5, leadType: 'arc', gap: 10 };
function sanitizeCam(c, d) {
  d = d || CAM_DEFAULTS;
  if (!c || typeof c !== 'object') c = {};
  var mj = c.microJoints && typeof c.microJoints === 'object' ? c.microJoints : {};
  var cool = c.cooling && typeof c.cooling === 'object' ? c.cooling : {};
  return {
    leadIn: num(c.leadIn, d.leadIn, 0, 50),
    leadType: LEAD_TYPES.indexOf(c.leadType) >= 0 ? c.leadType : d.leadType,
    leadOut: num(c.leadOut, 0, 0, 20),
    overcut: num(c.overcut, 0, -20, 20),
    microJoints: { count: Math.round(num(mj.count, 0, 0, 20)), width: num(mj.width, 0.3, 0.05, 10), holes: mj.holes === true },
    cooling: { angle: num(cool.angle, 0, 0, 179), delay: num(cool.delay, 0.5, 0, 30) },
    smallHole: num(c.smallHole, 0, 0, 100),
    openPaths: c.openPaths === 'skip' ? 'skip' : 'cut',
    order: c.order === 'rows' ? 'rows' : 'nearest',
    origin: c.origin === 'drawing' ? 'drawing' : 'lowerLeft',
    joinTol: num(c.joinTol, 0.05, 0.001, 2),
    units: c.units === 'mm' || c.units === 'in' ? c.units : 'auto',
    usePlugin: c.usePlugin === 'yes' || c.usePlugin === 'no' ? c.usePlugin : 'auto',
    copiesX: Math.round(num(c.copiesX, 1, 1, 50)),
    copiesY: Math.round(num(c.copiesY, 1, 1, 50)),
    gapX: num(c.gapX, d.gap || 5, 0, 1000),
    gapY: num(c.gapY, d.gap || 5, 0, 1000)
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

function sanitizeLaserConfig(rawLaser) {
  if (!rawLaser || typeof rawLaser !== 'object') rawLaser = {};
  var sourceKw = LASER_POWERS.indexOf(rawLaser.sourceKw) >= 0 ? rawLaser.sourceKw : 6;
  var laser = rawLaser;
  var af = laser.autofocus && typeof laser.autofocus === 'object' ? laser.autofocus : {};
  var rawGas = laser.gas && typeof laser.gas === 'object' ? laser.gas : {};
  var gas = {};
  for (var gi = 0; gi < GASES.length; gi++) gas[GASES[gi]] = GAS_SWITCHES.indexOf(rawGas[GASES[gi]]) >= 0 ? rawGas[GASES[gi]] : DEFAULT_GAS[GASES[gi]];
  return {
    sourceKw: sourceKw,
    head: HEADS.indexOf(laser.head) >= 0 ? laser.head : 'other',
    headModel: text(laser.headModel, '', 40),
    autofocus: {
      method: FOCUS_METHODS.indexOf(af.method) >= 0 ? af.method : 'off',
      port: Math.round(num(af.port, 0, 0, 15)),
      axis: FOCUS_AXES.indexOf(af.axis) >= 0 ? af.axis : 'A',
      axisAtZero: num(af.axisAtZero, 0, -10000, 10000),
      unitsPerMm: num(af.unitsPerMm, 1, -1000, 1000),
      minMm: num(af.minMm, -10, -100, 100),
      maxMm: num(af.maxMm, 10, -100, 100),
      mmAt0V: num(af.mmAt0V, -22.5, -100, 100),
      mmAt10V: num(af.mmAt10V, 22.5, -100, 100),
      qAt0V: num(af.qAt0V, 0, -100000, 100000),
      qAt10V: num(af.qAt10V, 10, -100000, 100000)
    },
    // Which of the controller's spindle outputs fires the laser.
    output: laser.output === 'main' || laser.output === 'second' ? laser.output : 'auto',
    probeOffset: num(laser.probeOffset, 0, 0, 50),
    retract: num(laser.retract, 5, 1, 100),
    gas: gas,
    // Fume extraction switched by programs made on the Program page. Off by default.
    extraction: EXTRACTION_SWITCHES.indexOf(laser.extraction) >= 0 ? laser.extraction : 'off',
    // A proportional gas valve on a 0-10 V input, set by M67/M68. Off by default.
    pressureOut: sanitizePressureOut(laser.pressureOut)
  };
}

function sanitizePressureOut(p) {
  if (!p || typeof p !== 'object') p = {};
  return {
    method: p.method === 'analog' ? 'analog' : 'off',
    port: Math.round(num(p.port, 1, 0, 15)),
    barAt0V: num(p.barAt0V, 0, -10, 100),
    barAt10V: num(p.barAt10V, 25, -10, 100),
    qAt0V: num(p.qAt0V, 0, -100000, 100000),
    qAt10V: num(p.qAt10V, 10, -100000, 100000)
  };
}

var buildInitialConfig = function (raw) {
  if (!raw || typeof raw !== 'object') raw = {};
  var mats = sanitizeMaterials(raw.materials);
  if (!mats) {
    mats = [];
    mats = plasmaDefaults();
  }
  var selected = text(raw.selectedMaterialId, '', 40);
  var found = false;
  for (var j = 0; j < mats.length; j++) if (mats[j].id === selected) found = true;
  if (!found) selected = mats.length ? mats[0].id : '';
  var probe = raw.probe && typeof raw.probe === 'object' ? raw.probe : {};
  var rawLaser = raw.laser && typeof raw.laser === 'object' ? raw.laser : {};
  var sourceKw = LASER_POWERS.indexOf(rawLaser.sourceKw) >= 0 ? rawLaser.sourceKw : 6;
  var lmats = sanitizeMaterials(raw.laserMaterials, sanitizeLaserMaterial);
  if (!lmats) lmats = laserDefaults(sourceKw);
  var lsel = text(raw.selectedLaserId, '', 40);
  var lfound = false;
  for (var lj = 0; lj < lmats.length; lj++) if (lmats[lj].id === lsel) lfound = true;
  if (!lfound) lsel = lmats.length ? lmats[0].id : '';
  var cfg = {
    // New installs open on the laser. Settings saved by 0.1.0 (plasma only,
    // no tool saved) stay on plasma.
    tool: raw.tool === 'laser' || raw.tool === 'plasma' ? raw.tool : (raw.materials ? 'plasma' : 'laser'),
    machineName: text(raw.machineName, '', 80),
    cutterName: text(raw.cutterName, '', 60),
    thcName: text(raw.thcName, '', 60),
    laserName: text(raw.laserName, '', 60),
    materials: mats,
    selectedMaterialId: selected,
    laserMaterials: lmats,
    selectedLaserId: lsel,
    laser: sanitizeLaserConfig(rawLaser),
    cam: sanitizeCam(raw.cam),
    camPlasma: sanitizeCam(raw.camPlasma, CAM_DEFAULTS_PLASMA),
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
  return { x: 0, y: 0, z: 0, motion: 0, abs: true, inch: false, feed: 0, torch: false, s: 0, mist: false, flood: false, aux: {}, lost: false, absCenter: false, faults: 0 };
}

function newEvent() {
  return { line: 0, torchOn: false, torchOff: false, programEnd: false, moved: false, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, i: 0, j: 0, hasIJ: false, zWord: false,
    comp: false, m3: false, m4: false, m6: false, m190: false, auxOn: false, materialComment: false, bracket: false, sWord: false, dwell: false, auxOff: false, known: false, fault: 0 };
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
    ev.i = 0; ev.j = 0; ev.comp = false; ev.m3 = false; ev.m4 = false; ev.m6 = false; ev.m190 = false; ev.auxOn = false; ev.materialComment = false; ev.sWord = false; ev.dwell = false; ev.auxOff = false;
    ev.bracket = line.indexOf('[') >= 0;
    var wx = 0, wy = 0, wz = 0, hx = false, hy = false, hz = false, axis = false, nonModal = false, wp = -1;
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
          else if (t === 901) st.absCenter = true;
          else if (t === 911) st.absCenter = false;
          else if (t === 200) newInch = true;
          else if (t === 210) newInch = false;
          else if (t >= 410 && t < 430) ev.comp = true;
          else if (t === 40) ev.dwell = true;
          else if (t === 100 || t === 280 || t === 300 || t === 530 || t === 920 || t === 520 || t === 431 || (t >= 380 && t < 390)) nonModal = true;
        } else { // M
          if (t === 30 || t === 40) { ev.torchOn = true; if (t === 40) ev.m4 = true; else ev.m3 = true; }
          else if (t === 50) ev.torchOff = true;
          else if (t === 20 || t === 300) ev.programEnd = true;
          else if (t === 60) ev.m6 = true;
          else if (t === 1900) ev.m190 = true;
          else if (t === 620 || t === 640) ev.auxOn = true;
          else if (t === 630 || t === 650) ev.auxOff = true;
          else if (t === 70) st.mist = true;
          else if (t === 80) st.flood = true;
          else if (t === 90) { st.mist = false; st.flood = false; }
        }
      } else if (c === 70) st.feed = val;
      else if (c === 83) { st.s = val; ev.sWord = true; }
      else if (c === 80) wp = Math.round(val);
      else if (c === 88) { wx = val; hx = true; axis = true; }
      else if (c === 89) { wy = val; hy = true; axis = true; }
      else if (c === 90) { wz = val; hz = true; axis = true; ev.zWord = true; }
      else if (c === 73) { ev.i = val; ev.hasIJ = true; }
      else if (c === 74) { ev.j = val; ev.hasIJ = true; }
    }
    if (wp >= 0 && wp < 64) {
      if (ev.auxOn) st.aux['P' + wp] = true;
      else if (ev.auxOff) st.aux['P' + wp] = false;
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
      // known: where this move starts is known, for the arc checks.
      ev.known = !st.lost;
      if (st.lost && st.abs && hx && hy) st.lost = false;
    }
    if (axis && nonModal) st.lost = true;
    if (ev.programEnd) { st.torch = false; st.mist = false; st.flood = false; st.aux = {}; }
    visit(st, ev);
  }
  return true;
}

var TWO_PI = 2 * Math.PI;
var MAX_FAULTS = 20;
// The length of a move. For an arc (G2/G3 with I and J) ev.fault says what is
// wrong with it: 0 nothing, 1 its start and end are not equally far from the
// center, which grblHAL refuses with error 33, 2 it is a full circle. Both are
// worked out together, with as few numbers as possible: in Jint every one is a
// new object, and they count towards the 100 MB.
function moveLength(st, ev) {
  var motion = st.motion;
  var dx = ev.tx - ev.fx;
  var dy = ev.ty - ev.fy;
  ev.fault = 0;
  if ((motion === 2 || motion === 3) && ev.hasIJ) {
    // Twenty are enough to say so.
    var judge = ev.known && !st.absCenter && st.faults < MAX_FAULTS;
    if (judge && dx === 0 && dy === 0) ev.fault = 2;
    dx -= ev.i;
    dy -= ev.j;
    var rr = ev.i * ev.i + ev.j * ev.j;
    if (judge) {
      // (end radius)^2 - (start radius)^2: a good arc is done after this.
      var d = dx * dx + dy * dy - rr;
      if (d < 0) d = -d;
      if (d > 1e-5 * rr) ev.fault = arcFault(st, dx, dy, Math.sqrt(rr)) || ev.fault;
    }
    if (ev.fault) st.faults++;
    var sweep = Math.atan2(dy, dx) - Math.atan2(-ev.j, -ev.i);
    if (motion === 2) sweep = -sweep;
    // An end a hair beside the start is a full circle.
    if (sweep <= 1e-9) sweep += TWO_PI;
    if (sweep <= 1e-9) sweep += TWO_PI;
    return sweep * Math.sqrt(rr);
  }
  return Math.sqrt(dx * dx + dy * dy);
}

// grblHAL's own rule for the two radii of an arc (error 33).
function arcFault(st, ex, ey, r1) {
  var off = Math.abs(Math.sqrt(ex * ex + ey * ey) - r1), u = st.inch ? 25.4 : 1;
  return off * u > 0.005 && (off * u > 0.5 || off > 0.001 * r1) ? 1 : 0;
}

// Programs made on the Program page never hold a full circle: they write one
// as two halves. Versions up to 0.5.0 could write one by mistake at a rounded
// corner, where it cuts into the part.
var MADE_HERE = '(Made by Plasma & Laser Control ';
function reportArcs(report, content, badArc, fullArc) {
  function where(h) { return badArc.count + fullArc.count < MAX_FAULTS ? lineNumbers(h) : h.lines.join(', ') + ' and more'; }
  if (fullArc.count && content.indexOf(MADE_HERE) >= 0) report.errors.push('A full circle that cuts into the part, on line ' + where(fullArc) + '. Version 0.5.0 or older could write one at a rounded corner. Make this program again on the Program page.');
  if (badArc.count) report.warnings.push('An arc whose start and end are not equally far from its center, on line ' + where(badArc) + '. The controller stops there with error 33.');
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
  var comp = newHits(), m4 = newHits(), m6 = newHits(), upperMaterial = newHits(), m190 = newHits(), zDuringCut = newHits(), auxOn = newHits(), rapidOn = newHits(), badArc = newHits(), fullArc = newHits();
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
      if (st.torch && st.motion === 0 && (Math.abs(ev.tx - ev.fx) > 1e-6 || Math.abs(ev.ty - ev.fy) > 1e-6)) hit(rapidOn, ev.line);
      if (st.torch && st.motion !== 0) {
        var len = moveLength(st, ev) * (st.inch ? 25.4 : 1);
        if (ev.fault === 1) hit(badArc, ev.line); else if (ev.fault === 2) hit(fullArc, ev.line);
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
  reportArcs(report, content, badArc, fullArc);
  if (rapidOn.count) report.warnings.push('Rapid moves (G0) with the torch on, on line ' + lineNumbers(rapidOn) + '. The arc stays on during them and cuts across the sheet. Switch the torch off (M5) before each rapid move.');
  if (m4.count) report.warnings.push('M4 on line ' + lineNumbers(m4) + ': grblHAL\'s plasma plugin expects M3 to fire the torch.');
  if (m6.count) report.warnings.push('Tool change (M6) on line ' + lineNumbers(m6) + ': a plasma program should not ask for a tool change.');
  if (upperMaterial.count) report.warnings.push('Material line on line ' + lineNumbers(upperMaterial) + ' will be ignored: ncSender sends it in capitals and grblHAL only reads a lower-case "o=". Use Prepare plasma cut instead, or put the material name in square brackets, as in na=[Mild steel].');
  if (m190.count) report.info.push('The program picks its own material with M190 on line ' + lineNumbers(m190) + '. That material replaces the one sent from Plasma & Laser Control, and it must exist on the controller.');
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

function gasIsOn(st, sw) {
  if (sw === 'M8') return st.flood;
  if (sw === 'M7') return st.mist;
  if (sw && sw.charAt(0) === 'P') return st.aux[sw] === true;
  return true;
}

// Which S range the laser uses. Controllers with a second PWM output have
// $730/$731 beside $30/$31. 'auto' takes the lower of the two: a program made
// for the lower one can only be too weak on the other, never stronger.
function fullPower(main, second, output) {
  var a = typeof main === 'number' && main > 0 ? main : null;
  var b = typeof second === 'number' && second > 0 ? second : null;
  if (b !== null && (output === 'second' || a === null || (output !== 'main' && b < a))) return { sMax: b, id: '730' };
  return { sMax: a, id: '30' };
}

// Signs of a router program, gathered while a program is read: a tool change,
// a cut fed down below Z0, or a plunge of 3 mm or more with an S the laser does
// not have. A laser stays above the sheet. M4 is how a laser is switched on.
function newSigns() { return { m4: false, m6: false, below: false, plunge: false, overS: false }; }
function readSigns(g, st, ev, sMax) {
  if (ev.m4) g.m4 = true;
  if (ev.m6) g.m6 = true;
  if (sMax && ev.sWord && st.s > sMax + 1e-6) g.overS = true;
  if (ev.moved && st.torch && st.motion !== 0 && ev.zWord && ev.tz < ev.fz) {
    var mm = st.inch ? 25.4 : 1;
    if (ev.tz * mm < -0.05) g.below = true;
    if ((ev.fz - ev.tz) * mm >= 3) g.plunge = true;
  }
}
// Only with laser mode off as the controller has it now, never on a saved value:
// a laser program that is loaded with laser mode off must still be warned about.
function isRouterJob(g, live) {
  return !!(live && live.now && live.laserMode === false && !g.m4 && (g.m6 || g.below || (g.plunge && g.overS)));
}

// Metal cutting with a fiber laser. opts.sMax: the controller's highest S
// ($30), opts.laserMode: $32 (true, false or null when not known), opts.gas:
// how each gas is switched ({ O2: 'M8', N2: 'P2', Air: 'manual' }).
function validateLaser(content, material, opts) {
  opts = opts || {};
  var sMax = typeof opts.sMax === 'number' && opts.sMax > 0 ? opts.sMax : null;
  var sId = opts.sId === '730' ? '730' : '30';
  var laserMode = opts.laserMode === true || opts.laserMode === false ? opts.laserMode : null;
  // Whether the controller has grblHAL's plasma plugin, which pierces itself.
  var plugin = opts.plugin === true || opts.plugin === false ? opts.plugin : null;
  var gasMap = opts.gas && typeof opts.gas === 'object' ? opts.gas : DEFAULT_GAS;
  var gasSw = material ? (GAS_SWITCHES.indexOf(gasMap[material.gas]) >= 0 ? gasMap[material.gas] : DEFAULT_GAS[material.gas]) : 'manual';
  var report = { ok: true, errors: [], warnings: [], info: [], stats: { lines: 0, pierces: 0, cutLengthMm: 0, units: 'mm', cutFeed: null, power: null }, dryRunCopy: false, tool: 'laser' };
  if (typeof content !== 'string' || !/\S/.test(content)) {
    report.ok = false;
    report.errors.push('The program is empty.');
    return report;
  }
  report.dryRunCopy = isDryRunCopy(content);
  var m3Line = 0, m3Hit = false, constant = false, poweredSincePierce = false;
  var comp = newHits(), m3 = newHits(), m6 = newHits(), zDuringCut = newHits(), noGas = newHits(), overS = newHits(), zeroS = newHits(), rapidOn = newHits(), noDwell = newHits(), dark = newHits(), upperMaterial = newHits(), m190 = newHits(), badArc = newHits(), fullArc = newHits();
  var hasMotion = false, sawInch = false, ended = false, lines = 0, starts = 0, cut = 0;
  var feeds = [], feedLens = [], powers = [], powerLens = [];
  var wasOn = false, piercing = false, dwelled = false, cutSincePierce = false;
  // Height control needs the plasma plugin: without it the program pierces.
  var wantDwell = !!(material && material.pierceDelay > 0 && (!material.thc || plugin === false));
  var litDwell = false, darkLine = 0, signs = newSigns();
  // In laser mode grblHAL gives the laser no power while the motion mode is
  // G0, also standing still after M3, and none with M4 while standing still.
  function startedDark() {
    if (laserMode === true && darkLine && !litDwell) hit(dark, darkLine);
    darkLine = 0;
  }
  function tally(keys, lens, key, len) {
    var at = -1;
    for (var n = 0; n < keys.length; n++) if (keys[n] === key) { at = n; break; }
    if (at < 0 && keys.length < 64) { keys.push(key); lens.push(0); at = keys.length - 1; }
    if (at >= 0) lens[at] += len;
  }
  var read = scanProgram(content, 0, function (st, ev) {
    lines = ev.line;
    if (ev.materialComment && !ev.bracket) hit(upperMaterial, ev.line);
    if (ev.m190) hit(m190, ev.line);
    if (ev.comp) hit(comp, ev.line);
    // M3 is reported where the laser cuts in it. M3 only to pierce (the beam
    // stays on while standing still), then M4 for the cut, is right.
    if (ev.m3) { m3Line = ev.line; m3Hit = false; constant = true; }
    if (ev.m4) constant = false;
    if (ev.m6) hit(m6, ev.line);
    if (st.inch) sawInch = true;
    if (ev.torchOn && !wasOn) { starts++; piercing = true; dwelled = false; litDwell = false; darkLine = 0; cutSincePierce = false; poweredSincePierce = false; if (plugin === true && st.motion === 0) darkLine = ev.line; }
    if (ev.dwell && st.torch) {
      dwelled = true;
      if (piercing) {
        if (constant && st.motion !== 0) litDwell = true;
        else if (!darkLine) darkLine = ev.line;
      }
    }
    if (ev.programEnd) ended = true;
    if (ev.sWord && sMax !== null && st.s > sMax + 1e-6) hit(overS, ev.line);
    readSigns(signs, st, ev, sMax);
    if (ev.moved) {
      hasMotion = true;
      if (st.torch && st.motion === 0 && laserMode === false) hit(rapidOn, ev.line);
      if (st.torch && st.motion !== 0) {
        var xy = Math.abs(ev.tx - ev.fx) > 1e-6 || Math.abs(ev.ty - ev.fy) > 1e-6;
        var len = moveLength(st, ev) * (st.inch ? 25.4 : 1);
        if (ev.fault === 1) hit(badArc, ev.line); else if (ev.fault === 2) hit(fullArc, ev.line);
        if (xy) {
          if (piercing && wantDwell && !dwelled) hit(noDwell, ev.line);
          if (piercing) startedDark();
          piercing = false;
          cut += len;
          if (st.feed > 0) tally(feeds, feedLens, Math.round(st.feed * (st.inch ? 25.4 : 1)), len);
          tally(powers, powerLens, st.s, len);
          // S0 after the cut has started is a beam-off gap (a micro-joint).
          if (st.s <= 0 && !poweredSincePierce) hit(zeroS, ev.line);
          if (st.s > 0) poweredSincePierce = true;
          if (!gasIsOn(st, gasSw)) hit(noGas, ev.line);
          if (constant && !m3Hit) { hit(m3, m3Line); m3Hit = true; }
        }
        // Lowering from pierce height to cut height before the first XY move is part of the pierce.
        if (ev.zWord && Math.abs(ev.tz - ev.fz) > 1e-6 && cutSincePierce && material && material.thc) hit(zDuringCut, ev.line);
        if (xy) cutSincePierce = true;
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
  if (bestS !== null && sMax !== null) report.stats.power = Math.round(bestS / sMax * 1000) / 10;

  var dry = report.dryRunCopy;
  report.router = !dry && isRouterJob(signs, opts);
  if (report.router) report.info.push('Laser mode is off ($32 = 0) and this looks like a router program. Then no notice is shown when it loads, and it is not counted as laser time. What is listed here only matters if you cut it with the laser.');
  if (dry) report.info.push('This is a dry-run copy: the laser commands were taken out, so the laser will not fire.');
  else if (starts === 0) report.errors.push('No laser-on command (M3 or M4) was found, so this program never fires the laser.');
  if (!hasMotion) report.errors.push('The program has no moves.');
  if (comp.count) report.errors.push('Cutter compensation (G41/G42) on line ' + lineNumbers(comp) + ': grblHAL does not support it. Apply the kerf in your CAM program instead.');
  if (overS.count) report.errors.push('S above the controller\'s highest value ($' + sId + ' = ' + fmt(sMax) + ') on line ' + lineNumbers(overS) + '. The laser runs at full power there, whatever the program meant.');
  if (rapidOn.count) report.errors.push('Rapid moves (G0) with the laser on, on line ' + lineNumbers(rapidOn) + ', and laser mode is off ($32 = 0): the beam stays on during them and cuts across the sheet. Switch the laser off (M5) before each rapid move.');
  reportArcs(report, content, badArc, fullArc);
  if (noDwell.count && !dry) report.warnings.push('No pierce dwell (G4) before cutting on line ' + lineNumbers(noDwell) + '. ' + (material.thc ? 'The controller has no plasma plugin' : 'Height control is off for this material') + ', so the program has to pierce: hold for about ' + fmt(material.pierceDelay) + ' s after switching the laser on.');
  if (dark.count && !dry) report.warnings.push('The laser gives no power during the pierce on line ' + lineNumbers(dark) + '. In laser mode ($32 = 1) grblHAL keeps the beam off after a rapid move (G0), and with M4 while the head stands still. Pierce with M3 on a line with G1 and a feed, as in G1 F300 M3 S1000. Programs made on the Program page by version 0.4.0 or older need making again.');
  // A program made by the Program page with the plasma plugin uses M3 on
  // purpose and says so in a comment.
  if (m3.count && material && material.mode === 'M4' && !dry && content.indexOf(M3_FOR_PLUGIN) < 0) report.warnings.push('M3 (constant power) on line ' + lineNumbers(m3) + '. The material is set to M4 (dynamic power), which lowers the power as the machine slows in corners.');
  if (zeroS.count) report.warnings.push('The laser is switched on with S0 on line ' + lineNumbers(zeroS) + ', so those moves do not cut.');
  if (noGas.count && !dry) report.warnings.push('The material is cut with ' + gasName(material.gas) + ', switched by ' + gasSw + ', but the program cuts without it on line ' + lineNumbers(noGas) + '. Without assist gas the cut does not go through and the lens can be damaged.');
  if (gasSw === 'manual' && material && !dry && starts) report.info.push('Assist gas (' + gasName(material.gas) + ', ' + fmt(material.pressure) + ' bar) is switched by hand. Open it before you start.');
  if (m6.count) report.warnings.push('Tool change (M6) on line ' + lineNumbers(m6) + ': a laser program should not ask for a tool change.');
  if (zDuringCut.count) report.warnings.push('Z moves while the laser is cutting, on line ' + lineNumbers(zDuringCut) + '. With height control on, the controller moves Z too.');
  if (upperMaterial.count) report.warnings.push('Material line on line ' + lineNumbers(upperMaterial) + ' will be ignored: ncSender sends it in capitals and grblHAL only reads a lower-case "o=". Use Prepare laser cut instead, or put the material name in square brackets.');
  if (m190.count) report.info.push('The program picks its own material with M190 on line ' + lineNumbers(m190) + '. It replaces the one sent from Plasma & Laser Control.');
  if (!ended && !dry) report.info.push('The program has no M2 or M30 at the end.');
  if (sMax === null && !dry && starts) report.info.push('The power check needs the controller\'s $30. Open Plasma & Laser Control with the controller connected.');
  if (material && !dry) {
    if (best) {
      var ratio = best / material.speed;
      if (ratio > 1.25 || ratio < 0.75) report.warnings.push('The program cuts at ' + best + ' mm/min, but the material ' + materialName(material) + ' is set to ' + fmt(material.speed) + ' mm/min.');
    }
    if (report.stats.power !== null && Math.abs(report.stats.power - material.power) > 15) {
      report.warnings.push('The program cuts at ' + fmt(report.stats.power) + '% power, but the material ' + materialName(material) + ' is set to ' + fmt(material.power) + '%.');
    }
  }
  report.ok = report.errors.length === 0;
  return report;
}

function gasName(g) { return g === 'O2' ? 'oxygen' : g === 'N2' ? 'nitrogen' : 'air'; }

// What the window and the load check use: the plasma or the laser check.
function checkProgram(content, cfg, opts) {
  if (cfg && cfg.tool === 'laser') {
    var lm = opts && opts.materialId ? findLaserMaterial(cfg, opts.materialId) : selectedLaserMaterial(cfg);
    return validateLaser(content, lm, { sMax: opts && opts.sMax, sId: opts && opts.sId, laserMode: opts ? opts.laserMode : null, now: !!(opts && opts.now), plugin: opts ? opts.plugin : null, gas: cfg.laser ? cfg.laser.gas : null });
  }
  var pm = opts && opts.materialId ? findMaterial(cfg, opts.materialId) : selectedMaterial(cfg);
  var r = validateProgram(content, pm);
  r.tool = 'plasma';
  return r;
}

// The line that sets the focus of an auto-focus head: M68 on an analog
// output for a 0-10 V focus input (Raytools), or a machine-coordinate move
// of the focus axis (WSX servo). Returns { line } or { error }.
function focusLine(af, focus) {
  if (!af || af.method === 'off' || !af.method) return { line: null };
  if (af.method === 'axis') {
    var lo = Math.min(af.minMm, af.maxMm), hi = Math.max(af.minMm, af.maxMm);
    if (focus < lo - 1e-9 || focus > hi + 1e-9) return { error: 'Focus ' + fmt(focus) + ' mm is outside the head\'s range (' + fmt(lo) + ' to ' + fmt(hi) + ' mm).' };
    if (!af.unitsPerMm) return { error: 'The focus axis scale is 0, so the focus cannot be set. Check it on the Devices page.' };
    return { line: 'G53 G0 ' + af.axis + fmt(af.axisAtZero + focus * af.unitsPerMm) };
  }
  if (af.mmAt10V === af.mmAt0V) return { error: 'The focus at 0 V and at 10 V are the same, so the focus cannot be set. Check them on the Devices page.' };
  var share = (focus - af.mmAt0V) / (af.mmAt10V - af.mmAt0V);
  if (share < -1e-9 || share > 1 + 1e-9) return { error: 'Focus ' + fmt(focus) + ' mm is outside the head\'s range (' + fmt(Math.min(af.mmAt0V, af.mmAt10V)) + ' to ' + fmt(Math.max(af.mmAt0V, af.mmAt10V)) + ' mm).' };
  var q = af.qAt0V + Math.max(0, Math.min(1, share)) * (af.qAt10V - af.qAt0V);
  return { line: 'M68 E' + af.port + ' Q' + fmt(q) };
}

// The plasma plugin's temporary material for a laser material: grblHAL
// handles pierce height, pierce delay, cut height and height control the same way.
function laserMaterialLine(m) {
  return materialLine({ pierceHeight: m.pierceHeight, pierceDelay: m.pierceDelay, cutHeight: m.cutHeight, feed: m.speed, kerf: m.kerf, cutVolts: null, amps: 0, thc: m.thc, group: m.group, thickness: m.thickness });
}

// ---------- dry run ----------

// M3/M4 come out; an aux output switched on (M62/M64) is switched off
// instead (M63/M65), so its P word still belongs to a command. Comments are
// matched first and handed back as they are.
// One pass over the program. grblHAL drops spaces and tabs and reads the
// number as a value, so "M 3", "M03" and "M3.0" are all M3.
var ON_CODES = /\([^)\r\n]*\)?|;[^\r\n]*|[Mm][ \t+0]*(62|64|3|4)[ \t]*(?:\.[ \t0-9]*)?(?![ \t]*[0-9.])/g;
// An M code worked out while the program runs (M[...] or M#1), or with a
// comment or another M between the M and its number, could be M3.
var M_EXPRESSION = /[Mm][ \t]*[\[#Mm]/;
var M_SPLIT = /[Mm][ \t]*(?:\([^)\r\n]*\)[ \t]*)+[\[#+0-9.Mm]|[Mm][ \t]*[+0-9.][ \t+0-9.]*(?:\([^)\r\n]*\)[ \t]*)+[+0-9.]/;
// A named parameter can stand beside an M code and change what it reads as.
var NAMED = /#[ \t]*</;
// Macros and subprograms are run from the controller, where a copy of the
// program cannot change them.
var MACRO_CALL = /[Gg][ \t0]*65(?:\.0*)?(?![0-9.])|[Mm][ \t0]*98(?:\.0*)?(?![0-9.])|^[ \t]*[Oo][^\r\n]*[Cc][Aa][Ll][Ll]/;

function switchedOff(all, code) {
  if (code === undefined || typeof code !== 'string') return all;
  if (code === '62') return 'M63 ';
  if (code === '64') return 'M65 ';
  return ' ';
}

function dryRunContent(content) {
  return DRY_RUN_HEADER + '\nM5\n' + content.replace(ON_CODES, switchedOff);
}

// The first line of code (comments left out) that a pattern is found in, or 0.
function codeLine(content, pattern, keepComments) {
  if (content.search(new RegExp(pattern.source, 'm')) < 0) return 0;
  var lines = content.split('\n');
  for (var i = 0; i < lines.length; i++) {
    if (!pattern.test(lines[i])) continue;
    if (keepComments || pattern.test(lines[i].replace(/\([^)]*\)?|;.*/g, ''))) return i + 1;
  }
  return 0;
}

// Why no safe dry-run copy can be made of a program, or ''.
function dryRunRefusal(content) {
  var at = codeLine(content, M_EXPRESSION) || codeLine(content, M_SPLIT, true);
  if (at) return 'The program works out an M code while it runs, or splits one with a comment (line ' + at + '), so the torch and laser commands cannot all be found. No dry-run copy was made.';
  at = codeLine(content, NAMED);
  if (at) return 'The program uses named parameters (line ' + at + '), so the torch and laser commands cannot all be found. No dry-run copy was made.';
  at = codeLine(content, MACRO_CALL);
  if (at) return 'The program runs a macro or subprogram (line ' + at + '). It could switch the torch or laser on, and a dry-run copy cannot change it. No dry-run copy was made.';
  return '';
}

// ---------- consumables ----------

function blankUsage() {
  var c = {};
  for (var i = 0; i < CONSUMABLE_KEYS.length; i++) {
    var k = CONSUMABLE_KEYS[i];
    c[k] = { pierces: 0, arcSec: 0, replacedAt: null, limitPierces: DEFAULT_LIMITS[k].pierces, limitArcMin: DEFAULT_LIMITS[k].arcMin, warned: false };
  }
  return { v: STORAGE_VERSION, total: { pierces: 0, arcSec: 0, jobs: 0 }, laserTotal: { sec: 0, jobs: 0 }, consumables: c, history: [], lastCheck: null, sMax: null, sId: '30', laserMode: null, plugin: null };
}

// A saved check the window can show; anything else is left out.
function goodCheck(c) {
  var r = c && typeof c === 'object' ? c.report : null;
  if (!r || typeof r !== 'object' || !r.stats || typeof r.stats !== 'object') return false;
  var lists = [r.errors, r.warnings, r.info];
  for (var i = 0; i < 3; i++) if (Object.prototype.toString.call(lists[i]) !== '[object Array]') return false;
  return true;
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
  if (goodCheck(u.lastCheck)) base.lastCheck = u.lastCheck;
  base.sMax = num(u.sMax, null, 1, 1000000);
  base.sId = u.sId === '730' ? '730' : '30';
  base.laserMode = u.laserMode === true || u.laserMode === false ? u.laserMode : null;
  base.plugin = u.plugin === true || u.plugin === false ? u.plugin : null;
  return base;
}

function saveUsage(u) {
  try { pluginContext.storage.set(u); } catch (e) { /* storage is best effort */ }
}

// Pierces (laser starts) and torch (beam) seconds of lines 1..upto (all
// lines when upto is 0), with lineSec[i] the time of line i + 1.
function countUsage(content, lineSec, upto, sMax) {
  var pierces = 0, arcSec = 0, wasOn = false, signs = newSigns();
  var hasSec = !!lineSec && typeof lineSec === 'object' && typeof lineSec.length === 'number';
  var read = scanProgram(content, upto > 0 ? upto : 0, function (st, ev) {
    if (ev.torchOn && !wasOn) pierces++;
    readSigns(signs, st, ev, sMax);
    if (st.torch && hasSec) {
      var sec = lineSec[ev.line - 1];
      if (typeof sec === 'number' && isFinite(sec) && sec > 0) arcSec += sec;
    }
    wasOn = st.torch;
  });
  return { pierces: pierces, arcSec: Math.round(arcSec * 10) / 10, read: read, signs: signs };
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

// The controller's settings as ncSender knows them now. ncSender switches laser
// mode ($32) itself when the laser is loaded or unloaded, so what the window
// saw last may be out of date. What ncSender cannot tell keeps its saved value.
function liveFirmware(u, cfg) {
  var out = { sMax: u.sMax, sId: u.sId, laserMode: u.laserMode, plugin: u.plugin, now: false };
  if (typeof pluginContext.getFirmwareSetting !== 'function') return out;
  try {
    var mode = pluginContext.getFirmwareSetting('32');
    if (typeof mode !== 'number') return out;
    out.laserMode = mode === 1;
    out.now = true;
    out.plugin = typeof pluginContext.getFirmwareSetting('350') === 'number';
    var full = fullPower(pluginContext.getFirmwareSetting('30'), pluginContext.getFirmwareSetting('730'), cfg.laser ? cfg.laser.output : 'auto');
    if (full.sMax !== null) { out.sMax = full.sMax; out.sId = full.id; }
  } catch (e) { /* the saved values are used */ }
  return out;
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
    var report = checkProgram(content, cfg, liveFirmware(u, cfg));
    var file = context && context.filename ? String(context.filename) : '';
    u.lastCheck = { at: Date.now(), file: text(file, '', 120), report: report };
    saveUsage(u);
    if (cfg.noticeOnLoad && !report.ok && !report.router && typeof pluginContext.showNotice === 'function') {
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
    var cfg = settings && settings.tool ? settings : (CFG || {});
    var u = loadUsage(), live = liveFirmware(u, cfg);
    var used = countUsage(prog.text, prog.lineSec, upto, live.sMax);
    if (!used.read || (used.pierces === 0 && used.arcSec === 0)) return;
    if (cfg.tool === 'laser' && isRouterJob(used.signs, live)) return;      // cut with the router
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
    return { ok: true, version: PC_VERSION, config: cfg, defaults: plasmaDefaults(), laserDefaults: laserDefaults(cfg.laser.sourceKw), laserSets: { 1: laserDefaults(1), '1.5': laserDefaults(1.5), 3: laserDefaults(3), 6: laserDefaults(6), 12: laserDefaults(12) }, gasSwitches: GAS_SWITCHES, usage: publicUsage(u), lastCheck: u.lastCheck };
  }
  if (action === 'check') {
    var prog = pluginContext.getProgram();
    u = loadUsage();
    var sMax = num(p.sMax, null, 1, 1000000);
    if (sMax !== null) { u.sMax = sMax; u.sId = p.sId === '730' ? '730' : '30'; }
    if (p.laserMode === true || p.laserMode === false) u.laserMode = p.laserMode;
    if (p.plugin === true || p.plugin === false) u.plugin = p.plugin;
    if (!prog || typeof prog.text !== 'string') { saveUsage(u); return { ok: true, report: null }; }
    var tool = p.tool === 'laser' || p.tool === 'plasma' ? p.tool : cfg.tool;
    // The window sends the material and laser settings it shows, so a check
    // right after an edit does not wait for ncSender to reload the settings.
    var view = { tool: tool, materials: cfg.materials, selectedMaterialId: cfg.selectedMaterialId, laserMaterials: cfg.laserMaterials, selectedLaserId: cfg.selectedLaserId, laser: cfg.laser };
    var sent = tool === 'laser' ? sanitizeLaserMaterial(p.material, 0) : sanitizeMaterial(p.material, 0);
    if (sent) {
      if (tool === 'laser') { view.laserMaterials = [sent]; view.selectedLaserId = sent.id; }
      else { view.materials = [sent]; view.selectedMaterialId = sent.id; }
      p.materialId = sent.id;
    }
    if (tool === 'laser' && p.laser && typeof p.laser === 'object') view.laser = sanitizeLaserConfig(p.laser);
    // ncSender's own values are newer than what the open window read.
    var live = liveFirmware(u, view);
    var report = checkProgram(prog.text, view, { materialId: p.materialId ? String(p.materialId) : '', sMax: live.sMax, sId: live.sId, laserMode: live.laserMode, now: live.now, plugin: live.plugin });
    u.lastCheck = { at: Date.now(), file: (u.lastCheck && u.lastCheck.file) || '', report: report };
    saveUsage(u);
    return { ok: true, report: report, stamp: prog.stamp };
  }
  if (action === 'materialLine' && p.tool === 'laser') {
    // The window sends the material and laser settings it shows: ncSender gets
    // an edit a moment later. A material that is sent but not usable is
    // refused, never swapped for the saved one.
    var lmat = p.material !== undefined ? sanitizeLaserMaterial(p.material, 0) : findLaserMaterial(cfg, String(p.materialId || ''));
    if (!lmat) return { ok: false, error: p.material !== undefined ? 'That laser material is missing a power, speed, pierce height, pierce delay or cut height.' : 'That laser material was not found.' };
    var lset = p.laser && typeof p.laser === 'object' ? sanitizeLaserConfig(p.laser) : cfg.laser;
    var fl = focusLine(lset.autofocus, lmat.focus);
    if (fl.error) return { ok: false, error: fl.error };
    return { ok: true, line: laserMaterialLine(lmat), focusLine: fl.line, name: materialName(lmat) };
  }
  if (action === 'materialLine') {
    var m = p.material !== undefined ? sanitizeMaterial(p.material, 0) : findMaterial(cfg, String(p.materialId || ''));
    if (!m) return { ok: false, error: 'That material is missing a pierce height, pierce delay, cut height or cutting speed.' };
    return { ok: true, line: materialLine(m), name: materialName(m) };
  }
  if (action === 'dryRun') {
    var pr = pluginContext.getProgram();
    if (!pr || typeof pr.text !== 'string') return { ok: false, error: 'No program is loaded.' };
    if (isDryRunCopy(pr.text)) return { ok: false, error: 'The loaded program is already a dry-run copy.' };
    var refusal = dryRunRefusal(pr.text);
    if (refusal) return { ok: false, error: refusal };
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

export { focusLine, laserDefaults, buildInitialConfig, onSettingsApplied, onGcodeProgramLoad, onAfterJobEnd, onRequest, validateProgram, validateLaser, checkProgram, materialLine, laserMaterialLine, materialName, dryRunContent, countUsage, sanitizeMaterial, sanitizeLaserMaterial, loadUsage, addUsage, isDryRunCopy };

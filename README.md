<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a plasma torch with an arc onto a plate and sparks">

### Plasma & Laser Control for ncSender

**Version 0.2.0** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin for running a CNC **plasma table** or a **laser** with **grblHAL**. For plasma it uses grblHAL's **plasma plugin**, with an external torch height control (THC up/down signals) or grblHAL's own voltage THC. For a laser it uses grblHAL's laser mode. It works with any grblHAL board; it is not tied to one board, cutter, THC or laser.

A **Plasma / Laser** switch at the top of the window chooses the tool. Every page then shows that tool's materials, checks, settings, lamps and counters.

![The Plasma & Laser Control window: the Laser switch is chosen, 3 mm plywood is picked, Prepare laser cut checks everything and lists what to set, and Go to focus moves the head to the focus. The Diagnostics page shows the Laser ON and Air assist lamps live, followed by the laser settings on the Controller page, the laser material library and the switch back to plasma.](docs/window.gif)

Real-time torch height control and the safety interlocks (arc ok, breakaway, emergency stop, door) stay in the firmware and the hardware. They never wait on ncSender. This plugin sets them up, shows what they are doing, and gets each cut ready.

Version 0.1.0 was called Plasma Control. The plugin's id is unchanged, so it updates in place and keeps your settings and counters.

#### What it does for plasma

- **Material library:** pierce height, pierce delay, cut height, cutting speed, kerf, cutting current and THC on/off for each material and thickness. It starts with five mild steel thicknesses (3 to 12 mm) as starting points for a 45 to 50 A air plasma. Check them against your cutter's cut chart.
- **Prepare plasma cut:** checks the machine, the firmware, the program and the material, then sends the material to the controller as a LinuxCNC-style temporary material, `(o=0,ph=…,pd=…,ch=…,fr=…,th=…)`. grblHAL's plasma plugin reads that line. **You start the cut with ncSender's own Start button.** The plugin never starts a job and never fires the torch.
- **Program check:** every program is checked when it loads, and the program is never changed. It reports:
  - a program with no torch-on (M3);
  - cutter compensation (G41/G42), which grblHAL does not support;
  - M4, M6 and aux outputs switched on (M62/M64);
  - Z moves while the torch is on;
  - a cutting speed far from the material's;
  - material lines that ncSender would send in capitals, which grblHAL then ignores (see below).
- **Probe surface:** lowers the torch until the probe input trips (a floating head switch or ohmic contact). It sets Z0 at the plate surface, allowing for the floating head travel, then lifts. It uses only absolute moves, so a failed probe leaves nothing in relative mode. The exact lines are shown before anything moves.
- **Dry run:** loads a copy of the program with M3/M4 taken out, and aux outputs switched off instead of on, so you can watch the path without an arc.
- **Controller:** reads the firmware settings to see whether the plasma plugin is there, its mode, and which inputs carry arc ok, THC up and THC down. You can change the plasma settings ($350 to $369, $682) there, and they are written only when you press Write and the machine is idle.
- **Live diagnostics:** arc voltage, Arc OK, Torch ON, THC UP, THC DOWN, floating head, breakaway, emergency stop and anti-dive (velocity and void hold), read from grblHAL's status report.
- **Consumables:** pierces and arc-on time for the electrode and nozzle since each was replaced, counted when a job ends (up to the line it reached), with limits you set and one notice when a limit is reached.
- **Updates from the window:** when a new version is out, an **Update now** banner appears at the top of the window.

#### What it does for a laser

- **Laser material library:** power (as a share of $30, the controller's full-power S), speed, passes, focus offset, air assist and M4 (dynamic) or M3 (constant) power for each material and thickness. Thickness 0 is for engraving. It starts with plywood, MDF, cardboard and wood engraving as starting points for a 10 W diode laser. Every laser is different, so run a test grid on a scrap first.
- **Prepare laser cut:** checks the controller (laser mode on, the S range), the program, the material and the focus, then lists what to set. grblHAL has no laser material to send, so **nothing is sent and the laser never fires**; the program carries power and speed. You start the job with ncSender's Start button.
- **Laser program check:** every program is checked as it loads. It reports:
  - a program with no M3 or M4;
  - S above $30, where the laser runs at full power whatever the program meant;
  - M3 when the material is set to M4;
  - the laser switched on with S0;
  - Z moves while the laser is on (the focus moves);
  - moves without air assist when the material wants it;
  - power or speed far from the material's;
  - cutter compensation (G41/G42) and tool changes.
- **Probe surface and Go to focus:** Probe surface lowers the head onto a touch plate lying on the material, sets Z0 at the material surface (allowing for the plate), and lifts to the focus. **Go to focus** moves Z to the focus height plus the material's focus offset. Both show the exact lines first, refuse a focus that would put the head into the work, and only move Z.
- **Laser settings on the controller:** laser mode ($32), highest S ($30) and lowest S ($31), changed only when you press Write and the machine is idle.
- **Laser diagnostics:** Laser ON and Air assist from grblHAL's accessory field (M8 flood or M7 mist, whichever you set), plus laser mode, probe or touch plate, door or lid, and emergency stop.
- **Laser hours:** laser-on time since the laser source was replaced, with a limit you set, kept apart from the plasma electrode and nozzle.
- **Dry run** works for the laser too: M3 and M4 come out, so the head traces the path without firing.

#### Before you start

> [!WARNING]
> **Plasma cutting is dangerous.** The torch carries high voltage, the arc burns eyes and skin, and hot sparks start fires. Follow your cutter's manual, wear eye protection and keep a fire extinguisher at hand.
>
> **Probe surface moves the torch down** until the probe trips, at most the distance you set. Check that the torch is over the plate before you confirm.
>
> The default materials are **starting points only**. Every cutter has its own cut chart.

> [!WARNING]
> **Lasers blind and start fires.** Wear safety glasses made for your laser's wavelength, keep the enclosure closed, ventilate the fumes, never cut PVC or vinyl, and never leave a running laser alone. Prepare laser cut and Go to focus never fire the laser, but the job you start does.

What the controller needs for plasma:

- **grblHAL with the plasma plugin.** The Controller page shows whether it is there ($350 to $369 present). Pick the plasma mode there: **Up/down** for an external THC that gives UP and DOWN signals, **Voltage** for an arc voltage input, or **Arc ok** for no height control.
- **An arc ok input** ($367), so the controller knows when the arc has started.
- For Up/down mode, **THC up and THC down inputs** ($369 and $368).
- For Probe surface, the floating head switch (or ohmic sensing) on the **probe input**, and positions reported in millimetres ($13 = 0).
- **Laser mode off** ($32 = 0).

What the controller needs for a laser:

- **Laser mode on** ($32 = 1). Without it the laser stays on during rapid moves and burns lines across the work.
- **$30 set to the S that means full power** (often 1000 or 255), and programs written for that range.
- For Probe surface, a **touch plate on the probe input**, and positions reported in millimetres ($13 = 0).
- If you use air assist, the **air on the flood (M8) or mist (M7) output**; choose which on the Devices page.

Switching between plasma and laser on the same machine means changing $32 as well. The Controller page shows it, and Prepare will not pass with the wrong setting for the chosen tool.

**Why material lines need square brackets:** grblHAL's plasma plugin only reads a lower-case `o=`. ncSender sends every line in capitals unless the line holds a `[`. Plasma & Laser Control writes the material name in square brackets, as in `na=[Mild steel 6 mm]`, so the line arrives as written. A material line in your own program without a `[` is ignored by grblHAL, and the program check warns you about it.

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose the zip. Do not unzip it. If you have Plasma Control 0.1.0, the **Update now** banner in its window does the same.
2. Open **Plasma & Laser Control** from the plugin toolbar and choose **Plasma** or **Laser** at the top.
3. On the **Controller** page, press **Read again** and check that nothing is marked red.
4. On the **Devices** page, name your machine and its parts. For plasma, set the floating head travel; for a laser, the touch plate thickness, the focus height and the air assist output.
5. Load a program, pick the material on the **Cut** page and press **Prepare**. For plasma, set the cutter to the current shown. Then press Start in ncSender.

#### Good to know

- **Live readings** ask the controller for a full status report once a second while the Diagnostics page's switch is on. Each report also shows in ncSender's terminal. Turn the switch off when you don't need it. It is off each time the window opens.
- The cutting current is set on the cutter itself. Plasma & Laser Control keeps it with the material so the window can tell you what to set.
- Arc-on time comes from ncSender's time estimate for each line, not from the arc itself.
- Lengths are in millimetres. Inch programs are checked in millimetres.
- Counting follows the tool chosen at the top when the job ends: a plasma job counts for the electrode and nozzle, a laser job for the laser source.
- Programs longer than 40,000 lines or 4 MB load as usual but are not checked, and their pierces or laser time are not counted. ncSender limits how much work a plugin may do in one go, and this keeps the check well inside it (about 2 seconds at the limit).
- So far this version has been tested **in simulation only**, against a simulated ncSender and grblHAL plasma and laser controller, not yet on a real machine. Reports are welcome.

#### Plans

- **0.2:** THC tuning help and fault monitoring (arc lost, breakaway during a cut).
- **0.3:** cut recovery: restart an interrupted cut from the last pierce.
- **Later:** DXF import, plasma toolpaths with lead-ins, kerf compensation and nesting.

#### Testing

- `npm ci`, then `node tests/plasma.test.cjs` runs 36 tests on the plugin code (`plugin/commands.js`, run the way ncSender runs it) and on the window's logic, plus checks across the files. The release workflow runs them too.
- `node tests/e2e/run_e2e.mjs` opens the real window in Chromium against a simulated ncSender and grblHAL plasma machine (`tests/e2e/sim.mjs`), with the real `commands.js` behind it. It covers every page and button for both tools, blocked cases (a job running, an alarm, no plasma plugin, laser mode off, a focus into the work, the plugin not running, a dry-run copy), probing hits and misses, Go to focus, settings writes, consumables and laser hours, the update banner, and every page of both tools at eight screen sizes from 4K to a small phone. It needs Playwright.
- `dotnet run -c Release --project tests/jint` runs `commands.js` in Jint, the engine ncSender runs plugins in, with ncSender's 100 MB limit per call, on the largest programs the plugin still reads, for plasma and laser. It needs the .NET 10 SDK. The release workflow runs it too.

#### License

GPL-3.0. See [LICENSE](LICENSE).

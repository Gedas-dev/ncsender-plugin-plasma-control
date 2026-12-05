<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a plasma torch with an arc onto a plate and sparks">

### Plasma Control for ncSender

**Version 0.1.0** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin for running a CNC plasma table with **grblHAL** and its **plasma plugin**, with an external torch height control (THC up/down signals) or grblHAL's own voltage THC. It works with any grblHAL board built with the plasma plugin. It is not tied to one board, cutter or THC.

![The Plasma Control window: 6 mm mild steel is chosen and the program check is clean. Prepare plasma cut asks for confirmation and sends the material to the controller. The Diagnostics page then shows live arc voltage, Arc OK, Torch ON and THC UP/DOWN lamps, followed by the Controller and Consumables pages.](docs/window.gif)

Real-time torch height control and the safety interlocks (arc ok, breakaway, emergency stop) stay in the firmware and the hardware. They never wait on ncSender. This plugin sets them up, shows what they are doing, and gets each cut ready.

#### What it does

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

#### Before you start

> [!WARNING]
> **Plasma cutting is dangerous.** The torch carries high voltage, the arc burns eyes and skin, and hot sparks start fires. Follow your cutter's manual, wear eye protection and keep a fire extinguisher at hand.
>
> **Probe surface moves the torch down** until the probe trips, at most the distance you set. Check that the torch is over the plate before you confirm.
>
> The default materials are **starting points only**. Every cutter has its own cut chart.

What the controller needs:

- **grblHAL with the plasma plugin.** The Controller page shows whether it is there ($350 to $369 present). Pick the plasma mode there: **Up/down** for an external THC that gives UP and DOWN signals, **Voltage** for an arc voltage input, or **Arc ok** for no height control.
- **An arc ok input** ($367), so the controller knows when the arc has started.
- For Up/down mode, **THC up and THC down inputs** ($369 and $368).
- For Probe surface, the floating head switch (or ohmic sensing) on the **probe input**, and positions reported in millimetres ($13 = 0).
- **Laser mode off** ($32 = 0).

**Why material lines need square brackets:** grblHAL's plasma plugin only reads a lower-case `o=`. ncSender sends every line in capitals unless the line holds a `[`. Plasma Control writes the material name in square brackets, as in `na=[Mild steel 6 mm]`, so the line arrives as written. A material line in your own program without a `[` is ignored by grblHAL, and the program check warns you about it.

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose the zip. Do not unzip it.
2. Open **Plasma Control** from the plugin toolbar.
3. On the **Controller** page, press **Read again** and check that the plasma plugin is found and nothing is marked red.
4. On the **Devices** page, name your machine, cutter and THC, and set the floating head travel.
5. Load a program, pick the material on the **Cut** page, press **Prepare plasma cut**, set the cutter to the current shown, and press Start in ncSender.

#### Good to know

- **Live readings** ask the controller for a full status report once a second while the Diagnostics page's switch is on. Each report also shows in ncSender's terminal. Turn the switch off when you don't need it. It is off each time the window opens.
- The cutting current is set on the cutter itself. Plasma Control keeps it with the material so the window can tell you what to set.
- Arc-on time comes from ncSender's time estimate for each line, not from the arc itself.
- Lengths are in millimetres. Inch programs are checked in millimetres.
- Programs longer than 40,000 lines or 4 MB load as usual but are not checked, and their pierces are not counted. ncSender limits how much work a plugin may do in one go, and this keeps the check well inside it (about 2 seconds at the limit).
- So far this version has been tested **in simulation only**, against a simulated ncSender and grblHAL plasma controller, not yet on a real machine. Reports are welcome.

#### Plans

- **0.2:** THC tuning help and fault monitoring (arc lost, breakaway during a cut).
- **0.3:** cut recovery: restart an interrupted cut from the last pierce.
- **Later:** DXF import, plasma toolpaths with lead-ins, kerf compensation and nesting.

#### Testing

- `npm ci`, then `node tests/plasma.test.cjs` runs 29 tests on the plugin code (`plugin/commands.js`, run the way ncSender runs it) and on the window's logic, plus checks across the files. The release workflow runs them too.
- `node tests/e2e/run_e2e.mjs` opens the real window in Chromium against a simulated ncSender and grblHAL plasma machine (`tests/e2e/sim.mjs`), with the real `commands.js` behind it. It covers every page and button, blocked cases (a job running, an alarm, no plasma plugin, the plugin not running, a dry-run copy), probing hits and misses, settings writes, consumables, the update banner and eight screen sizes from 4K to a small phone. It needs Playwright.
- `dotnet run -c Release --project tests/jint` runs `commands.js` in Jint, the engine ncSender runs plugins in, with ncSender's 100 MB limit per call, on the largest programs the plugin still reads. It needs the .NET 10 SDK. The release workflow runs it too.

#### License

GPL-3.0. See [LICENSE](LICENSE).

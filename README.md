<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a plasma torch with an arc onto a plate and sparks">

### Plasma & Laser Control for ncSender

**Version 0.2.0** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin for running a CNC **plasma table** or a **fiber laser cutting metal** (3 kW to 12 kW) with **grblHAL**. Both use grblHAL's **plasma plugin** for pierce height, pierce delay, cut height and height control: a plasma THC, or the fiber laser's capacitive height controller, gives UP and DOWN signals. It works with any grblHAL board; it is not tied to one board, cutter, THC, laser source or cutting head. Raytools and WSX cutting heads are supported for auto focus.

A **Plasma / Laser** switch at the top of the window chooses the tool. Every page then shows that tool's materials, checks, settings, lamps and counters.

![The Plasma & Laser Control window: the Laser switch is chosen with 12 mm mild steel on oxygen, Prepare laser cut lists the pierce, cut height, nozzle, focus and gas and sends the material to the controller. The Diagnostics page shows Laser ON, Laser ready and Height UP live, then the laser material library, the fiber laser and cutting head settings on the Devices page, the Controller page and the switch back to plasma.](docs/window.gif)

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

#### What it does for a fiber laser cutting metal

- **Laser material library:** for each metal and thickness: power (as a share of $30, the controller's full-power S), cutting speed, assist gas (oxygen, nitrogen or air) and its pressure, nozzle, focus, cut height, pierce height, pierce delay, kerf, height control on or off, and M4 (dynamic) or M3 (constant) power.
- **Starting materials for 3, 6 or 12 kW:** mild steel (N2/air and O2), stainless steel and aluminium, taken from the published Raycus / IPG cutting tables for that power (the slower end of each speed range). Choose your source's power on the Devices page and press **Load the starting materials for this power**; materials you added stay. Pierce height and pierce delay are not in those tables and are only starting points. **Tune every material on test cuts.**
- **Prepare laser cut:** checks the controller, the height control inputs, the program, the material and the focus. It then sends pierce height, pierce delay, cut height and height control to grblHAL's plasma plugin, just as for plasma, and lists what to set on the machine: nozzle, focus, gas and pressure. **The laser never fires**, and X, Y and Z do not move. You start the job with ncSender's Start button.
- **Auto focus (off by default):**
  - **Raytools** auto-focus heads (BM111, BM114S, BM115) take the focus as 0 to 10 V through their focus controller. Plasma & Laser Control sets it on a grblHAL analog output with `M68 E<n> Q<value>`, scaled by the focus at 0 V and at 10 V and the Q values that give those voltages on your board. The BM115's range is ±22.5 mm with a 150 mm lens and ±40 mm with a 200 mm lens.
  - **WSX** auto-focus heads (NC30, NC60 and similar) move the focus lens with a servo drive. Wire it as an extra grblHAL axis, home it, and Plasma & Laser Control moves it in machine coordinates with `G53 G0 <axis><position>`.
  - A focus outside the range you set is refused, and nothing is sent.
- **Laser program check:** every program is checked as it loads. It reports:
  - a program with no M3 or M4;
  - S above $30, where the laser runs at full power whatever the program meant;
  - rapid moves (G0) with the laser on while laser mode is off ($32 = 0), where the beam would cut across the sheet;
  - cutting without the material's assist gas, whether it is switched by M8, M7 or an aux output (M64/M65 P<n>);
  - no pierce dwell (G4) when height control is off for that material;
  - Z moves during the cut with height control on (lowering from pierce height to cut height is fine);
  - M3 when the material is set to M4, the laser on with S0, and power or speed far from the material's;
  - cutter compensation (G41/G42), tool changes, and material lines grblHAL would ignore.
- **Laser settings on the controller:** the plasma plugin's settings for the height controller, plus laser mode ($32), highest S ($30) and lowest S ($31), changed only when you press Write and the machine is idle.
- **Laser diagnostics:** Laser ON, Laser ready (the arc ok input), Height UP, Height DOWN, assist gas (for M8 or M7), anti-dive, door or guard, and emergency stop.
- **Laser hours:** laser-on time since the laser source was replaced, with a limit you set, kept apart from the plasma electrode and nozzle.
- **Probe surface** and **dry run** work for the laser too.

#### Before you start

> [!WARNING]
> **Plasma cutting is dangerous.** The torch carries high voltage, the arc burns eyes and skin, and hot sparks start fires. Follow your cutter's manual, wear eye protection and keep a fire extinguisher at hand.
>
> **Probe surface moves the torch down** until the probe trips, at most the distance you set. Check that the torch is over the plate before you confirm.
>
> The default materials are **starting points only**. Every cutter has its own cut chart.

> [!WARNING]
> **A fiber laser blinds instantly and burns.** Its 1070 nm beam is invisible. Wear safety glasses rated for 1070 nm at your laser's power, keep the guards and enclosure closed, extract the fumes, keep oxygen away from oil and grease, and never leave the machine running alone. Prepare laser cut never fires the laser, but the job you start does.
>
> The starting materials come from tables for industrial machines. **Check every speed against what your machine can really do**: thin sheet at 12 kW runs at up to 50 m/min.

What the controller needs for plasma:

- **grblHAL with the plasma plugin.** The Controller page shows whether it is there ($350 to $369 present). Pick the plasma mode there: **Up/down** for an external THC that gives UP and DOWN signals, **Voltage** for an arc voltage input, or **Arc ok** for no height control.
- **An arc ok input** ($367), so the controller knows when the arc has started.
- For Up/down mode, **THC up and THC down inputs** ($369 and $368).
- For Probe surface, the floating head switch (or ohmic sensing) on the **probe input**, and positions reported in millimetres ($13 = 0).
- **Laser mode off** ($32 = 0).

What the controller needs for a fiber laser:

- **grblHAL with the plasma plugin in Up/down mode**, with the capacitive height controller's UP and DOWN outputs on the height inputs ($369 and $368). Without the plugin the laser still works, but the program has to pierce and set the height itself; the window warns about that.
- **The laser's ready signal (or the height controller's) on the arc ok input** ($367). After M3 the plasma plugin moves to pierce height and waits for arc ok; without a signal there, it stops the cut after the arc fail timeout ($358).
- **$30 set to the S that means full power** (often 1000 or 255), and programs written for that range.
- **Laser mode** ($32): with it on, grblHAL switches the laser off during rapid moves. With it off, the program must switch the laser off (M5) before each rapid move; the program check looks for that.
- **Assist gas valves** on M8 (flood), M7 (mist) or aux outputs, or switched by hand. Choose which for each gas on the Devices page.
- For auto focus: a free **analog output** (Raytools, 0 to 10 V) or a homed **extra axis** (WSX focus servo).

Switching one machine between plasma and laser can mean changing $32 and the plasma mode settings too. The Controller page shows them for the chosen tool.

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose the zip. Do not unzip it. If you have Plasma Control 0.1.0, the **Update now** banner in its window does the same.
2. Open **Plasma & Laser Control** from the plugin toolbar and choose **Plasma** or **Laser** at the top.
3. On the **Controller** page, press **Read again** and check that nothing is marked red.
4. On the **Devices** page, name your machine and its parts. For plasma, set the floating head travel. For the laser, choose the source power, the cutting head and its focus method, the probe offset, and how each gas is switched.
5. Load a program, pick the material on the **Cut** page and press **Prepare**. For plasma, set the cutter to the current shown; for the laser, fit the nozzle, set the focus (unless auto focus does it) and the gas pressure shown. Then press Start in ncSender.

#### Good to know

- **Live readings** ask the controller for a full status report once a second while the Diagnostics page's switch is on. Each report also shows in ncSender's terminal. Turn the switch off when you don't need it. It is off each time the window opens.
- The cutting current is set on the cutter itself. Plasma & Laser Control keeps it with the material so the window can tell you what to set.
- Arc-on time comes from ncSender's time estimate for each line, not from the arc itself.
- Lengths are in millimetres. Inch programs are checked in millimetres.
- Counting follows the tool chosen at the top when the job ends: a plasma job counts for the electrode and nozzle, a laser job for the laser source.
- Programs longer than 40,000 lines or 4 MB load as usual but are not checked, and their pierces or laser time are not counted. ncSender limits how much work a plugin may do in one go, and this keeps the check well inside it (about 2 seconds at the limit).
- So far this version has been tested **in simulation only**, against a simulated ncSender and grblHAL plasma and fiber laser controller, not yet on a real machine. Reports are welcome.

#### Plans

- **0.2:** THC tuning help and fault monitoring (arc lost, breakaway during a cut).
- **0.3:** cut recovery: restart an interrupted cut from the last pierce.
- **Later:** DXF import, plasma toolpaths with lead-ins, kerf compensation and nesting.

#### Testing

- `npm ci`, then `node tests/plasma.test.cjs` runs 40 tests on the plugin code (`plugin/commands.js`, run the way ncSender runs it) and on the window's logic, plus checks across the files. The release workflow runs them too.
- `node tests/e2e/run_e2e.mjs` opens the real window in Chromium against a simulated ncSender and grblHAL plasma machine (`tests/e2e/sim.mjs`), with the real `commands.js` behind it. It covers every page and button for both tools, blocked cases (a job running, an alarm, no plasma plugin, a focus the head cannot reach, the plugin not running, a dry-run copy), probing hits and misses, Prepare with both auto-focus methods, gas valves, the 3/6/12 kW starting sets, settings writes, consumables and laser hours, the update banner, and every page of both tools at eight screen sizes from 4K to a small phone. It needs Playwright.
- `dotnet run -c Release --project tests/jint` runs `commands.js` in Jint, the engine ncSender runs plugins in, with ncSender's 100 MB limit per call, on the largest programs the plugin still reads, for plasma and laser. It needs the .NET 10 SDK. The release workflow runs it too.

#### License

GPL-3.0. See [LICENSE](LICENSE).

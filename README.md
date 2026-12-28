<img src="plugin/icon.png" width="96" align="right" alt="Plugin icon: a plasma torch with an arc onto a plate and sparks">

### Plasma & Laser Control for ncSender

**Version 0.6.2** · [Download the latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest)

An [ncSender](https://github.com/siganberg/ncSender) plugin for running a CNC **plasma table** or a **fiber laser cutting metal** (1 kW to 12 kW) with **grblHAL**. Both use grblHAL's **plasma plugin** for pierce height, pierce delay, cut height and height control: a plasma THC, or the fiber laser's capacitive height controller, gives UP and DOWN signals. It works with any grblHAL board; it is not tied to one board, cutter, THC, laser source or cutting head. Raytools and WSX cutting heads are supported for auto focus.

A **Laser / Plasma** switch at the top of the window chooses the tool; a new install opens on the laser. Every page then shows that tool's materials, checks, settings, lamps and counters. The **Program** page makes the cutting program from a DXF drawing, for plasma and for the laser. For the laser it uses the layer settings of Raytools' 2DCutAhead: pierce steps, slow start and stop, laser-on delay, extra blow, lead-ins, kerf, micro-joints and cooling points.

![The Plasma & Laser Control window on the laser: on the Devices page the source is set to 1.5 kW, the laser put on the second spindle output, and the starting materials loaded, then compressed air is put on an aux output and the fume extraction on M8. On the Cut page stainless steel with air is chosen. On the Program page a DXF drawing of a bracket is opened, the marking layer left out, arc lead-ins, micro-joints and cooling points set, the preview shows cuts, leads, rapid moves and pierces, and Load into ncSender loads the program. Then a slow start and two pierce steps, Prepare laser cut, and the live laser lamps on the Diagnostics page. Last the switch to plasma: small holes at 60 % speed under the plasma material, and six copies of the same bracket, with lead-ins that keep clear of each part, made and loaded as a plasma program.](docs/window.gif)

Real-time torch height control and the safety interlocks (arc ok, breakaway, emergency stop, door) stay in the firmware and the hardware. They never wait on ncSender. This plugin sets them up, shows what they are doing, and gets each cut ready.

Version 0.1.0 was called Plasma Control. The plugin's id is unchanged, so it updates in place and keeps your settings and counters.

#### What it does for plasma

- **Material library:** pierce height, pierce delay, cut height, cutting speed, kerf, cutting current and THC on/off for each material and thickness. It starts with five mild steel thicknesses (3 to 12 mm) as starting points for a 45 to 50 A air plasma. Check them against your cutter's cut chart.
- **Prepare plasma cut:** checks the machine, the firmware, the program and the material, then sends the material to the controller as a LinuxCNC-style temporary material, `(o=0,ph=…,pd=…,ch=…,fr=…,th=…)`. grblHAL's plasma plugin reads that line. **You start the cut with ncSender's own Start button.** The plugin never starts a job and never fires the torch.
- **Program check:** every program is checked when it loads, and the program is never changed. It reports:
  - a program with no torch-on (M3);
  - cutter compensation (G41/G42), which grblHAL does not support;
  - M4, M6 and aux outputs switched on (M62/M64);
  - Z moves while the torch is on, and rapid moves (G0) with the torch on;
  - arcs the controller would refuse (error 33), and programs made by version 0.5.0 or older that hold a stray full circle;
  - a cutting speed far from the material's;
  - material lines that ncSender would send in capitals, which grblHAL then ignores (see below).
- **Probe surface:** lowers the torch until the probe input trips (a floating head switch or ohmic contact). It sets Z0 at the plate surface, allowing for the floating head travel, then lifts. It uses only absolute moves, so a failed probe leaves nothing in relative mode. Z0 is set and the torch lifts only after the controller reports that the probe touched, so keep the window open until it says the surface was found. The exact lines are shown before anything moves.
- **Dry run:** loads a copy of the program with every M3/M4 taken out, however it is written (M3, M03, M3.0, M 3), and aux outputs switched off instead of on, so you can watch the path without an arc. No copy is made of a program that runs macros or subprograms (G65, M98), uses named parameters or works out its M codes while it runs, because those could still fire.
- **Controller:** reads the firmware settings to see whether the plasma plugin is there, its mode, and which inputs carry arc ok, THC up and THC down. You can change the plasma settings ($350 to $369, $682) there, and they are written only when you press Write and the machine is idle.
- **Live diagnostics:** arc voltage, Arc OK, Torch ON, THC UP, THC DOWN, floating head, breakaway, emergency stop and anti-dive (velocity and void hold), read from grblHAL's status report.
- **Consumables:** pierces and arc-on time for the electrode and nozzle since each was replaced, counted when a job ends (up to the line it reached), with limits you set and one notice when a limit is reached.
- **Updates from the window:** when a new version is out, an **Update now** banner appears at the top of the window.

#### What it does for a fiber laser cutting metal

- **Laser material library:** for each metal and thickness: power (as a share of full power, $30, or $730 for a laser on the second spindle output), cutting speed, assist gas (oxygen, nitrogen or air) and its pressure, nozzle, focus, cut height, pierce height, pierce delay, kerf, height control on or off, and M4 (dynamic) or M3 (constant) power.
- **Starting materials for 1, 1.5, 3, 6 or 12 kW:** mild steel, stainless steel and aluminium, taken from published Raycus / IPG cutting tables for that power (the slower end of each speed range). The 1 and 1.5 kW sets also have **compressed air** materials for 1 to 3 mm sheet; those tables have no air rows, so they use the nitrogen speed and pressure, or a slower published air speed. Choose your source's power on the Devices page and press **Load the starting materials for this power**; materials you added stay. Pierce height and pierce delay are not in those tables and are only starting points. **Tune every material on test cuts.**
- **Prepare laser cut:** checks the controller, the height control inputs, the program, the material and the focus. It then sends pierce height, pierce delay, cut height and height control to grblHAL's plasma plugin, just as for plasma, and lists what to set on the machine: nozzle, focus, gas and pressure. **The laser never fires**, and X, Y and Z do not move. You start the job with ncSender's Start button.
- **Auto focus (off by default):**
  - **Raytools** auto-focus heads through a focus controller such as the ETC_F100 (BM111, BM114S, BM115) take the focus as 0 to 10 V. Plasma & Laser Control sets it on a grblHAL analog output with `M68 E<n> Q<value>`, scaled by the focus at 0 V and at 10 V and the Q values that give those voltages on your board. The BM115's range is ±22.5 mm with a 150 mm lens and ±40 mm with a 200 mm lens.
  - **Raytools BM109, BM110 and BM111** with their own servo drive on step and direction, and **WSX** auto-focus heads (NC30, NC60 and similar), move the focus lens with a servo drive. Wire it as an extra grblHAL axis, home it, and Plasma & Laser Control moves it in machine coordinates with `G53 G0 <axis><position>`.
  - A focus outside the range you set is refused, and nothing is sent.
- **Router programs are left alone:** when the controller has laser mode off ($32 = 0) and the program plunges into the material or changes tools, no notice is shown when it loads and the job is not counted as laser time. A program with M4 is always taken as a laser program.
- **Laser program check:** every program is checked as it loads. It reports:
  - a program with no M3 or M4;
  - S above full power ($30 or $730), where the laser runs at full power whatever the program meant;
  - rapid moves (G0) with the laser on while laser mode is off ($32 = 0), where the beam would cut across the sheet;
  - cutting without the material's assist gas, whether it is switched by M8, M7 or an aux output (M64/M65 P<n>);
  - no pierce dwell (G4) when height control is off for that material, or when the controller has no plasma plugin to pierce;
  - a pierce without beam power: in laser mode ($32 = 1) grblHAL keeps the laser off after a rapid move (G0), also standing still, and with M4 while the head stands still;
  - Z moves during the cut with height control on (lowering from pierce height to cut height is fine);
  - M3 when the material is set to M4, the laser on with S0, and power or speed far from the material's;
  - cutter compensation (G41/G42), tool changes, and material lines grblHAL would ignore.
  Ready to cut also warns when height control is on for the material but the controller is not in Up/down mode.
- **Laser settings on the controller:** the plasma plugin's settings for the height controller, plus laser mode ($32), highest S ($30) and lowest S ($31), and $730 and $731 on controllers with a second spindle output, changed only when you press Write and the machine is idle.
- **Laser diagnostics:** Laser ON, Laser ready (the arc ok input), Height UP, Height DOWN, assist gas (for M8 or M7), anti-dive, door or guard, and emergency stop.
- **Laser hours:** laser-on time since the laser source was replaced, with a limit you set, kept apart from the plasma electrode and nozzle.
- **Layer settings, as in Raytools 2DCutAhead** (under the laser material on the Cut page): pierce power, up to three **pierce steps** (each with its own height, time, power and, optionally, gas pressure and focus), **laser-on delay**, **extra blow** (gas before the first pierce), **slow start** and **slow stop** (length and share of the speed), and the pulse frequency and duty to set on the laser source. All are off until you set them. Programs made on the Program page use them all; programs from elsewhere get only the pierce height, pierce delay and cut height, through the plasma plugin.
- **Probe surface** and **dry run** work for the laser too. After touching, the head lifts by the distance you set, counted from the point where it touched.

#### Making programs from a DXF drawing (Program page)

The Program page works for both tools; plasma and laser keep their own settings on it (plasma starts with 5 mm arc lead-ins, the laser with 2 mm straight ones).

- **Open a DXF** (or drop it on the page). Lines, arcs, circles, polylines with arcs, ellipses, splines and blocks are cut; text and hatches are not, and the page says so. Units come from the drawing, or choose millimetres or inches. Untick layers you do not want cut, such as a marking layer. Layers switched off or frozen in the drawing start unticked. A sheet border or title block on a paper-space layout is left out.
- **Parts and holes are found by themselves:** closed outlines are parts, outlines inside them are holes, and a part inside a hole (a washer in a cut-out) is a part again. Lines drawn twice are cut once. The page warns when parts touch, cross or lie closer together than the kerf.
- **Kerf compensation** from the material's kerf: parts grow and holes shrink by half the kerf, with rounded outside corners and sharp inside corners.
- **Order:** holes before their part, a part inside a hole before that hole (its slug would drop with the part on it), open lines first. Nearest part next, or row by row.
- **Lead-in** (straight, arc or none) on the scrap side, shortened to fit small holes. It keeps clear of the other parts and copies: where there is no room, the cut starts on another side or with a shorter lead-in, and the page says when a cut has to be pierced on the line. **Lead-out**, **overcut**, or a negative overcut that leaves a small tab.
- **Micro-joints** (beam-off gaps that hold the part in the sheet), outside contours only unless you ask for holes too. **Cooling points** at corners sharper than an angle you set. Holes smaller than a size you set can be skipped.
- **Copies** of the drawing in a grid with a gap (a new install starts with 10 mm for plasma and 5 mm for the laser).
- **Pierce and height control:** with grblHAL's plasma plugin the program sends the material line and the plugin pierces and runs the height control (the program uses M3 throughout). Without it, the program pierces with G4 dwells at the pierce height and sets the cut height above Z0 itself.
- **Auto focus and gas pressure** are set before each pierce when they are set up on the Devices page: focus with M68 (0 to 10 V) or the focus axis (servo drive, moved with G1 while the beam is on so it is not blanked), pressure with M68 on a proportional valve. A focus or pressure outside the range you set makes no program, and the two cannot share one analog output.
- **Preview** of the cut, leads, rapid moves, pierces, micro-joints and cooling points, with the number of pierces, cut length and laser time.
- **Fume extraction** is switched on before the first move and off at the end, when you choose its output (M8, M7 or an aux output) on the Devices page. Off by default.
- **Load into ncSender** saves the program in ncSender's files and loads it; it is refused while a job runs. **Download G-code** saves it instead. **Loading never fires the laser and never moves the machine.** The program is then checked like any other.
- Arcs are written as G2/G3; ellipses and splines as short lines within 0.01 mm.
- **The head lifts after every cut** before the rapid move to the next one, so a part that tipped up cannot catch it.

**For plasma** the program needs grblHAL's plasma plugin, which waits for arc OK, pierces and runs the torch height control:
- The plasma material line (pierce height, pierce delay, cut height, speed, kerf, current, THC) goes at the top; each cut is fired with M3 at the pierce height and stopped with M5.
- **Program settings** under the plasma material on the Cut page: a **slow start** (the first millimetres cut slower), and **small holes**: holes narrower than the size you set are cut at a share of the speed, which makes them rounder. A common start is holes under 2.5 times the thickness at 60 %. Off until you set them.
- Holes smaller across than the sheet is thick are reported: plasma does not cut them cleanly.
- Micro-joints, cooling points, gas, focus and power are laser settings and are not shown for plasma.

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
- **$30 set to the S that means full power** (often 1000 or 255), and programs written for that range. On a controller with a second spindle output, choose on the Devices page which output the laser is on; the second one uses $730.
- **The laser loaded in ncSender Pro** (hold the Laser button on the main screen, version 2.0.380 or later). ncSender then turns laser mode ($32) on. Ready to cut warns when it is off.
- **Laser mode** ($32): with it on, grblHAL switches the laser off during rapid moves. With it off, the program must switch the laser off (M5) before each rapid move; the program check looks for that.
- **Assist gas valves** on M8 (flood), M7 (mist) or aux outputs, or switched by hand. Choose which for each gas on the Devices page.
- Optional: a **proportional gas valve** with a 0 to 10 V input on an analog output, for programs made on the Program page to set the pierce and cut pressure.
- For auto focus: a free **analog output** (0 to 10 V focus controller) or a homed **extra axis** (focus servo drive).

Switching one machine between plasma and laser can mean changing $32 and the plasma mode settings too. The Controller page shows them for the chosen tool.

#### Install

1. Download the zip from the [latest release](https://github.com/Gedas-dev/ncsender-plugin-plasma-control/releases/latest). In ncSender open **Settings → Plugins → Install Plugin** and choose the zip. Do not unzip it. If you have Plasma Control 0.1.0, the **Update now** banner in its window does the same.
2. Open **Plasma & Laser Control** from the plugin toolbar and choose **Plasma** or **Laser** at the top.
3. On the **Controller** page, press **Read again** and check that nothing is marked red.
4. On the **Devices** page, name your machine and its parts. For plasma, set the floating head travel. For the laser, choose the source power, the cutting head and its focus method, the probe offset, and how each gas and the fume extraction are switched.
5. Load a program (or make one from a DXF on the **Program** page), pick the material on the **Cut** page and press **Prepare**. For plasma, set the cutter to the current shown; for the laser, fit the nozzle, set the focus (unless auto focus does it) and the gas pressure shown. Then press Start in ncSender.

#### Good to know

- **Live readings** ask the controller for a full status report once a second while the Diagnostics page's switch is on. Each report also shows in ncSender's terminal. Turn the switch off when you don't need it. It is off each time the window opens.
- The cutting current is set on the cutter itself. Plasma & Laser Control keeps it with the material so the window can tell you what to set.
- Arc-on time comes from ncSender's time estimate for each line, not from the arc itself.
- Lengths are in millimetres. Inch programs are checked in millimetres.
- Counting follows the tool chosen at the top when the job ends: a plasma job counts for the electrode and nozzle, a laser job for the laser source.
- Programs longer than 40,000 lines or 4 MB load as usual but are not checked, and their pierces or laser time are not counted. ncSender limits how much work a plugin may do in one go, and this keeps the check well inside it (about 2 seconds at the limit).
- **Programs written by 2DCutAhead** for the Raytools XC3000 controller are not read yet. Make the program from the DXF on the Program page instead, with the same layer settings.
- The Program page does not nest: it cuts the drawing as placed, in copies on a grid. Nest the parts in your CAD or nesting program and save the sheet as one DXF.
- **Programs made by version 0.5.0 or older** should be made again: at a rounded corner they can hold a small full circle that cuts into the part. The program check points them out.
- **Laser programs made by version 0.4.0 or older** should be made again: in laser mode their pierce has no beam power. The program check points them out.

#### Plans

- Reading programs written by 2DCutAhead, once a sample is in hand.
- Cut recovery: restart an interrupted cut from the last pierce.
- THC tuning help and fault monitoring (arc lost, breakaway during a cut).
- True-shape nesting.

#### Testing

- `npm ci`, then `node tests/plasma.test.cjs` runs 59 tests on the plugin code (`plugin/commands.js`, run the way ncSender runs it) and on the window's logic, plus checks across the files. The dry run is tried on 20,000 random lines. The release workflow runs them too.
- `node tests/cam.test.cjs` runs 30 tests on the Program page's DXF reader and program maker: every entity type, units, blocks, broken and random drawings, kerf lengths against the offset formula, direction and order, leads, micro-joints, slow start and stop, cooling points, pierce steps, focus and pressure, rounded corners, small gaps, duplicate lines, lead-ins that keep clear of every part, and plasma programs. Every made program is replayed and passed through the plugin's own laser check.
- `node tests/e2e/run_e2e.mjs` opens the real window in Chromium against a simulated ncSender and grblHAL plasma machine (`tests/e2e/sim.mjs`), with the real `commands.js` behind it. It covers every page and button for both tools, the Program page (opening a DXF, layers, settings, Load and Download, a job running, a refused upload, files that are not DXF, focus out of range, no plasma plugin), blocked cases (a job running, an alarm, no plasma plugin, a focus the head cannot reach, the plugin not running, a dry-run copy), probing hits, misses and refusals, Prepare with both auto-focus methods, gas valves, the starting sets for each power, the extraction, settings writes, consumables and laser hours, the update banner, and every page of both tools at eight screen sizes from 4K to a small phone. It needs Playwright, with its Chromium or an installed Chrome.
- `dotnet run -c Release --project tests/jint` runs `commands.js` in Jint, the engine ncSender runs plugins in, with ncSender's 100 MB limit per call, on the largest programs the plugin still reads, the dry run included, for plasma and laser, and on a 2,000-hole program made by the Program page. It needs the .NET 10 SDK. The release workflow runs it too.

#### License

GPL-3.0. See [LICENSE](LICENSE).

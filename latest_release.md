## What's Changed

### Improvements
- **Height control check**: Ready to cut now warns when height control is on for the laser material but the controller is not in Up/down mode, so it would not follow the sheet.
- **Drawing layers**: layers that are switched off or frozen in the DXF start unticked, and shapes hidden in the drawing are not cut. The page tells you when it leaves something out.
- **Laser and torch time**: the time on the Program page now counts slow start, slow stop and slower small holes.
- **Raytools focus**: the Devices page now explains both ways to set the focus, with a servo drive (BM109, BM110, BM111) or with a 0 to 10 V focus controller.

### Bug Fixes
- **Laser ON lamp**: it could go dark while the laser was on. It now stays lit until the controller says the laser is off. The assist gas lamp had the same fault.
- **Probe surface**: when the machine was moved while the question was open, the probe went to the wrong depth. Nothing is sent now, and the window asks you to probe again.
- **Starting materials**: after choosing another laser power, Restore on the Materials page added the materials of the old power. It now adds those of the power you chose.
- **Your own materials**: a material you named K1, K3, K6 or similar was deleted when you loaded the starting materials of another power. It now stays.
- **Controller page**: Check again no longer throws away values you have typed but not written. When the controller refuses a value, the page shows what it really has.
- **Refused values**: a number out of range on the Devices or Program page stayed on the screen although it was not used. The value in use now comes back when you leave the field.
- **Program check**: G52 and G43.1 are no longer read as moves.
- **Closing the window**: closing it during Prepare, a test or a probe no longer causes errors.

![The Plasma & Laser Control window in version 0.5.2](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.5.2/docs/window.gif)

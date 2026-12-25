## What's Changed

### New Features
- **Laser on the second spindle output**: controllers with two spindle outputs have two power ranges, $30 and $730. The Devices page now lets you choose which output the laser is on, and programs, the program check and the Cut page use the right range.
- **Laser as a tool in ncSender Pro**: Ready to cut now warns when laser mode is off and tells you how to load the laser with ncSender's Laser button.

### Improvements
- **Controller page**: the highest and lowest S of the second spindle output ($730 and $731) are shown and can be changed.

### Bug Fixes
- **Laser power**: with the laser on the second spindle output, power was scaled to the main spindle, so a low power could burn at full power. Until you choose the output, the lower range is used. Programs made for such a controller with an earlier version should be made again.
- **Check when a program loads**: it used the laser mode and power range from the last time the window was open. It now uses the controller's values of this moment, also after ncSender loads or unloads the laser.

![The Plasma & Laser Control window in version 0.6.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.6.0/docs/window.gif)

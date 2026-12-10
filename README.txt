EWOD UI - Clean Detection Controls V5.0

WHAT CHANGED
- Removed the separate 'Analyze Again (All Electrodes)' UI and its manual scan code.
  The read-only preview continues to analyze all calibrated electrode masks over frames.
- Hid the redundant 'Restore Saved Magenta' button. Existing calibration data,
  Restore Reference, and Show/Hide Magenta are untouched.
- Removed 'Save Empty Reference' button. 'Capture Empty Chip' now automatically
  saves the captured full-frame empty-chip image to the same local browser storage
  key used by previous versions. 'Load Empty Reference' remains for later use.
- Kept Camera, ROI, drop detection, mouse-only panel resizing and DropBot logic unchanged.

INSTALL
1. Stop Flask (Control+C).
2. In Terminal:
   cd ~/ewod-ui
   cp static/js/ui-controls.js static/js/ui-controls.js.before-v5.0
   unzip -o ~/Downloads/ewod-clean-controls-v5.0.zip -d ~/ewod-ui
   python app.py
3. Chrome: Command+Shift+R.

TEST
- Confirm the 3 removed controls are not shown.
- Do NOT click 'Capture Empty Chip' with droplets on the chip.
- When the chip really is empty and the physical view is unchanged,
  click 'Capture Empty Chip' once. Check 'Background captured and saved automatically'.
- Refresh: click 'Load Empty Reference'; confirm the physical setup is unchanged.
- Click 'Preview Detection (No Actuation)': the detector should analyze internally.

SAFETY
- This is a UI convenience change, not validation of real-droplet recognition.
- Changing camera/device, physical chip/ITO, resolution, zoom, pan, or lighting
  may invalidate a saved background even when software signatures appear to match.
- Do not overwrite a valid background with a droplet present.
- No automatic actuation is added.

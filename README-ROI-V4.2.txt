EWOD V4.2 — Adjustable ROI + Calibrated Droplet Scoring
========================================================

Only two runtime files have changed. The active eight-point calibration code,
SVG geometry, DropBot channel mapping, app.py, and hardware controls are NOT
changed by this patch.

INSTALL (from ~/ewod-ui after downloading):
  cd ~/ewod-ui
  cp static/js/ui-controls.js static/js/ui-controls.js.v4.1-backup
  cp static/css/style.css static/css/style.css.v4.1-backup
  unzip -o ~/Downloads/ewod-roi-vision-v4.2.zip -d ~/ewod-ui
  # Restart Flask and hard-reload Chrome (Command+Shift+R).

IN THE BROWSER:
  1. Do NOT reset the saved 8-point calibration.
  2. Click Adjust Yellow ROI, drag the yellow region/drag a corner, Save ROI.
  3. Click Capture Empty Chip (ITO glass in place, no droplet).
  4. Verify magenta electrodes using Precision Align + Check. You must see PASS.
  5. Then Vision ON, and test only on a stationary single droplet.

WHAT CHANGED:
  - ROI is draggable/resizable with four handles, saved in browser localStorage.
  - ROI changes require a new empty-chip background capture.
  - Camera processing now uses the same digital zoom/pan transform as calibration.
  - Electrode scoring now projects real SVG electrode paths with ewodProject,
    rather than stretching bounding boxes across the yellow ROI.
  - Vision ON requires a successfully verified calibration.
  - Changes to view invalidate the background to avoid stale droplet positions.

WHAT IS NOT YET VERIFIED/FIXED:
  - The zigzag edge orientation versus actual fabricated PCB/Gerber; do not
    mirror SVG geometry or apply hardware channel mappings based on these views.
  - Actual droplet-detection sensitivity and false positives in a wet lab.
  - Browser interaction tests could not be run in this environment; JavaScript
    syntax checks passed. Validate edit/drag/reload and physical chip manually.

ROLLBACK:
  cp static/js/ui-controls.js.v4.1-backup static/js/ui-controls.js
  cp static/css/style.css.v4.1-backup static/css/style.css
  # Restart Flask and hard-reload.

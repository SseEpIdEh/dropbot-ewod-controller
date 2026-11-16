EWOD UI V4.7 — Browser Layout + ROI Reference Fix

FILE CHANGED
  static/js/ui-controls.js

WHAT'S NEW
  * Browser layout toolbar above the main UI:
    Camera <- / Camera -> to swap the two UI columns.
    Left width percentage slider to resize the columns.
    Drag lower-right corner of each panel to change panel height.
    Layout preferences persist in browser localStorage.
    Reset layout restores defaults.
  * ROI: If you only move/resize the yellow ROI while keeping the SAME
    physical camera/chip/ITO/lighting and the SAME camera resolution, zoom
    and pan, a previously loaded full-frame empty-chip reference is retained.
    A full-frame saved reference can be loaded with a different ROI in the
    same camera view. Changes to camera view still invalidate it.
  * Based on the UI V4.6 source (analyzed droplet markers + annotated recording).
    Calibration geometry, SVG, and DropBot actuation logic were not changed.

INSTALL (from Mac Terminal)
  cd ~/ewod-ui
  cp static/js/ui-controls.js static/js/ui-controls.js.before-v4.7
  unzip -o ~/Downloads/ewod-layout-and-roi-v4.7.zip -d ~/ewod-ui
  python app.py

Stop running Flask with Control+C before starting the new server.
Hard refresh Chrome with Command+Shift+R.
Check heading: Droplet Vision V4.7 - Detection + Flexible Layout.

TEST
  1) In Browser layout click Camera <- and Camera ->. Drag Left width slider.
  2) Resize individual panel heights at lower-right corner. Refresh and verify.
  3) Select exact camera/zoom/pan used for saved empty reference.
  4) Adjust yellow ROI -> Save ROI, then Load Empty Reference.
     No recapture required if only ROI changed and camera/chip/ITO/lighting
     stayed physically unchanged.
  5) Start Preview Detection (No Actuation) with the saved reference.

IMPORTANT
  This does NOT certify droplet detection or pass the precision alignment
  test; Preview remains read-only. If camera/chip/ITO/lighting changed,
  recapture a new empty background with NO droplet. If saved reference won't
  load, see its specific error message. Do not disable hardware safety.

ROLLBACK
  cp ~/ewod-ui/static/js/ui-controls.js.before-v4.7 ~/ewod-ui/static/js/ui-controls.js
  Restart Flask and hard refresh Chrome.

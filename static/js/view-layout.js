// Screen layout helpers (no hardware, no vision maths):
//   1. two columns: DropBot control, camera, protocol on the left;
//      chip drawing, Phase 1, measurements, graph on the right,
//   2. the camera picture can be magnified where the mouse points,
//   3. the old "Capacitance Sensing" box and the old vision test sections
//      (V4.8 debug, V4.10 - V4.12) are hidden. Nothing is deleted: the
//      "Show old vision test tools" button under the camera brings the
//      vision sections back.
// The magnifier only changes what you SEE. The frames used by the vision
// and by the recordings are untouched, so a calibration stays valid.
(function () {
    "use strict";

    const style = document.createElement("style");
    style.textContent = `
        #ewod-view-row {
            display:grid; gap:16px; align-items:start; box-sizing:border-box;
            grid-template-columns:minmax(0,var(--ewod-view-split,60%)) 12px minmax(0,1fr);
            column-gap:2px; margin-bottom:16px;
        }
        #ewod-view-row > .ewod-view-col {
            display:flex; flex-direction:column; gap:16px; min-width:0;
        }
        #ewod-view-row .ewod-view-col > .card {
            min-width:0; width:auto!important; max-width:100%; margin:0;
            box-sizing:border-box; resize:vertical; overflow:auto;
        }
        body:not(.ewod-show-old-vision) .ewod-old-vision {display:none!important;}
        #ewod-old-vision-toggle {margin-top:10px; font-size:13px;}
        .vision-controls > .vision-title {cursor:pointer; user-select:none;}
        .vision-controls > .vision-title::before {content:"▾ ";}
        .vision-controls.ewod-collapsed > .vision-title::before {content:"▸ ";}
        .vision-controls.ewod-collapsed > .vision-title::after {
            content:"  (click to open)"; font-weight:400; font-size:13px; color:#555;
        }
        .vision-controls.ewod-collapsed > :not(.vision-title) {display:none!important;}
        .ewod-fold-title {cursor:pointer; user-select:none;}
        .ewod-fold-title::before {content:"▾ "; font-size:.8em;}
        .ewod-card-folded > .ewod-fold-title::before {content:"▸ ";}
        .ewod-card-folded > :not(.ewod-fold-title) {display:none!important;}
        .ewod-card-folded {min-height:0!important; height:auto!important; resize:none!important;}
        .ewod-about {font-size:14px; color:#333; margin:2px 0 10px; line-height:1.4;}
        .protocol-panel h3.ewod-group {font-size:15px; margin:14px 0 6px; color:#1a3a6b;}
        .protocol-panel details.ewod-arrival {margin:8px 0; padding:6px 10px;
            border:1px solid #d0d7e2; border-radius:8px; background:#f8fafc;}
        .protocol-panel details.ewod-arrival > summary {cursor:pointer; font-size:14px; font-weight:600;}
        /* channel numbers on the pads: white with a dark edge, readable on
           blue, yellow and light pads alike */
        .electrode-id-label {
            fill:#fff!important; stroke:#000; stroke-width:0.55px;
            paint-order:stroke fill; stroke-linejoin:round;
            font-size:2.6px!important; font-weight:800!important;
        }
        #ewod-view-divider {
            align-self:stretch; cursor:col-resize; border-radius:4px;
            background:#d0d7e2; margin:0 4px; min-height:200px; touch-action:none;
        }
        #ewod-view-divider:hover, body.ewod-dragging-view #ewod-view-divider {background:#6478ad;}
        body.ewod-dragging-view {cursor:col-resize!important; user-select:none!important;}
        #ewod-view-row .camera-container {
            cursor:crosshair; max-height:none; width:100%;
        }
        #ewod-view-row .ewod-zoom-viewport {overflow:hidden; position:relative;}
        #ewod-view-row .camera-container video,
        #ewod-view-row .camera-container .vision-stage {max-width:100%; width:100%;}
        #ewod-view-row .svg-wrapper svg {max-width:100%; height:auto;}
        .ewod-view-zoom-bar {
            display:flex; flex-wrap:wrap; gap:8px; align-items:center;
            margin:6px 0; font-size:14px;
        }
        .ewod-view-zoom-bar button {min-width:34px;}
        .ewod-view-zoom-bar .hint {color:#444;}
        .capacitance-panel {display:none!important;}
        /* not used any more; hidden, not removed, because other parts of
           the page still write their numbers into these boxes */
        .measurements-panel, .graph-panel {display:none!important;}
        @media(max-width:900px) {
            #ewod-view-row {grid-template-columns:minmax(0,1fr);}
            #ewod-view-divider {display:none;}
        }
    `;
    document.head.appendChild(style);

    // ---- 3. old vision test sections: hidden unless asked for --------------
    const OLD_TITLES = ["Detection Debug", "Experimental V4.10",
                        "Experimental V4.11", "Experimental V4.12"];
    function markOldVision() {
        for (const box of document.querySelectorAll("details")) {
            const title = (box.querySelector("summary") || {}).textContent || "";
            if (OLD_TITLES.some(t => title.trim().startsWith(t))) box.classList.add("ewod-old-vision");
        }
    }

    // ---- 4. the vision settings box folds away ------------------------------
    function foldVision() {
        const box = document.querySelector(".vision-controls");
        const title = box && box.querySelector(":scope > .vision-title");
        if (!box || !title || box.dataset.ewodFold) return;
        box.dataset.ewodFold = "1";
        const KEY = "ewod.view.visionOpen";
        let open = false;
        try { open = localStorage.getItem(KEY) === "1"; } catch (error) { /* closed */ }
        box.classList.toggle("ewod-collapsed", !open);
        title.title = "Click to show or hide the vision settings";
        title.addEventListener("click", () => {
            const closed = box.classList.toggle("ewod-collapsed");
            try { localStorage.setItem(KEY, closed ? "0" : "1"); } catch (error) { /* not saved */ }
        });
    }

    // ---- 5. the two ways to run: clear names, and they fold away ----------
    function foldable(card, key) {
        const title = card && card.querySelector(":scope > h2");
        if (!title || title.classList.contains("ewod-fold-title")) return;
        title.classList.add("ewod-fold-title");
        title.title = "Click to fold or open this box";
        const KEY = "ewod.view.folded." + key;
        let folded = false;
        try { folded = localStorage.getItem(KEY) === "1"; } catch (error) { /* open */ }
        card.classList.toggle("ewod-card-folded", folded);
        title.addEventListener("click", () => {
            const now = card.classList.toggle("ewod-card-folded");
            if (now) card.style.height = "";
            try { localStorage.setItem(KEY, now ? "1" : "0"); } catch (error) { /* not saved */ }
        });
    }

    function tidyProtocol() {
        const card = document.querySelector(".protocol-panel");
        if (!card || card.dataset.ewodTidy) return;
        card.dataset.ewodTidy = "1";
        const title = card.querySelector(":scope > h2");
        if (title) title.textContent = "Manual protocol";
        const about = document.createElement("p");
        about.className = "ewod-about";
        about.innerHTML = "You decide which pads switch on at each step. Use this for split, " +
            "merge and dispense. <b>How:</b> 1) click the pads on the chip drawing, " +
            "2) set the time and voltage, 3) press <b>Add Current Selection</b>. Repeat, then press Play.";
        if (title) title.after(about);

        const heading = text => {
            const h = document.createElement("h3");
            h.className = "ewod-group"; h.textContent = text; return h;
        };
        const inputs = card.querySelector(".protocol-inputs");
        const actions = card.querySelectorAll(".protocol-actions");
        const navigation = card.querySelector(".protocol-navigation");
        const table = card.querySelector(".protocol-table-wrapper");
        if (inputs) inputs.before(heading("A. Settings for the next step"));

        // arrival rules are optional: keep them together, folded
        const rule = document.getElementById("step-done-rule");
        if (inputs && rule && actions.length >= 2) {
            const box = document.createElement("details");
            box.className = "ewod-arrival";
            const summary = document.createElement("summary");
            summary.textContent = "Arrival options (optional): end a step as soon as the droplet arrives";
            const inner = document.createElement("div");
            inner.className = inputs.className;
            for (const id of ["step-done-rule", "step-min-time", "step-arrival-level"]) {
                const label = document.getElementById(id) && document.getElementById(id).closest("label");
                if (label) inner.appendChild(label);
            }
            box.append(summary, inner, actions[0]);      // actions[0] = the two arrival calibration buttons
            box.open = rule.value !== "fixed";
            inputs.after(box);
        }
        const build = actions.length >= 2 ? actions[1] : actions[0];
        if (build) build.before(heading("B. Build the list of steps"));
        if (navigation) navigation.before(heading("C. Play"));
        if (table) table.before(heading("Steps"));
    }

    // ---- 1. two columns ---------------------------------------------------
    function arrange() {
        const main = document.querySelector("main.main-layout");
        const camera = document.querySelector(".camera-panel");
        const chip = document.querySelector(".chip-panel");
        if (!main || !camera || !chip || document.getElementById("ewod-view-row")) return;

        const row = document.createElement("div");
        row.id = "ewod-view-row";
        const mainStyle = getComputedStyle(main);
        row.style.paddingLeft = mainStyle.paddingLeft;
        row.style.paddingRight = mainStyle.paddingRight;
        row.style.marginLeft = mainStyle.marginLeft;
        row.style.marginRight = mainStyle.marginRight;
        row.style.maxWidth = mainStyle.maxWidth;
        const divider = document.createElement("div");
        divider.id = "ewod-view-divider";
        divider.title = "Drag sideways to give the camera more or less room";
        main.parentElement.insertBefore(row, main);
        const leftCol = document.createElement("div");
        const rightCol = document.createElement("div");
        leftCol.className = rightCol.className = "ewod-view-col";
        row.append(leftCol, divider, rightCol);
        const place = (column, selectors) => {
            for (const selector of selectors) {
                const card = document.querySelector(selector);
                if (!card) continue;
                card.style.width = "";
                card.style.height = "";
                column.appendChild(card);
            }
        };
        place(leftCol, [".hardware-panel", ".camera-panel", ".protocol-panel"]);
        place(rightCol, [".chip-panel", "#phase1-panel", ".measurements-panel", ".graph-panel"]);
        // the old two columns are empty now
        if (!main.querySelector(".card")) main.style.setProperty("display", "none", "important");

        tidyProtocol();
        foldable(document.querySelector(".protocol-panel"), "protocol");
        foldable(document.querySelector("#phase1-panel"), "phase1");
        markOldVision(); foldVision();
        setTimeout(() => { markOldVision(); foldVision(); }, 1000);
        setTimeout(() => { markOldVision(); foldVision(); }, 4000);
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.id = "ewod-old-vision-toggle";
        const label = () => {
            toggle.textContent = document.body.classList.contains("ewod-show-old-vision")
                ? "Hide old vision test tools" : "Show old vision test tools";
        };
        toggle.addEventListener("click", () => {
            markOldVision();
            document.body.classList.toggle("ewod-show-old-vision");
            label();
        });
        label();
        camera.appendChild(toggle);

        // remembered split between the two columns
        const KEY = "ewod.view.split";
        let split = 60;
        try { split = Number(localStorage.getItem(KEY)) || 60; } catch (error) { /* default */ }
        const setSplit = value => {
            split = Math.max(35, Math.min(80, Math.round(value)));
            row.style.setProperty("--ewod-view-split", split + "%");
            try { localStorage.setItem(KEY, String(split)); } catch (error) { /* not saved */ }
        };
        setSplit(split);
        divider.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            event.preventDefault();
            divider.setPointerCapture(event.pointerId);
            document.body.classList.add("ewod-dragging-view");
        });
        divider.addEventListener("pointermove", event => {
            if (!divider.hasPointerCapture(event.pointerId)) return;
            const box = row.getBoundingClientRect();
            if (box.width > 100) setSplit(100 * (event.clientX - box.left) / box.width);
        });
        const endDrag = event => {
            if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
            document.body.classList.remove("ewod-dragging-view");
        };
        divider.addEventListener("pointerup", endDrag);
        divider.addEventListener("pointercancel", endDrag);

        magnifier(camera.querySelector(".camera-container"),
            box => box.querySelector(".vision-stage") || box.querySelector("video"),
            "This does not change what the vision sees.");
        magnifier(chip.querySelector(".svg-wrapper"),
            box => box.querySelector("svg"),
            "Clicking a pad still works when zoomed.");
    }

    // ---- 2. magnifier: zoom where the mouse points ------------------------
    function magnifier(viewport, findContent, note) {
        if (!viewport) return;
        const content = () => findContent(viewport);
        let scale = 1, tx = 0, ty = 0, applied = 1;
        viewport.classList.add("ewod-zoom-viewport");

        const bar = document.createElement("div");
        bar.className = "ewod-view-zoom-bar";
        bar.innerHTML = `
            <strong>View</strong>
            <button type="button" data-zoom="out" title="Zoom out">−</button>
            <button type="button" data-zoom="in" title="Zoom in">+</button>
            <button type="button" data-zoom="fit" title="Show the whole picture">Fit</button>
            <span class="ewod-view-zoom-value">1.0×</span>
            <span class="hint">Pinch, or hold ⌘ / Ctrl and scroll, to zoom where the mouse points.
                When zoomed, scroll or hold Shift and drag to move. ${note}</span>`;
        viewport.parentElement.insertBefore(bar, viewport);
        const label = bar.querySelector(".ewod-view-zoom-value");

        function apply() {
            const node = content();
            if (!node) return;
            const maxX = 0, maxY = 0;
            // size of the picture before any magnifying (works for <svg> too)
            const shown = node.getBoundingClientRect();
            const baseW = shown.width / applied, baseH = shown.height / applied;
            const minX = Math.min(0, viewport.clientWidth - baseW * scale);
            const minY = Math.min(0, viewport.clientHeight - baseH * scale);
            tx = Math.max(minX, Math.min(maxX, tx));
            ty = Math.max(minY, Math.min(maxY, ty));
            node.style.transformOrigin = scale === 1 ? "" : "0 0";
            node.style.transform = scale === 1 ? "" : `translate(${tx}px,${ty}px) scale(${scale})`;
            applied = scale;
            label.textContent = scale.toFixed(1) + "×";
        }

        function zoomAt(clientX, clientY, factor) {
            const box = viewport.getBoundingClientRect();
            const cx = clientX - box.left, cy = clientY - box.top;
            const next = Math.max(1, Math.min(10, scale * factor));
            if (next === scale) return;
            // keep the point under the mouse where it is
            tx = cx - (cx - tx) * next / scale;
            ty = cy - (cy - ty) * next / scale;
            scale = next;
            if (scale === 1) { tx = 0; ty = 0; }
            apply();
        }

        viewport.addEventListener("wheel", event => {
            if (event.ctrlKey || event.metaKey) {           // pinch, or Ctrl/⌘ + scroll
                event.preventDefault();
                zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.01));
            } else if (scale > 1) {                          // move the zoomed picture
                event.preventDefault();
                tx -= event.deltaX; ty -= event.deltaY;
                apply();
            }
        }, {passive: false});

        let drag = null;
        viewport.addEventListener("pointerdown", event => {
            if (!event.shiftKey || scale === 1 || event.button !== 0) return;
            event.preventDefault(); event.stopPropagation();
            drag = {x: event.clientX, y: event.clientY, tx: tx, ty: ty};
            viewport.setPointerCapture(event.pointerId);
        }, true);
        viewport.addEventListener("pointermove", event => {
            if (!drag) return;
            tx = drag.tx + event.clientX - drag.x;
            ty = drag.ty + event.clientY - drag.y;
            apply();
        });
        const endPan = event => {
            if (drag && viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
            drag = null;
        };
        viewport.addEventListener("pointerup", endPan);
        viewport.addEventListener("pointercancel", endPan);

        bar.addEventListener("click", event => {
            const kind = event.target.dataset && event.target.dataset.zoom;
            if (!kind) return;
            const box = viewport.getBoundingClientRect();
            const mx = box.left + box.width / 2, my = box.top + box.height / 2;
            if (kind === "fit") { scale = 1; tx = 0; ty = 0; apply(); }
            else zoomAt(mx, my, kind === "in" ? 1.5 : 1 / 1.5);
        });
        window.addEventListener("resize", apply);

        // the old slider changes the frames the vision analyses: say so
        const slider = document.getElementById("camera-zoom");
        if (slider) {
            slider.title = "This zoom changes what the vision sees. Keep 1.0× for experiments; use View above to look closer.";
            const lab = document.querySelector("label[for='camera-zoom']");
            if (lab) lab.textContent = "Vision zoom (keep 1.0×)";
        }
    }

    // other scripts build parts of the page at load: arrange after them
    if (document.readyState === "complete") setTimeout(arrange, 0);
    else window.addEventListener("load", () => setTimeout(arrange, 0));
})();

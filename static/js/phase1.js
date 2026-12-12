// Phase 1 experiment panel: calibration of both sensors, the four
// controllers, the live table and automatic video capture.
// The decisions are made on the server (phase1.py). This file only
//   1. sends the camera coverage of every electrode to the server,
//   2. starts and stops runs,
//   3. shows the table and records the camera for each run.
(function () {
    "use strict";

    const $ = id => document.getElementById(id);
    if (!$("phase1-panel")) return;

    const statusLine = $("p1-status");
    const visionLine = $("p1-vision");
    const tableBody = $("p1-table").querySelector("tbody");
    const calBody = $("p1-cal-table").querySelector("tbody");
    let shownRows = 0;
    let shownRun = null;
    let wasRunning = false;
    let recorder = null;
    let recordedChunks = [];

    const realtimeOn = () => Boolean($("realtime-mode") && $("realtime-mode").checked);
    const number = id => Number($(id).value);

    async function post(url, body) {
        const response = await fetch(url, {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify(body || {})
        });
        let result = {};
        try { result = await response.json(); } catch (error) { result = {}; }
        if (!response.ok || result.ok === false) {
            throw new Error(result.error || `HTTP ${response.status}`);
        }
        return result;
    }

    // ---- 1. camera coverage -> server ------------------------------------
    // ui-controls.js publishes window.ewodElectrodeCoverage for every
    // analysed frame while Vision (or the read-only preview) is on.
    let lastSent = 0;
    setInterval(() => {
        const c = window.ewodElectrodeCoverage;
        if (!c || c.wallMs === lastSent || Date.now() - c.wallMs > 800) return;
        lastSent = c.wallMs;
        fetch("/api/phase1/vision", {
            method: "POST",
            headers: {"Content-Type": "application/json"},
            body: JSON.stringify({coverage: c.byChannel, client_ms: c.wallMs})
        }).catch(() => {});
    }, 120);

    function showVision(live) {
        const c = window.ewodElectrodeCoverage;
        const ch = String(number("p1-channel"));
        const fresh = c && Date.now() - c.wallMs < 1000;
        const value = fresh && c.byChannel[ch] !== undefined
            ? `${(100 * c.byChannel[ch]).toFixed(0)}% of ch ${ch} looks changed`
            : (fresh ? `ch ${ch} is not inside the analysed camera region` : "");
        visionLine.textContent = fresh && live
            ? `Camera coverage: live. ${value}`
            : "Camera coverage: NOT arriving. Start the camera, capture the " +
              "empty chip and switch Vision on (or Preview).";
        visionLine.className = fresh && live ? "p1-ok" : "p1-warn";
    }

    // ---- 2. calibration ----------------------------------------------------
    const fmt = (v, d) => (v === null || v === undefined) ? "–" : Number(v).toFixed(d);

    function showCalibration(data) {
        calBody.innerHTML = "";
        const channels = Object.keys(data.calibration || {}).sort((a, b) => a - b);
        for (const ch of channels) {
            for (const state of ["empty", "partial", "full"]) {
                const r = data.calibration[ch][state];
                if (!r) continue;
                const tr = document.createElement("tr");
                tr.innerHTML = `<td>${ch}</td><td>${state}</td>` +
                    `<td>${fmt(r.cap_pf_mean, 3)} ± ${fmt(r.cap_pf_std, 3)}</td>` +
                    `<td>${r.vision_mean === null ? "–" : (100 * r.vision_mean).toFixed(1) + "%"}</td><td></td>`;
                calBody.appendChild(tr);
            }
            // One "Delete" button per channel, on its last row.
            if (calBody.lastChild) {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = `Delete ch ${ch}`;
                button.addEventListener("click", () => clearCalibration(Number(ch)));
                calBody.lastChild.lastChild.appendChild(button);
            }
            const s = (data.summary || {})[ch] || {};
            if (s.cap_step !== undefined) {
                const tr = document.createElement("tr");
                const ratio = s.cap_step_over_noise;
                const good = s.cap_step > 0 && ratio !== null && ratio >= 5;
                tr.className = good ? "p1-ok" : "p1-warn";
                tr.innerHTML = `<td>${ch}</td><td colspan="4">capacitance step ` +
                    `full − empty = ${fmt(s.cap_step, 3)} pF, ` +
                    `${ratio === null ? "?" : fmt(ratio, 1)} × the noise` +
                    (good ? " (usable)" : " (too small to trust)") + "</td>";
                calBody.appendChild(tr);
            }
        }
    }

    async function clearCalibration(channel) {
        try {
            await post("/api/phase1/calibration/clear",
                channel === null ? {} : {channel: channel});
            statusLine.textContent = channel === null
                ? "All measurements deleted." : `Measurements of ch ${channel} deleted.`;
        } catch (error) {
            statusLine.textContent = `Not deleted: ${error.message}`;
        }
        refreshCalibration();
    }
    $("p1-cal-clear").addEventListener("click", () => clearCalibration(null));

    async function refreshCalibration() {
        try {
            const response = await fetch("/api/phase1/calibration");
            showCalibration(await response.json());
        } catch (error) { /* server not ready */ }
    }

    async function calibrate(state) {
        if (!realtimeOn()) {
            statusLine.textContent = "Switch Realtime Mode ON first (this turns the electrode on).";
            return;
        }
        const channel = number("p1-channel");
        statusLine.textContent = `Measuring ch ${channel} as "${state}"…`;
        try {
            const result = await post("/api/phase1/calibrate", {
                channel: channel, state: state, n: 30,
                voltage: number("p1-voltage"), frequency: number("p1-frequency"),
                realtime_mode: true
            });
            const r = result.record;
            statusLine.textContent = `ch ${channel} ${state}: ` +
                `${fmt(r.cap_pf_mean, 3)} pF, camera ` +
                (r.vision_mean === null ? "no value (Vision is off)"
                    : (100 * r.vision_mean).toFixed(1) + "%");
        } catch (error) {
            statusLine.textContent = `Calibration failed: ${error.message}`;
        }
        refreshCalibration();
    }
    for (const state of ["empty", "full"]) {
        $(`p1-cal-${state}`).addEventListener("click", () => calibrate(state));
    }

    // Reads the DropBot's built-in 10 / 100 / 470 pF test capacitors.
    $("p1-meter-test").addEventListener("click", async () => {
        if (!realtimeOn()) {
            statusLine.textContent = "Switch Realtime Mode ON first.";
            return;
        }
        statusLine.textContent = "Testing the DropBot meter…";
        try {
            const result = await post("/api/phase1/meter_test", {realtime_mode: true});
            const base = result.rows[0].mean_pf;
            const parts = result.rows.slice(1).map(r =>
                `${r.nominal_pf} pF reads ${(r.mean_pf - base).toFixed(2)}`);
            statusLine.textContent = `Meter test: ${parts.join("; ")} ` +
                `(nothing selected reads ${base.toFixed(2)} pF). ` +
                (result.meter_ok
                    ? "METER WORKS. A flat reading on the chip is then a wiring problem: the top plate current is not returning through the meter."
                    : "METER DOES NOT READ ITS OWN TEST CAPACITORS. The problem is in the DropBot or in how it is read, not in the chip.");
        } catch (error) {
            statusLine.textContent = `Meter test failed: ${error.message}`;
        }
    });

    // ---- 3. video of each run ----------------------------------------------
    function startVideo() {
        recorder = null;
        recordedChunks = [];
        const stream = $("camera-feed") && $("camera-feed").srcObject;
        if (!$("p1-record").checked || !stream || !window.MediaRecorder) return false;
        try {
            recorder = new MediaRecorder(stream);
            recorder.addEventListener("dataavailable", event => {
                if (event.data.size > 0) recordedChunks.push(event.data);
            });
            recorder.start(500);
            return true;
        } catch (error) {
            recorder = null;
            return false;
        }
    }

    function stopVideo(runId) {
        if (!recorder || recorder.state === "inactive") return Promise.resolve();
        const active = recorder;
        recorder = null;
        return new Promise(resolve => {
            active.addEventListener("stop", async () => {
                const type = active.mimeType || "video/webm";
                const blob = new Blob(recordedChunks, {type: type});
                const ext = type.includes("mp4") ? "mp4" : "webm";
                try {
                    await fetch(`/api/phase1/video/${runId}?ext=${ext}`,
                        {method: "POST", body: blob});
                    statusLine.textContent += " Video saved in the run folder.";
                } catch (error) {
                    statusLine.textContent += " VIDEO NOT SAVED: " + error.message;
                }
                resolve();
            }, {once: true});
            active.stop();
        });
    }

    // ---- 3b. remembered boxes, run conditions, GitHub -----------------------
    // Every box in this panel is stored in experiments/phase1/last_form.json
    // on the server, so it survives a page reload and a server restart.
    const panel = $("phase1-panel");
    const rememberedBoxes = () => Array.from(
        panel.querySelectorAll("input[id^='p1-'], select[id^='p1-']"));
    let saveTimer = null;

    function saveForm() {
        const form = {};
        for (const box of rememberedBoxes()) {
            form[box.id] = box.type === "checkbox" ? box.checked : box.value;
        }
        post("/api/phase1/form", {form: form}).catch(() => {});
    }

    async function loadForm() {
        try {
            const response = await fetch("/api/phase1/form");
            const form = (await response.json()).form || {};
            for (const box of rememberedBoxes()) {
                if (!(box.id in form)) continue;
                if (box.type === "checkbox") box.checked = Boolean(form[box.id]);
                else box.value = form[box.id];
                // a remembered choice that is no longer in a list: use the first
                if (box.tagName === "SELECT" && box.selectedIndex < 0) box.selectedIndex = 0;
            }
        } catch (error) { /* first use: nothing stored yet */ }
        showAssemblyAge();
    }

    panel.addEventListener("change", () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveForm, 300);
    });

    function assemblyMinutes() {
        const t = Date.parse($("p1-assembled").value);
        return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 60000) : null;
    }

    function showAssemblyAge() {
        const minutes = assemblyMinutes();
        $("p1-assembled-age").textContent = minutes === null
            ? "Assembly time not set."
            : `This assembly is ${Math.round(minutes)} min old.`;
    }

    $("p1-assembled-now").addEventListener("click", () => {
        $("p1-assembled").value = new Date().toISOString();
        showAssemblyAge();
        saveForm();
    });
    setInterval(showAssemblyAge, 30000);

    const numberOrNull = id => $(id).value === "" ? null : Number($(id).value);

    function runConditions() {
        const minutes = assemblyMinutes();
        return {
            gap_mm: numberOrNull("p1-gap"),
            droplet_volume_ul: $("p1-volume").value.trim() || null,   // one size or several
            film: $("p1-film").value,
            liquid: $("p1-liquid").value,
            oil: $("p1-oil").value,
            assembled_at: $("p1-assembled").value || null,
            minutes_since_assembly: minutes === null ? null : Math.round(minutes * 10) / 10
        };
    }

    let lastRunId = null;
    const githubLine = $("p1-github-status");

    async function saveToGithub(runId) {
        if (!runId) {
            githubLine.textContent = "No finished run in this page yet.";
            return;
        }
        githubLine.textContent = `Saving ${runId} to GitHub…`;
        try {
            const r = await post("/api/phase1/github", {run_id: runId});
            let text = r.pushed
                ? `Saved on GitHub (branch ${r.branch}, ${r.files} files).`
                : `Saved on this computer only (commit ${r.commit}). ` +
                  `UPLOAD FAILED: ${r.push_error}`;
            if (r.pushed && !r.committed) text += " Nothing new since the last save.";
            if (r.skipped && r.skipped.length) {
                text += ` Left out (over 50 MB): ${r.skipped.join(", ")}.`;
            }
            githubLine.textContent = text;
            if (r.url) {
                const link = document.createElement("a");
                link.href = r.url; link.target = "_blank"; link.textContent = " Open folder";
                githubLine.appendChild(link);
            }
        } catch (error) {
            githubLine.textContent = `NOT SAVED to GitHub: ${error.message}`;
        }
    }

    $("p1-github-save").addEventListener("click", () => saveToGithub(lastRunId));

    $("p1-github-code").addEventListener("click", async () => {
        githubLine.textContent = "Saving the program files to GitHub…";
        try {
            const r = await post("/api/phase1/github_code", {});
            githubLine.textContent = r.pushed
                ? (r.committed
                    ? `Code saved on GitHub (branch ${r.branch}, commit ${r.commit}).`
                    : `Code on GitHub is already up to date (branch ${r.branch}).`)
                : `Code saved on this computer only (commit ${r.commit}). ` +
                  `UPLOAD FAILED: ${r.push_error}`;
        } catch (error) {
            githubLine.textContent = `Code NOT SAVED to GitHub: ${error.message}`;
        }
    });

    // ---- 4. run -------------------------------------------------------------
    $("p1-start").addEventListener("click", async () => {
        if (!realtimeOn()) {
            statusLine.textContent = "Switch Realtime Mode ON first.";
            return;
        }
        const path = $("p1-path").value.split(/[\s,;>]+/).filter(Boolean).map(Number);
        if (path.length < 2 || path.some(n => !Number.isInteger(n))) {
            statusLine.textContent = "Path: type channel numbers in order, " +
                "starting with the electrode the droplet is on. Example: 94, 28, 33";
            return;
        }
        const hasVideo = startVideo();
        try {
            const started = await post("/api/phase1/start", {
                controller: $("p1-controller").value, path: path,
                laps: number("p1-laps"), case: $("p1-case").value,
                notes: $("p1-notes").value,
                label: $("p1-label").value,
                conditions: runConditions(),
                voltage: number("p1-voltage"), frequency: number("p1-frequency"),
                min_time: number("p1-min"), max_time: number("p1-max"),
                cap_threshold: number("p1-cap-thr") / 100,
                vision_threshold: number("p1-vis-thr") / 100,
                realtime_mode: true
            });
            tableBody.innerHTML = "";
            shownRows = 0;
            shownRun = started.run_id;
            lastRunId = started.run_id;
            wasRunning = true;
            statusLine.textContent = `Run ${started.run_id} started` +
                (hasVideo ? ", recording video." : " WITHOUT video (camera is off).");
        } catch (error) {
            if (recorder) { recorder.stop(); recorder = null; }
            statusLine.textContent = `Not started: ${error.message}`;
        }
    });

    $("p1-stop").addEventListener("click", () => {
        post("/api/phase1/stop").catch(error => {
            statusLine.textContent = `STOP FAILED: ${error.message}`;
        });
    });

    const yesNo = v => v === true ? "yes" : (v === false ? "no" : "–");

    function addRow(row, runId) {
        const tr = document.createElement("tr");
        tr.className = "p1-" + String(row.state).toLowerCase();
        const cells = [
            row.t_s.toFixed(2), `ch ${row.target}`,
            row.vision_cov === null ? "–" : (100 * row.vision_cov).toFixed(0) + "%" +
                (row.vision_norm === null ? "" : ` (${(100 * row.vision_norm).toFixed(0)})`),
            row.cap_pf === null ? "–" : row.cap_pf.toFixed(3) +
                (row.cap_norm === null ? "" : ` (${(100 * row.cap_norm).toFixed(0)})`),
            yesNo(row.vision_yes), yesNo(row.cap_yes), row.state,
            row.recovery_step || "–", row.note || ""
        ];
        for (const text of cells) {
            const td = document.createElement("td");
            td.textContent = text;
            tr.appendChild(td);
        }
        // What a person saw: needed to count false advances.
        const truth = document.createElement("td");
        if (row.state === "Confirmed") {
            for (const [label, value] of [["✓", "arrived"], ["✗", "not_arrived"]]) {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = label;
                button.title = value === "arrived"
                    ? "I saw the droplet fully on this electrode"
                    : "The droplet was NOT fully on this electrode (false advance)";
                button.addEventListener("click", async () => {
                    try {
                        await post("/api/phase1/truth",
                            {run_id: runId, row: row.row, truth: value});
                        truth.textContent = value === "arrived" ? "✓ arrived" : "✗ FALSE ADVANCE";
                    } catch (error) {
                        statusLine.textContent = `Label not saved: ${error.message}`;
                    }
                });
                truth.appendChild(button);
            }
        }
        tr.appendChild(truth);
        tableBody.appendChild(tr);
        tr.scrollIntoView({block: "nearest"});
    }

    async function poll() {
        try {
            const response = await fetch(`/api/phase1/status?since=${shownRows}`);
            const s = await response.json();
            showVision(s.vision_live);
            if (s.run_id && s.run_id === shownRun) {
                for (const row of s.rows) addRow(row, s.run_id);
                shownRows += s.rows.length;
                if (s.running) {
                    statusLine.textContent = `Running (${s.controller}): hop ` +
                        `${s.hop} of ${s.hops}, target ch ${s.target}, ${s.state}`;
                } else if (wasRunning) {
                    wasRunning = false;
                    statusLine.textContent = `Run ended: ${String(s.result).toUpperCase()}. ` +
                        (s.message ? s.message + " " : "") + `Folder: ${s.folder}`;
                    const finished = s.run_id;
                    stopVideo(finished).then(() => {
                        if ($("p1-github-auto").checked) saveToGithub(finished);
                    });
                }
            }
        } catch (error) { /* server restarting */ }
        setTimeout(poll, 300);
    }

    loadForm();
    refreshCalibration();
    poll();
})();

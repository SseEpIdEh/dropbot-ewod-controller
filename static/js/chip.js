document.addEventListener("DOMContentLoaded", () => {

    // =========================================================
    // EWOD SVG
    // =========================================================

    const svg = document.querySelector(".svg-wrapper svg");

    if (!svg) {
        console.error("EWOD SVG not found.");
        return;
    }



    // SVG calibration clicks — independent of DropBot control.
    window.ewodCalibrationMode = false;
    window.ewodSvgCalibrationPoints = [];

    svg.addEventListener("click", (event) => {
        if (!window.ewodCalibrationMode) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        const point = svg.createSVGPoint();
        point.x = event.clientX;
        point.y = event.clientY;

        const matrix = svg.getScreenCTM();
        if (!matrix) return;

        const svgPoint = point.matrixTransform(matrix.inverse());

        if (window.ewodSvgCalibrationPoints.length >= 4) return;

        window.ewodSvgCalibrationPoints.push({
            x: svgPoint.x,
            y: svgPoint.y
        });

        console.log(
            "SVG calibration point",
            window.ewodSvgCalibrationPoints.length,
            svgPoint.x,
            svgPoint.y
        );

        if (window.ewodSvgCalibrationPoints.length === 4) {
            window.ewodCalibrationMode = false;
            console.log("SVG calibration complete:",
                window.ewodSvgCalibrationPoints);
            window.dispatchEvent(new CustomEvent("ewod:svg-calibration-complete"));
        }
    }, true);

    // =========================================================
    // USER INTERFACE ELEMENTS
    // =========================================================

    const selectedDisplay =
        document.getElementById("selected-electrode");

    const clearElectrodesButton =
        document.getElementById("clear-electrodes");

    const durationInput =
        document.getElementById("step-duration");

    // Arrival-based step settings (all optional in the page).
    const doneRuleInput =
        document.getElementById("step-done-rule");

    const minTimeInput =
        document.getElementById("step-min-time");

    const arrivalInput =
        document.getElementById("step-arrival-level");

    const calibrateEmptyButton =
        document.getElementById("calibrate-empty");

    const calibrateCoveredButton =
        document.getElementById("calibrate-covered");

    const calibrationStatus =
        document.getElementById("calibration-status");


    function readStepExtras() {

        const rule =
            doneRuleInput ? doneRuleInput.value : "fixed";

        const minTime =
            minTimeInput ? Number(minTimeInput.value) : 0.1;

        const arrival =
            arrivalInput ? Number(arrivalInput.value) : 80;

        return {
            doneRule:
                ["fixed", "level", "plateau"].includes(rule)
                    ? rule
                    : "fixed",
            minTime:
                Number.isFinite(minTime) && minTime >= 0
                    ? minTime
                    : 0.1,
            arrival:
                Number.isFinite(arrival) &&
                arrival > 0 &&
                arrival <= 100
                    ? arrival
                    : 80
        };
    }


    function fillStepExtras(step) {

        if (doneRuleInput) {
            doneRuleInput.value = step.doneRule || "fixed";
        }

        if (minTimeInput) {
            minTimeInput.value =
                Number.isFinite(step.minTime) ? step.minTime : 0.1;
        }

        if (arrivalInput) {
            arrivalInput.value =
                Number.isFinite(step.arrival) ? step.arrival : 80;
        }
    }

    const voltageInput =
        document.getElementById("step-voltage");

    const frequencyInput =
        document.getElementById("step-frequency");

    const labelInput =
        document.getElementById("step-label");

    const addStepButton =
        document.getElementById("add-step");

    const updateStepButton =
        document.getElementById("update-step");

    const deleteStepButton =
        document.getElementById("delete-step");

    const clearProtocolButton =
        document.getElementById("clear-protocol");

    const firstButton =
        document.getElementById("first-step");

    const previousButton =
        document.getElementById("previous-step");

    const playButton =
        document.getElementById("play-protocol");

    const nextButton =
        document.getElementById("next-step");

    const lastButton =
        document.getElementById("last-step");

    const stopButton =
        document.getElementById("stop-protocol");

    const protocolBody =
        document.getElementById("protocol-body");

    const currentStepDisplay =
        document.getElementById("current-step-display");


    // =========================================================
    // ELECTRODE STATE
    // =========================================================

    const savedElectrodes = JSON.parse(
        localStorage.getItem("selectedElectrodes") || "[]"
    );

    // Never restore a previously armed electrode selection after page reload.
    // Saved protocols are unaffected; manual actuation starts with all
    // electrodes unselected, requiring an explicit new selection.
    const selectedElectrodes = new Set();
    if (savedElectrodes.length) {
        localStorage.setItem("selectedElectrodes", "[]");
        console.info("Cleared stale manual electrode selection for safe startup.");
    }

    const electrodePaths =
        new Map();



    
    let manualCommandQueue = Promise.resolve();

    function sendManualRealtimeState() {

        const realtimeMode =
            document.getElementById(
                "realtime-mode"
            );

        if (!realtimeMode) {
            return;
        }

        const channels = [];

        selectedElectrodes.forEach(
            (electrodeId) => {

                const path =
                    electrodePaths.get(
                        electrodeId
                    );

                if (!path) {
                    return;
                }

                const channelText =
                    path.getAttribute(
                        "data-channels"
                    );

                if (!channelText) {
                    return;
                }

                channelText
                    .split(/[,\s]+/)
                    .filter(Boolean)
                    .forEach((channel) => {

                        const number =
                            Number(channel);

                        if (
                            Number.isFinite(number)
                        ) {
                            channels.push(number);
                        }
                    });
            }
        );

        const voltage =
            Number(
                document.getElementById(
                    "step-voltage"
                ).value
            );

        const frequency =
            Number(
                document.getElementById(
                    "step-frequency"
                ).value
            );

        // Capture an immutable snapshot so rapid electrode changes cannot
        // send requests out of order. Execute one hardware command at a time.
        const payload = {
            channels: [...new Set(channels)],
            voltage,
            frequency,
            realtime_mode: realtimeMode.checked
        };

        const send = async () => {
            try {
                const response = await fetch("/api/dropbot/manual", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
                const result = await response.json();
                if (!response.ok || result.ok === false) {
                    throw new Error(result.error || `HTTP ${response.status}`);
                }
                console.log("Manual DropBot state:", result);
                if (electrodeTestStatus) {
                    electrodeTestStatus.textContent = payload.realtime_mode
                        ? `Manual command accepted: ${payload.channels.length} channel(s) requested.`
                        : "Realtime OFF: hardware channels switched off.";
                }
                return result;
            } catch (error) {
                console.error("Manual DropBot error:", error);
                if (electrodeTestStatus) {
                    electrodeTestStatus.textContent = `Command not confirmed: ${error.message}`;
                }
                return null;
            }
        };
        const task = manualCommandQueue.then(send, send);
        manualCommandQueue = task;
        return task;
    }

    window.sendManualRealtimeState =
        sendManualRealtimeState;


    svg.querySelectorAll('path[id^="electrode"]').forEach((path) => {

    const electrodeId = path.id;

    path.classList.add("electrode");

    path.dataset.electrode = electrodeId;

    electrodePaths.set(
        electrodeId,
        path
    );

    // Expose the real SVG electrode geometry for Vision V4.
    // The Map remains live as electrodes are added.
    window.ewodElectrodePaths = electrodePaths;
    window.ewodChipSvg = svg;

    if (
        selectedElectrodes.has(electrodeId)
    ) {
        path.classList.add("selected");
    }

    path.addEventListener(
        "click",
        (event) => {

            event.stopPropagation();

            if (protocolRunning) {
                return;
            }

            toggleElectrode(
                electrodeId
            );
        }
    );

});


    // SINGLE-ELECTRODE TEST SELECTOR (no electrode geometry changes).
    // The selector changes the *same* selectedElectrodes set as SVG clicks.
    // Physical actuation is gated by the existing Realtime Mode checkbox
    // and the backend's connected-Device check.
    let electrodeTestStatus = null;
    const chipPanel = svg.closest(".chip-panel");
    if (chipPanel) {
        const panel = document.createElement("div");
        panel.id = "ewod-electrode-test-panel";
        panel.style.cssText = "margin:12px 0;padding:10px;border:1px solid #cbd5e1;border-radius:8px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;";
        const label = document.createElement("label");
        label.textContent = "Single electrode test: ";
        label.style.fontWeight = "600";
        label.htmlFor = "ewod-test-electrode";
        const select = document.createElement("select");
        select.id = "ewod-test-electrode";
        select.setAttribute("aria-label", "Choose one EWOD electrode");
        select.style.cssText = "max-width:240px;padding:5px;";
        for (const [id, path] of [...electrodePaths.entries()].sort((a,b) => a[0].localeCompare(b[0]))) {
            const option = document.createElement("option");
            option.value = id;
            option.textContent = `${id} — channel(s): ${path.getAttribute("data-channels") || "unmapped"}`;
            select.appendChild(option);
        }
        const selectOnly = document.createElement("button");
        selectOnly.type = "button";
        selectOnly.textContent = "Select Only";
        selectOnly.title = "Replace the currently selected electrodes with this one";
        const off = document.createElement("button");
        off.type = "button";
        off.textContent = "All Off";
        off.title = "Clear selection and command all DropBot channels off";
        electrodeTestStatus = document.createElement("span");
        electrodeTestStatus.style.cssText = "flex-basis:100%;font-size:12px;color:#475569;";
        electrodeTestStatus.textContent = "Realtime OFF: electrode selection is visual only. Check DropBot wiring before enabling HV.";
        selectOnly.addEventListener("click", () => {
            if (protocolRunning) {
                electrodeTestStatus.textContent = "Stop the protocol before selecting an electrode manually.";
                return;
            }
            setSelectedElectrodes([select.value]);
            // Apply a SINGLE channel set atomically, never accumulate a prior selection.
            sendManualRealtimeState();
        });
        off.addEventListener("click", () => {
            if (protocolRunning) {
                electrodeTestStatus.textContent = "Stop the protocol first, then switch channels off.";
                return;
            }
            setSelectedElectrodes([]);
            sendManualRealtimeState();
        });
        panel.append(label, select, selectOnly, off, electrodeTestStatus);
        const graphic = chipPanel.querySelector(".svg-wrapper");
        chipPanel.insertBefore(panel, graphic);
    }

function toggleElectrode(id) {

        const path =
            electrodePaths.get(id);

        if (!path) {
            return;
        }

        if (
            selectedElectrodes.has(id)
        ) {

            selectedElectrodes.delete(id);

            path.classList.remove(
                "selected"
            );

        } else {

            selectedElectrodes.add(id);

            path.classList.add(
                "selected"
            );
        }

        sendManualRealtimeState();

        saveSelectedElectrodes();

        updateSelectedDisplay();
    }


    function setSelectedElectrodes(ids) {

        selectedElectrodes.clear();

        electrodePaths.forEach(
            (path) => {

                path.classList.remove(
                    "selected"
                );
            }
        );

        ids.forEach((id) => {

            const path =
                electrodePaths.get(id);

            if (path) {

                selectedElectrodes.add(id);

                path.classList.add(
                    "selected"
                );
            }
        });

        saveSelectedElectrodes();

        updateSelectedDisplay();
    }


    function showRunningElectrodes(ids) {

        electrodePaths.forEach(
            (path) => {

                path.classList.remove(
                    "active-step"
                );
            }
        );

        ids.forEach((id) => {

            const path =
                electrodePaths.get(id);

            if (path) {

                path.classList.add(
                    "active-step"
                );
            }
        });
    }


    function clearRunningElectrodes() {

        electrodePaths.forEach(
            (path) => {

                path.classList.remove(
                    "active-step"
                );
            }
        );
    }


    function saveSelectedElectrodes() {

        localStorage.setItem(
            "selectedElectrodes",
            JSON.stringify(
                Array.from(
                    selectedElectrodes
                )
            )
        );
    }


    function updateSelectedDisplay() {

        if (
            selectedElectrodes.size === 0
        ) {

            selectedDisplay.textContent =
                "None";

        } else {

            selectedDisplay.textContent =
                Array.from(
                    selectedElectrodes
                ).join(", ");
        }
    }


    // =========================================================
    // PROTOCOL STATE
    // =========================================================

    let protocol = JSON.parse(
        localStorage.getItem("ewodProtocol") || "[]"
    );

    let currentStepIndex = -1;

    let selectedRowIndex = -1;

    let protocolRunning = false;

    let stopRequested = false;


    function saveProtocol() {

        localStorage.setItem(
            "ewodProtocol",
            JSON.stringify(protocol)
        );
    }


    // =========================================================
    // ADD NEW STEP
    // =========================================================

    function addProtocolStep() {

        if (
            selectedElectrodes.size === 0
        ) {

            alert(
                "Select at least one electrode first."
            );

            return;
        }

        const duration =
            Number(durationInput.value);

        const voltage =
            Number(voltageInput.value);

        const frequency =
            Number(frequencyInput.value);

        if (
            !Number.isFinite(duration) ||
            duration <= 0
        ) {

            alert(
                "Duration must be greater than 0."
            );

            return;
        }

        protocol.push({

            duration: duration,

            ...readStepExtras(),

            voltage: voltage,

            frequency: frequency,

            label:
                labelInput.value.trim(),

            electrodes:
                Array.from(
                    selectedElectrodes
                )
        });

        saveProtocol();

        selectedRowIndex =
            protocol.length - 1;

        currentStepIndex =
            selectedRowIndex;

        renderProtocol();
    }


    // =========================================================
    // UPDATE EXISTING STEP
    // =========================================================

    function updateSelectedStep() {

        if (protocolRunning) {
            return;
        }

        if (
            selectedRowIndex < 0 ||
            selectedRowIndex >= protocol.length
        ) {

            alert(
                "Select a protocol step first."
            );

            return;
        }

        if (
            selectedElectrodes.size === 0
        ) {

            alert(
                "Select at least one electrode."
            );

            return;
        }

        const duration =
            Number(durationInput.value);

        const voltage =
            Number(voltageInput.value);

        const frequency =
            Number(frequencyInput.value);

        if (
            !Number.isFinite(duration) ||
            duration <= 0
        ) {

            alert(
                "Duration must be greater than 0."
            );

            return;
        }

        protocol[selectedRowIndex] = {

            duration: duration,

            ...readStepExtras(),

            voltage: voltage,

            frequency: frequency,

            label:
                labelInput.value.trim(),

            electrodes:
                Array.from(
                    selectedElectrodes
                )
        };

        currentStepIndex =
            selectedRowIndex;

        saveProtocol();

        renderProtocol();

        currentStepDisplay.textContent =
            `${selectedRowIndex + 1} / ${protocol.length}`;
    }


    // =========================================================
    // DELETE ONE STEP
    // =========================================================

    function deleteSelectedStep() {

        if (protocolRunning) {
            return;
        }

        if (
            selectedRowIndex < 0 ||
            selectedRowIndex >= protocol.length
        ) {

            alert(
                "Select a protocol step first."
            );

            return;
        }

        protocol.splice(
            selectedRowIndex,
            1
        );

        saveProtocol();


        if (
            protocol.length === 0
        ) {

            selectedRowIndex = -1;

            currentStepIndex = -1;

            currentStepDisplay.textContent =
                "None";

            setSelectedElectrodes([]);

        } else {

            if (
                selectedRowIndex >=
                protocol.length
            ) {

                selectedRowIndex =
                    protocol.length - 1;
            }

            currentStepIndex =
                selectedRowIndex;

            loadStepIntoEditor(
                selectedRowIndex
            );
        }

        renderProtocol();
    }


    // =========================================================
    // LOAD A STEP FOR EDITING
    // =========================================================

    function loadStepIntoEditor(index) {

        if (
            index < 0 ||
            index >= protocol.length
        ) {

            return;
        }

        const step =
            protocol[index];

        durationInput.value =
            step.duration;

        voltageInput.value =
            step.voltage;

        frequencyInput.value =
            step.frequency;

        labelInput.value =
            step.label || "";

        fillStepExtras(step);

        setSelectedElectrodes(
            step.electrodes
        );

        currentStepDisplay.textContent =
            `${index + 1} / ${protocol.length}`;
    }


    // =========================================================
    // DRAW PROTOCOL TABLE
    // =========================================================

    function renderProtocol() {

        protocolBody.innerHTML = "";

        protocol.forEach(
            (step, index) => {

                const row =
                    document.createElement("tr");


                if (
                    index === currentStepIndex
                ) {

                    row.classList.add(
                        "current-protocol-step"
                    );
                }


                if (
                    index === selectedRowIndex
                ) {

                    row.classList.add(
                        "selected-protocol-step"
                    );
                }


                row.innerHTML = `
                    <td>${index + 1}</td>
                    <td>${step.duration} s</td>
                    <td>${step.voltage} V</td>
                    <td>${step.frequency} Hz</td>
                    <td>${step.label || "-"}</td>
                    <td>${
                        {
                            level: "arrival (level)",
                            plateau: "arrival (settles)"
                        }[step.doneRule] || "full time"
                    }</td>
                    <td>${step.electrodes.join(", ")}</td>
                `;


                row.addEventListener(
                    "click",
                    () => {

                        if (
                            protocolRunning
                        ) {

                            return;
                        }

                        selectedRowIndex =
                            index;

                        currentStepIndex =
                            index;

                        clearRunningElectrodes();

                        loadStepIntoEditor(
                            index
                        );

                        renderProtocol();
                    }
                );


                protocolBody.appendChild(
                    row
                );
            }
        );
    }


    // =========================================================
    // MANUAL STEP NAVIGATION
    // =========================================================

    function showProtocolStep(
        index,
        running = false
    ) {

        if (
            index < 0 ||
            index >= protocol.length
        ) {

            return;
        }

        currentStepIndex =
            index;

        const step =
            protocol[index];

        currentStepDisplay.textContent =
            `${index + 1} / ${protocol.length}`;

        durationInput.value =
            step.duration;

        voltageInput.value =
            step.voltage;

        frequencyInput.value =
            step.frequency;

        labelInput.value =
            step.label || "";

        fillStepExtras(step);


        if (running) {

            showRunningElectrodes(
                step.electrodes
            );

        } else {

            clearRunningElectrodes();

            setSelectedElectrodes(
                step.electrodes
            );
        }

        renderProtocol();
    }


    function goToFirstStep() {

        if (
            protocol.length === 0 ||
            protocolRunning
        ) {

            return;
        }

        selectedRowIndex = 0;

        showProtocolStep(0);
    }


    function goToPreviousStep() {

        if (
            protocol.length === 0 ||
            protocolRunning
        ) {

            return;
        }

        if (
            currentStepIndex <= 0
        ) {

            currentStepIndex = 0;

        } else {

            currentStepIndex--;
        }

        selectedRowIndex =
            currentStepIndex;

        showProtocolStep(
            currentStepIndex
        );
    }


    function goToNextStep() {

        if (
            protocol.length === 0 ||
            protocolRunning
        ) {

            return;
        }

        if (
            currentStepIndex <
            protocol.length - 1
        ) {

            currentStepIndex++;
        }

        selectedRowIndex =
            currentStepIndex;

        showProtocolStep(
            currentStepIndex
        );
    }


    function goToLastStep() {

        if (
            protocol.length === 0 ||
            protocolRunning
        ) {

            return;
        }

        currentStepIndex =
            protocol.length - 1;

        selectedRowIndex =
            currentStepIndex;

        showProtocolStep(
            currentStepIndex
        );
    }


    // =========================================================
    // RUN PROTOCOL
    // =========================================================

    function sleep(ms) {

        return new Promise(
            (resolve) =>
                setTimeout(resolve, ms)
        );
    }


    function channelsForElectrodes(ids) {

        const channels = [];

        ids.forEach((electrodeId) => {

            const path =
                electrodePaths.get(electrodeId);

            if (!path) {
                return;
            }

            const channelText =
                path.getAttribute("data-channels");

            if (!channelText) {
                return;
            }

            channelText
                .split(/[,\s]+/)
                .filter(Boolean)
                .forEach((channel) => {

                    const number = Number(channel);

                    if (Number.isFinite(number)) {
                        channels.push(number);
                    }
                });
        });

        return [...new Set(channels)];
    }


    async function postJson(url, body) {

        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {})
        });

        let result = {};

        try {
            result = await response.json();
        } catch (error) {
            result = {};
        }

        if (!response.ok || result.ok === false) {

            const failure = new Error(
                result.error || `HTTP ${response.status}`
            );

            failure.result = result;

            throw failure;
        }

        return result;
    }


    function hardwareModeOn() {

        const realtimeMode =
            document.getElementById("realtime-mode");

        return Boolean(realtimeMode && realtimeMode.checked);
    }


    function describeStepResult(result) {

        const seconds =
            Number(result.actual_duration_s).toFixed(2);

        if (result.end_reason === "arrived") {
            return `arrived in ${Number(result.arrival_time_s).toFixed(2)} s`;
        }

        if (result.end_reason === "max_time") {
            return `not arrived after ${seconds} s`;
        }

        if (result.end_reason === "stopped") {
            return `stopped at ${seconds} s`;
        }

        return `held ${seconds} s`;
    }


    // The run that is currently being logged by Flask, if any.
    let activeRunId = null;

    // Results of the last run, one entry per step, for inspection in the
    // browser console: window.ewodLastRun
    window.ewodLastRun = [];


    // Simulation only: highlight the step for its duration.
    async function waitSimulatedStep(step) {

        const totalMs = step.duration * 1000;

        const interval = 50;

        let elapsed = 0;

        while (elapsed < totalMs) {

            if (stopRequested) {
                break;
            }

            await sleep(interval);

            elapsed += interval;
        }
    }


    async function runProtocol() {

        if (
            protocol.length === 0 ||
            protocolRunning
        ) {

            return;
        }

        protocolRunning = true;

        stopRequested = false;

        playButton.disabled = true;

        selectedRowIndex = -1;

        // Realtime Mode ON  -> the steps drive the DropBot hardware.
        // Realtime Mode OFF -> the steps are only highlighted (simulation).
        const hardware = hardwareModeOn();

        let failure = "";

        activeRunId = null;

        window.ewodLastRun = [];

        if (hardware) {

            try {

                // Let any queued manual command finish first.
                await manualCommandQueue;

                const started = await postJson(
                    "/api/run/start",
                    {
                        client_time_ms: Date.now(),
                        protocol: protocol,
                        meta: { page: window.location.href }
                    }
                );

                activeRunId = started.run_id;

            } catch (error) {

                failure =
                    `Could not start the run: ${error.message}`;
            }
        }


        for (
            let i = 0;
            i < protocol.length && !failure;
            i++
        ) {

            if (stopRequested) {
                break;
            }

            showProtocolStep(
                i,
                true
            );

            const step = protocol[i];

            if (!hardware) {

                await waitSimulatedStep(step);

                continue;
            }

            const channels =
                channelsForElectrodes(step.electrodes);

            if (channels.length === 0) {

                failure =
                    `Step ${i + 1}: no DropBot channel is mapped ` +
                    "to its electrodes.";

                break;
            }

            const rule = step.doneRule || "fixed";

            try {

                const result = await postJson(
                    "/api/dropbot/step",
                    {
                        run_id: activeRunId,
                        step_index: i,
                        label: step.label || "",
                        channels: channels,
                        voltage: step.voltage,
                        frequency: step.frequency,
                        duration: step.duration,
                        done_rule: rule,
                        min_time:
                            Number.isFinite(step.minTime)
                                ? step.minTime
                                : 0.1,
                        arrival_fraction:
                            (Number.isFinite(step.arrival)
                                ? step.arrival
                                : 80) / 100,
                        realtime_mode: true,
                        client_time_ms: Date.now()
                    }
                );

                window.ewodLastRun.push(result);

                currentStepDisplay.textContent =
                    `${i + 1} / ${protocol.length} - ` +
                    describeStepResult(result);

                if (result.note) {
                    console.warn(`Step ${i + 1}: ${result.note}`);
                }

                if (result.end_reason === "stopped") {

                    stopRequested = true;

                    break;
                }

                // With a calibrated level, "not arrived" is a real
                // failure: stop here so the protocol does not continue
                // with a droplet in the wrong place.
                if (
                    result.done_rule_used === "level" &&
                    !result.arrived
                ) {

                    failure =
                        `Step ${i + 1}: the droplet did not arrive ` +
                        `within ${step.duration} s.`;

                    break;
                }

            } catch (error) {

                if (stopRequested) {
                    break;
                }

                failure =
                    `Step ${i + 1}: ${error.message}`;

                break;
            }
        }


        if (hardware) {

            // Always end with every electrode off.
            try {

                await postJson(
                    "/api/dropbot/stop",
                    { run_id: activeRunId }
                );

            } catch (error) {

                console.error("Stop command failed:", error);

                failure = failure ||
                    `Could not switch the electrodes off: ${error.message}`;
            }

            if (activeRunId) {

                try {

                    await postJson(
                        "/api/run/end",
                        {
                            run_id: activeRunId,
                            reason: failure
                                ? "failed"
                                : (stopRequested ? "stopped" : "finished"),
                            notes: failure,
                            client_time_ms: Date.now()
                        }
                    );

                } catch (error) {

                    console.error("Could not close the run log:", error);
                }
            }
        }

        activeRunId = null;

        protocolRunning = false;

        playButton.disabled = false;

        clearRunningElectrodes();


        if (failure) {

            currentStepDisplay.textContent =
                `Failed: ${failure}`;

        } else if (stopRequested) {

            currentStepDisplay.textContent =
                "Stopped";

        } else {

            currentStepDisplay.textContent =
                hardware ? "Finished" : "Finished (simulation)";
        }

        renderProtocol();

        if (failure) {

            // renderProtocol() may rewrite the display; keep the reason.
            currentStepDisplay.textContent =
                `Failed: ${failure}`;
        }
    }


    function stopProtocol() {

        if (protocolRunning) {

            stopRequested = true;
        }

        clearRunningElectrodes();

        // Switch the hardware off now. The running step sees this within
        // one capacitance reading and returns.
        postJson(
            "/api/dropbot/stop",
            { run_id: activeRunId }
        ).catch((error) => {

            console.error("Stop command failed:", error);

            currentStepDisplay.textContent =
                `Stop not confirmed: ${error.message}`;
        });
    }


    // =========================================================
    // CAPACITANCE CALIBRATION FOR THE "LEVEL" RULE
    // =========================================================

    async function calibrateSelected(state) {

        if (!calibrationStatus) {
            return;
        }

        if (protocolRunning) {

            calibrationStatus.textContent =
                "Stop the protocol first.";

            return;
        }

        const channels =
            channelsForElectrodes(Array.from(selectedElectrodes));

        if (channels.length === 0) {

            calibrationStatus.textContent =
                "Select the target electrode first.";

            return;
        }

        if (!hardwareModeOn()) {

            calibrationStatus.textContent =
                "Turn Realtime Mode ON to calibrate.";

            return;
        }

        calibrationStatus.textContent = "Measuring...";

        try {

            await manualCommandQueue;

            const result = await postJson(
                "/api/dropbot/calibrate",
                {
                    channels: channels,
                    state: state,
                    voltage: Number(voltageInput.value),
                    frequency: Number(frequencyInput.value),
                    realtime_mode: true,
                    n: 20
                }
            );

            let text =
                `${state}: ${result.mean_pf.toFixed(2)} pF ` +
                `(noise ${result.std_pf.toFixed(3)} pF)`;

            if (Number.isFinite(result.step_pf)) {

                text +=
                    `. Step ${result.step_pf.toFixed(2)} pF`;

                if (Number.isFinite(result.step_over_noise)) {

                    text +=
                        `, ${result.step_over_noise.toFixed(0)}x the noise`;
                }
            }

            calibrationStatus.textContent = text;

            // The measurement ends with every electrode off.
            setSelectedElectrodes([]);

        } catch (error) {

            calibrationStatus.textContent =
                `Calibration failed: ${error.message}`;
        }
    }


    if (calibrateEmptyButton) {

        calibrateEmptyButton.addEventListener(
            "click",
            () => calibrateSelected("empty")
        );
    }

    if (calibrateCoveredButton) {

        calibrateCoveredButton.addEventListener(
            "click",
            () => calibrateSelected("covered")
        );
    }


    // =========================================================
    // CLEAR PROTOCOL
    // =========================================================

    function clearProtocol() {

        if (protocolRunning) {

            stopRequested = true;
        }

        protocol = [];

        currentStepIndex = -1;

        selectedRowIndex = -1;

        saveProtocol();

        clearRunningElectrodes();

        renderProtocol();

        currentStepDisplay.textContent =
            "None";
    }


    // =========================================================
    // BUTTON EVENTS
    // =========================================================

    clearElectrodesButton.addEventListener(
        "click",
        () => {

            if (!protocolRunning) {

                setSelectedElectrodes([]);
                // IMPORTANT: Clearing the blue highlight alone does NOT turn
                // DropBot hardware off. Send the actual all-off command.
                sendManualRealtimeState();
            }
        }
    );


    addStepButton.addEventListener(
        "click",
        addProtocolStep
    );


    updateStepButton.addEventListener(
        "click",
        updateSelectedStep
    );


    deleteStepButton.addEventListener(
        "click",
        deleteSelectedStep
    );


    clearProtocolButton.addEventListener(
        "click",
        clearProtocol
    );


    firstButton.addEventListener(
        "click",
        goToFirstStep
    );


    previousButton.addEventListener(
        "click",
        goToPreviousStep
    );


    playButton.addEventListener(
        "click",
        runProtocol
    );


    nextButton.addEventListener(
        "click",
        goToNextStep
    );


    lastButton.addEventListener(
        "click",
        goToLastStep
    );


    stopButton.addEventListener(
        "click",
        stopProtocol
    );


    // =========================================================
    // INITIAL STATE
    // =========================================================

    updateSelectedDisplay();

    renderProtocol();

    console.log(
        `EWOD UI ready. Found ${electrodePaths.size} electrodes.`
    );

});

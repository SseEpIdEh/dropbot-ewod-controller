document.addEventListener("DOMContentLoaded", () => {

    // =====================================================
    // SVG + ROUTES
    // =====================================================

    const svg =
        document.querySelector(".svg-wrapper svg");

    const toggleRoutesButton =
        document.getElementById("toggle-routes");

    let routesVisible = true;

    if (svg && toggleRoutesButton) {

        toggleRoutesButton.addEventListener(
            "click",
            () => {

                routesVisible =
                    !routesVisible;

                const routes =
                    svg.querySelectorAll(
                        'path[id^="line"]'
                    );

                routes.forEach((route) => {

                    route.style.display =
                        routesVisible
                            ? ""
                            : "none";
                
});

                toggleRoutesButton.textContent =
                    routesVisible
                        ? "Hide Routes"
                        : "Show Routes";
            }
        );
    }


    // =====================================================
    // ELECTRODE IDS
    // =====================================================

    const toggleElectrodeIdsButton =
        document.getElementById(
            "toggle-electrode-ids"
        );

    let electrodeIdsVisible = false;


    function showElectrodeIds() {

        if (!svg) {
            return;
        }

        svg.querySelectorAll(
            ".electrode-id-label"
        ).forEach(
            label => label.remove()
        );

        const electrodes =
            svg.querySelectorAll(
                'path[id^="electrode"]'
            );

        electrodes.forEach((path) => {

            const box =
                path.getBBox();

            const text =
                document.createElementNS(
                    "http://www.w3.org/2000/svg",
                    "text"
                );

            text.setAttribute(
                "x",
                box.x + box.width / 2
            );

            text.setAttribute(
                "y",
                box.y + box.height / 2
            );

            text.setAttribute(
                "text-anchor",
                "middle"
            );

            text.setAttribute(
                "dominant-baseline",
                "middle"
            );

            text.setAttribute(
                "class",
                "electrode-id-label"
            );

            const channel =
                path.getAttribute(
                    "data-channels"
                );
            text.textContent =
                channel || "?";
            svg.appendChild(text);
        });
    }


    function hideElectrodeIds() {

        if (!svg) {
            return;
        }

        svg.querySelectorAll(
            ".electrode-id-label"
        ).forEach(
            label => label.remove()
        );
    }


    if (toggleElectrodeIdsButton) {

        toggleElectrodeIdsButton.addEventListener(
            "click",
            () => {

                electrodeIdsVisible =
                    !electrodeIdsVisible;

                if (electrodeIdsVisible) {

                    showElectrodeIds();

                    toggleElectrodeIdsButton.textContent =
                        "Hide Electrode IDs";

                } else {

                    hideElectrodeIds();

                    toggleElectrodeIdsButton.textContent =
                        "Show Electrode IDs";
                }
            }
        );
    }


    // =====================================================
    // CAMERA ELEMENTS
    // =====================================================

    const cameraFeed =
        document.getElementById(
            "camera-feed"
        );

    const cameraSelect =
        document.getElementById(
            "camera-select"
        );

    const cameraModeSelect =
        document.getElementById(
            "camera-mode"
        );

    const startCameraButton =
        document.getElementById(
            "start-camera"
        );

    const stopCameraButton =
        document.getElementById(
            "stop-camera"
        );

    const cameraStatus =
        document.getElementById(
            "camera-status"
        );

    const cameraZoom =
        document.getElementById(
            "camera-zoom"
        );

    const cameraZoomValue =
        document.getElementById(
            "camera-zoom-value"
        );

    const startRecordingButton =
        document.getElementById(
            "start-recording"
        );

    const stopRecordingButton =
        document.getElementById(
            "stop-recording"
        );

    let cameraStream = null;
    let mediaRecorder = null;
    let recordedChunks = [];


    // =====================================================
    // CAMERA LIST
    // =====================================================

    async function updateCameraList() {

        if (!navigator.mediaDevices) {
            return;
        }

        const devices =
            await navigator.mediaDevices
                .enumerateDevices();

        const cameras =
            devices.filter(
                device =>
                    device.kind === "videoinput"
            );

        cameraSelect.innerHTML =
            '<option value="">Default Camera</option>';

        cameras.forEach(
            (camera, index) => {

                const option =
                    document.createElement(
                        "option"
                    );

                option.value =
                    camera.deviceId;

                option.textContent =
                    camera.label ||
                    `Camera ${index + 1}`;

                cameraSelect.appendChild(
                    option
                );
            }
        );
    }


    // =====================================================
    // START CAMERA
    // =====================================================

    async function startCamera() {

        try {

            if (cameraStream) {

                cameraStream
                    .getTracks()
                    .forEach(
                        track => track.stop()
                    );
            }

            const selectedCamera =
                cameraSelect.value;

            const cameraMode =
                cameraModeSelect
                    ? cameraModeSelect.value
                    : "balanced";

            let width = 1920;
            let height = 1080;
            let frameRate = 30;

            if (cameraMode === "detail") {

                width = 1920;
                height = 1440;
                frameRate = 30;

            } else if (
                cameraMode === "speed"
            ) {

                width = 1920;
                height = 1080;
                frameRate = 60;
            }

            const videoConstraints = {

                width: {
                    ideal: width
                },

                height: {
                    ideal: height
                },

                frameRate: {
                    ideal: frameRate
                }
            };

            if (selectedCamera) {

                videoConstraints.deviceId = {
                    exact: selectedCamera
                };
            }

            cameraStream =
                await navigator.mediaDevices
                    .getUserMedia({
                        video: videoConstraints,
                        audio: false
                    });

            cameraFeed.srcObject =
                cameraStream;

            const track =
                cameraStream
                    .getVideoTracks()[0];

            const settings =
                track.getSettings();

            cameraStatus.textContent =
                `Connected — ${settings.width}×${settings.height} @ ${Math.round(settings.frameRate)} fps`;

            await updateCameraList();

        } catch (error) {

            console.error(
                "Camera error:",
                error
            );

            cameraStatus.textContent =
                "Camera Error";
        }
    }


    // =====================================================
    // STOP CAMERA
    // =====================================================

    function stopCamera() {

        if (cameraStream) {

            cameraStream
                .getTracks()
                .forEach(
                    track => track.stop()
                );

            cameraStream = null;
        }

        if (cameraFeed) {
            cameraFeed.srcObject = null;
        }

        if (cameraStatus) {
            cameraStatus.textContent =
                "Off";
        }
    }


    // =====================================================
    // CAMERA EVENTS
    // =====================================================

    if (
        startCameraButton &&
        stopCameraButton &&
        cameraFeed &&
        cameraSelect
    ) {

        startCameraButton.addEventListener(
            "click",
            startCamera
        );

        stopCameraButton.addEventListener(
            "click",
            stopCamera
        );

        cameraSelect.addEventListener(
            "change",
            () => {

                if (cameraStream) {
                    startCamera();
                }
            }
        );

        if (cameraModeSelect) {

            cameraModeSelect.addEventListener(
                "change",
                () => {

                    if (cameraStream) {
                        startCamera();
                    }
                }
            );
        }

        updateCameraList();
    }


    // =====================================================
    // DIGITAL ZOOM
    // =====================================================

    if (
        cameraZoom &&
        cameraZoomValue &&
        cameraFeed
    ) {

        cameraZoom.addEventListener(
            "input",
            () => {

                const zoom =
                    parseFloat(
                        cameraZoom.value
                    );

                cameraFeed.style.transform =
                    `scale(${zoom})`;

                cameraZoomValue.textContent =
                    `${zoom.toFixed(1)}×`;
            }
        );
    }


    // =====================================================
    // VIDEO RECORDING
    // =====================================================

    function startRecording() {

        if (!cameraStream) {

            alert(
                "Start the camera first."
            );

            return;
        }

        recordedChunks = [];

        mediaRecorder =
            new MediaRecorder(
                cameraStream
            );

        mediaRecorder.addEventListener(
            "dataavailable",
            (event) => {

                if (event.data.size > 0) {

                    recordedChunks.push(
                        event.data
                    );
                }
            }
        );

        mediaRecorder.addEventListener(
            "stop",
            () => {

                const blob =
                    new Blob(
                        recordedChunks,
                        {
                            type: "video/webm"
                        }
                    );

                const url =
                    URL.createObjectURL(
                        blob
                    );

                const link =
                    document.createElement(
                        "a"
                    );

                link.href = url;

                link.download =
                    `ewod-experiment-${Date.now()}.webm`;

                link.click();

                URL.revokeObjectURL(
                    url
                );
            }
        );

        mediaRecorder.start();

        startRecordingButton.disabled =
            true;

        stopRecordingButton.disabled =
            false;

        cameraStatus.textContent =
            "Recording";
    }


    function stopRecording() {

        if (
            mediaRecorder &&
            mediaRecorder.state !==
                "inactive"
        ) {

            mediaRecorder.stop();
        }

        startRecordingButton.disabled =
            false;

        stopRecordingButton.disabled =
            true;

        cameraStatus.textContent =
            "Connected";
    }


    if (
        startRecordingButton &&
        stopRecordingButton
    ) {

        startRecordingButton.addEventListener(
            "click",
            startRecording
        );

        stopRecordingButton.addEventListener(
            "click",
            stopRecording
        );
    }


// =====================================================
// SELECTED DROPBOT CHANNELS
// =====================================================

const selectedChannelsDisplay =
    document.getElementById(
        "selected-channels"
    );


function updateSelectedChannels() {

    if (!svg || !selectedChannelsDisplay) {
        return;
    }

    const selectedPaths =
        svg.querySelectorAll(
            'path.electrode.selected'
        );

    const channels = [];

    selectedPaths.forEach((path) => {

        const channel =
            path.getAttribute(
                "data-channels"
            );

        if (channel) {
            channels.push(channel);
        }
    });


    if (channels.length === 0) {

        selectedChannelsDisplay.textContent =
            "None";

    } else {

        selectedChannelsDisplay.textContent =
            channels.join(", ");
    }
}


// Watch the SVG for selected/unselected electrodes.
const electrodeObserver =
    new MutationObserver(
        updateSelectedChannels
    );

if (svg) {

    electrodeObserver.observe(
        svg,
        {
            subtree: true,
            attributes: true,
            attributeFilter: [
                "class"
            ]
        }
    );
}

updateSelectedChannels();


// =====================================================
// DROPBOT CONTROL / REALTIME MODE
// =====================================================

const dropbotStatus =
    document.getElementById(
        "dropbot-status"
    );

const realtimeMode =
        document.getElementById(
            "realtime-mode"
        );

    const realtimeState =
        document.getElementById(
            "realtime-state"
        );

    if (
        realtimeMode &&
        realtimeState
    ) {

        realtimeMode.addEventListener(
            "change",
            () => {

                const enabled =
                    realtimeMode.checked;

                realtimeState.textContent =
                    enabled
                        ? "ON"
                        : "OFF";

                console.log(
                    "Realtime Mode:",
                    enabled
                        ? "ON"
                        : "OFF"
                );

                if (
                    window.sendManualRealtimeState
                ) {
                    window.sendManualRealtimeState();
                }
            }
        );
    }


    // =====================================================
// SEND REALTIME TEST COMMAND TO FLASK
// =====================================================



// =====================================================
// DROPBOT CONNECT / DISCONNECT
// =====================================================

const connectDropBotButton =
    document.getElementById(
        "connect-dropbot"
    );

const disconnectDropBotButton =
    document.getElementById(
        "disconnect-dropbot"
    );

async function connectDropBot() {

    if (!dropbotStatus) {
        return;
    }

    dropbotStatus.textContent =
        "Connecting...";

    try {

        const response =
            await fetch(
                "/api/dropbot/connect",
                {
                    method: "POST"
                }
            );

        const result =
            await response.json();

        if (!response.ok || !result.ok) {

            throw new Error(
                result.error ||
                "Connection failed"
            );

        }

        dropbotStatus.textContent =
            "Connected";

        dropbotStatus.classList.remove(
            "status-off"
        );

        dropbotStatus.classList.add(
            "status-on"
        );

        console.log(
            "DropBot connected:",
            result
        );

    } catch (error) {

        dropbotStatus.textContent =
            "Connection Failed";

        console.error(
            "DropBot connection error:",
            error
        );

    }
}


async function disconnectDropBot() {

    if (!dropbotStatus) {
        return;
    }

    try {

        await fetch(
            "/api/dropbot/disconnect",
            {
                method: "POST"
            }
        );

    } catch (error) {

        console.error(
            "DropBot disconnect error:",
            error
        );

    }

    dropbotStatus.textContent =
        "Disconnected";

    dropbotStatus.classList.remove(
        "status-on"
    );

    dropbotStatus.classList.add(
        "status-off"
    );
}


if (connectDropBotButton) {

    connectDropBotButton.addEventListener(
        "click",
        connectDropBot
    );

}


if (disconnectDropBotButton) {

    disconnectDropBotButton.addEventListener(
        "click",
        disconnectDropBot
    );

}
});




// ===== EXPERIMENT LAYOUT + CAMERA PAN =====

document.addEventListener(
    "DOMContentLoaded",
    () => {

        // -------------------------------------------------
        // EXPERIMENT PANEL LAYOUT
        // -------------------------------------------------

        const leftColumn =
            document.querySelector(
                ".left-column"
            );

        const rightColumn =
            document.querySelector(
                ".right-column"
            );

        const hardwarePanel =
            document.querySelector(
                ".hardware-panel"
            );

        const chipPanel =
            document.querySelector(
                ".chip-panel"
            );

        const cameraPanel =
            document.querySelector(
                ".camera-panel"
            );

        const graphPanel =
            document.querySelector(
                ".graph-panel"
            );

        if (
            leftColumn &&
            hardwarePanel &&
            chipPanel
        ) {
            hardwarePanel.insertAdjacentElement(
                "afterend",
                chipPanel
            );
        }

        if (
            rightColumn &&
            cameraPanel &&
            graphPanel
        ) {
            cameraPanel.insertAdjacentElement(
                "afterend",
                graphPanel
            );
        }


        // -------------------------------------------------
        // CAMERA DIGITAL PAN
        // -------------------------------------------------

        const cameraFeed =
            document.getElementById(
                "camera-feed"
            );

        const cameraZoom =
            document.getElementById(
                "camera-zoom"
            );

        if (
            cameraFeed &&
            cameraZoom
        ) {

            let cameraPanX = 50;
            let cameraPanY = 50;

            const PAN_STEP = 3;

            const panControls =
                document.createElement(
                    "div"
                );

            panControls.className =
                "camera-pan-controls";


            const upButton =
                document.createElement(
                    "button"
                );

            upButton.type = "button";
            upButton.textContent = "▲";
            upButton.title =
                "Pan camera view up";


            const leftButton =
                document.createElement(
                    "button"
                );

            leftButton.type = "button";
            leftButton.textContent = "◀";
            leftButton.title =
                "Pan camera view left";


            const centerButton =
                document.createElement(
                    "button"
                );

            centerButton.type = "button";
            centerButton.textContent =
                "Center";

            centerButton.title =
                "Center camera view";


            const rightButton =
                document.createElement(
                    "button"
                );

            rightButton.type = "button";
            rightButton.textContent = "▶";
            rightButton.title =
                "Pan camera view right";


            const downButton =
                document.createElement(
                    "button"
                );

            downButton.type = "button";
            downButton.textContent = "▼";
            downButton.title =
                "Pan camera view down";


            function updateCameraPan() {

                cameraFeed.style.transformOrigin =
                    cameraPanX +
                    "% " +
                    cameraPanY +
                    "%";
            }


            upButton.addEventListener(
                "click",
                () => {

                    cameraPanY =
                        Math.max(
                            0,
                            cameraPanY - PAN_STEP
                        );

                    updateCameraPan();
                }
            );


            downButton.addEventListener(
                "click",
                () => {

                    cameraPanY =
                        Math.min(
                            100,
                            cameraPanY + PAN_STEP
                        );

                    updateCameraPan();
                }
            );


            leftButton.addEventListener(
                "click",
                () => {

                    cameraPanX =
                        Math.max(
                            0,
                            cameraPanX - PAN_STEP
                        );

                    updateCameraPan();
                }
            );


            rightButton.addEventListener(
                "click",
                () => {

                    cameraPanX =
                        Math.min(
                            100,
                            cameraPanX + PAN_STEP
                        );

                    updateCameraPan();
                }
            );


            centerButton.addEventListener(
                "click",
                () => {

                    cameraPanX = 50;
                    cameraPanY = 50;

                    updateCameraPan();
                }
            );


            panControls.innerHTML = `
                <div class="camera-pan-row">
                </div>
                <div class="camera-pan-row">
                </div>
                <div class="camera-pan-row">
                </div>
            `;

            const rows =
                panControls.querySelectorAll(
                    ".camera-pan-row"
                );

            rows[0].appendChild(
                upButton
            );

            rows[1].appendChild(
                leftButton
            );

            rows[1].appendChild(
                centerButton
            );

            rows[1].appendChild(
                rightButton
            );

            rows[2].appendChild(
                downButton
            );


            const zoomParent =
                cameraZoom.parentElement;

            if (zoomParent) {

                zoomParent.appendChild(
                    panControls
                );
            }

            updateCameraPan();
        }
    }
);


// ===== DROPLET VISION V1 =====

document.addEventListener(
    "DOMContentLoaded",
    () => {

        const video =
            document.getElementById(
                "camera-feed"
            );

        const cameraPanel =
            document.querySelector(
                ".camera-panel"
            );

        if (
            !video ||
            !cameraPanel
        ) {
            return;
        }


        // =====================================================
        // VISION CONTROLS
        // =====================================================

        const visionControls =
            document.createElement(
                "div"
            );

        visionControls.className =
            "vision-controls";

        visionControls.innerHTML = `
            <div class="vision-title">
                Droplet Vision
            </div>

            <div class="vision-control-row">

                <button
                    id="capture-vision-background"
                    type="button">
                    Capture Empty Chip
                </button>

                <button
                    id="toggle-vision"
                    type="button">
                    Vision ON
                </button>

                <label>
                    Threshold
                    <input
                        id="vision-threshold"
                        type="range"
                        min="10"
                        max="100"
                        value="35">
                </label>

                <span
                    id="vision-threshold-value">
                    35
                </span>

            </div>

            <div class="vision-readout">

                <span>
                    Droplet:
                    <strong
                        id="vision-detected">
                        NO
                    </strong>
                </span>

                <span>
                    X:
                    <strong
                        id="vision-x">
                        --
                    </strong>
                </span>

                <span>
                    Y:
                    <strong
                        id="vision-y">
                        --
                    </strong>
                </span>

                <span>
                    Area:
                    <strong
                        id="vision-area">
                        --
                    </strong>
                </span>

                <span>
                    Status:
                    <strong
                        id="vision-status">
                        Capture empty chip first
                    </strong>
                </span>

            </div>
        `;

        cameraPanel.appendChild(
            visionControls
        );


        // =====================================================
        // CREATE VIDEO OVERLAY
        // =====================================================

        const originalParent =
            video.parentElement;

        const stage =
            document.createElement(
                "div"
            );

        stage.className =
            "vision-stage";

        originalParent.insertBefore(
            stage,
            video
        );

        stage.appendChild(
            video
        );

        const overlay =
            document.createElement(
                "canvas"
            );

        overlay.className =
            "vision-overlay";

        stage.appendChild(
            overlay
        );


        // =====================================================
        // OFFSCREEN ANALYSIS CANVAS
        // =====================================================

        const analysisCanvas =
            document.createElement(
                "canvas"
            );

        const analysisContext =
            analysisCanvas.getContext(
                "2d",
                {
                    willReadFrequently: true
                }
            );

        const overlayContext =
            overlay.getContext(
                "2d"
            );


        let backgroundImage = null;

        let visionEnabled = false;

        let lastVisionTime = 0;

        const PROCESS_WIDTH = 320;

        const MIN_BLOB_AREA = 18;

        const FRAME_INTERVAL = 100;


        // =====================================================
        // CONTROLS
        // =====================================================

        const captureButton =
            document.getElementById(
                "capture-vision-background"
            );

        const toggleButton =
            document.getElementById(
                "toggle-vision"
            );

        const thresholdInput =
            document.getElementById(
                "vision-threshold"
            );

        const thresholdValue =
            document.getElementById(
                "vision-threshold-value"
            );

        const detectedDisplay =
            document.getElementById(
                "vision-detected"
            );

        const xDisplay =
            document.getElementById(
                "vision-x"
            );

        const yDisplay =
            document.getElementById(
                "vision-y"
            );

        const areaDisplay =
            document.getElementById(
                "vision-area"
            );

        const statusDisplay =
            document.getElementById(
                "vision-status"
            );


        thresholdInput.addEventListener(
            "input",
            () => {

                thresholdValue.textContent =
                    thresholdInput.value;
            }
        );


        // =====================================================
        // CANVAS SIZE
        // =====================================================

        function prepareVisionCanvas() {

            if (
                !video.videoWidth ||
                !video.videoHeight
            ) {
                return false;
            }

            const ratio =
                video.videoHeight /
                video.videoWidth;

            analysisCanvas.width =
                PROCESS_WIDTH;

            analysisCanvas.height =
                Math.round(
                    PROCESS_WIDTH *
                    ratio
                );

            overlay.width =
                video.videoWidth;

            overlay.height =
                video.videoHeight;

            return true;
        }


        // =====================================================
        // CAPTURE EMPTY CHIP
        // =====================================================

        captureButton.addEventListener(
            "click",
            () => {

                if (
                    !prepareVisionCanvas()
                ) {

                    statusDisplay.textContent =
                        "Start camera first";

                    return;
                }

                analysisContext.drawImage(
                    video,
                    0,
                    0,
                    analysisCanvas.width,
                    analysisCanvas.height
                );

                backgroundImage =
                    analysisContext.getImageData(
                        0,
                        0,
                        analysisCanvas.width,
                        analysisCanvas.height
                    );

                statusDisplay.textContent =
                    "Background captured";

                detectedDisplay.textContent =
                    "NO";

                xDisplay.textContent =
                    "--";

                yDisplay.textContent =
                    "--";

                areaDisplay.textContent =
                    "--";

                overlayContext.clearRect(
                    0,
                    0,
                    overlay.width,
                    overlay.height
                );

                console.log(
                    "Vision background captured"
                );
            }
        );


        // =====================================================
        // VISION ON / OFF
        // =====================================================

        toggleButton.addEventListener(
            "click",
            () => {

                if (
                    !backgroundImage
                ) {

                    statusDisplay.textContent =
                        "Capture empty chip first";

                    return;
                }

                visionEnabled =
                    !visionEnabled;

                toggleButton.textContent =
                    visionEnabled
                        ? "Vision OFF"
                        : "Vision ON";

                statusDisplay.textContent =
                    visionEnabled
                        ? "Detecting"
                        : "Vision paused";

                if (!visionEnabled) {

                    overlayContext.clearRect(
                        0,
                        0,
                        overlay.width,
                        overlay.height
                    );
                }
            }
        );


        // =====================================================
        // FIND LARGEST CONNECTED COMPONENT
        // =====================================================

        function findLargestBlob(
            mask,
            width,
            height
        ) {

            const visited =
                new Uint8Array(
                    width *
                    height
                );

            const queue =
                new Int32Array(
                    width *
                    height
                );

            let best = null;

            for (
                let y = 1;
                y < height - 1;
                y++
            ) {

                for (
                    let x = 1;
                    x < width - 1;
                    x++
                ) {

                    const startIndex =
                        y * width + x;

                    if (
                        !mask[startIndex] ||
                        visited[startIndex]
                    ) {
                        continue;
                    }

                    let head = 0;
                    let tail = 0;

                    queue[tail++] =
                        startIndex;

                    visited[startIndex] = 1;

                    let count = 0;

                    let sumX = 0;
                    let sumY = 0;

                    let minX = x;
                    let maxX = x;

                    let minY = y;
                    let maxY = y;


                    while (
                        head < tail
                    ) {

                        const index =
                            queue[head++];

                        const px =
                            index % width;

                        const py =
                            Math.floor(
                                index /
                                width
                            );

                        count++;

                        sumX += px;
                        sumY += py;

                        minX =
                            Math.min(
                                minX,
                                px
                            );

                        maxX =
                            Math.max(
                                maxX,
                                px
                            );

                        minY =
                            Math.min(
                                minY,
                                py
                            );

                        maxY =
                            Math.max(
                                maxY,
                                py
                            );


                        const neighbors = [
                            index - 1,
                            index + 1,
                            index - width,
                            index + width
                        ];


                        for (
                            const neighbor
                            of neighbors
                        ) {

                            if (
                                neighbor < 0 ||
                                neighbor >=
                                    mask.length
                            ) {
                                continue;
                            }

                            if (
                                mask[neighbor] &&
                                !visited[neighbor]
                            ) {

                                visited[neighbor] =
                                    1;

                                queue[tail++] =
                                    neighbor;
                            }
                        }
                    }


                    if (
                        !best ||
                        count > best.count
                    ) {

                        best = {
                            count,
                            centerX:
                                sumX /
                                count,
                            centerY:
                                sumY /
                                count,
                            minX,
                            maxX,
                            minY,
                            maxY
                        };
                    }
                }
            }

            return best;
        }


        // =====================================================
        // DRAW DETECTION
        // =====================================================

        function drawDetection(
            blob
        ) {

            overlayContext.clearRect(
                0,
                0,
                overlay.width,
                overlay.height
            );

            /*
            Match the same digital zoom / pan
            transform already applied to the video.
            */

            overlay.style.transform =
                video.style.transform;

            overlay.style.transformOrigin =
                video.style.transformOrigin;


            if (!blob) {
                return;
            }


            const scaleX =
                overlay.width /
                analysisCanvas.width;

            const scaleY =
                overlay.height /
                analysisCanvas.height;


            const x =
                blob.centerX *
                scaleX;

            const y =
                blob.centerY *
                scaleY;


            const left =
                blob.minX *
                scaleX;

            const top =
                blob.minY *
                scaleY;

            const width =
                (
                    blob.maxX -
                    blob.minX
                ) *
                scaleX;

            const height =
                (
                    blob.maxY -
                    blob.minY
                ) *
                scaleY;


            overlayContext.lineWidth =
                Math.max(
                    3,
                    overlay.width /
                    500
                );

            overlayContext.strokeStyle =
                "#ff3b30";

            overlayContext.fillStyle =
                "#ff3b30";


            overlayContext.strokeRect(
                left,
                top,
                width,
                height
            );


            overlayContext.beginPath();

            overlayContext.arc(
                x,
                y,
                8,
                0,
                Math.PI * 2
            );

            overlayContext.fill();


            overlayContext.beginPath();

            overlayContext.moveTo(
                x - 18,
                y
            );

            overlayContext.lineTo(
                x + 18,
                y
            );

            overlayContext.moveTo(
                x,
                y - 18
            );

            overlayContext.lineTo(
                x,
                y + 18
            );

            overlayContext.stroke();
        }


        // =====================================================
        // PROCESS CAMERA FRAME
        // =====================================================

        function processVisionFrame(
            timestamp
        ) {

            requestAnimationFrame(
                processVisionFrame
            );


            if (
                !visionEnabled ||
                !backgroundImage
            ) {
                return;
            }


            if (
                timestamp -
                lastVisionTime <
                FRAME_INTERVAL
            ) {
                return;
            }

            lastVisionTime =
                timestamp;


            if (
                video.readyState < 2
            ) {
                return;
            }


            if (
                analysisCanvas.width === 0
            ) {
                return;
            }


            analysisContext.drawImage(
                video,
                0,
                0,
                analysisCanvas.width,
                analysisCanvas.height
            );


            const current =
                analysisContext.getImageData(
                    0,
                    0,
                    analysisCanvas.width,
                    analysisCanvas.height
                );


            const threshold =
                Number(
                    thresholdInput.value
                );


            const pixelCount =
                analysisCanvas.width *
                analysisCanvas.height;


            const mask =
                new Uint8Array(
                    pixelCount
                );


            for (
                let i = 0;
                i < pixelCount;
                i++
            ) {

                const p =
                    i * 4;


                const redDifference =
                    Math.abs(
                        current.data[p] -
                        backgroundImage.data[p]
                    );

                const greenDifference =
                    Math.abs(
                        current.data[p + 1] -
                        backgroundImage.data[p + 1]
                    );

                const blueDifference =
                    Math.abs(
                        current.data[p + 2] -
                        backgroundImage.data[p + 2]
                    );


                const difference =
                    (
                        redDifference +
                        greenDifference +
                        blueDifference
                    ) / 3;


                if (
                    difference >
                    threshold
                ) {

                    mask[i] = 1;
                }
            }


            const blob =
                findLargestBlob(
                    mask,
                    analysisCanvas.width,
                    analysisCanvas.height
                );


            if (
                blob &&
                blob.count >=
                    MIN_BLOB_AREA
            ) {

                const normalizedX =
                    blob.centerX /
                    analysisCanvas.width;

                const normalizedY =
                    blob.centerY /
                    analysisCanvas.height;


                const sourceX =
                    Math.round(
                        normalizedX *
                        video.videoWidth
                    );

                const sourceY =
                    Math.round(
                        normalizedY *
                        video.videoHeight
                    );


                detectedDisplay.textContent =
                    "YES";

                xDisplay.textContent =
                    sourceX;

                yDisplay.textContent =
                    sourceY;

                areaDisplay.textContent =
                    blob.count;

                statusDisplay.textContent =
                    "Droplet candidate detected";


                drawDetection(
                    blob
                );


                window.ewodVisionState = {
                    detected: true,
                    x: sourceX,
                    y: sourceY,
                    normalizedX,
                    normalizedY,
                    area:
                        blob.count,
                    timestamp:
                        performance.now()
                };

            } else {

                detectedDisplay.textContent =
                    "NO";

                xDisplay.textContent =
                    "--";

                yDisplay.textContent =
                    "--";

                areaDisplay.textContent =
                    "--";

                statusDisplay.textContent =
                    "No droplet detected";


                drawDetection(
                    null
                );


                window.ewodVisionState = {
                    detected: false,
                    x: null,
                    y: null,
                    normalizedX: null,
                    normalizedY: null,
                    area: 0,
                    timestamp:
                        performance.now()
                };
            }
        }


        requestAnimationFrame(
            processVisionFrame
        );
    }
);

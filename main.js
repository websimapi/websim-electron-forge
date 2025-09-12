import { generateAndDownloadBridge } from 'bridge-generator';

const room = new WebsimSocket();

const projectListEl = document.getElementById('project-list');
const loadingEl = document.getElementById('loading');
const errorEl = document.getElementById('error');
const creatorPanel = document.getElementById('creator-panel');
const downloadBridgeBtn = document.getElementById('download-bridge-btn');
const bridgeStatusIndicator = document.getElementById('bridge-status-indicator');
const bridgeStatusText = document.getElementById('bridge-status-text');
const statusPanel = document.getElementById('status-panel');
const statusMessage = document.getElementById('status-message');
const progressBar = document.getElementById('progress-bar');
const downloadLinkContainer = document.getElementById('download-link-container');
const downloadLink = document.getElementById('download-link');

let creator = null;
let currentUser = null;
let isCreator = false;
let bridgeSocket = null;
let activeBuilds = {}; // Key: requestId, Value: { fromClientId }

async function main() {
    loadingEl.classList.remove('hidden');
    try {
        await room.initialize();
        
        [creator, currentUser] = await Promise.all([
            window.websim.getCreator(),
            window.websim.getUser()
        ]);

        if (creator && currentUser && creator.id === currentUser.id) {
            isCreator = true;
            setupCreatorView();
        }

        if (creator) {
            fetchProjects(creator.username);
        } else {
            showError("Could not determine the creator of this page.");
        }
        
        setupEventListeners();

    } catch (err) {
        showError("Failed to initialize the application.");
        console.error(err);
    } finally {
        loadingEl.classList.add('hidden');
    }
}

function showError(message) {
    projectListEl.innerHTML = '';
    errorEl.textContent = message;
    errorEl.classList.remove('hidden');
}

async function fetchProjects(username) {
    try {
        const response = await fetch(`/api/v1/users/${username}/sites`);
        if (!response.ok) throw new Error(`Failed to fetch projects: ${response.statusText}`);
        const body = await response.json();

        // The API returns sites, which we'll treat as projects.
        const projects = body.sites.data;

        if (projects.length === 0) {
            showError("This creator hasn't published any projects yet.");
            return;
        }
        renderProjects(projects);
    } catch (err) {
        showError(err.message);
        console.error(err);
    }
}

function renderProjects(projects) {
    projectListEl.innerHTML = '';
    projects.forEach(project => {
        const card = document.createElement('div');
        card.className = 'project-card';
        card.innerHTML = `
            <h3>${project.title}</h3>
            <p>${project.description || 'No description available.'}</p>
            <div class="project-actions">
                <select id="platform-${project.id}">
                    <option value="windows">Windows (x64)</option>
                    <option value="mac">macOS (x64)</option>
                    <option value="linux">Linux (x64)</option>
                </select>
                <button data-project-id="${project.id}" data-project-name="${project.name}" data-project-title="${project.title}">Build App</button>
            </div>
        `;
        projectListEl.appendChild(card);
    });
}

function handleBuildClick(e) {
    if (e.target.tagName !== 'BUTTON' || !e.target.dataset.projectId) return;

    const button = e.target;
    const projectId = button.dataset.projectId;
    const projectName = button.dataset.projectName;
    const projectTitle = button.dataset.projectTitle;
    const platform = document.getElementById(`platform-${projectId}`).value;
    const arch = 'x64';

    const url = `https://${projectName}--${creator.username}.on.websim.com`;
    const appName = projectTitle.replace(/[^a-zA-Z0-9]/g, '');
    const requestId = `${room.clientId}-${Date.now()}`;

    disableAllBuildButtons(true);
    statusPanel.classList.remove('hidden');
    updateStatus('Requesting build from creator...', 10);
    downloadLinkContainer.classList.add('hidden');

    room.send({
        type: 'build_request',
        payload: { url, platform, arch, appName, requestId, fromClientId: room.clientId }
    });
}

function disableAllBuildButtons(disabled) {
    document.querySelectorAll('.project-actions button').forEach(btn => {
        btn.disabled = disabled;
    });
}

function updateStatus(message, progress) {
    statusMessage.textContent = message;
    progressBar.style.width = `${progress}%`;
}


function setupCreatorView() {
    creatorPanel.classList.remove('hidden');
    downloadBridgeBtn.addEventListener('click', () => {
        generateAndDownloadBridge();
    });
    connectToBridge();
}

function connectToBridge() {
    if (!isCreator) return;

    bridgeSocket = new WebSocket('ws://localhost:3001');

    bridgeSocket.onopen = () => {
        console.log('Connected to local bridge.');
        bridgeStatusIndicator.className = 'connected';
        bridgeStatusText.textContent = 'Connected';
    };

    bridgeSocket.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === 'build_complete') {
            const { requestId, zipData } = data;
            const byteCharacters = atob(zipData);
            const byteNumbers = new Array(byteCharacters.length);
            for (let i = 0; i < byteCharacters.length; i++) {
                byteNumbers[i] = byteCharacters.charCodeAt(i);
            }
            const byteArray = new Uint8Array(byteNumbers);
            const blob = new Blob([byteArray], { type: 'application/zip' });
            const file = new File([blob], `${data.appName}.zip`, { type: 'application/zip' });

            handleFileUpload(file, requestId);
        } else if (data.type === 'build_error') {
            console.error('Build failed:', data.error);
            const { fromClientId } = activeBuilds[data.requestId];
            room.send({
                type: 'build_failed',
                targetClientId: fromClientId,
                payload: { error: data.error }
            });
            delete activeBuilds[data.requestId];
        }
    };

    bridgeSocket.onclose = () => {
        console.log('Disconnected from local bridge. Retrying in 5s...');
        bridgeStatusIndicator.className = 'disconnected';
        bridgeStatusText.textContent = 'Disconnected';
        setTimeout(connectToBridge, 5000);
    };

    bridgeSocket.onerror = (err) => {
        console.error('Bridge WebSocket error:', err);
        bridgeSocket.close();
    };
}

async function handleFileUpload(file, requestId) {
    try {
        const url = await window.websim.upload(file);
        const { fromClientId } = activeBuilds[requestId];
        room.send({
            type: 'build_complete',
            targetClientId: fromClientId,
            payload: { url }
        });
    } catch (error) {
        console.error('Error uploading file:', error);
        const { fromClientId } = activeBuilds[requestId];
        room.send({
            type: 'build_failed',
            targetClientId: fromClientId,
            payload: { error: 'Failed to upload the generated file.' }
        });
    } finally {
        delete activeBuilds[requestId];
    }
}

function setupEventListeners() {
    projectListEl.addEventListener('click', handleBuildClick);

    room.onmessage = (event) => {
        const { type, payload, targetClientId } = event.data;

        // Handle creator-side events
        if (isCreator && type === 'build_request') {
            if (bridgeSocket && bridgeSocket.readyState === WebSocket.OPEN) {
                console.log('Received build request, forwarding to bridge:', payload);
                activeBuilds[payload.requestId] = { fromClientId: payload.fromClientId };
                bridgeSocket.send(JSON.stringify({ type: 'start_build', ...payload }));
            } else {
                console.warn('Build request received, but bridge is not connected.');
                room.send({
                    type: 'build_failed',
                    targetClientId: payload.fromClientId,
                    payload: { error: 'Creator is not ready to build. The bridge is disconnected.' }
                });
            }
        }

        // Handle user-side events (targeted messages)
        if (targetClientId && targetClientId !== room.clientId) {
            return;
        }

        if (type === 'build_complete') {
            updateStatus('Build complete! Your download is ready.', 100);
            downloadLink.href = payload.url;
            downloadLinkContainer.classList.remove('hidden');
            disableAllBuildButtons(false);
        }

        if (type === 'build_failed') {
            updateStatus(`Build failed: ${payload.error}`, 100);
            progressBar.style.backgroundColor = 'var(--error-color)';
            disableAllBuildButtons(false);
        }
    };
}

main();


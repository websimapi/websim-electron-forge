export function generateAndDownloadBridge() {
    const zip = new JSZip();

    const packageJsonContent = `{
  "name": "websim-nativefier-bridge",
  "version": "1.0.0",
  "description": "A local server to build native apps from websim projects.",
  "main": "index.js",
  "scripts": {
    "start": "node index.js",
    "test": "echo \\"Error: no test specified\\" && exit 1"
  },
  "author": "",
  "license": "ISC",
  "dependencies": {
    "archiver": "^7.0.1",
    "nativefier": "^52.1.1",
    "ws": "^8.17.0",
    "rimraf": "^5.0.7"
  }
}
`;

    const indexJsContent = `
const WebSocket = require('ws');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const { rimraf } = require('rimraf');

const PORT = 3001;
const wss = new WebSocket.Server({ port: PORT });

console.log(\`WebSocket bridge listening on ws://localhost:\${PORT}\`);

wss.on('connection', ws => {
    console.log('Client connected');

    ws.on('message', message => {
        try {
            const data = JSON.parse(message);
            if (data.type === 'start_build') {
                console.log('Received build request:', data);
                handleBuild(data, ws);
            }
        } catch (error) {
            console.error('Failed to parse message:', error);
            ws.send(JSON.stringify({ type: 'build_error', error: 'Invalid request from client.' }));
        }
    });

    ws.on('close', () => {
        console.log('Client disconnected');
    });
});

async function handleBuild(options, ws) {
    const { url, platform, arch, appName, requestId } = options;
    const outputDir = path.join(__dirname, 'builds');
    const distDir = path.join(__dirname, 'dist');
    
    // Ensure directories exist
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
    if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true });

    // Sanitize appName and provide a default if it's empty
    const sanitizedAppName = (appName || 'MyApp').replace(/[^a-zA-Z0-9.-]/g, '');
    const finalAppName = sanitizedAppName || 'MyApp';

    // When building for windows on a non-windows platform, rcedit is used which requires wine.
    // To avoid issues with wine (e.g., wine vs wine64), we can try to prevent rcedit from being called.
    // This is done by disabling win32 metadata and also preventing icon conversion.
    // Setting an invalid icon path makes nativefier fail the icon step and skip using rcedit.
    let extraFlags = '';
    if (platform === 'windows' && process.platform !== 'win32') {
        extraFlags = '--no-win32metadata --icon /tmp/non-existent-icon.ico';
    }
    
    // Set environment variable to use 'wine' instead of 'wine64' as a fallback
    const env = { ...process.env };
    if (platform === 'windows' && process.platform !== 'win32') {
        env.CROSS_SPAWN_WINDOWS_EXE_WINE_COMMAND = 'wine';
    }

    // When building for windows on a non-windows platform (like Linux), we may face issues with Wine.
    // Nativefier uses rcedit, which requires Wine to modify the electron executable.
    if (platform === 'windows' && process.platform !== 'win32') {
        // First, tell electron-packager's dependency to use 'wine' instead of 'wine64'
        env.CROSS_SPAWN_WINDOWS_EXE_WINE_COMMAND = 'wine';
        
        // This flag helps avoid some known cross-compilation issues.
        extraFlags = '--disable-old-build-workaround-for-windows';
    }

    const command = \`npx nativefier "\${url}" --name "\${finalAppName}" --platform "\${platform}" --arch "\${arch}" --out "\${outputDir}" --overwrite \${extraFlags}\`;

    console.log(\`Executing: \${command}\`);
    ws.send(JSON.stringify({ type: 'build_progress', message: 'Starting build process...', requestId }));

    let buildPath = '';
    const buildProcess = exec(command, { env });

    buildProcess.stdout.on('data', (data) => {
        const line = data.toString();
        console.log(\`stdout: \${line.trim()}\`);
        // Nativefier logs "App built to <path>, ..."
        const match = line.match(/App built to (.+?),/);
        if (match && match[1]) {
            buildPath = match[1].trim();
            console.log(\`Detected build path from stdout: \${buildPath}\`);
        }
    });

    buildProcess.stderr.on('data', (data) => {
        console.error(\`stderr: \${data.toString().trim()}\`);
    });

    buildProcess.on('close', async (code) => {
        if (code !== 0) {
            const errorMessage = \`Nativefier process exited with code \${code}\`;
            console.error(errorMessage);
            ws.send(JSON.stringify({ type: 'build_error', error: errorMessage, requestId }));
            return;
        }

        console.log('Nativefier build completed successfully.');
        ws.send(JSON.stringify({ type: 'build_progress', message: 'Build complete, zipping application...', requestId }));

        if (!buildPath || !fs.existsSync(buildPath)) {
            const errorMessage = 'Could not determine Nativefier output directory. Please check logs.';
            console.error(errorMessage);
            if(buildPath) console.error(\`Detected path "\${buildPath}" does not exist.\`);
            ws.send(JSON.stringify({ type: 'build_error', error: errorMessage, requestId }));
            return;
        }

        const zipPath = path.join(distDir, \`\${finalAppName}.zip\`);
        console.log(\`Zipping directory: \${buildPath} to \${zipPath}\`);
        
        try {
            await zipDirectory(buildPath, zipPath);
            console.log('Zipping complete. Reading file to buffer.');
            const zipData = fs.readFileSync(zipPath);
            ws.send(JSON.stringify({
                type: 'build_complete',
                zipData: zipData.toString('base64'),
                appName: finalAppName,
                requestId
            }));
            console.log('Sent zip data to client.');
            
            // Clean up
            fs.unlinkSync(zipPath);
            await rimraf(buildPath);
            console.log(\`Cleaned up build directory: \${buildPath}\`);

        } catch (err) {
            console.error('Zipping or cleanup failed:', err);
            ws.send(JSON.stringify({ type: 'build_error', error: 'Failed to zip or clean up the application.', requestId }));
        }
    });
}

function zipDirectory(source, out) {
    const archive = archiver('zip', { zlib: { level: 9 } });
    const stream = fs.createWriteStream(out);

    return new Promise((resolve, reject) => {
        archive
            .directory(source, false)
            .on('error', err => reject(err))
            .pipe(stream);

        stream.on('close', () => resolve(out));
        archive.finalize();
    });
}
`;

    zip.file("package.json", packageJsonContent);
    zip.file("index.js", indexJsContent);
    zip.folder("builds");
    zip.folder("dist");

    zip.generateAsync({ type: "blob" })
        .then(function(content) {
            const link = document.createElement('a');
            link.href = URL.createObjectURL(content);
            link.download = "websim-bridge.zip";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        });
}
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
    "archiver": "^6.0.1",
    "nativefier": "^51.0.0",
    "ws": "^8.14.2",
    "rimraf": "^5.0.5"
  }
}
`;

    const indexJsContent = `
const WebSocket = require('ws');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');
const rimraf = require('rimraf');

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

    const command = \`npx nativefier "\${url}" --name "\${finalAppName}" --platform "\${platform}" --arch "\${arch}" --out "\${outputDir}" --overwrite\`;

    console.log(\`Executing: \${command}\`);
    ws.send(JSON.stringify({ type: 'build_progress', message: 'Starting build process...', requestId }));

    const dirsBefore = new Set(fs.readdirSync(outputDir));

    const buildProcess = exec(command);

    buildProcess.stdout.on('data', (data) => {
        console.log(\`stdout: \${data}\`);
    });

    buildProcess.stderr.on('data', (data) => {
        console.error(\`stderr: \${data}\`);
    });

    buildProcess.on('close', (code) => {
        if (code !== 0) {
            const errorMessage = \`Nativefier process exited with code \${code}\`;
            console.error(errorMessage);
            ws.send(JSON.stringify({ type: 'build_error', error: errorMessage, requestId }));
            return;
        }

        console.log('Nativefier build completed successfully.');
        ws.send(JSON.stringify({ type: 'build_progress', message: 'Build complete, zipping application...', requestId }));

        const buildPath = findNewDirectory(outputDir, dirsBefore);
        if (!buildPath) {
             const errorMessage = 'Could not find Nativefier output directory.';
             console.error(errorMessage);
             ws.send(JSON.stringify({ type: 'build_error', error: errorMessage, requestId }));
             return;
        }

        const zipPath = path.join(distDir, \`\${finalAppName}.zip\`);
        console.log(\`Zipping directory: \${buildPath} to \${zipPath}\`);
        zipDirectory(buildPath, zipPath)
            .then(() => {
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
                rimraf(buildPath, (err) => {
                    if (err) console.error(\`Failed to clean up build directory \${buildPath}:\`, err);
                });
            })
            .catch(err => {
                console.error('Zipping failed:', err);
                ws.send(JSON.stringify({ type: 'build_error', error: 'Failed to zip the application.', requestId }));
            });
    });
}

function findNewDirectory(baseDir, dirsBefore) {
    try {
        const dirsAfter = fs.readdirSync(baseDir);
        const newDirs = dirsAfter.filter(d => !dirsBefore.has(d));
        if (newDirs.length > 0) {
            // Assume the first new directory is the one we want.
            const buildDir = newDirs[0];
            console.log(\`Found new directory: \${buildDir}\`);
            return path.join(baseDir, buildDir);
        }
    } catch (e) {
        console.error('Error finding new directory:', e);
        return null;
    }
    return null;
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
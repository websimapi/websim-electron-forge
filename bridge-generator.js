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
    "ws": "^8.14.2"
  }
}
`;

    const indexJsContent = `
const WebSocket = require('ws');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const archiver = require('archiver');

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
    if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir);
    }
    const sanitizedAppName = appName || 'MyApp';

    const command = \`npx nativefier "\${url}" --name "\${sanitizedAppName}" --platform "\${platform}" --arch "\${arch}" --out "\${outputDir}" --overwrite\`;

    console.log(\`Executing: \${command}\`);

    exec(command, (error, stdout, stderr) => {
        if (error) {
            console.error(\`Nativefier error: \${error.message}\`);
            ws.send(JSON.stringify({ type: 'build_error', error: error.message, requestId }));
            return;
        }
        if (stderr) {
            console.warn(\`Nativefier stderr: \${stderr}\`);
        }
        console.log(\`Nativefier stdout: \${stdout}\`);

        const buildPath = findBuildDirectory(outputDir, sanitizedAppName, platform, arch);
        if (!buildPath) {
             const errorMessage = 'Could not find Nativefier output directory.';
             console.error(errorMessage);
             ws.send(JSON.stringify({ type: 'build_error', error: errorMessage, requestId }));
             return;
        }

        console.log(\`Zipping directory: \${buildPath}\`);
        zipDirectory(buildPath, \`\${sanitizedAppName}.zip\`)
            .then(zipPath => {
                console.log('Zipping complete. Reading file to buffer.');
                const zipData = fs.readFileSync(zipPath);
                ws.send(JSON.stringify({
                    type: 'build_complete',
                    zipData: zipData.toString('base64'),
                    appName: sanitizedAppName,
                    requestId
                }));
                console.log('Sent zip data to client.');
                // Clean up
                fs.unlinkSync(zipPath);
                fs.rmdirSync(buildPath, { recursive: true, force: true });

            })
            .catch(err => {
                console.error('Zipping failed:', err);
                ws.send(JSON.stringify({ type: 'build_error', error: 'Failed to zip the application.', requestId }));
            });
    });
}

function findBuildDirectory(baseDir, appName, platform, arch) {
    // Nativefier creates directories like 'AppName-platform-arch'
    const expectedDirName = \`\${appName}-\${platform}-\${arch}\`;
    const fullPath = path.join(baseDir, expectedDirName);
    if(fs.existsSync(fullPath)) {
        return fullPath;
    }
    console.warn(\`Could not find expected directory: \${fullPath}. Searching for alternatives...\`);
    // Fallback search
    const files = fs.readdirSync(baseDir);
    const potentialDir = files.find(file => file.startsWith(appName) && file.includes(platform) && file.includes(arch));
    return potentialDir ? path.join(baseDir, potentialDir) : null;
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


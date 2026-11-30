// Invoked with ELECTRON_RUN_AS_NODE by the installed executable; no app profile or UI.
const path = require('node:path');
const fs = require('node:fs');
const installed = path.resolve(process.argv[2]);
const sharp = require(path.join(installed, 'resources', 'app.asar', 'node_modules', 'sharp'));
sharp({ create: { width: 7, height: 5, channels: 3, background: '#ffffff' } })
  .png().toBuffer().then(async bytes => {
    const meta = await sharp(bytes).metadata();
    const report = { sharp: sharp.versions.sharp, format: meta.format, width: meta.width, height: meta.height };
    fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(report, null, 2), { flag: 'wx' });
    console.log(JSON.stringify(report));
  }).catch(error => { console.error(error); process.exitCode = 1; });

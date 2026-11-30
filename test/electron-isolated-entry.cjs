require('./test-isolation.cjs').install();
const path=require('node:path'),fs=require('node:fs');
const name=process.argv.find(a=>a.startsWith('--isolated-test='))?.slice(16);
if(!/^electron-[a-z0-9-]+\.cjs$/.test(name||'')||name==='electron-isolated-entry.cjs'||!fs.existsSync(path.join(__dirname,name)))throw Error('Unknown isolated acceptance entry');
require(path.join(__dirname,name));

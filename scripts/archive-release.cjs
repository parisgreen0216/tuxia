const fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const args=Object.fromEntries(process.argv.slice(2).map(a=>{const i=a.indexOf('=');if(i<0||!a.startsWith('--'))throw Error('Use --name=value');return[a.slice(2,i),a.slice(i+1)];}));
async function digest(file){const h=crypto.createHash('sha256');for await(const chunk of sync.createReadStream(file))h.update(chunk);return h.digest('hex');}
(async()=>{
if(!/^\d+\.\d+\.\d+$/.test(args.version||'')||!args.installer||!/^([a-f\d]{64})$/i.test(args.sha256||''))throw Error('Required: version, installer and independently verified sha256');
if(args.commit&&!/^[a-f\d]{40}$/i.test(args.commit))throw Error('Invalid commit');
const root=path.resolve(args.out||'release-archive'),version='v'+args.version,source=path.resolve(args.installer),directory=path.join(root,version),name=path.basename(source),hash=await digest(source);if(hash!==args.sha256.toLowerCase())throw Error('Source SHA-256 mismatch');
await fs.mkdir(directory,{recursive:true});const dest=path.join(directory,name);try{await fs.copyFile(source,dest,sync.constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;if(await digest(dest)!==hash)throw Error('Existing archive differs; refusing overwrite');}
if(await digest(dest)!==hash)throw Error('Archive copy verification failed');
const s=await fs.stat(dest),manifest={schemaVersion:1,version,type:'test',status:'archived',builtAt:args['built-at']||null,filename:name,bytes:s.size,sha256:hash,gitTag:args.tag||version,sourceCommit:args.commit||null,sourceCorrespondence:args.commit?'recorded-commit':args['source-note']||'unknown-exact-build-commit',releaseUrl:args['release-url']||null};
async function atomic(file,data){const tmp=file+'.tmp-'+crypto.randomUUID();await fs.writeFile(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});await fs.rename(tmp,file);}
await atomic(path.join(directory,'manifest.json'),manifest);await fs.writeFile(path.join(directory,'SHA256SUMS.txt'),hash+'  '+name+'\n');let previous={schemaVersion:1,versions:[]};try{previous=JSON.parse(await fs.readFile(path.join(root,'versions.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
const entries=[manifest,...previous.versions.filter(v=>v.version!==version)].sort((a,b)=>{const x=a.version.replace(/^v/,'').split('.').map(Number),y=b.version.replace(/^v/,'').split('.').map(Number);return y[0]-x[0]||y[1]-x[1]||y[2]-x[2];}).slice(0,3);await atomic(path.join(root,'versions.json'),{schemaVersion:1,updatedAt:new Date().toISOString(),policy:'Recent three versions; never delete older archives automatically',versions:entries});console.log(JSON.stringify(manifest));
})().catch(e=>{console.error(e.message);process.exitCode=1;});

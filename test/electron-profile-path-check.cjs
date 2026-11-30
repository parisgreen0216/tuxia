require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),{app,session}=require('electron');
const root=path.resolve('dist',`closeout-profile-${Date.now()}`),owned=path.join(root,'userdata');fs.mkdirSync(owned,{recursive:true});
app.setPath('userData',owned);app.setName('tuxia');
// Reading this path does not create a session at the old location.
const beforeExplicitSessionData={userData:app.getPath('userData'),sessionData:app.getPath('sessionData')};
app.setPath('sessionData',owned);
app.whenReady().then(()=>{
 const actual={userData:app.getPath('userData'),sessionData:app.getPath('sessionData'),storagePath:session.defaultSession.storagePath};
 const result={ok:actual.userData===owned&&actual.sessionData===owned&&actual.storagePath===owned,beforeExplicitSessionData,actual,scope:'Only owned default session created after explicit sessionData override; no user cookies or files read'};
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({root,...result}));app.exit(result.ok?0:1);
});

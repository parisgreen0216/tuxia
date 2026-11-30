const crypto=require('node:crypto');
// Use an ordinary high localhost port. Do not override Chromium's unsafe-port
// checks; an OS-selected ephemeral port can include e.g. 6669 on this machine.
async function listen(server){
 for(let attempt=0;attempt<20;attempt++){
  try{await new Promise((resolve,reject)=>{
    const cleanup=()=>{server.removeListener('error',error);server.removeListener('listening',ready);};
    const error=value=>{cleanup();reject(value);},ready=()=>{cleanup();resolve();};
    server.once('error',error);server.once('listening',ready);server.listen(crypto.randomInt(20000,60000),'127.0.0.1');
  });return server;}catch(error){if(!['EADDRINUSE','EACCES'].includes(error.code))throw error;}
 }throw new Error('No ordinary local test port available');
}
module.exports={listen};

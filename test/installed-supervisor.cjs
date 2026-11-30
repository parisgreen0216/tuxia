// Persistent controller for the disposable Sandbox, never a production service.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
if(!/^WDAGUtilityAccount$/i.test(process.env.USERNAME||''))throw Error('Sandbox only');
const out='C:\\QAOutput',base='C:\\TuxiaQA',seen=new Set();fs.mkdirSync(base,{recursive:true});let active=null;
function save(name,value){fs.writeFileSync(path.join(out,name),JSON.stringify(value,null,2));}
setInterval(()=>{
 save('supervisor-alive.json',{time:new Date().toISOString(),active:active?{id:active.id,pid:active.child.pid}:null,installed:fs.existsSync(path.join(base,'Application','TuXia.exe'))});
 if(active)return;let command;try{command=JSON.parse(fs.readFileSync(path.join(out,'command.json')));}catch{return;}
 if(!/^[a-z0-9-]+$/.test(command.id||'')||seen.has(command.id)||command.script!=='guest-runner.cjs'||!Array.isArray(command.args)||command.args.some(a=>!/^--(?:attempt|only)=[a-z0-9|^$.*+()-]+$/i.test(a)))return;
 seen.add(command.id);const child=spawn(path.join(base,'node.exe'),[path.join(out,'guest-runner.cjs'),...command.args],{windowsHide:true,stdio:['ignore',fs.openSync(path.join(out,'console-'+command.id+'.log'),'a'),fs.openSync(path.join(out,'console-'+command.id+'.log'),'a')]});active={id:command.id,child};
 child.once('error',error=>{save('command-'+command.id+'.json',{ok:false,error:error.message});active=null;});child.once('exit',(code,signal)=>{save('command-'+command.id+'.json',{exitCode:code,signal});active=null;});
},2000);

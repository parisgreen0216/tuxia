const states=new WeakMap();
function fullscreenState(window){return states.get(window)?.target ?? window.isFullScreen();}
function setWindowFullscreen(window,value){
 const target=Boolean(value),previous=states.get(window);
 const record={target,promise:null};
 record.promise=(previous?.promise||Promise.resolve()).catch(()=>{}).then(()=>new Promise((resolve,reject)=>{
  if(window.isDestroyed()){reject(new Error('窗口已关闭'));return;}
  if(window.isFullScreen()===target){resolve(target);return;}
  const event=target?'enter-full-screen':'leave-full-screen';let timer;
  const cleanup=()=>{clearTimeout(timer);window.removeListener(event,done);window.removeListener('closed',closed);};
  const done=()=>{cleanup();resolve(window.isFullScreen());};
  const closed=()=>{cleanup();reject(new Error('窗口已关闭'));};
  window.once(event,done);window.once('closed',closed);
  timer=setTimeout(()=>{cleanup();if(window.isFullScreen()===target)resolve(target);else reject(new Error('窗口全屏切换超时'));},5000);
  try{window.setFullScreen(target);}catch(error){cleanup();reject(error);}
 })).finally(()=>{if(states.get(window)===record)states.delete(window);});
 states.set(window,record);return record.promise;
}
module.exports={setWindowFullscreen,fullscreenState};

const fs=require('node:fs'),path=require('node:path');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function currentView(win,url){
 for(let n=0;n<100;n++){
  const view=win.contentView.children.find(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()===url);
  if(view&&!view.webContents.isLoadingMainFrame()&&await view.webContents.executeJavaScript("document.readyState==='complete'&&[...document.querySelectorAll('article img')].every(i=>i.complete&&i.naturalWidth>0)"))return view;
  await wait(50);
 }
 throw Error('Current browser page did not finish loading: '+url);
}
async function rightClickImage(win,view,index,root,label){
 if(win.isMinimized())win.restore();win.show();win.focus();view.webContents.focus();
 for(let n=0;n<40&&!win.isFocused();n++)await wait(50);
 if(!win.isFocused())throw Error('Native click requires the isolated test window to have foreground focus');
 const contents=view.webContents;
 const point=await contents.executeJavaScript(`(async()=>{const image=document.querySelectorAll('article img')[${index}];if(!image?.complete||!image.naturalWidth)throw Error('Test image is not loaded');image.scrollIntoView({block:'center'});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const b=image.getBoundingClientRect(),x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2),hit=document.elementFromPoint(x,y);return{x,y,expected:image.currentSrc,hit:hit?.tagName,hitSrc:hit?.currentSrc,hidden:document.hidden,focused:document.hasFocus()};})()`);
 const trace={label,index,url:contents.getURL(),bounds:view.getBounds(),hostFocused:win.isFocused(),point};
 if(point.hit!=='IMG'||point.hitSrc!==point.expected)throw Error('Native click point is not the expected image: '+JSON.stringify(trace));
 if(index===0)fs.writeFileSync(path.join(root,`native-${label}.png`),(await contents.capturePage()).toPNG());
 let timer,listener;
 const menu=new Promise(resolve=>{listener=(_event,params)=>{clearTimeout(timer);resolve({mediaType:params.mediaType,srcURL:params.srcURL,x:params.x,y:params.y,hasImageContents:params.hasImageContents});};contents.once('context-menu',listener);timer=setTimeout(()=>{contents.removeListener('context-menu',listener);resolve(null);},2500);});
 contents.sendInputEvent({type:'mouseMove',x:point.x,y:point.y});await wait(80);
 contents.sendInputEvent({type:'mouseDown',button:'right',x:point.x,y:point.y,clickCount:1});await wait(50);
 contents.sendInputEvent({type:'mouseUp',button:'right',x:point.x,y:point.y,clickCount:1});
 trace.menu=await menu;fs.appendFileSync(path.join(root,'native-clicks.jsonl'),JSON.stringify(trace)+'\n');
 if(!trace.menu)throw Error('Chromium did not deliver a native context-menu event: '+JSON.stringify(trace));
 if(trace.menu.mediaType!=='image'||trace.menu.srcURL!==point.expected)throw Error('Native context-menu hit an unexpected resource: '+JSON.stringify(trace));
}
module.exports={currentView,rightClickImage};

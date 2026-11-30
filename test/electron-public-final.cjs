require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),sharp=require('sharp'),{app}=require('electron');
const mode=process.argv.find(a=>a.startsWith('--mode='))?.slice(7)||'plain';
const root=path.resolve('dist',`public-final-${mode}-${Date.now()}`),data=path.join(root,'userdata'),out=path.join(root,'output');fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out);
fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));app.setPath('userData',data);
const url=mode==='multi'?'https://books.toscrape.com/catalogue/category/books/mystery_3/index.html':mode==='detail'?'https://books.toscrape.com/catalogue/category/books/travel_2/index.html':'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_,win)=>win.webContents.once('did-finish-load',async()=>{
 const ex=s=>win.webContents.executeJavaScript(s);const until=async s=>{for(let i=0;i<400;i++){if(await ex(s))return;await wait(150);}throw Error(`UI timeout ${s}`);};
 const errors=[];win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
 try{
  await wait(500);await ex(`window.alert=message=>{window.__lastAlert=message};window.confirm=message=>{window.__lastAlert=message;return false};document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('${['browser','manual'].includes(mode)?'#browserModeHeroBtn':mode==='plain'?'#plainModeHeroBtn':'#startBtn'}').click()`);
  if(['browser','manual'].includes(mode)){
   await until("document.querySelector('#browserLoadStatus').textContent.includes('加载完成')||window.__lastAlert");
   if(mode==='manual'){
    const view=win.contentView.children.find(v=>v.webContents?.getURL().includes('books.toscrape.com'));if(!view)throw Error('browser view missing');
    await wait(500);win.focus();view.webContents.focus();const point=await view.webContents.executeJavaScript("(()=>{const img=document.querySelector('#product_gallery img')||document.querySelector('img');img.scrollIntoView({block:'center'});const r=img.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
    view.webContents.sendInputEvent({type:'mouseDown',button:'right',...point,clickCount:1});view.webContents.sendInputEvent({type:'mouseUp',button:'right',...point,clickCount:1});
   }else await ex("document.querySelector('#browserAutoScrollBtn').click()");
   await until("!document.querySelector('#browserSelectedCount').textContent.includes('0 张')||window.__lastAlert");await ex("document.querySelector('#browserFinishBtn').click()");
  }
  await until("document.querySelectorAll('#imageGrid .card').length>0||window.__lastAlert");const alert=await ex('window.__lastAlert');if(alert)throw Error(alert);
  const candidates=await ex("document.querySelectorAll('#imageGrid .card').length");
  // Use the existing card selection controls; download at most two images.
  for(let i=2;i<candidates;i++)await ex(`(()=>{const card=document.querySelectorAll('#imageGrid .card')[${i}];if(card.querySelector('input').checked){card.querySelector('.card-select-hit').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));}})()`);
  await ex("document.querySelector('#downloadBtn').click()");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')||window.__lastAlert");
  const warning=await ex('window.__lastAlert');if(warning)throw Error(warning);
  const files=fs.readdirSync(out).filter(n=>/^\d+\./.test(n)),rows=[];for(const name of files){const b=fs.readFileSync(path.join(out,name)),m=await sharp(b,{failOn:'error'}).metadata();await sharp(b,{failOn:'error'}).stats();rows.push({name,width:m.width,height:m.height,format:m.format,bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')});}
  const task=JSON.parse(fs.readFileSync(path.join(out,'.tuxia-gallery-task.json'),'utf8'));fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({url,mode,candidates,rows,status:task.status,failures:task.rows.filter(r=>r.status!=='complete'),errors},null,2));fs.writeFileSync(path.join(root,'complete.png'),(await win.capturePage()).toPNG());console.log(JSON.stringify({root,url,mode,candidates,saved:rows.length,status:task.status}));
 }catch(error){fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({mode,url,error:error.stack,alert:await ex('window.__lastAlert').catch(()=>null),body:await ex('document.body.innerText').catch(()=>null),errors},null,2));console.error(JSON.stringify({root,mode,error:error.message}));}
 app.quit();
}));require('../src/main/main.cjs');

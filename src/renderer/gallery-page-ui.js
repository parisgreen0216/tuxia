export function createGalleryPageUI(onAction) {
  const host=document.createElement('div');host.id='galleryPageTasks';document.querySelector('#gallerySummary').append(host);
  const cancel=document.createElement('button');cancel.className='btn ghost compact';cancel.textContent='取消分页采集';document.querySelector('#loading').append(cancel);cancel.onclick=()=>onAction('cancel');
  function render(result,busy=false){
    host.replaceChildren();if(!result)return;
    const states=result.pageStates||[],count=s=>states.filter(x=>x.status===s).length,total=result.expectedPageCount||states.length;
    const pending=count('pending'),unknown=result.undiscoveredPageCount??Math.max(0,total-states.length);
    const p=document.createElement('p');p.textContent=`当前第${result.currentPage}页 | 已成功${count('success')}/${total}页 | 失败${count('failed')}页 | 已知待处理${pending}页 | 未发现链接${unknown}页 | 已忽略${count('ignored')}页 | 已识别${result.images.length}张`;if(busy||result.cancelled)host.append(p);
    if(result.appendOnly){const note=document.createElement('p');note.textContent='原任务编号保持不变；补充页的新增图片将作为新任务追加保存，原任务请用继续下载入口处理。';host.append(note);}
    for(const row of states.filter(r=>['failed','ignored','pending'].includes(r.status)).sort((a,b)=>a.number-b.number)){
      const div=document.createElement('div');div.style.margin='8px 0';const label=document.createElement('span');label.textContent=`第${row.number}页 · ${{failed:'采集失败',ignored:'用户已忽略',pending:'待采集'}[row.status]} · ${row.reason||''} ${row.error||''}`;div.append(label);
      for(const [action,text]of [['retry','重试并继续'],['retry-only','仅重试本页'],['open','浏览器打开本页'],['verify','验证后重试'],['ignore','忽略本页']]){const b=document.createElement('button');b.className='btn ghost compact';b.textContent=text;b.dataset.page=String(row.number);b.dataset.pageAction=action;b.disabled=busy||!row.url;b.onclick=()=>onAction(action,row.number);div.append(b);}host.append(div);
    }
    if(count('pending')){const b=document.createElement('button');b.className='btn ghost compact';b.textContent='继续分页采集';b.disabled=busy;b.onclick=()=>onAction('continue');host.append(b);}
  }
  return {render};
}

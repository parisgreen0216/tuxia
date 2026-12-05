export function createBrowserUI(handlers) {
  const elements = {
    root: document.querySelector("#browserMode"),
    viewport: document.querySelector("#browserViewport"),
    address: document.querySelector("#browserAddress"),
    back: document.querySelector("#browserBackBtn"),
    forward: document.querySelector("#browserForwardBtn"),
    reload: document.querySelector("#browserReloadBtn"),
    go: document.querySelector("#browserGoBtn"),
    select: document.querySelector("#browserSelectBtn"),
    autoScroll: document.querySelector("#browserAutoScrollBtn"),
    album:document.querySelector('#browserAlbumBtn'),
    scrollSettingsButton: document.querySelector("#browserScrollSettingsBtn"),
    scrollSettingsPanel: document.querySelector("#browserScrollSettingsPanel"),
    maxScrollSteps: document.querySelector("#browserMaxScrollSteps"),
    scrollDelay: document.querySelector("#browserScrollDelay"),
    stableRounds: document.querySelector("#browserStableRounds"),
    saveScrollSettings: document.querySelector("#browserSaveScrollSettingsBtn"),
    finish: document.querySelector("#browserFinishBtn"),
    returnButton: document.querySelector("#browserReturnBtn"),
    loadStatus: document.querySelector("#browserLoadStatus"),
    assistStatus: document.querySelector("#browserAssistStatus"),
    resolveStatus: document.querySelector("#browserResolveStatus"),
    selectedCount: document.querySelector("#browserSelectedCount"),
    strip: document.querySelector("#browserSelectionStrip")
  };
  let active = false;
  let ending = false;
  let paginationRunning = false;
  let pageLoading = false, previewError = null;
  let previewGeneration = 0, previewSignature = '', selectionItems = [];
  let assistState = { selectionActive: false, autoScroll: { active: false, step: 0, maxSteps: 500, imageCount: 0 } };

  function reportBounds() {
    if (!active) return;
    const rect = elements.viewport.getBoundingClientRect();
    handlers.onBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  }

  function show(url = "") {
    active = true;
    ending = false;
    elements.address.value = url;
    elements.root.classList.remove("hidden");
    document.body.classList.add("browser-open");
    setEnding(false);
    setAssistState(assistState);
    // A result page can be scrolled far down. Restore the browser viewport
    // before native page-link input; stale offscreen bounds can drop a click.
    window.scrollTo(0, 0);
    reportBounds();
    requestAnimationFrame(reportBounds);
  }

  function hide() {
    active = false;
    previewGeneration++;previewSignature='';
    elements.root.classList.add("hidden");
    document.body.classList.remove("browser-open");
    elements.scrollSettingsPanel.classList.add("hidden");
  }

  function setVerificationReturn(enabled) {
    elements.returnButton.textContent=enabled?'返回并继续':'返回图匣';
    elements.returnButton.title=enabled?'亲自完成网站验证后，使用当前浏览器会话继续原操作':'';
  }

  function setState(state) {
    pageLoading=state?.status==='loading';setEnding(ending);
    if (typeof state?.url === "string" && state.url) elements.address.value = state.url;
    elements.back.disabled = !state?.canGoBack;
    elements.forward.disabled = !state?.canGoForward;
    const labels = { ready: "请输入网址", loading: "页面加载中…", loaded: "页面加载完成", failed: `页面加载失败：${state?.error || "未知错误"}`, resolving: "正在结束采集…" };
    elements.loadStatus.textContent = labels[state?.status] || "浏览器模式";
    if(state?.status==='loaded'&&active&&!ending&&selectionItems.length){previewSignature='';renderSelection(selectionItems);}
  }

  function renderSelection(items) {
    elements.root.classList.toggle("has-captures", items.length > 0);
    elements.selectedCount.textContent = `已选 ${items.length} 张`;
    const pending = items.reduce((count, item) => count + item.candidates.filter((candidate) => ["pending", "probing"].includes(candidate.probeStatus)).length, 0);
    elements.resolveStatus.textContent = pending ? `正在解析 ${pending} 个候选` : (items.length ? "候选解析完成" : "");
    const signature=JSON.stringify(items.map(item=>[item.url,item.sourcePage]));
    if(signature===previewSignature){elements.strip.querySelectorAll('.browser-capture-thumb').forEach((card,index)=>card.classList.toggle('probing',items[index]?.status==='probing'));return;}
    previewSignature=signature;const generation=++previewGeneration,previousCount=selectionItems.length;selectionItems=items;
    const previous=new Map([...elements.strip.querySelectorAll('.browser-capture-thumb')].map(card=>[card.dataset.previewKey,card]));
    const cards=items.map((item,index)=>{
      const key=JSON.stringify([item.url,item.sourcePage]);let card=previous.get(key);
      if(!card){card=document.createElement('div');card.className='browser-capture-thumb';card.dataset.previewKey=key;card.innerHTML='<img loading="lazy" class="preview-pending"><div class="browser-capture-placeholder">正在准备预览</div><span></span>';}
      card.title=item.url;card.classList.toggle('probing',item.status==='probing');card.querySelector('img').alt=`第 ${index+1} 张已选图片`;card.querySelector('span').textContent=String(index+1).padStart(2,'0');return card;
    });
    if(cards.length)elements.strip.replaceChildren(...cards);else elements.strip.innerHTML='<span class="browser-selection-empty">尚未选择图片</span>';
    if(items.length>previousCount)elements.strip.scrollLeft = elements.strip.scrollWidth;
    if(!active||!handlers.onPreviewSources)return;
    Promise.resolve().then(()=>handlers.onPreviewSources(items)).then(result=>{
      if(!active||generation!==previewGeneration)return;
      if(!result?.ok||items.length&&!result.browserSession)throw new Error(result?.error?.message||'无法准备会话预览');
      if(previewError&&assistState.message===previewError)showAssistMessage('');previewError=null;
      if(!items.length)return;
      const sources=new Map(result.sources.map(s=>[JSON.stringify([s.url,s.sourcePage]),s.previewUrl]));
      elements.strip.querySelectorAll('.browser-capture-thumb').forEach((card,index)=>{
        const image=card.querySelector('img'),placeholder=card.querySelector('.browser-capture-placeholder'),item=items[index],matches=result.sources.filter(s=>s.url===item.url),source=sources.get(JSON.stringify([item.url,item.sourcePage]))||(!item.sourcePage&&matches.length===1?matches[0].previewUrl:null);
        const failed=()=>{image.classList.add('preview-pending');placeholder.hidden=false;placeholder.textContent='预览不可用';};
        image.onload=()=>{image.classList.remove('preview-pending');placeholder.hidden=true;};image.onerror=failed;
        if(source?.startsWith('tuxia-preview://')){image.dataset.previewUrl=source;if(image.getAttribute('src')!==source){image.classList.add('preview-pending');placeholder.hidden=false;placeholder.textContent='正在准备预览';image.src=source;}else if(image.naturalWidth>0)image.onload();}else failed();
      });
    }).catch(error=>{if(!active||generation!==previewGeneration)return;for(const p of elements.strip.querySelectorAll('.browser-capture-placeholder'))p.textContent='预览不可用';previewError=error.message;showAssistMessage(error.message);});
  }

  function previewState(state) {
    for(const card of elements.strip.querySelectorAll('.browser-capture-thumb')){const image=card.querySelector('img');if(image.dataset.previewUrl!==state.previewUrl)continue;image.classList.add('preview-pending');const p=card.querySelector('.browser-capture-placeholder');p.hidden=false;p.textContent=state.message||'预览不可用';image.onerror=null;image.removeAttribute('src');}
  }

  function setAssistState(value = {}) {
    assistState = {
      selectionActive: Boolean(value.selectionActive),
      autoScroll: {
        active: Boolean(value.autoScroll?.active),
        step: Number(value.autoScroll?.step) || 0,
        maxSteps: Number(value.autoScroll?.maxSteps) || 500,
        imageCount: Number(value.autoScroll?.imageCount) || 0,
        reason: value.autoScroll?.reason || null
      },
      message: value.message || null
    };
    elements.select.textContent = assistState.selectionActive ? "退出框选" : "框选";
    elements.select.classList.toggle("primary", assistState.selectionActive);
    elements.select.classList.toggle("ghost", !assistState.selectionActive);
    elements.autoScroll.textContent = assistState.autoScroll.active ? "停止采集" : "采集全页";
    elements.autoScroll.classList.toggle("primary", assistState.autoScroll.active);
    elements.autoScroll.classList.toggle("ghost", !assistState.autoScroll.active);
    if (assistState.autoScroll.active) {
      elements.assistStatus.textContent = `正在采集全页 · 已发现 ${assistState.autoScroll.imageCount} 张`;
    } else {
      elements.assistStatus.textContent = assistState.message || "";
    }
  }

  function setScrollSettings(value = {}) {
    elements.maxScrollSteps.value = value.maxSteps ?? 500;
    elements.scrollDelay.value = value.stepDelayMs ?? 600;
    elements.stableRounds.value = value.stableRounds ?? 8;
  }

  function readScrollSettings() {
    return {
      maxSteps: Number(elements.maxScrollSteps.value),
      stepDelayMs: Number(elements.scrollDelay.value),
      stableRounds: Number(elements.stableRounds.value)
    };
  }

  function showAssistMessage(message) {
    assistState.message = message;
    if (!assistState.autoScroll.active) elements.assistStatus.textContent = message || "";
  }

  function setEnding(value) {
    ending = Boolean(value);
    elements.finish.disabled = paginationRunning ? false : ending || pageLoading;
    elements.finish.textContent=paginationRunning?'取消分页采集':'结束采集';
    elements.returnButton.disabled = ending;
    elements.go.disabled = ending;
    elements.address.disabled = ending;
    elements.select.disabled = ending || pageLoading;
    elements.autoScroll.disabled = ending || pageLoading;
    if(elements.album)elements.album.disabled=ending || pageLoading;
    elements.scrollSettingsButton.disabled = ending;
    if (ending) elements.resolveStatus.textContent = "正在完成候选解析…";
    else {
      const pending=selectionItems.reduce((count,item)=>count+item.candidates.filter(candidate=>['pending','probing'].includes(candidate.probeStatus)).length,0);
      elements.resolveStatus.textContent=pending?`正在解析 ${pending} 个候选`:(selectionItems.length?'候选解析完成':'');
    }
  }

  elements.back.addEventListener("click", () => handlers.onBack());
  elements.forward.addEventListener("click", () => handlers.onForward());
  elements.reload.addEventListener("click", () => handlers.onReload());
  elements.go.addEventListener("click", () => handlers.onNavigate(elements.address.value));
  elements.address.addEventListener("keydown", (event) => { if (event.key === "Enter") handlers.onNavigate(elements.address.value); });
  elements.finish.addEventListener("click", () => { if(paginationRunning)handlers.onCancelPagination?.();else if (!ending) handlers.onFinish(); });
  elements.album?.addEventListener('click',()=>{if(!ending)handlers.onAlbum?.();});
  elements.returnButton.addEventListener("click", () => { if (!ending) handlers.onReturn(); });
  elements.select.addEventListener("click", () => {
    if (ending) return;
    if (assistState.selectionActive) handlers.onCancelSelection?.();
    else handlers.onStartSelection?.();
  });
  elements.autoScroll.addEventListener("click", () => {
    if (ending) return;
    if (assistState.autoScroll.active) handlers.onStopAutoScroll?.();
    else handlers.onStartAutoScroll?.();
  });
  elements.scrollSettingsButton.addEventListener("click", () => {
    elements.scrollSettingsPanel.classList.toggle("hidden");
    requestAnimationFrame(reportBounds);
  });
  elements.saveScrollSettings.addEventListener("click", async () => {
    try {
      const saved = await handlers.onSaveScrollSettings?.(readScrollSettings());
      if (saved) setScrollSettings(saved);
      elements.scrollSettingsPanel.classList.add("hidden");
      elements.assistStatus.textContent = "滚动设置已保存";
      requestAnimationFrame(reportBounds);
    } catch (error) {
      elements.assistStatus.textContent = error?.message || "滚动设置保存失败";
    }
  });
  window.addEventListener("resize", reportBounds);
  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(reportBounds) : null;
  resizeObserver?.observe(elements.viewport);

  return {
    show, hide, setState, setAssistState, setScrollSettings, readScrollSettings, showAssistMessage,
    renderSelection, previewState, setVerificationReturn, setEnding,
    setPaginationRunning:value=>{paginationRunning=Boolean(value);setEnding(ending);},reportBounds, isActive: () => active
  };
}

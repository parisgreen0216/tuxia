const BROWSER_PARTITION = "persist:tuxia-browser";
const { BrowserAssistController } = require("./browser-assist.cjs");

function normalizeBrowserUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`;
  const url = new URL(candidate);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("浏览器只允许访问 HTTP 或 HTTPS 地址");
  return url.href;
}

function imageContextFromParams(params) {
  if (params?.mediaType !== "image" || !params.srcURL) return null;
  let srcURL;
  try { srcURL = normalizeBrowserUrl(params.srcURL); } catch { return null; }
  if (!srcURL) return null;
  let linkURL = null;
  try { linkURL = params.linkURL ? normalizeBrowserUrl(params.linkURL) : null; } catch { linkURL = null; }
  let pageURL = null;
  let frameURL = null;
  try { pageURL = params.pageURL ? normalizeBrowserUrl(params.pageURL) : null; } catch {}
  try { frameURL = params.frameURL ? normalizeBrowserUrl(params.frameURL) : null; } catch {}
  return {
    srcURL,
    linkURL,
    pageURL,
    frameURL,
    hasImageContents: Boolean(params.hasImageContents),
    altText: typeof params.altText === "string" ? params.altText : ""
  };
}

function sanitizeBounds(value) {
  const number = (item) => Math.max(0, Math.round(Number(item) || 0));
  return { x: number(value?.x), y: number(value?.y), width: number(value?.width), height: number(value?.height) };
}

class BrowserModeController {
  constructor({ WebContentsView, session, hostWindow, send }) {
    this.WebContentsView = WebContentsView;
    this.sessionModule = session;
    this.hostWindow = hostWindow;
    this.send = send;
    this.view = null;
    this.browserSession = null;
    this.acceptingCaptures = false;
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.assist = new BrowserAssistController({
      getWebContents: () => this.view?.webContents ?? null,
      send: this.send
    });
  }

  configureSession() {
    this.browserSession = this.sessionModule.fromPartition(BROWSER_PARTITION);
    this.browserSession.setPermissionCheckHandler(() => false);
    this.browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return this.browserSession;
  }

  state(status = "ready", extra = {}) {
    const contents = this.view?.webContents;
    return {
      active: Boolean(this.view),
      status,
      url: contents?.getURL?.() || "",
      canGoBack: Boolean(contents?.navigationHistory?.canGoBack?.()),
      canGoForward: Boolean(contents?.navigationHistory?.canGoForward?.()),
      ...extra
    };
  }

  emitState(status, extra) {
    const value = this.state(status, extra);
    this.send("browser:state", value);
    return value;
  }

  create() {
    if (this.view) return this.view;
    const browserSession = this.configureSession();
    this.view = new this.WebContentsView({
      webPreferences: {
        session: browserSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    });
    this.view.setBounds(this.bounds);
    this.hostWindow.contentView.addChildView(this.view);
    this.acceptingCaptures = true;
    const contents = this.view.webContents;

    contents.on("context-menu", (event, params) => {
      event.preventDefault();
      if (!this.acceptingCaptures) return;
      const context = imageContextFromParams(params);
      if (context) {
        const finishingFullPage = this.assist.autoActive || this.assist.fullPageFinalizing;
        const sendContext = () => {
          if (this.acceptingCaptures) this.send("browser:image-context", context);
        };
        if (finishingFullPage) Promise.resolve(this.assist.stopAutoScroll("right-click")).then(sendContext).catch(() => {});
        else sendContext();
      }
    });
    contents.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame !== false) this.assist.stopAll("navigation").catch(() => {});
    });
    contents.once("destroyed", () => this.assist.stopAll("destroyed").catch(() => {}));
    contents.on("did-start-loading", () => this.emitState("loading"));
    contents.on("did-stop-loading", () => this.emitState("loaded"));
    contents.on("did-navigate", (_event, url, httpResponseCode) => {
      this.mainResponse = { url, status: Number.isInteger(httpResponseCode) && httpResponseCode > 0 ? httpResponseCode : 200 };
      this.emitState(contents.isLoadingMainFrame?.() ? "loading" : "loaded", { url });
    });
    contents.on("did-navigate-in-page", (_event, url) => this.emitState(contents.isLoadingMainFrame?.() ? "loading" : "loaded", { url }));
    contents.on("will-navigate", (event) => {
      try { normalizeBrowserUrl(event.url); }
      catch {
        event.preventDefault();
        this.emitState("failed", { url: event.url || "", error: "已阻止非网页地址" });
      }
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (isMainFrame !== false && code !== -3) this.emitState("failed", { url, error: description || `错误 ${code}` });
    });
    contents.setWindowOpenHandler(({ url }) => {
      // A page click may also open an unrelated advertising window. It must
      // not replace the document whose normal pagination is in progress.
      if(this.pageNavigationTarget){
        try{const candidate=new URL(url);candidate.hash='';if(candidate.href!==this.pageNavigationTarget)return {action:'deny'};}
        catch{return {action:'deny'};}
      }
      queueMicrotask(() => { this.navigate(url).catch((error) => this.emitState("failed", { url, error: error.message })); });
      return { action: "deny" };
    });
    return this.view;
  }

  async open(url) {
    this.create();
    this.acceptingCaptures = true;
    if (url) await this.navigate(url);
    return this.state(url ? "loaded" : "ready");
  }

  async navigate(value) {
    if (!this.view) this.create();
    const url = normalizeBrowserUrl(value);
    if (!url) return this.state("ready");
    this.emitState("loading", { url });
    await this.view.webContents.loadURL(url);
    return this.state("loaded", { url: this.view.webContents.getURL() || url });
  }

  back() {
    const history = this.view?.webContents.navigationHistory;
    if (history?.canGoBack()) history.goBack();
    return this.state();
  }

  forward() {
    const history = this.view?.webContents.navigationHistory;
    if (history?.canGoForward()) history.goForward();
    return this.state();
  }

  reload() {
    this.assist.stopAll("navigation").catch(() => {});
    this.view?.webContents.reload();
    return this.state("loading");
  }

  setBounds(value) {
    this.bounds = sanitizeBounds(value);
    if (this.view) this.view.setBounds(this.bounds);
    return this.bounds;
  }

  startSelection() {
    if (!this.acceptingCaptures) throw new Error("浏览器采集当前不可用");
    return this.assist.startSelection();
  }

  cancelSelection() {
    return this.assist.cancelSelection();
  }

  startAutoScroll(settings) {
    if (!this.acceptingCaptures) throw new Error("浏览器采集当前不可用");
    return this.assist.startAutoScroll(settings);
  }

  stopAutoScroll() {
    return this.assist.stopAutoScroll();
  }

  async stopCapturing() {
    this.acceptingCaptures = false;
    await this.assist.stopAll("finish");
    return this.state("resolving");
  }

  async snapshot() {
    const contents=this.view?.webContents;
    if(!contents||contents.isDestroyed())throw new Error('请先在内置浏览器打开并验证网页');
    if(contents.isLoadingMainFrame())throw new Error('网页仍在加载，请加载完成后重试');
    const finalUrl=normalizeBrowserUrl(contents.getURL());
    const status=this.mainResponse?.url===finalUrl?this.mainResponse.status:200;
    if(status===401||status===403)throw Object.assign(new Error(`网站返回 HTTP ${status}，请在浏览器确认访问权限后继续`),{code:'browser-verification',status});
    if(status===429)throw Object.assign(new Error('网站返回 HTTP 429，已停止分页采集，请遵守限流等待时间'),{code:'rate-limited',status});
    if(status>=400)throw Object.assign(new Error(`分页返回 HTTP ${status}`),{code:'http-error',status});
    const data=await contents.executeJavaScript(`(() => {
      const candidates=new Set(document.querySelectorAll('dialog[open],[aria-modal="true"],[role="dialog"],[id*="age"],[class*="age"]'));
      for(let node=document.elementFromPoint(innerWidth/2,innerHeight/2),i=0;node&&i<12;node=node.parentElement,i++)if(getComputedStyle(node).position==='fixed')candidates.add(node);
      const verificationVisible=[...candidates].some(node=>{
        const style=getComputedStyle(node),r=node.getBoundingClientRect();
        const semantic=/^(?:DIALOG)$/.test(node.tagName)||node.getAttribute('aria-modal')==='true'||node.getAttribute('role')==='dialog'||style.position==='fixed'||/(?:^|[\\s_-])age(?:[\\s_-]|$)|ageverify|agegate|ageverification|agecheck/i.test(node.id+' '+node.className);
        return semantic&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)!==0&&r.width*r.height>innerWidth*innerHeight*0.08&&r.bottom>0&&r.top<innerHeight
          &&/已满\\s*18|年满\\s*18|18\\s*(?:岁|周岁)|age\\s*(?:verification|verify)|over\\s*18|confirm\\s+your\\s+age|verify\\s+your\\s+age/i.test(node.innerText||'')
          &&!!node.querySelector('button,a,input');
      });
      if(verificationVisible)return {verificationVisible:true};
      const clone=document.documentElement.cloneNode(true);
      for(const script of clone.querySelectorAll('script'))if(!/application\\/(?:ld\\+)?json/i.test(script.type))script.remove();
      for(const input of clone.querySelectorAll('input,textarea')){input.removeAttribute('value');input.textContent='';}
      const original=[...document.images];[...clone.querySelectorAll('img')].forEach((image,i)=>{if(original[i]?.currentSrc&&original[i]?.naturalWidth)image.setAttribute('src',original[i].currentSrc);});
      return {html:clone.outerHTML,title:document.title,documentUrl:location.href,readyState:document.readyState};
    })()`);
    if(data.verificationVisible)throw Object.assign(new Error('网站仍显示年龄验证，请由用户手动完成后再采集'),{code:'browser-verification'});
    if(Buffer.byteLength(data.html)>20*1024*1024)throw new Error('网页内容过大，无法安全读取');
    if(data.documentUrl!==finalUrl||data.readyState==='loading')throw new Error('网页尚未完成导航，请加载完成后重试');
    return {ok:true,...data,finalUrl,status,contentType:'text/html',charset:'utf-8'};
  }

  async followLink(value,{isCancelled=()=>false}={}) {
    const contents=this.view?.webContents;if(!contents||contents.isDestroyed())throw new Error('浏览器已关闭');
    const target=new URL(value);target.hash='';
    const canonical=url=>{const parsed=new URL(url);parsed.hash='';return parsed.href;};
    const pageState=()=>contents.executeJavaScript(`(()=>{const root=document.querySelector('article,main')||document;return {url:location.href,epoch:performance.timeOrigin,ready:document.readyState,signature:[...root.querySelectorAll('img')].filter(i=>i.getClientRects().length).map(i=>i.getAttribute('data-original')||i.getAttribute('data-src')||i.currentSrc||i.src).join('\\n')}})()`);
    const before=await pageState();
    const point=await contents.executeJavaScript(`(async()=>{const target=${JSON.stringify(target.href)};const a=[...document.querySelectorAll('a[href]')].find(a=>{try{const u=new URL(a.href);u.hash='';return u.href===target;}catch{return false;}});if(!a)return null;a.scrollIntoView({block:'center',behavior:'instant'});await new Promise(resolve=>{const timer=setTimeout(resolve,200);requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);resolve()}));});const r=a.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2),top=document.elementFromPoint(x,y);if(!r.width||!r.height||!(top===a||a.contains(top)))return {blocked:true};return {x,y};})()`);
    if(!point)return false;
    if(isCancelled())throw Object.assign(new Error('分页采集已取消'),{code:'pagination-cancelled'});
    if(point.blocked)throw Object.assign(new Error('分页入口被遮挡'),{code:'page-navigation-failed'});
    this.pageNavigationTarget=target.href;
    try{
    contents.focus();
    contents.sendInputEvent({type:'mouseDown',...point,button:'left',clickCount:1});contents.sendInputEvent({type:'mouseUp',...point,button:'left',clickCount:1});
    const end=Date.now()+25000;while(Date.now()<end){
      if(isCancelled())throw Object.assign(new Error('分页采集已取消'),{code:'pagination-cancelled'});
      if(contents.isDestroyed())throw new Error('浏览器已关闭');
      if(!contents.isLoadingMainFrame()&&canonical(contents.getURL())===target.href){try{
        const after=await pageState();
        // A new document is valid even if two page positions use identical images.
        // For in-place navigation require changed content so a URL-only update
        // cannot accidentally return the previous page's DOM.
        if(canonical(after.url)===target.href&&after.ready!=='loading'
          &&(after.epoch!==before.epoch||after.signature!==before.signature))return true;
      }catch{}}
      await new Promise(r=>setTimeout(r,60));
    }
    throw Object.assign(new Error('网页未完成正常分页导航，请在浏览器核对'),{code:'page-navigation-failed'});
    }finally{this.pageNavigationTarget=null;}
  }

  close() {
    if (!this.view) return { active: false };
    this.acceptingCaptures = false;
    this.assist.stopAll("closed").catch(() => {});
    const view = this.view;
    this.view = null;
    this.mainResponse = null;
    if (!this.hostWindow.isDestroyed?.()) this.hostWindow.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed?.()) view.webContents.close();
    return { active: false };
  }
}

module.exports = {
  BROWSER_PARTITION,
  BrowserModeController,
  imageContextFromParams,
  normalizeBrowserUrl,
  sanitizeBounds
};

const { publicUrl, localProxyRoute } = require('./chapter-network.cjs');

const PAGE_HOSTS = new Set(['tw.8se.me', '8se.me']);
const IMAGE_HOSTS = new Set(['img.xchina.io']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function gallery8sePageUrl(value) {
  try {
    const url = new URL(value);
    return PAGE_HOSTS.has(url.hostname.toLowerCase()) && url.protocol === 'https:'
      && (/^\/photo\/id-[a-z0-9]+(?:\/\d+)?\.html$/i.test(url.pathname)
        || /^\/photoShow\.html$/i.test(url.pathname));
  } catch { return false; }
}

function gallery8seImageUrl(value) {
  try {
    const url = new URL(value);
    return IMAGE_HOSTS.has(url.hostname.toLowerCase()) && url.protocol === 'https:'
      && /^\/photos\/[a-z0-9]+\/[^/]+\.(?:jpe?g|png|webp)$/i.test(url.pathname);
  } catch { return false; }
}

function create8seFetch(browserSession) {
  return async (value, options = {}) => {
    const first = new URL(value);
    const image = gallery8seImageUrl(first.href);
    if (!image && !gallery8sePageUrl(first.href)) throw new Error('该网页不属于受支持的相册地址');
    const headers = { ...(options.headers || {}) };
    let referrer = options.referrer;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'referer') {
        referrer ||= headers[key];
        delete headers[key];
      }
    }
    if (referrer && !gallery8sePageUrl(referrer)) throw new Error('图片来源页不属于当前网站');
    const valid = image ? gallery8seImageUrl : gallery8sePageUrl;
    let current = first.href;
    for (let redirect = 0; redirect <= 5; redirect += 1) {
      if (!valid(current)) throw new Error('相册资源跳转到未经验证的地址');
      await publicUrl(current, { proxyFakeIp: async (url) =>
        valid(url.href) && localProxyRoute(await browserSession.resolveProxy(url.href)) });
      const response = await browserSession.fetch(current, { ...options, headers, referrer, redirect: 'manual' });
      if (!REDIRECTS.has(response.status)) {
        Object.defineProperty(response, 'finalUrl', { value: current });
        return response;
      }
      const location = response.headers.get('location');
      if (!location || redirect === 5) throw new Error('相册资源重定向次数过多');
      current = new URL(location, current).href;
    }
    throw new Error('相册资源重定向次数过多');
  };
}

function create8seRenderedDetails({ BrowserWindow, browserSession }) {
  let window = null;
  let chain = Promise.resolve();
  let lastReadAt = 0;
  let limitedUntil = 0;
  const read = async (value) => {
    if (!gallery8sePageUrl(value) || !new URL(value).pathname.toLowerCase().endsWith('/photoshow.html'))
      throw new Error('不是受支持的图片详情页');
    if (Date.now() < limitedUntil) throw Object.assign(new Error('网站暂时限制详情页访问，请稍后再试'), { code: 'rate-limited', status: 429 });
    await publicUrl(value, { proxyFakeIp: async (url) =>
      gallery8sePageUrl(url.href) && localProxyRoute(await browserSession.resolveProxy(url.href)) });
    const gap = Math.max(0, 1200 - (Date.now() - lastReadAt));
    if (gap) await new Promise(resolve => setTimeout(resolve, gap));
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({ show: false, webPreferences: {
        session: browserSession, nodeIntegration: false, contextIsolation: true,
        sandbox: true, webSecurity: true, allowRunningInsecureContent: false
      } });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-redirect', (event, details) => {
        if (!gallery8sePageUrl(details?.url)) event.preventDefault();
      });
    }
    lastReadAt = Date.now();
    await window.loadURL(value);
    const finalUrl = window.webContents.getURL();
    if (!gallery8sePageUrl(finalUrl) || new URL(finalUrl).origin !== new URL(value).origin)
      throw new Error('图片详情页跳转到其他网站');
    const data = await window.webContents.executeJavaScript(`(() => ({
      html: document.documentElement.outerHTML,
      hasImage: !!document.querySelector('img[zoomin]'),
      title: document.title
    }))()`);
    if (!data.hasImage) {
      if (/429|too many requests|请求过于频繁/i.test(data.html)) {
        limitedUntil = Date.now() + 60_000;
        throw Object.assign(new Error('网站请求过于频繁，已停止读取详情页'), { code: 'rate-limited', status: 429 });
      }
      throw new Error('图片详情页未显示可确认的大图，可能尚未加载或网站限制访问');
    }
    if (Buffer.byteLength(data.html) > 5 * 1024 * 1024) throw new Error('图片详情页内容过大');
    return { ok: true, html: data.html, finalUrl, status: 200, contentType: 'text/html', charset: 'utf-8' };
  };
  return (value) => {
    const result = chain.then(() => read(value));
    chain = result.catch(() => {});
    return result;
  };
}

module.exports = { gallery8sePageUrl, gallery8seImageUrl, create8seFetch, create8seRenderedDetails };

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_HTML_BYTES = 20 * 1024 * 1024;

class PageFetchError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = "PageFetchError";
    this.code = code;
    Object.assign(this, details);
  }
}

function parseHttpUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new PageFetchError("请输入有效的网页地址", "invalid-url");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new PageFetchError("网页地址必须使用 HTTP 或 HTTPS", "invalid-url");
  }
  return url;
}

function normalizeCharset(value) {
  const charset = String(value ?? "").trim().toLowerCase().replace(/["']/g, "");
  const aliases = {
    "utf8": "utf-8", "gb2312": "gbk", "gb_2312-80": "gbk", "x-gbk": "gbk",
    "shift-jis": "shift_jis", "sjis": "shift_jis", "windows-31j": "shift_jis",
    "unicode": "utf-16le"
  };
  return aliases[charset] ?? charset;
}

function charsetFromHeaders(contentType) {
  return normalizeCharset(/charset\s*=\s*([^;]+)/i.exec(contentType)?.[1]);
}

function charsetFromBody(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) return "utf-8";
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return "utf-16le";
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) return "utf-16be";
  const prefix = buffer.subarray(0, 8192).toString("latin1");
  const direct = /<meta[^>]+charset\s*=\s*["']?\s*([^\s"'/>;]+)/i.exec(prefix)?.[1];
  if (direct) return normalizeCharset(direct);
  const legacy = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([^\s"';>]+)/i.exec(prefix)?.[1];
  return normalizeCharset(legacy || "utf-8");
}

function decodeHtml(buffer, contentType) {
  const requested = charsetFromHeaders(contentType) || charsetFromBody(buffer) || "utf-8";
  try {
    return { html: new TextDecoder(requested).decode(buffer), charset: requested };
  } catch {
    return { html: new TextDecoder("utf-8").decode(buffer), charset: "utf-8" };
  }
}

function looksLikeHtml(buffer) {
  const prefix = buffer.subarray(0, 8192).toString("latin1").replace(/^\s+/, "").toLowerCase();
  return prefix.startsWith("<!doctype html") || /^(?:<\?xml[^>]*>\s*)?<html[\s>]/.test(prefix)
    || /<(?:head|body|meta|title)[\s>]/.test(prefix);
}

function contentTypeDecision(value) {
  const mime = String(value ?? "").split(";", 1)[0].trim().toLowerCase();
  if (["text/html", "application/xhtml+xml"].includes(mime)) return "accept";
  if (!mime || mime === "application/octet-stream" || mime.startsWith("text/")) return "inspect";
  if (mime.startsWith("image/") || mime.startsWith("video/") || mime.startsWith("audio/")) return "reject";
  if (["application/pdf", "application/zip", "application/x-zip-compressed"].includes(mime)) return "reject";
  return "inspect";
}

async function readLimitedBody(response, maximumBytes, controller) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    controller.abort();
    throw new PageFetchError("网页内容过大，无法安全读取", "page-too-large");
  }
  if (!response.body) throw new PageFetchError("页面读取失败", "read-failed");

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        controller.abort();
        throw new PageFetchError("网页内容过大，无法安全读取", "page-too-large");
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof PageFetchError) throw error;
    throw new PageFetchError("页面读取失败", "read-failed", { cause: error });
  }
  return Buffer.concat(chunks, total);
}

class PageFetcher {
  constructor(options = {}) {
    this.fetch = options.fetchImpl ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxHtmlBytes = options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
    this.userAgent = options.userAgent ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
    this.onDiagnostic = options.onDiagnostic || (()=>{});
  }

  async fetchHtml(value) {
    const requestedUrl = parseHttpUrl(value);
    const controller = new AbortController();
    const started=Date.now();let phase='request';
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      let response;
      try {
        response = await this.fetch(requestedUrl.href, {
          method: "GET",
          redirect: "follow",
          signal: controller.signal,
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "User-Agent": this.userAgent
          }
        });
      } catch (error) {
        if (timedOut || error?.name === "AbortError") {
          throw new PageFetchError("连接网站超时，请检查当前网络或代理后重试", "request-timeout", {phase,cause:error});
        }
        if(['browser-verification','rate-limited','proxy-route-unverified','dns-verification-failed','forbidden'].includes(error?.code))throw error;
        if(/内网|不允许访问|安全核验|安全拦截/.test(error?.message||''))throw new PageFetchError(error.message,'unsafe-url',{cause:error,phase});
        throw new PageFetchError("网络连接失败，请检查当前网络或代理设置后重试", "connection-failed", { cause: error });
      }

      phase='headers';
      const finalUrl = parseHttpUrl(response.finalUrl || response.url || requestedUrl.href).href;
      if (!response.ok) {
        controller.abort();
        if (response.status === 404) throw new PageFetchError("网页不存在或地址已经失效，请检查网址", "page-not-found", { status: 404 });
        if (response.status === 429) throw new PageFetchError("网站请求过于频繁，已暂停读取，请稍后再试", "rate-limited", { status: 429, retryAfter: response.headers.get("retry-after") });
        if (response.status === 401) throw new PageFetchError('网站要求登录或验证，请在内置浏览器正常完成后继续','browser-verification',{status:401});
        if (response.status === 403) {
          const cloudflare = /cloudflare/i.test(response.headers.get("server") || "") || Boolean(response.headers.get("cf-ray"));
          throw new PageFetchError(cloudflare
            ? "网站要求浏览器验证，普通抓取未能读取内容；可尝试图匣内置浏览器模式"
            : "网站拒绝了本次网页请求（HTTP 403），可尝试图匣内置浏览器模式", cloudflare ? "browser-verification" : "http-forbidden", { status: 403 });
        }
        throw new PageFetchError(`网站返回 HTTP ${response.status}`, "http-error", { status: response.status });
      }

      const contentType = response.headers.get("content-type") ?? "";
      const decision = contentTypeDecision(contentType);
      if (decision === "reject") {
        controller.abort();
        throw new PageFetchError("该网址不是可解析的网页。", "not-html");
      }
      let buffer;
      phase='body';
      try {
        buffer = await readLimitedBody(response, this.maxHtmlBytes, controller);
      } catch (error) {
        if (timedOut) throw new PageFetchError("网页响应未完整返回，读取超时，请稍后重试", "request-timeout", {phase,cause:error});
        throw error;
      }
      if (decision === "inspect" && !looksLikeHtml(buffer)) {
        throw new PageFetchError("该网址不是可解析的网页。", "not-html");
      }
      const decoded = decodeHtml(buffer, contentType);
      const challengeMarkup = /(?:id=["']challenge-form["']|_cf_chl_opt|\/cdn-cgi\/challenge-platform\/)/i.test(decoded.html);
      const cloudflareTitle = /<title>\s*(?:Just a moment|Attention Required)/i.test(decoded.html);
      if (challengeMarkup || (cloudflareTitle && (/cloudflare/i.test(response.headers.get("server") || "") || response.headers.has("cf-ray")))) {
        throw new PageFetchError("网站要求浏览器验证，普通抓取未能读取内容；可尝试图匣内置浏览器模式", "browser-verification", { status: response.status });
      }
      return {
        ok: true,
        html: decoded.html,
        finalUrl,
        status: response.status,
        contentType,
        charset: decoded.charset,
        byteLength: buffer.length
      };
    } catch(error) {
      error.phase ||= phase;error.durationMs=Date.now()-started;
      this.onDiagnostic({event:'error',stage:'page',url:requestedUrl.href,phase:error.phase,durationMs:error.durationMs,code:error.code,causeCode:error.cause?.code||error.cause?.cause?.code||error.cause?.name,status:error.status});
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = {
  DEFAULT_MAX_HTML_BYTES,
  DEFAULT_TIMEOUT_MS,
  PageFetchError,
  PageFetcher,
  contentTypeDecision,
  decodeHtml,
  parseHttpUrl
};

const dns = require("node:dns/promises");
const net = require("node:net");

function localProxyRoute(route) {
  return /^(?:PROXY|HTTPS|SOCKS5?)\s+(?:127\.0\.0\.1|\[::1\]):\d{1,5}$/i.test(String(route).trim());
}

function privateAddress(address) {
  if (net.isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
      (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIP(address) === 6) {
    const value = address.toLowerCase();
    if (value.startsWith("::ffff:")) return privateAddress(value.slice(7));
    return value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") ||
      /^fe[89ab]/.test(value) || value.startsWith("ff");
  }
  return true;
}

async function publicUrl(raw, { resolveDns = true, lookup = dns.lookup, proxyFakeIp = null,
  allowMixedFakeIp = false, resourceKind = 'resource' } = {}) {
  const subject = resourceKind === 'page' ? '网页域名' : resourceKind === 'image' ? '图片域名' : '资源域名';
  let url;
  try { url = new URL(raw); } catch { throw new Error("网址无效"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      (url.port && !["80", "443"].includes(url.port))) throw new Error("只允许普通 HTTP/HTTPS 公开网址");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("不允许访问本机或内网地址");
  if (net.isIP(host)) {
    if (privateAddress(host)) throw new Error("不允许访问本机或内网地址");
  } else if (resolveDns) {
    const addresses = await lookup(host, { all: true });
    if (!addresses.length) throw new Error(`${subject}没有可用地址`);
    if (addresses.some((item) => privateAddress(item.address))) {
      const virtual = addresses.some((item) => /^198\.(18|19)\./.test(item.address));
      // Mixed public/Fake-IP answers are eligible only for the Session caller
      // that independently verifies public DNS and an explicit local proxy.
      // A single actual private address always prevents this exception.
      const onlyFakeOrPublic = addresses.every((item) =>
        /^198\.(18|19)\./.test(item.address) || (allowMixedFakeIp && !privateAddress(item.address)));
      if (virtual && onlyFakeOrPublic &&
          typeof proxyFakeIp === "function" && await proxyFakeIp(url)) return url;
      throw new Error(virtual && onlyFakeOrPublic
        ? `${subject}被本机 DNS 解析到代理或测试专用地址，尚未确认安全代理路径，图匣已阻止请求；未关闭内网访问保护。`
        : `${subject}解析到本机或内网地址，图匣已阻止连接以保护本地文件。请检查网址或使用其他来源。`);
    }
  }
  return url;
}

async function safeFetch(raw, options = {}, fetchImpl = globalThis.fetch, settings = {}) {
  let current = new URL(raw).href;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (options.signal?.aborted) throw new Error("aborted");
    await publicUrl(current, settings);
    if (options.signal?.aborted) throw new Error("aborted");
    const response = await fetchImpl(current, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location || redirects === 5) throw new Error("图片或网页重定向次数过多");
    current = new URL(location, current).href;
  }
  throw new Error("重定向次数过多");
}

module.exports = { privateAddress, publicUrl, safeFetch, localProxyRoute };

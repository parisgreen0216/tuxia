import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { DOMParser } from "linkedom";
import { PageFetcher } from "../src/main/page-fetcher.cjs";
import { collectImagesFromHtml } from "../src/renderer/collector.js";

async function createPageServer() {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, headers: request.headers });
    const pathname = new URL(request.url, "http://localhost").pathname;
    if (pathname === "/html") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end("<!doctype html><html><head><title>中文 日本語</title></head><body><img src='../images/a.jpg'></body></html>");
    } else if (pathname === "/redirect301") {
      response.writeHead(301, { Location: "/html" });
      response.end();
    } else if (pathname === "/redirect") {
      response.writeHead(302, { Location: "/articles/final.html" });
      response.end();
    } else if (pathname === "/articles/final.html") {
      response.writeHead(200, { "Content-Type": "application/xhtml+xml" });
      response.end("<html><head><title>最终页</title></head><body><img src='../images/final.jpg'></body></html>");
    } else if (pathname === "/gzip") {
      const body = zlib.gzipSync(Buffer.from("<!doctype html><html><body>压缩页面</body></html>"));
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "gzip" });
      response.end(body);
    } else if (pathname === "/br") {
      const body = zlib.brotliCompressSync(Buffer.from("<!doctype html><html><body>压缩页面BR</body></html>"));
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Encoding": "br" });
      response.end(body);
    } else if (pathname === "/utf16") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-16le" });
      response.end(Buffer.from("<!doctype html><html><body>中文 日本語</body></html>", "utf16le"));
    } else if (pathname === "/no-type") {
      response.writeHead(200);
      response.end("<!doctype html><html><body>没有类型</body></html>");
    } else if (pathname === "/image") {
      response.writeHead(200, { "Content-Type": "image/png" });
      response.end(Buffer.from([137, 80, 78, 71]));
    } else if (pathname === "/large") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end(`<html><body>${"x".repeat(4096)}</body></html>`);
    } else if (pathname === "/slow") {
      setTimeout(() => {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end("<html><body>slow</body></html>");
      }, 150);
    } else if (pathname === "/interrupted") {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.write("<!doctype html><html><body>");
      setTimeout(() => response.destroy(), 5);
    } else if (pathname === "/404") {
      response.writeHead(404, { "Content-Type": "text/html" }); response.end("missing");
    } else {
      response.writeHead(500, { "Content-Type": "text/html" }); response.end("failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test("HTTP网页直取、UTF-8中日文、浏览器UA和压缩响应正常", async (context) => {
  const server = await createPageServer();
  context.after(() => server.close());
  const fetcher = new PageFetcher({ userAgent: "Mozilla/5.0 Chrome/Test" });
  const result = await fetcher.fetchHtml(`${server.baseUrl}/html`);
  assert.equal(result.status, 200);
  assert.match(result.html, /中文 日本語/);
  assert.equal(result.finalUrl, `${server.baseUrl}/html`);
  assert.equal(server.requests[0].headers["user-agent"], "Mozilla/5.0 Chrome/Test");
  assert.match((await fetcher.fetchHtml(`${server.baseUrl}/gzip`)).html, /压缩页面/);
  assert.match((await fetcher.fetchHtml(`${server.baseUrl}/br`)).html, /压缩页面BR/);
  assert.match((await fetcher.fetchHtml(`${server.baseUrl}/utf16`)).html, /中文 日本語/);
});

test("HTTPS网址由主请求器直接请求，不经过代理", async () => {
  let requested = null;
  const fetcher = new PageFetcher({ fetchImpl: async (url) => {
    requested = url;
    return new Response("<html><body>secure</body></html>", {
      status: 200,
      headers: { "Content-Type": "text/html" }
    });
  }});
  const result = await fetcher.fetchHtml("https://secure.example/page");
  assert.equal(requested, "https://secure.example/page");
  assert.match(result.html, /secure/);
});

test("Cloudflare 200 验证页不被当作正文，403 和 404 给出不同提示", async () => {
  const responseFor = (status, body, headers = {}) => new Response(body, {
    status, headers: { "Content-Type": "text/html", ...headers }
  });
  const cases = [
    [responseFor(200, '<html><title>Just a moment...</title><form id="challenge-form"></form></html>', { Server: 'cloudflare' }), 'browser-verification'],
    [responseFor(403, 'denied', { 'cf-ray': 'test' }), 'browser-verification'],
    [responseFor(403, 'denied'), 'http-forbidden'],
    [responseFor(404, 'missing'), 'page-not-found']
  ];
  for (const [response, code] of cases) {
    const fetcher = new PageFetcher({ fetchImpl: async () => response });
    await assert.rejects(fetcher.fetchHtml('https://example.org/photo'), error => error.code === code && /浏览器验证|拒绝|不存在/.test(error.message));
  }
});

test("301/302跟随重定向并用最终URL解析相对图片和sourcePage", async (context) => {
  const server = await createPageServer();
  context.after(() => server.close());
  const page = await new PageFetcher().fetchHtml(`${server.baseUrl}/redirect`);
  assert.equal(page.finalUrl, `${server.baseUrl}/articles/final.html`);
  const result = collectImagesFromHtml(page.html, page.finalUrl, { parser: new DOMParser() });
  assert.equal(result.images[0].url, `${server.baseUrl}/images/final.jpg`);
  assert.equal(result.images[0].sourcePage, page.finalUrl);
  assert.equal((await new PageFetcher().fetchHtml(`${server.baseUrl}/redirect301`)).finalUrl, `${server.baseUrl}/html`);
});

test("404、500、超时和无法连接按类别报错", async (context) => {
  const server = await createPageServer();
  context.after(() => server.close());
  const fetcher = new PageFetcher({ timeoutMs: 30 });
  await assert.rejects(fetcher.fetchHtml(`${server.baseUrl}/404`), (error) => error.code === "page-not-found" && error.status === 404 && /网页不存在/.test(error.message));
  await assert.rejects(fetcher.fetchHtml(`${server.baseUrl}/500`), (error) => error.code === "http-error" && error.status === 500);
  await assert.rejects(fetcher.fetchHtml(`${server.baseUrl}/slow`), (error) => error.code === "request-timeout");
  await assert.rejects(fetcher.fetchHtml("http://127.0.0.1:1/unreachable"), (error) => error.code === "connection-failed");
  await assert.rejects(new PageFetcher().fetchHtml(`${server.baseUrl}/interrupted`), (error) => error.code === "read-failed");
});

test("非HTML、非HTTP协议和超大HTML被拒绝，缺失类型的HTML可容错", async (context) => {
  const server = await createPageServer();
  context.after(() => server.close());
  const fetcher = new PageFetcher({ maxHtmlBytes: 1024 });
  assert.match((await fetcher.fetchHtml(`${server.baseUrl}/no-type`)).html, /没有类型/);
  await assert.rejects(fetcher.fetchHtml(`${server.baseUrl}/image`), (error) => error.code === "not-html");
  await assert.rejects(fetcher.fetchHtml(`${server.baseUrl}/large`), (error) => error.code === "page-too-large");
  for (const url of ["file:///C:/Windows/win.ini", "data:text/html,hello", "javascript:alert(1)", "blob:https://example.com/id"]) {
    await assert.rejects(fetcher.fetchHtml(url), (error) => error.code === "invalid-url");
  }
});

test("生产代码和README不再包含公共跨域代理依赖", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = ["README.md", ...walk(path.join(root, "src"))];
  for (const filename of files) {
    const source = fs.readFileSync(path.isAbsolute(filename) ? filename : path.join(root, filename), "utf8");
    assert.equal(/allorigins|cors-anywhere|corsproxy/i.test(source), false, filename);
  }
});

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(filename) : [filename];
  });
}

test('网页读取区分连接响应与正文超时，保留错误链和阶段记录',async()=>{
 for(const phase of ['request','body']){
  const events=[];
  const fetcher=new PageFetcher({timeoutMs:30,onDiagnostic:e=>events.push(e),fetchImpl:async(url,{signal})=>{
   if(phase==='request')return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('aborted'),{name:'AbortError',code:'ETIMEDOUT'})),{once:true}));
   return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('<html>partial'));signal.addEventListener('abort',()=>controller.error(Object.assign(new Error('aborted'),{code:'ETIMEDOUT'})),{once:true});}}),{headers:{'Content-Type':'text/html'}});
  }});
  await assert.rejects(fetcher.fetchHtml('https://example.org/'),e=>e.code==='request-timeout'&&e.phase===phase&&e.durationMs>=20&&!!e.cause);
  assert.equal(events.length,1);assert.equal(events[0].phase,phase);
 }
});
test('网页请求保留限流及安全停止原因，不伪装成连接失败',async()=>{
 for(const code of ['rate-limited','browser-verification','proxy-route-unverified','dns-verification-failed','forbidden']){
  const error=Object.assign(new Error('expected stop'),{code,retryAt:123456});
  await assert.rejects(new PageFetcher({fetchImpl:async()=>{throw error}}).fetchHtml('https://example.org/'),e=>e===error&&e.code===code&&e.retryAt===123456);
 }
});

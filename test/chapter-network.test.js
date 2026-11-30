import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { publicUrl, safeFetch, privateAddress, localProxyRoute } = require("../src/main/chapter-network.cjs");

test("替代章节URL拒绝本机、内网IP、危险协议及凭据", async () => {
  for (const url of ["file:///C:/x", "http://localhost/a", "http://127.0.0.1/a", "http://192.168.1.1/a", "http://10.0.0.1/a", "http://[::1]/a", "https://user:pass@example.test/a", "https://example.test:8443/a"]) {
    await assert.rejects(publicUrl(url, { resolveDns: false }));
  }
  assert.equal(privateAddress("8.8.8.8"), false);
  assert.equal((await publicUrl("https://example.test/a", { resolveDns: false })).hostname, "example.test");
});

test("替代来源请求逐跳核对重定向，不跟随到内网", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }); };
  await assert.rejects(safeFetch("https://example.test/a", {}, fetchImpl, { resolveDns: false }), /内网/);
  assert.equal(calls, 1);
  const okay = await safeFetch("https://example.test/a", {}, async () => new Response("ok"), { resolveDns: false });
  assert.equal(await okay.text(), "ok");
});

test("DNS代理专用地址仍安全拦截，并显示可理解的原因", async () => {
  assert.equal(privateAddress("198.18.0.20"), true);
  await assert.rejects(publicUrl("https://img.example.test/001.jpg", {
    lookup: async () => [{ address: "198.18.0.20", family: 4 }]
  }), /代理或测试专用地址/);
  await assert.rejects(publicUrl("https://img.example.test/001.jpg", {
    lookup: async () => [{ address: "192.168.1.2", family: 4 }]
  }), /内网地址/);
  assert.equal((await publicUrl("https://img.example.test/001.jpg", {
    lookup: async () => [{ address: "8.8.8.8", family: 4 }]
  })).hostname, "img.example.test");
});

test("仅经调用方验证的本机代理允许合成 DNS，真实内网和重定向仍拦截", async () => {
  assert.equal(localProxyRoute('PROXY 127.0.0.1:7897'), true);
  for (const route of ['DIRECT', 'PROXY 192.168.1.2:7897', 'PROXY 127.0.0.1:7897; DIRECT', 'PROXY attacker.example:7897'])
    assert.equal(localProxyRoute(route), false);
  const lookup = async (host) => [{ address: host === 'private.example.test' ? '127.0.0.1' : '198.18.0.132', family: 4 }];
  const proxyFakeIp = async (url) => url.hostname === 'img.example.test';
  const settings = { lookup, proxyFakeIp };
  const ok = await publicUrl('https://img.example.test/a', settings);
  assert.equal(ok.hostname, 'img.example.test');
  await assert.rejects(publicUrl('https://other.example.test/a', settings), /代理或测试专用地址/);
  await assert.rejects(publicUrl('https://private.example.test/a', settings), /内网地址/);
  let calls = 0;
  await assert.rejects(safeFetch('https://img.example.test/a', {}, async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  }, settings), /内网地址/);
  assert.equal(calls, 1);
  await assert.rejects(publicUrl('https://img.example.test/a', { lookup,
    proxyFakeIp: async () => false }), /代理或测试专用地址/);
});

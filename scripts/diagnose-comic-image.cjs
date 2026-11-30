#!/usr/bin/env node
// Read-only, bounded diagnosis of one recorded comic page. No task or manga writes.
const fs = require('node:fs/promises');
const path = require('node:path');
const dns = require('node:dns/promises');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { publicUrl, privateAddress } = require('../src/main/chapter-network.cjs');

const MAX_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 12000;

function argsOf(argv) {
  const args = {};
  for (const arg of argv) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match) args[match[1]] = match[2];
    else if (arg.startsWith('--')) args[arg.slice(2)] = true;
  }
  return args;
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = url.search ? '?[redacted]' : '';
    url.hash = '';
    return url.href;
  } catch { return '[invalid URL]'; }
}

function errorOf(error) {
  return { name: error?.name ?? 'Error', code: error?.code ?? null,
    message: String(error?.message ?? error).replace(/https?:\/\/[^\s]+/g, '[URL redacted]') };
}

async function findTask(input) {
  const source = path.resolve(input);
  const stat = await fs.stat(source);
  if (stat.isFile()) return source;
  for (const directory of [source, path.dirname(source)]) {
    const candidate = path.join(directory, '.tuxia-comic-task.json');
    try { await fs.access(candidate); return candidate; } catch { /* look one level up */ }
  }
  throw new Error('未找到任务JSON；请传入 --task=完整任务路径');
}

async function readTask(input, chapterNumber, pageNumber) {
  const taskPath = await findTask(input);
  const task = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  const chapter = task.chapters?.find((item) => item.number === chapterNumber) ?? task.chapters?.[chapterNumber - 1];
  if (!chapter || chapter.number !== chapterNumber) throw new Error(`任务中找不到第${chapterNumber}话`);
  const pages = [pageNumber - 1, pageNumber, pageNumber + 1].filter((number) => number > 0)
    .map((number) => chapter.pages?.find((item) => item.pageNumber === number))
    .filter(Boolean);
  if (!pages.some((page) => page.pageNumber === pageNumber)) throw new Error(`任务中找不到第${pageNumber}页`);
  return { taskPath, task, chapter, pages };
}

async function dnsResult(host) {
  try {
    const addresses = await dns.lookup(host, { all: true });
    return { addresses: addresses.map(({ address, family }) => ({ address, family,
      blockedByDirectGuard: privateAddress(address), fakeIpRange: /^198\.(18|19)\./.test(address) })) };
  } catch (error) { return { error: errorOf(error) }; }
}

async function readBounded(response, controller) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error(`Content-Length超过${MAX_BYTES}字节限制`);
  if (!response.body) throw new Error('无响应正文');
  const chunks = [];
  let count = 0;
  for await (const chunk of response.body) {
    count += chunk.length;
    if (count > MAX_BYTES) { controller.abort(); throw new Error(`响应超过${MAX_BYTES}字节限制`); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, count);
}

async function probe(fetcher, url, referer) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const output = { requestedUrl: safeUrl(url) };
  try {
    await publicUrl(url, { resolveDns: false });
    const response = await fetcher(url, { redirect: 'manual', signal: controller.signal,
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
        'User-Agent': 'Tuxia/0.5', Referer: referer } });
    output.status = response.status;
    output.finalUrl = safeUrl(response.url || url);
    output.contentType = response.headers.get('content-type');
    output.contentLength = response.headers.get('content-length');
    output.contentEncoding = response.headers.get('content-encoding');
    output.redirect = safeUrl(response.headers.get('location'));
    if (!response.ok) return output;
    const bytes = await readBounded(response, controller);
    output.bytes = bytes.length;
    output.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    try {
      const metadata = await sharp(bytes, { failOn: 'error' }).metadata();
      await sharp(bytes, { failOn: 'error' }).stats();
      output.image = { format: metadata.format, width: metadata.width, height: metadata.height,
        strictDecode: true };
    } catch (error) { output.image = { strictDecode: false, error: errorOf(error) }; }
    return output;
  } catch (error) { output.error = errorOf(error); return output; }
  finally { clearTimeout(timer); }
}

async function run() {
  const args = argsOf(process.argv.slice(2));
  if (args.help || !args.task || !args.chapter || !args.page) {
    console.log('Usage: node scripts/diagnose-comic-image.cjs --task=PATH --chapter=7 --page=165 [--mode=static|node|chromium] [--out=REPORT.json]');
    return;
  }
  const number = Number(args.chapter);
  const pageNumber = Number(args.page);
  if (![number, pageNumber].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('章节和页码必须是正整数');
  const mode = args.mode ?? 'static';
  if (!['static', 'node', 'chromium'].includes(mode)) throw new Error('不支持的诊断模式');
  const { taskPath, task, chapter, pages } = await readTask(args.task, number, pageNumber);
  const report = { checkedAt: new Date().toISOString(), mode, taskPath, taskStatus: task.status,
    sourceCatalog: safeUrl(task.work?.catalogUrl), chapter: { number, name: chapter.name,
      url: safeUrl(chapter.url), status: chapter.status, expectedPageCount: chapter.expectedPageCount },
    pages: pages.map((item) => ({ number: item.pageNumber, sourcePosition: item.sourcePosition,
      status: item.status, savedFile: item.savedFile, sourceUrl: safeUrl(item.sourceUrl),
      candidates: (item.candidates ?? []).map(safeUrl), error: item.error ? errorOf(item.error) : null })) };
  const page = pages.find((item) => item.pageNumber === pageNumber);
  const hosts = [...new Set(pages.flatMap((item) => item.candidates ?? []).map((url) => new URL(url).hostname))];
  report.dns = Object.fromEntries(await Promise.all(hosts.map(async (host) => [host, await dnsResult(host)])));
  report.nodeDirectSafety = {};
  for (const host of hosts) {
    const sample = pages.flatMap((item) => item.candidates ?? []).find((url) => new URL(url).hostname === host);
    try { await publicUrl(sample); report.nodeDirectSafety[host] = 'allowed'; }
    catch (error) { report.nodeDirectSafety[host] = errorOf(error); }
  }
  let electronApp = null;
  if (mode !== 'static') {
    const target = page.candidates?.[0];
    if (!target) throw new Error('目标页没有图片候选地址');
    if (mode === 'node') {
      if (report.nodeDirectSafety[new URL(target).hostname] !== 'allowed') {
        report.network = { skipped: '直接请求被现有DNS安全检查拦截' };
      } else report.network = await probe(globalThis.fetch, target, chapter.url);
    } else {
      const electron = require('electron');
      if (!electron.app || !electron.session) throw new Error('Chromium模式须用 node_modules/.bin/electron.cmd 运行');
      const { app, session } = electron;
      electronApp = app;
      const profile = path.resolve(args.out ? `${args.out}.profile` : path.join(process.cwd(), 'dist', 'comic-image-diagnostic-userdata'));
      await fs.mkdir(profile, { recursive: true });
      app.setPath('userData', profile);
      await app.whenReady();
      const isolatedSession = session.fromPartition(`comic-diagnostic-${Date.now()}`);
      report.chromiumProxy = await isolatedSession.resolveProxy(target);
      if (/^DIRECT$/i.test(report.chromiumProxy) && report.nodeDirectSafety[new URL(target).hostname] !== 'allowed') {
        report.network = { skipped: 'Chromium直连且DNS被安全检查拦截' };
      } else report.network = await probe(isolatedSession.fetch.bind(isolatedSession), target, chapter.url);
    }
  }
  const out = path.resolve(args.out ?? path.join(process.cwd(), 'dist', 'comic-image-diagnostic', `ch${number}-p${pageNumber}-${mode}.json`));
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, JSON.stringify(report, null, 2), { flag: 'wx' });
  console.log(`只读诊断完成；报告：${out}`);
  console.log(`任务第${number}话第${pageNumber}页：${page.status}；候选${page.candidates?.length ?? 0}个；模式${mode}`);
  electronApp?.quit();
}

run().catch((error) => { console.error(errorOf(error)); process.exitCode = 1; });

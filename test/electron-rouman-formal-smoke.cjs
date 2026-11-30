require('./test-isolation.cjs').install();
// Manual, real-network acceptance. Uses the actual app UI, IPC and downloader in an isolated task directory.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fss = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { app, BrowserWindow, dialog } = require('electron');
const { validateImageFile } = require('../src/main/comic-downloader.cjs');

const outputArg = process.argv.find((arg) => arg.startsWith('--output='))?.slice(9);
const output = outputArg ? path.resolve(outputArg) : null;
const reuse = process.argv.includes('--reuse');
const verifyResume = process.argv.includes('--verify-resume');
const switchBack = process.argv.includes('--switch-back');
const probeOnly = process.argv.includes('--probe-only');
const completedScreen = process.argv.includes('--completed-screen');
const profileArg = process.argv.find((arg) => arg.startsWith('--profile='))?.slice(10);
if (!output) throw new Error('需要独立验收目录 --output=...');
const sourceRootArg = process.argv.find((arg) => arg.startsWith('--source-root='))?.slice(14);
if (!sourceRootArg) throw new Error('需要只读参照漫画目录 --source-root=...；不要使用个人目录作为默认值');
const sourceRoot = path.resolve(sourceRootArg);
const chapterUrl = 'https://rouman5.com/books/cm7z95fys017ce107v578grf9/13';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const report = { startedAt: new Date().toISOString(), source: chapterUrl, output, steps: [] };
let window;

function fixture() {
  fss.mkdirSync(output, { recursive: false });
  const root = path.join(output, '漫画');
  const originalTask = JSON.parse(fss.readFileSync(path.join(sourceRoot, '.tuxia-comic-task.json'), 'utf8'));
  const chapters = originalTask.chapters.filter((item) => [12, 13, 14].includes(item.order));
  assert.equal(chapters.length, 3);
  const fixtureChapters = [];
  for (const item of chapters) {
    const directory = path.join(root, item.directory);
    fss.mkdirSync(directory, { recursive: true });
    const sourceDirectory = path.join(sourceRoot, item.directory);
    const first = fss.readdirSync(sourceDirectory).find((name) => /^001\.(?:jpg|png|webp)$/i.test(name));
    if (first) fss.copyFileSync(path.join(sourceDirectory, first), path.join(directory, first));
    const count = item.order === 13 ? item.expectedPageCount : 1;
    fixtureChapters.push({ order: item.order, name: item.name, directory: item.directory, url: item.url,
      expectedPageCount: count, pageCountConfirmed: true, status: item.order === 13 ? 'partial' : 'complete',
      pages: Array.from({ length: count }, (_, index) => ({ pageNumber: index + 1,
        status: index === 0 && first ? 'success' : 'failed', savedFile: index === 0 ? first || null : null,
        validation: null, candidates: [], error: index ? '独立测试任务未保存原版图片' : null })) });
  }
  const task = { schemaVersion: 2, status: 'partial', work: { title: originalTask.work.title, catalogUrl: originalTask.work.catalogUrl }, chapters: fixtureChapters };
  const taskFile = path.join(root, '.tuxia-comic-task.json');
  fss.writeFileSync(taskFile, JSON.stringify(task, null, 2));
  const appData = path.join(output, 'app-data'); fss.mkdirSync(appData);
  app.setPath('userData', appData);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  report.fixtureTaskSha256 = hash(fss.readFileSync(taskFile));
  return { root, taskFile };
}

async function waitFor(evaluate, expression, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(expression).catch(() => false)) return;
    await delay(100);
  }
  throw new Error(`界面未达到预期：${expression}`);
}

async function main() {
  const { root, taskFile } = prepared;
  await app.whenReady();
  for (let i = 0; i < 100 && !BrowserWindow.getAllWindows().length; i++) await delay(100);
  window = BrowserWindow.getAllWindows()[0];
  assert.ok(window, '正式主窗口未打开');
  const evaluate = (code) => window.webContents.executeJavaScript(code);
  await waitFor(evaluate, "document.querySelector('#appVersion')?.textContent === 'v0.8.0'");
  await evaluate("document.querySelector('#readerEntryBtn').click()");
  await evaluate("document.querySelector('#readerChooseBtn').click()");
  try { await waitFor(evaluate, "document.querySelectorAll('.reader-chapter-row').length === 3"); }
  catch (error) { throw new Error(`${error.message}; reader: ${await evaluate("document.querySelector('#readerCatalogMessage').textContent")}`); }
  if (verifyResume) {
    await evaluate("document.querySelectorAll('.reader-chapter-row')[1].click()");
    await waitFor(evaluate, "document.querySelector('#readerVersion').value !== 'original' && document.querySelector('#readerPageCounter').textContent.includes('186')");
    await waitFor(evaluate, "Number(document.querySelector('#readerPageCounter').textContent.split('/')[0]) >= 90");
    const counter = await evaluate("document.querySelector('#readerPageCounter').textContent");
    await fs.writeFile(path.join(output, '05-重启恢复第14话.png'), (await window.webContents.capturePage()).toPNG());
    await fs.writeFile(path.join(output, 'resume-report.json'), JSON.stringify({ counter, version: await evaluate("document.querySelector('#readerVersion').value"), profile: app.getPath('userData') }, null, 2));
    window.destroy();
    return;
  }
  await evaluate("document.querySelector('#readerInspectBtn').click()");
  await waitFor(evaluate, "!document.querySelector('#inspectorWorkspace').classList.contains('hidden')");
  if (completedScreen) {
    await waitFor(evaluate, "[...document.querySelectorAll('#inspectorVariantSelect option')].some(x => x.textContent.includes('complete'))");
    await evaluate("document.querySelector('#inspectorVariantPanel').scrollIntoView({block:'start'})");
    await delay(150);
    await fs.writeFile(path.join(output, '02-整话换源已完成.png'), (await window.webContents.capturePage()).toPNG());
    window.destroy();
    return;
  }
  if (switchBack) {
    const manifest = JSON.parse(await fs.readFile(path.join(root, '.tuxia-chapter-variants', 'manifest.json'), 'utf8'));
    const variant = manifest.variants.find((item) => item.kind === 'online');
    await evaluate("document.querySelector('#inspectorVariantSelect').value = 'original'; document.querySelector('#inspectorVariantActivateBtn').click()");
    await waitFor(evaluate, "document.querySelector('#inspectorVariantStatus').textContent.includes('默认阅读版本')");
    await evaluate("document.querySelector('#inspectorBackBtn').click()");
    await waitFor(evaluate, "!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelectorAll('.reader-chapter-row')[1].click()");
    await waitFor(evaluate, "document.querySelector('#readerVersion').value === 'original' && document.querySelectorAll('.reader-page-item').length === 186");
    await fs.writeFile(path.join(output, '06-切回原版阅读.png'), (await window.webContents.capturePage()).toPNG());
    await evaluate("document.querySelector('#readerBackBtn').click()");
    await waitFor(evaluate, "!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelector('#readerInspectBtn').click()");
    await waitFor(evaluate, "!document.querySelector('#inspectorWorkspace').classList.contains('hidden')");
    await evaluate(`document.querySelector('#inspectorVariantSelect').value = ${JSON.stringify(variant.id)}; document.querySelector('#inspectorVariantActivateBtn').click()`);
    await waitFor(evaluate, `window.tuxiaDesktop.getChapterVariants().then(x => x.active['13'] === ${JSON.stringify(variant.id)})`);
    await fs.writeFile(path.join(output, 'switch-report.json'), JSON.stringify({ originalRestored: true, activeRestored: variant.id }, null, 2));
    window.destroy();
    return;
  }
  if (probeOnly) {
    await evaluate(`document.querySelector('#inspectorVariantUrl').value = ${JSON.stringify(chapterUrl)}; document.querySelector('#inspectorVariantProbeBtn').click()`);
    await waitFor(evaluate, "!document.querySelector('#inspectorOnlinePreview').classList.contains('hidden')", 90000);
    assert.match(await evaluate("document.querySelector('#inspectorOnlineDetails').textContent"), /186 页/);
    await fs.writeFile(path.join(output, 'probe-after-final-change.json'), JSON.stringify({ count: 186, chapter: await evaluate("document.querySelector('#inspectorVariantSummary').textContent") }, null, 2));
    window.destroy();
    return;
  }
  if (!reuse) {
  await evaluate(`document.querySelector('#inspectorVariantUrl').value = ${JSON.stringify(chapterUrl)}; document.querySelector('#inspectorVariantProbeBtn').click()`);
  await waitFor(evaluate, "!document.querySelector('#inspectorOnlinePreview').classList.contains('hidden')", 90000);
  assert.match(await evaluate("document.querySelector('#inspectorOnlineDetails').textContent"), /186 页/);
  await fs.writeFile(path.join(output, '01-在线章节预览.png'), (await window.webContents.capturePage()).toPNG());
  report.steps.push('正式界面输入 ROUMAN 网址，预览186页及首中末代表图');
  await evaluate("window.confirm = () => true; document.querySelector('#inspectorOnlineStartBtn').click()");
  await waitFor(evaluate, "document.querySelector('#inspectorOnlineProgress').textContent.includes('running') || document.querySelector('#inspectorOnlineProgress').textContent.includes('complete')", 30000);
  const deadline = Date.now() + 240000;
  let state;
  while (Date.now() < deadline) {
    state = await evaluate("window.tuxiaDesktop.getChapterVariants()");
    const item = state.variants?.find((entry) => entry.kind === 'online');
    if (item?.status === 'complete' || item?.status === 'incomplete') break;
    await delay(1200);
  }
  const item = state?.variants?.find((entry) => entry.kind === 'online');
  assert.equal(item?.status, 'complete', `在线任务未完成：${item?.status}; ${item?.pages?.filter((p) => p.status !== 'success').map((p) => `${p.number}:${p.error}`).slice(0, 10)}`);
  assert.equal(item.pages.length, 186);
  const variantDir = path.join(root, '.tuxia-chapter-variants', '13', item.id);
  const files = (await fs.readdir(variantDir)).filter((name) => /^\d+\.(?:jpg|png|webp)$/.test(name)).sort();
  assert.equal(files.length, 186);
  for (const [index, name] of files.entries()) {
    assert.equal(name, `${String(index + 1).padStart(3, '0')}.jpg`);
    const actual = await validateImageFile(path.join(variantDir, name));
    assert.equal(actual.sha256, item.pages[index].sha256);
  }
  assert.equal(item.pages.filter((page) => page.transformed).length, 74);
  assert.deepEqual((await fs.readdir(path.join(variantDir, 'raw'))).filter((name) => name.endsWith('.part')), []);
  assert.equal(hash(await fs.readFile(taskFile)), report.fixtureTaskSha256);
  report.steps.push('正式界面发起在线整话下载，186/186 严格校验，74页还原，原始任务文件不变');
  report.variant = { id: item.id, count: files.length, transformed: 74, totalBytes: (await Promise.all(files.map((name) => fs.stat(path.join(variantDir, name))))).reduce((sum, stat) => sum + stat.size, 0) };
  await waitFor(evaluate, "[...document.querySelectorAll('#inspectorVariantSelect option')].some(x => x.textContent.includes('complete'))", 30000);
  await fs.writeFile(path.join(output, '02-整话换源完成.png'), (await window.webContents.capturePage()).toPNG());
  await evaluate(`document.querySelector('#inspectorVariantSelect').value = ${JSON.stringify(item.id)}; document.querySelector('#inspectorVariantActivateBtn').click()`);
  await waitFor(evaluate, "document.querySelector('#inspectorVariantStatus').textContent.includes('默认阅读版本')");
  }
  await evaluate("document.querySelector('#inspectorBackBtn').click()");
  await waitFor(evaluate, "document.querySelector('#readerCatalogWorkspace') && !document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
  await evaluate("document.querySelectorAll('.reader-chapter-row')[0].click()");
  await waitFor(evaluate, "document.querySelector('#readerCurrentChapter').textContent.includes('第013')");
  await evaluate("document.querySelector('#readerNextBtn').click()");
  await waitFor(evaluate, "document.querySelector('#readerVersion').value !== 'original' && document.querySelectorAll('.reader-page-item').length === 186", 30000);
  await fs.writeFile(path.join(output, '03-第14话替代版阅读.png'), (await window.webContents.capturePage()).toPNG());
  await evaluate("document.querySelectorAll('.reader-page-item')[93].scrollIntoView({block:'start'}); window.dispatchEvent(new Event('scroll'))");
  await waitFor(evaluate, "Number(document.querySelector('#readerPageCounter').textContent.split('/')[0]) >= 90");
  await delay(1000);
  await evaluate("document.querySelector('#readerNextBtn').click()");
  await waitFor(evaluate, "document.querySelector('#readerCurrentChapter').textContent.includes('第015')");
  await fs.writeFile(path.join(output, '04-第15话原版阅读.png'), (await window.webContents.capturePage()).toPNG());
  report.steps.push('第13话→第14话替代版→第15话顺序阅读通过');
  await window.webContents.executeJavaScript("document.querySelector('#readerBackBtn').click()");
  await delay(500);
  report.steps.push('阅读进度由隔离应用数据目录保存；后续单独测试重启恢复');
  report.completedAt = new Date().toISOString();
  await fs.writeFile(path.join(output, 'formal-e2e-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  window.destroy();
}

const prepared = reuse ? (() => {
  const root = path.join(output, '漫画');
  const appData = profileArg ? path.resolve(profileArg) : path.join(output, `app-data-reuse-${Date.now()}`);
  fss.mkdirSync(appData, { recursive: true });
  app.setPath('userData', appData);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  return { root, taskFile: path.join(root, '.tuxia-comic-task.json') };
})() : fixture();
require('../src/main/main.cjs');
main().then(() => app.quit()).catch(async (error) => {
  console.error(error);
  report.error = error.message;
  await fs.writeFile(path.join(output, 'formal-e2e-report.json'), JSON.stringify(report, null, 2)).catch(() => {});
  window?.destroy();
  app.exit(1);
});

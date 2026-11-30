require('./test-isolation.cjs').install();
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, clipboard, Menu } = require('electron');

const reportPath = process.argv.find((value) => value.startsWith('--report-path='))?.slice('--report-path='.length);
const originalPopup = Menu.prototype.popup;
const menus = [];
let clipboardWasEmpty = false;
Menu.prototype.popup = function () { menus.push(this); };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-edit-smoke-'));
  app.setPath('userData', temp);
  require('../src/main/main.cjs');
  await app.whenReady();
  let window;
  for (let attempt = 0; attempt < 100 && !window; attempt++) {
    window = BrowserWindow.getAllWindows()[0];
    if (!window) await pause(50);
  }
  assert.ok(window, '图匣主窗口已创建');
  const evaluate = (code) => window.webContents.executeJavaScript(code);
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { ready = await evaluate("document.querySelector('#urlInput') && document.querySelector('#appVersion').textContent === 'v0.8.0'"); }
    catch { ready = false; }
    if (ready) break;
    await pause(50);
  }
  assert.equal(ready, true, '主界面已加载');
  window.focus();
  window.webContents.focus();
  await pause(80);
  const input = await evaluate("(() => { const r=document.querySelector('#urlInput').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)} })()");
  window.webContents.sendInputEvent({ type:'mouseMove', ...input });
  window.webContents.sendInputEvent({ type:'mouseDown', button:'right', clickCount:1, ...input });
  window.webContents.sendInputEvent({ type:'mouseUp', button:'right', clickCount:1, ...input });
  for (let attempt = 0; attempt < 40 && !menus.length; attempt++) await pause(50);
  assert.equal(menus.length, 1, '网址输入框右键弹出原生菜单');
  assert.deepEqual(menus[0].items.filter((item) => item.role).map((item) => item.label), ['剪切','复制','粘贴','全选']);
  window.webContents.sendInputEvent({ type:'mouseMove', x:25, y:75 });
  window.webContents.sendInputEvent({ type:'mouseDown', button:'right', clickCount:1, x:25, y:75 });
  window.webContents.sendInputEvent({ type:'mouseUp', button:'right', clickCount:1, x:25, y:75 });
  await pause(100);
  assert.equal(menus.length, 1, '非文本区域不弹编辑菜单');
  if ((await clipboard.read()).length === 0) {
    await clipboard.writeText('https://example.test/pasted-url');
    clipboardWasEmpty = true;
  }
  const clipboardText = await clipboard.readText();
  let nativePasteChecked = false;
  if (clipboardText && clipboardText.length < 2000 && !/[\r\n]/.test(clipboardText)) {
    await evaluate("document.querySelector('#urlInput').value='';document.querySelector('#urlInput').focus()");
    window.webContents.sendInputEvent({ type:'keyDown', keyCode:'V', modifiers:['control'] });
    window.webContents.sendInputEvent({ type:'keyUp', keyCode:'V', modifiers:['control'] });
    await pause(100);
    assert.equal(await evaluate("document.querySelector('#urlInput').value"), clipboardText, 'Ctrl+V仍可粘贴');
    await evaluate("document.querySelector('#urlInput').value='';document.querySelector('#pasteUrlBtn').click()");
    await pause(100);
    assert.equal(await evaluate("document.querySelector('#urlInput').value"), clipboardText, '鼠标粘贴按钮可粘贴');
    nativePasteChecked = true;
  }
  await evaluate("document.querySelector('#homeBrandBtn').click()");
  assert.equal(await evaluate("!document.querySelector('#hero').classList.contains('hidden')"), true);
  await evaluate("document.querySelector('#browserModeHeroBtn').click()");
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await evaluate("!document.querySelector('#browserMode').classList.contains('hidden')")) break;
    await pause(50);
  }
  assert.equal(await evaluate("!document.querySelector('#browserMode').classList.contains('hidden')"), true);
  await evaluate("document.querySelector('#homeBrandBtn').click()");
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await evaluate("document.querySelector('#browserMode').classList.contains('hidden')")) break;
    await pause(50);
  }
  assert.equal(await evaluate("document.querySelector('#browserMode').classList.contains('hidden') && !document.querySelector('#hero').classList.contains('hidden')"), true);
  if (reportPath) await fs.writeFile(reportPath, JSON.stringify({ ok:true, textMenu:true, nonTextMenu:false, nativePasteChecked, homeNoop:true, browserHome:true }), 'utf8');
  window.destroy();
  Menu.prototype.popup = originalPopup;
  if (clipboardWasEmpty) clipboard.clear();
  await fs.rm(temp, { recursive:true, force:true });
}

run().then(() => app.quit()).catch(async (error) => {
  if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || String(error), 'utf8').catch(() => {});
  Menu.prototype.popup = originalPopup;
  if (clipboardWasEmpty) clipboard.clear();
  console.error(error);
  app.exit(1);
});

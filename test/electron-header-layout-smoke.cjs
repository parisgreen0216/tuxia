require('./test-isolation.cjs').install();
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
app.on('window-all-closed', () => {});

async function run() {
  await app.whenReady();
  const window = new BrowserWindow({ width: 1280, height: 820, minWidth: 860, show: false, backgroundColor: '#09090b' });
  const output = path.join(__dirname, '..', 'dist', 'logo-bw-v080-qa');
  await fs.mkdir(output, { recursive: true });
  try {
    await window.loadFile(path.join(__dirname, '..', 'index.html'));
    await window.webContents.executeJavaScript('document.fonts.ready');
    const results = [];
    for (const width of [860, 1024, 1280, 1920]) {
      window.setSize(width, 820);
      await sleep(130);
      if (width === 860) {
        await window.webContents.executeJavaScript(`(() => { const path = document.querySelector('#saveDirectory'); path.textContent = 'C:\\\\Users\\\\ExampleUser\\\\Documents\\\\很长的文件夹名称\\\\'.repeat(8); path.title = path.textContent; })()`);
      }
      if (width === 1024) {
        await window.webContents.executeJavaScript(`(() => { const path = document.querySelector('#saveDirectory'); path.textContent = 'C:\\\\Users\\\\ExampleUser\\\\Desktop\\\\SamplePictures'; path.title = path.textContent; })()`);
      }
      const state = await window.webContents.executeJavaScript(`(() => {
        const rect = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}; };
        return { viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
          header:rect('.header'), brand:rect('.logo'), logo:rect('.logo-icon'),
          save:rect('.save-bar'), path:rect('.save-path'), button:rect('#chooseDirectoryBtn'), version:rect('.header-right'),
          selectedPath:document.querySelector('#saveDirectory').textContent, pathTooltip:document.querySelector('#saveDirectory').title,
          pathClipped:document.querySelector('#saveDirectory').scrollWidth > document.querySelector('#saveDirectory').clientWidth,
          logoLoaded:document.querySelector('.logo-icon').complete && document.querySelector('.logo-icon').naturalWidth > 0 };
      })()`);
      assert.ok(state.logoLoaded, '左上角Logo应加载');
      assert.equal(state.logo.width, 36);
      assert.ok(state.header.height < 80, '顶部应为单行');
      assert.ok(state.brand.right <= state.save.left + 1);
      assert.ok(state.save.right <= state.version.left + 1);
      assert.ok(state.button.right <= state.save.right + 1);
      assert.ok(state.path.right <= state.button.left + 1);
      assert.ok(state.scrollWidth <= state.viewport + 1, '不应产生横向滚动');
      assert.equal(state.pathTooltip, state.selectedPath);
      if (width === 860) assert.equal(state.pathClipped, true, '长路径应显示省略');
      results.push({ width, headerHeight: state.header.height, pathWidth: state.path.width, logoWidth: state.logo.width });
      if (width === 1280) await fs.writeFile(path.join(output, '顶部合并后-首页-1280.png'), (await window.webContents.capturePage()).toPNG());
    }
    await window.webContents.executeJavaScript("document.querySelector('#hero').classList.add('hidden');document.querySelector('#comicWorkspace').classList.remove('hidden')");
    await sleep(180);
    await fs.writeFile(path.join(output, '顶部合并后-漫画下载-1920.png'), (await window.webContents.capturePage()).toPNG());
    await window.webContents.executeJavaScript("document.body.classList.add('reader-active')");
    const reader = await window.webContents.executeJavaScript("({header:document.querySelector('.header').getBoundingClientRect().height, save:getComputedStyle(document.querySelector('.save-bar')).display})");
    assert.ok(reader.header < 80);
    assert.equal(reader.save, 'none');
    console.log(JSON.stringify({ results, reader }));
  } finally { window.destroy(); }
}
run().then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });

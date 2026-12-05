import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHTML } from "linkedom";
import { createImageEntry } from "../src/renderer/image-model.js";
import { createBrowserUI } from "../src/renderer/browser-ui.js";

test('已选条只使用会话预览标识，迟到结果不覆盖新选择，解析状态刷新不重取预览',async()=>{
  const {document,window}=parseHTML(fs.readFileSync(new URL('../index.html',import.meta.url),'utf8'));globalThis.document=document;globalThis.window=window;globalThis.requestAnimationFrame=f=>f();globalThis.ResizeObserver=undefined;window.scrollTo=()=>{};document.querySelector('#browserViewport').getBoundingClientRect=()=>({x:0,y:0,width:100,height:100});
  const pending=[],ui=createBrowserUI({onBounds(){},onPreviewSources:items=>new Promise(resolve=>pending.push({items,resolve}))});ui.show('https://album.example/');
  const items=['a','b'].map((id,order)=>createImageEntry({id,order,url:`https://cdn.example/${id}.jpg`,sourcePage:'https://album.example/'}));
  ui.renderSelection(items.slice(0,1));await Promise.resolve();assert.equal(document.querySelector('#browserSelectionStrip img').hasAttribute('src'),false);
  ui.renderSelection(items);await Promise.resolve();pending[1].resolve({ok:true,browserSession:true,sources:items.map(i=>({...i,previewUrl:'tuxia-preview://image/'+i.id}))});await new Promise(r=>setImmediate(r));
  pending[0].resolve({ok:true,browserSession:true,sources:[{...items[0],previewUrl:'tuxia-preview://image/stale'}]});await new Promise(r=>setImmediate(r));
  assert.deepEqual([...document.querySelectorAll('#browserSelectionStrip img')].map(i=>i.getAttribute('src')),['tuxia-preview://image/a','tuxia-preview://image/b']);
  ui.renderSelection(items);await Promise.resolve();assert.equal(pending.length,2);
  const image=document.querySelector('#browserSelectionStrip img');image.onload();assert.equal(image.classList.contains('preview-pending'),false);
  ui.previewState({previewUrl:'tuxia-preview://image/a',message:'网站限流，预览已暂停'});assert.equal(image.hasAttribute('src'),false);assert.match(document.querySelector('.browser-capture-placeholder').textContent,/限流/);
  ui.renderSelection(items.slice(0,1));assert.equal(document.querySelector('#browserSelectionStrip img'),image);
  ui.hide();
});

test('取消最后一张图片后只清空预览，不显示会话错误',async()=>{
  const {document,window}=parseHTML(fs.readFileSync(new URL('../index.html',import.meta.url),'utf8'));globalThis.document=document;globalThis.window=window;globalThis.requestAnimationFrame=f=>f();globalThis.ResizeObserver=undefined;window.scrollTo=()=>{};document.querySelector('#browserViewport').getBoundingClientRect=()=>({x:0,y:0,width:100,height:100});
  const ui=createBrowserUI({onBounds(){},onPreviewSources:async items=>({ok:true,browserSession:items.length>0,sources:items.map(i=>({...i,previewUrl:'tuxia-preview://image/'+i.id}))})});ui.show('https://album.example/');
  ui.renderSelection([createImageEntry({id:'a',url:'https://cdn.example/a.jpg'})]);await new Promise(r=>setImmediate(r));
  ui.renderSelection([]);await new Promise(r=>setImmediate(r));assert.equal(document.querySelector('#browserSelectedCount').textContent,'已选 0 张');assert.equal(document.querySelectorAll('#browserSelectionStrip img').length,0);assert.doesNotMatch(document.querySelector('#browserAssistStatus').textContent,/错误|无法|会话/);ui.hide();
});

test("浏览器工具栏、加载状态和已选缩略图区正确更新", async () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  globalThis.document = document;
  globalThis.window = window;
  globalThis.requestAnimationFrame = (callback) => callback();
  globalThis.ResizeObserver = undefined;
  const calls = [];
  window.scrollTo = (x, y) => calls.push(["reposition", { x, y }]);
  const viewport = document.querySelector("#browserViewport");
  viewport.getBoundingClientRect = () => ({ x: 0, y: 191, width: 1280, height: 521 });
  const ui = createBrowserUI({
    onBounds: (value) => calls.push(["bounds", value]),
    onBack: () => calls.push(["back"]), onForward() {}, onReload() {}, onNavigate() {}, onFinish() {}, onReturn() {},
    onStartSelection: () => calls.push(["start-selection"]),
    onCancelSelection: () => calls.push(["cancel-selection"]),
    onCancelPagination:()=>calls.push(['cancel-pagination']),
    onStartAutoScroll: () => calls.push(["start-scroll"]),
    onStopAutoScroll: () => calls.push(["stop-scroll"]),
    onSaveScrollSettings: async (value) => { calls.push(["settings", value]); return value; }
  });

  ui.show("https://example.test/gallery");
  ui.setVerificationReturn(true);assert.equal(document.querySelector('#browserReturnBtn').textContent,'返回并继续');
  ui.setVerificationReturn(false);assert.equal(document.querySelector('#browserReturnBtn').textContent,'返回图匣');
  ui.setState({ status: "loaded", url: "https://example.test/gallery", canGoBack: true, canGoForward: false });
  ui.setState({status:'loading'});assert.equal(document.querySelector('#browserAlbumBtn').disabled,true);assert.equal(document.querySelector('#browserFinishBtn').disabled,true);assert.equal(document.querySelector('#browserReturnBtn').disabled,false);
  ui.setState({status:'loaded',canGoBack:true});assert.equal(document.querySelector('#browserAlbumBtn').disabled,false);
  ui.setEnding(true);assert.match(document.querySelector('#browserResolveStatus').textContent,/正在完成/);
  ui.showAssistMessage('网络核验失败，可重试');ui.setEnding(false);
  assert.equal(document.querySelector('#browserResolveStatus').textContent,'');
  assert.equal(document.querySelector('#browserReturnBtn').disabled,false);
  assert.match(document.querySelector('#browserAssistStatus').textContent,/可重试/);
  ui.setPaginationRunning(true);ui.setEnding(true);assert.equal(document.querySelector('#browserFinishBtn').disabled,false);document.querySelector('#browserFinishBtn').click();assert.equal(calls.at(-1)[0],'cancel-pagination');ui.setPaginationRunning(false);ui.setEnding(false);
  const items = [0, 1, 2].map((index) => createImageEntry({
    id: `item-${index}`, url: `https://example.test/${index}.jpg`, order: index,
    status: index === 2 ? "probing" : "ready"
  }));
  ui.renderSelection(items);

  assert.equal(document.querySelector("#browserMode").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#browserAddress").value, "https://example.test/gallery");
  assert.equal(document.querySelector("#browserLoadStatus").textContent, "页面加载完成");
  assert.equal(document.querySelector("#browserBackBtn").disabled, false);
  assert.equal(document.querySelector("#browserForwardBtn").disabled, true);
  assert.equal(document.querySelector("#browserSelectedCount").textContent, "已选 3 张");
  assert.equal(document.querySelector("#browserMode").classList.contains("has-captures"), true);
  assert.deepEqual([...document.querySelectorAll(".browser-capture-thumb span")].map((node) => node.textContent), ["01", "02", "03"]);
  assert.deepEqual(calls[0], ["reposition", { x: 0, y: 0 }]);
  assert.equal(calls[1][0], "bounds");
  assert.deepEqual(calls[1][1], { x: 0, y: 191, width: 1280, height: 521 });

  ui.setAssistState({ selectionActive: false, autoScroll: { active: false, maxSteps: 500 } });
  document.querySelector("#browserSelectBtn").click();
  document.querySelector("#browserAutoScrollBtn").click();
  ui.setAssistState({ selectionActive: true, autoScroll: { active: false, maxSteps: 500 } });
  assert.equal(document.querySelector("#browserSelectBtn").textContent, "退出框选");
  document.querySelector("#browserSelectBtn").click();
  ui.setAssistState({ selectionActive: false, autoScroll: { active: true, step: 37, maxSteps: 500, imageCount: 186 } });
  assert.equal(document.querySelector("#browserAutoScrollBtn").textContent, "停止采集");
  assert.equal(document.querySelector("#browserAssistStatus").textContent, "正在采集全页 · 已发现 186 张");
  document.querySelector("#browserAutoScrollBtn").click();
  assert.deepEqual(calls.filter((item) => item[0].includes("selection") || item[0].includes("scroll")).map((item) => item[0]), [
    "start-selection", "start-scroll", "cancel-selection", "stop-scroll"
  ]);

  ui.setScrollSettings({ maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
  assert.deepEqual(ui.readScrollSettings(), { maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
  document.querySelector("#browserScrollSettingsBtn").click();
  assert.equal(document.querySelector("#browserScrollSettingsPanel").classList.contains("hidden"), false);
  document.querySelector("#browserSaveScrollSettingsBtn").click();
  await Promise.resolve();
  assert.deepEqual(calls.find((item) => item[0] === "settings")[1], { maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
  ui.renderSelection([]);
  assert.equal(document.querySelector("#browserMode").classList.contains("has-captures"), false);
  assert.equal(document.querySelector("#browserSelectedCount").textContent, "已选 0 张");
});

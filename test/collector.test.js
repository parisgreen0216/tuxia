import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "linkedom";
import { collectImageGroupsFromDocument, isConfirmedImageLink } from "../src/renderer/collector.js";
import { applyCandidateProbe, parseSrcset } from "../src/renderer/candidate-utils.js";

const baseUrl = "https://example.com/articles/page.html";
const parse = (html) => new DOMParser().parseFromString(html, "text/html");

test("同一 img 的 src 与 srcset 归为一个条目并选择最大 w 候选", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <img src="photo-300.jpg" srcset="photo-800.jpg 800w, photo-1600.jpg 1600w, photo-4000.jpg 4000w" alt="照片">
  `), baseUrl);
  assert.equal(images.length, 1);
  assert.equal(images[0].candidates.length, 4);
  assert.equal(images[0].url, "https://example.com/articles/photo-4000.jpg");
  assert.equal(images[0].originalConfidence, "likely");
});

test("1x、2x、3x 密度候选解析并选择 3x", () => {
  const candidates = parseSrcset("one.jpg 1x, two.jpg 2x, three.jpg 3x");
  assert.deepEqual(candidates.map((item) => item.density), [1, 2, 3]);
  const { images } = collectImageGroupsFromDocument(parse(`<img srcset="one.jpg 1x, two.jpg 2x, three.jpg 3x">`), baseUrl);
  assert.equal(images[0].url.endsWith("three.jpg"), true);
});

test("picture/source 与内部 img 正确归为一个条目", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <picture><source srcset="wide-1600.webp 1600w, wide-3200.webp 3200w"><img src="fallback.jpg"></picture>
  `), baseUrl);
  assert.equal(images.length, 1);
  assert.equal(images[0].candidates.length, 3);
  assert.equal(images[0].url.endsWith("wide-3200.webp"), true);
});

test("常见懒加载字段进入同一个候选组", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <img src="placeholder.gif" data-src="lazy.jpg" data-original="original.jpg"
      data-lazy-src="lazy-two.jpg" data-srcset="responsive-800.jpg 800w, responsive-1600.jpg 1600w">
  `), baseUrl);
  assert.equal(images.length, 1);
  assert.deepEqual(new Set(images[0].candidates.map((item) => item.sourceType)),
    new Set(["src", "data-src", "data-original", "data-lazy-src", "data-srcset"]));
});

test("明确图片 href 与缩略图归组，普通网页链接不误判", () => {
  const imageResult = collectImageGroupsFromDocument(parse(`<a href="large/photo.png"><img src="thumb.jpg"></a>`), baseUrl);
  assert.equal(imageResult.images.length, 1);
  assert.equal(imageResult.images[0].candidates.length, 2);
  assert.equal(imageResult.images[0].url.endsWith("large/photo.png"), true);
  assert.equal(isConfirmedImageLink("/large/photo.png", baseUrl), true);
  assert.equal(isConfirmedImageLink("/article/123", baseUrl), false);

  const pageResult = collectImageGroupsFromDocument(parse(`<a href="/article/123"><img src="thumb.jpg"></a>`), baseUrl);
  assert.equal(pageResult.images[0].candidates.length, 1);
});

test("完全相同 URL 只展示一次且正文 DOM 顺序保持", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <img src="first.jpg"><img src="shared.jpg"><img src="third.jpg">
    <meta property="og:image" content="shared.jpg">
  `), baseUrl);
  assert.deepEqual(images.map((item) => item.url.split("/").pop()), ["first.jpg", "shared.jpg", "third.jpg"]);
  assert.deepEqual(images.map((item) => item.order), [0, 1, 2]);
});

test("不同 URL 的相似文件名不会被视觉或名称相似规则删除", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <img src="burst-001.jpg"><img src="burst-002.jpg">
  `), baseUrl);
  assert.equal(images.length, 2);
});

test("共用远程占位图但真实懒加载地址不同的条目不会被错误合并", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <img src="loading.gif" data-src="photo-a.jpg">
    <img src="loading.gif" data-src="photo-b.jpg">
  `), baseUrl);
  assert.equal(images.length, 2);
  assert.deepEqual(images.map((item) => item.url.split("/").pop()), ["photo-a.jpg", "photo-b.jpg"]);
});

test("实际尺寸写入模型，尺寸失败时条目仍保留并标为不确定", () => {
  const { images } = collectImageGroupsFromDocument(parse(`<img src="photo.jpg">`), baseUrl);
  const item = images[0];
  applyCandidateProbe(item, { ok: true, url: item.url, width: 6000, height: 4000, format: "jpg" });
  assert.equal(item.width, 6000);
  assert.equal(item.height, 4000);
  assert.equal(item.format, "JPG");
  assert.equal(item.mayNotBeOriginal, true);

  applyCandidateProbe(item, { ok: false, url: item.url, error: "failed" });
  assert.equal(images.length, 1);
  assert.equal(item.url.endsWith("photo.jpg"), true);
});

test("真实像素会修正候选选择，已验证的大图链接标为高可信", () => {
  const { images } = collectImageGroupsFromDocument(parse(`
    <a href="large.jpg"><img src="thumb.jpg"></a>
  `), baseUrl);
  const item = images[0];
  const thumb = item.candidates.find((candidate) => candidate.url.endsWith("thumb.jpg"));
  const large = item.candidates.find((candidate) => candidate.url.endsWith("large.jpg"));
  applyCandidateProbe(item, { ok: true, url: thumb.url, width: 320, height: 200, format: "jpg" });
  applyCandidateProbe(item, { ok: true, url: large.url, width: 4000, height: 2500, format: "jpg" });
  assert.equal(item.url, large.url);
  assert.equal(item.originalConfidence, "confirmed");
  assert.equal(item.mayNotBeOriginal, false);
});

test("明显小图只标记，不自动取消选择", () => {
  const { images } = collectImageGroupsFromDocument(parse(`<img src="icon.png">`), baseUrl);
  const item = images[0];
  applyCandidateProbe(item, { ok: true, url: item.url, width: 320, height: 240, format: "png" });
  assert.equal(item.isSmall, true);
  assert.equal(item.selected, true);
});

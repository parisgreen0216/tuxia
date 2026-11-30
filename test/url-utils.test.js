import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUrl, toAbsoluteUrl } from "../src/renderer/url-utils.js";

test("补全网址协议并把相对图片地址转成绝对地址", () => {
  assert.equal(normalizeUrl("example.com/page"), "https://example.com/page");
  assert.equal(
    toAbsoluteUrl("../images/photo.jpg", "https://example.com/articles/page.html"),
    "https://example.com/images/photo.jpg"
  );
});

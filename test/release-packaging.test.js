import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

test("Windows安装器提供路径选择并保留用户数据", () => {
  const manifest = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const build = manifest.build;
  assert.equal(manifest.version, "0.8.4");
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""].version, manifest.version);
  assert.match(read("index.html"), new RegExp(`id="appVersion">v${manifest.version.replaceAll('.', '\\.')}`));
  assert.equal(build.appId, "com.tuxia.desktop", "升级不改变安装身份");
  assert.equal(build.artifactName, "图匣-v${version}-Setup.${ext}");
  assert.match(read("src/main/main.cjs"), /app\.setName\("tuxia"\)/, "升级保留既有用户数据目录身份");
  assert.equal(build.productName, "图匣", "桌面与开始菜单的正式快捷方式名称应为中文图匣");
  assert.equal(build.nsis.oneClick, false);
  assert.equal(build.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(build.nsis.perMachine, false);
  assert.equal(build.nsis.deleteAppDataOnUninstall, false);
  assert.ok(build.files.includes("assets/tuxia-mark.png"));
  assert.equal(build.nsis.installerIcon, "build/icon.ico");
  assert.equal(build.nsis.uninstallerIcon, "build/icon.ico");
});

test("正式首页没有开发测试网址，统一图标资源均存在", async () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /试试这些页面|NASA 维基百科|NASA 官网|Unsplash|example-btn/);
  assert.match(html, /id="homeBrandBtn"[\s\S]*?src="assets\/tuxia-mark\.png"/);
  assert.match(html, /<header class="header">[\s\S]*class="save-bar"[\s\S]*id="chooseDirectoryBtn"[\s\S]*id="appVersion"[\s\S]*<\/header>/);
  assert.doesNotMatch(html, /class="hero-mark"/);
  assert.match(html, /rel="icon"[^>]*href="assets\/tuxia-mark\.png"/);
  assert.match(read("src/main/main.cjs"), /icon: path\.join\(__dirname, "\.\.", "\.\.", "assets", "tuxia-mark\.png"\)/);
  assert.ok(fs.existsSync(path.join(root, "assets/source/霓虹玻璃「閃」字图标.png")));
  assert.ok(fs.existsSync(path.join(root, "assets/source/tuxia-logo-transparent.png")));
  assert.ok(fs.existsSync(path.join(root, "assets/tuxia-mark.png")));
  const ico = fs.readFileSync(path.join(root, "build/icon.ico"));
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
  assert.deepEqual(Array.from({ length: 7 }, (_, index) => ico.readUInt8(6 + index * 16) || 256), [16, 24, 32, 48, 64, 128, 256]);
  for (let index = 0; index < 7; index++) {
    const entry = 6 + index * 16;
    const image = ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8));
    const metadata = await sharp(image).metadata();
    const size = [16, 24, 32, 48, 64, 128, 256][index];
    assert.equal(metadata.width, size);
    assert.equal(metadata.height, size);
    assert.equal(metadata.hasAlpha, true);
  }
  const { data, info } = await sharp(path.join(root, "assets/tuxia-mark.png"))
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 256);
  assert.equal(data[3], 0, "图标外角应透明");
  let black = false;
  let white = false;
  for (let offset = 0; offset < data.length; offset += 4) {
    if (!data[offset + 3]) continue;
    assert.equal(data[offset], data[offset + 1], "Logo不得残留粉色");
    assert.equal(data[offset], data[offset + 2], "Logo不得残留粉色");
    black ||= data[offset] < 20;
    white ||= data[offset] > 230;
  }
  assert.ok(black && white, "Logo应包含黑底与白字");
});

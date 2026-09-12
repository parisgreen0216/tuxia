import { collectImagesFromUrl } from "./collector.js";
import { downloadImagesAsZip } from "./downloader.js";
import { ImageQueue } from "./image-queue.js";
import { createUI } from "./ui.js";
import { normalizeUrl } from "./url-utils.js";

const queue = new ImageQueue();
const ui = createUI(queue);

async function startCollection(rawUrl) {
  let targetUrl;

  try {
    targetUrl = normalizeUrl(rawUrl);
  } catch (error) {
    ui.showError(error?.message || "请输入有效的网页地址");
    return;
  }

  ui.showLoading();

  try {
    const result = await collectImagesFromUrl(targetUrl);
    queue.replace(result.images);
    ui.setTitle(result.title);
    ui.resetFilters();
    ui.render();
    ui.showResults();
  } catch (error) {
    ui.showHero();
    const message = error?.message || "收图失败";
    ui.showError(`${message}。部分网站会阻止跨域读取，请换一个页面试试。`);
  }
}

async function downloadSelected(items) {
  await downloadImagesAsZip(items, {
    onStatus: (id, status, error) => queue.setStatus(id, status, error)
  });
}

ui.bind({
  onStart: startCollection,
  onDownload: downloadSelected
});

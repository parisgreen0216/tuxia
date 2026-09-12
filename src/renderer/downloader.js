import { IMAGE_STATUS } from "./image-model.js";

function createZipFilename(item, index) {
  const extension = item.format.toLowerCase();
  return `${String(index + 1).padStart(2, "0")}-${extension}.${extension}`;
}
export async function downloadImagesAsZip(items, options = {}) {
  if (!items.length) return;

  const ZipConstructor = options.ZipConstructor ?? window.JSZip;
  const saveFile = options.saveFile ?? window.saveAs;
  const fetchImpl = options.fetchImpl ?? fetch;
  const onStatus = options.onStatus ?? (() => {});

  if (!ZipConstructor || !saveFile) throw new Error("下载组件未加载");

  const zip = new ZipConstructor();

  for (const [index, item] of items.entries()) {
    onStatus(item.id, IMAGE_STATUS.DOWNLOADING);

    try {
      const blob = await (await fetchImpl(item.url)).blob();
      zip.file(createZipFilename(item, index), blob);
      onStatus(item.id, IMAGE_STATUS.DOWNLOADED);
    } catch (error) {
      onStatus(item.id, IMAGE_STATUS.FAILED, error?.message || "下载失败");
    }
  }

  const blob = await zip.generateAsync({ type: "blob" });
  saveFile(blob, "tuxia-images.zip");
}

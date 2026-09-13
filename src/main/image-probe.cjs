const probeImageSize = require("probe-image-size");

class ImageProbeService {
  constructor(options = {}) {
    this.probe = options.probeImpl ?? probeImageSize;
    this.concurrency = options.concurrency ?? 6;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.onProgress = options.onProgress ?? (() => {});
    this.generation = 0;
  }

  async probeOne(url) {
    try {
      const result = await this.probe(url, {
        timeout: this.timeoutMs,
        maxRedirects: 5,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.1",
          "User-Agent": "Tuxia/0.3"
        }
      });
      const width = Number(result.width);
      const height = Number(result.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
        throw new Error("图片尺寸无效");
      }
      return {
        ok: true,
        url,
        width,
        height,
        format: result.type ?? null,
        byteLength: Number.isFinite(result.length) ? result.length : null
      };
    } catch (error) {
      return { ok: false, url, error: error?.message || "尺寸解析失败" };
    }
  }

  async probeBatch(urls, requestId) {
    const generation = ++this.generation;
    const uniqueUrls = [...new Set(urls)];
    const results = new Array(uniqueUrls.length);
    let cursor = 0;
    let completed = 0;

    const worker = async () => {
      while (cursor < uniqueUrls.length && generation === this.generation) {
        const index = cursor;
        cursor += 1;
        const result = await this.probeOne(uniqueUrls[index]);
        results[index] = result;
        completed += 1;
        this.onProgress({ requestId, completed, total: uniqueUrls.length, result });
      }
    };

    await Promise.all(Array.from({ length: Math.min(this.concurrency, uniqueUrls.length) }, worker));
    return {
      ok: true,
      requestId,
      canceled: generation !== this.generation,
      results: results.filter(Boolean)
    };
  }
}

module.exports = { ImageProbeService };

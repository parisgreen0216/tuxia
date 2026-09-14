const sharp = require("sharp");

sharp.cache({ files: 0 });

const JPEG_QUALITY = 95;
const WHITE_BACKGROUND = Object.freeze({ r: 255, g: 255, b: 255 });

function conversionError(error) {
  const detail = error?.message ? `：${error.message}` : "";
  return Object.assign(new Error(`WebP转换失败${detail}`), { code: "webp-conversion-failed", cause: error });
}

function createWebpConverter(sharpFactory = sharp) {
  return {
    async convert(inputPath, outputPath) {
      let metadata;
      try {
        metadata = await sharpFactory(inputPath).metadata();
      } catch (error) {
        throw conversionError(error);
      }

      if ((metadata.pages ?? 1) > 1) {
        return { animated: true, width: metadata.width ?? null, height: metadata.pageHeight ?? metadata.height ?? null };
      }

      try {
        const result = await sharpFactory(inputPath)
          .flatten({ background: WHITE_BACKGROUND })
          .jpeg({ quality: JPEG_QUALITY })
          .toFile(outputPath);
        return { animated: false, width: result.width ?? null, height: result.height ?? null };
      } catch (error) {
        throw conversionError(error);
      }
    }
  };
}

module.exports = { JPEG_QUALITY, WHITE_BACKGROUND, createWebpConverter };

export function normalizeUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("请先输入网页地址");
  return /^https?:\/\//i.test(text) ? text : `https://${text}`;
}
export function toAbsoluteUrl(value, baseUrl) {
  if (!value || /^(data|blob):/i.test(value)) return null;

  try {
    return new URL(value, baseUrl).href;
  } catch {
    return null;
  }
}

export function getFormatFromUrl(url) {
  try {
    return new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toUpperCase() || "OTHER";
  } catch {
    return "OTHER";
  }
}

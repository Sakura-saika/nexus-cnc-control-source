export const ncFileEncodings = [
  { value: "auto", label: "自动识别 UTF-8 / BOM" },
  { value: "utf-8", label: "UTF-8" },
  { value: "gbk", label: "GBK / 简体中文（936）" },
  { value: "shift_jis", label: "Shift-JIS / 日文（932）" },
  { value: "utf-16le", label: "UTF-16 小端" },
  { value: "utf-16be", label: "UTF-16 大端" },
] as const;
export type NcFileEncoding = typeof ncFileEncodings[number]["value"];
export type DecodedNcFile = { content: string; encoding: Exclude<NcFileEncoding, "auto">; bytes: number; nonAscii: boolean; detectedBy: "bom" | "ascii" | "utf8" | "explicit" };

// Guessing between legacy multi-byte encodings can silently corrupt comments.
// Keep the source bytes in the importer and require an explicit legacy choice.
export function decodeNcFile(bytes: Uint8Array, requested: NcFileEncoding = "auto"): DecodedNcFile {
  if (!bytes.length) throw new Error("文件为空");
  if (bytes.length > 1024 * 1024) throw new Error("文件超过 1 MiB，无法导入");
  if (!ncFileEncodings.some(item => item.value === requested)) throw new Error("不支持的文件编码");
  if ((bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 254 && bytes[3] === 255) || (bytes[0] === 255 && bytes[1] === 254 && bytes[2] === 0 && bytes[3] === 0)) throw new Error("暂不支持 UTF-32，请先另存为 UTF-8");
  const bom = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191 ? "utf-8" : bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : undefined;
  if (bom && requested !== "auto" && requested !== bom) throw new Error(`文件标记为 ${bom}，与选择的编码不一致`);
  const encoding = requested === "auto" ? bom ?? "utf-8" : requested;
  let content: string;
  try { content = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error(requested === "auto" ? "无法按 UTF-8 读取，请选择 GBK 或 Shift-JIS 并核对预览" : `文件不能按 ${encoding} 完整解码，请检查源文件编码`); }
  if (/[\u0000\uFFFD]/u.test(content)) throw new Error("文件包含空字符或乱码替代符，未删除或替换；请检查编码及源文件");
  if (/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(content)) throw new Error("文件含非文本控制字符，请检查是否为 NC 文本文件");
  content = content.replace(/\r\n?/g, "\n");
  return { content, encoding, bytes: bytes.length, nonAscii: /[^\x00-\x7F]/u.test(content), detectedBy: bom ? "bom" : requested !== "auto" ? "explicit" : bytes.every(value => value < 128) ? "ascii" : "utf8" };
}

import { inspectProgramText } from "./program-text";

export type ProgramDiagnostic = {
  severity: "error" | "warning" | "info";
  line: number;
  message: string;
};

const MAX_PROGRAM_BYTES = 1024 * 1024;

export function normalizeONumber(value: string): string {
  const normalized = value.trim().toUpperCase();
  if (!/^O\d{1,8}$/.test(normalized)) {
    throw new Error("程序号必须使用 O 加 1～8 位数字，例如 O1001");
  }
  return normalized;
}

export function normalizeProgram(content: string): string {
  return content.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

export function validateFanucProgram(content: string, expectedONumber?: string): ProgramDiagnostic[] {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const diagnostics: ProgramDiagnostic[] = inspectProgramText(normalized);

  if (new TextEncoder().encode(normalized).byteLength > MAX_PROGRAM_BYTES) {
    diagnostics.push({ severity: "error", line: 1, message: "程序超过 1 MiB 平台限制" });
  }

  const firstContent = lines.findIndex((line) => line.trim().length > 0);
  let lastContent = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (lines[index].trim()) {
      lastContent = index;
      break;
    }
  }

  if (firstContent < 0) {
    return [{ severity: "error", line: 1, message: "程序内容不能为空" }];
  }
  if (lines[firstContent].trim() !== "%") {
    diagnostics.push({ severity: "warning", line: firstContent + 1, message: "建议以 % 作为传输起始符" });
  }
  if (lastContent >= 0 && lines[lastContent].trim() !== "%") {
    diagnostics.push({ severity: "warning", line: lastContent + 1, message: "建议以 % 作为传输结束符" });
  }

  const oLines = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /^\s*O\d{1,8}(?=[^0-9]|$)/i.test(line));
  if (oLines.length === 0) {
    diagnostics.push({ severity: "error", line: firstContent + 1, message: "缺少有效的 O 程序号" });
  } else {
    const detected = oLines[0].line.trim().match(/^O\d{1,8}/i)?.[0].toUpperCase();
    if (expectedONumber && detected !== expectedONumber.toUpperCase()) {
      diagnostics.push({ severity: "error", line: oLines[0].index + 1, message: `内容中的 ${detected} 与程序号 ${expectedONumber} 不一致` });
    }
    if (oLines.length > 1) {
      diagnostics.push({ severity: "error", line: oLines[1].index + 1, message: "单个文件不能包含多个 O 程序号" });
    }
  }

  if (!lines.some((line) => /\bM(?:02|30|99)\b/i.test(line))) {
    diagnostics.push({ severity: "error", line: lastContent + 1, message: "程序缺少 M30、M02 或 M99 结束指令" });
  }

  lines.forEach((line, index) => {
    const executable = line.replace(/\([^)]*\)/g, "");
    if (/\bG0?0\b/i.test(executable) && /\bZ-\d/i.test(executable)) {
      diagnostics.push({ severity: "warning", line: index + 1, message: "快速移动到负 Z，请核对夹具与安全高度" });
    }
    if (/#[89]\d{3}\s*=/.test(executable)) {
      diagnostics.push({ severity: "warning", line: index + 1, message: "写入受保护宏变量区，上传到 CNC 前需要工程复核" });
    }
  });

  if (diagnostics.length === 0) {
    diagnostics.push({ severity: "info", line: 1, message: "基础规则检查通过；上传到 CNC 前仍需仿真与现场确认" });
  }
  return diagnostics;
}

export async function programSha256(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeProgram(content));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("");
}

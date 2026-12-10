export type ProgramTextIssue = { severity: "error" | "warning"; line: number; message: string };
export function inspectProgramText(content: string): ProgramTextIssue[] {
  const issues: ProgramTextIssue[] = [];
  let inComment = false; let commentLine = 1; let line = 1; let column = 0; let nonAsciiLine = 0;
  for (const char of content.replace(/\r\n?/g, "\n")) {
    if (char === "\n") { line++; column = 0; continue; }
    column++;
    if (char === "(") { if (inComment) issues.push({ severity: "error", line, message: `第 ${column} 列：不支持嵌套括号注释` }); inComment = true; commentLine = line; continue; }
    if (char === ")") { if (!inComment) issues.push({ severity: "error", line, message: `第 ${column} 列：注释右括号没有对应左括号` }); inComment = false; continue; }
    const point = char.codePointAt(0)!;
    if ((point < 32 && char !== "\t") || point === 127 || point === 0xfffd || (point >= 0xd800 && point <= 0xdfff)) issues.push({ severity: "error", line, message: `第 ${column} 列：含无效控制字符或乱码替代符 U+${point.toString(16).toUpperCase()}` });
    else if (point > 127 && !inComment) issues.push({ severity: "error", line, message: `第 ${column} 列：“${char}”位于注释之外，NC 指令区仅允许 ASCII 字符` });
    else if (point > 127 && !nonAsciiLine) nonAsciiLine = line;
    if (issues.length >= 30) break;
  }
  if (inComment) issues.push({ severity: "error", line: commentLine, message: "括号注释未闭合" });
  if (nonAsciiLine) issues.push({ severity: "warning", line: nonAsciiLine, message: "包含中文或其他非 ASCII 注释：下发前需要目标机床编码及注释能力校验，平台名称不受此限制" });
  return issues;
}

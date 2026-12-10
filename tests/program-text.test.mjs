import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test, { after } from 'node:test';
import ts from 'typescript';
const directory = await mkdtemp(join(tmpdir(), 'nexus-program-text-'));
after(() => rm(directory, { recursive: true, force: true }));
for (const name of ['nc-file', 'program-text', 'gcode']) {
  const output = ts.transpileModule(await readFile(new URL(`../lib/${name}.ts`, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace('"./program-text"', '"./program-text.mjs"');
  await writeFile(join(directory, `${name}.mjs`), output);
}
const { decodeNcFile } = await import(pathToFileURL(join(directory, 'nc-file.mjs')));
const { validateFanucProgram } = await import(pathToFileURL(join(directory, 'gcode.mjs')));
const utf8 = text => new TextEncoder().encode(text);
test('UTF-8 Chinese, punctuation and business strings survive import without silent replacements', () => {
  const content = '%\r\nO1001 (中文 AB/M2200. 7-2030|1/2 G18-ABCD|T4396/A4MVP96-18M，E+EAC5|B)\r\nM30\r\n%';
  const result = decodeNcFile(utf8(content));
  assert.equal(result.content, content.replaceAll('\r\n', '\n'));
  assert.equal(result.nonAscii, true); assert.equal(result.detectedBy, 'utf8');
  assert.equal(decodeNcFile(utf8('\uFEFF' + content)).detectedBy, 'bom');
});
test('GBK source requires explicit encoding; undecodable bytes never become replacement characters', () => {
  const bytes = Buffer.concat([Buffer.from('%\nO1001 ('), Buffer.from('d6d0cec4', 'hex'), Buffer.from(')\nM30\n%')]);
  assert.throws(() => decodeNcFile(bytes), /选择 GBK/);
  assert.equal(decodeNcFile(bytes, 'gbk').content, '%\nO1001 (中文)\nM30\n%');
  assert.throws(() => decodeNcFile(Buffer.from([0x81]), 'gbk'), /完整解码/);
});
test('Shift-JIS and UTF-16 BOM imports decode from original bytes, conflicting BOM is rejected', () => {
  assert.equal(decodeNcFile(Buffer.from('93fa967b8cea', 'hex'), 'shift_jis').content, '日本語');
  const content = '%\nO1001 (中文)\nM30\n%';
  const le = Buffer.from('\uFEFF' + content, 'utf16le');
  assert.equal(decodeNcFile(le).content, content);
  assert.equal(decodeNcFile(Buffer.from(le).swap16()).content, content);
  assert.throws(() => decodeNcFile(le, 'gbk'), /不一致/);
});
test('binary input, literal replacement characters, empty and oversized files are rejected', () => {
  for (const bytes of [utf8('A\0B'), utf8('乱码�'), utf8('A\x01B'), new Uint8Array(), new Uint8Array(1048577)]) assert.throws(() => decodeNcFile(bytes));
  assert.throws(() => decodeNcFile(Buffer.from([255,254,0,0])), /UTF-32/);
});
test('Chinese comments remain editable; fullwidth machine instructions and malformed comments fail', () => {
  const check = body => validateFanucProgram(`%\nO1001\n${body}\nM30\n%`, 'O1001');
  assert.equal(check('(粗加工 中文说明)').filter(item => item.severity === 'error').length, 0);
  assert.ok(check('(粗加工)').some(item => item.severity === 'warning'));
  for (const body of ['Ｇ01 X1', 'G01 Ｘ1', '(中文', ')', '(A(B))', '(乱码�)', 'G01\0X1']) assert.ok(check(body).some(item => item.severity === 'error'), body);
});

// Compile only the pure codec and configuration. No FOCAS DLL or CNC connection.
test('Windows gateway codec validates device-specific encodings, byte limits and lossless round trips', { skip: process.platform !== 'win32' }, async () => {
  const root = fileURLToPath(new URL('../gateway/windows/NexusFocasGateway/', import.meta.url));
  const harness = `using System;
using System.Text;
using Nexus.FocasGateway;
namespace Nexus.FocasGateway { internal class GatewayException : Exception { public GatewayException(int status, string message) : base(message) {} } }
class CodecTests {
  static void Assert(bool value, string message) { if (!value) throw new Exception(message); }
  static void Reject(Action action, string part) { try { action(); } catch (GatewayException e) { Assert(e.Message.Contains(part), e.Message); return; } throw new Exception("Expected rejection: " + part); }
  static string Nc(string text) { return "%\\nO1001 (" + text + ")\\nM30\\n%"; }
  static void Main() {
    var a = new MachineConfig { Id = "A", ProgramEncodingCodePage = 936, NonAsciiProgramCommentsConfirmed = true };
    var b = new MachineConfig { Id = "B", ProgramEncodingCodePage = 932 };
    var root = new GatewayConfig { ProgramEncodingCodePage = 20127 };
    var gbk = root.ForMachine(a); var sjis = root.ForMachine(b);
    Assert(gbk.ProgramEncodingCodePage == 936 && sjis.ProgramEncodingCodePage == 932, "Per-device isolation");
    Assert(root.ForMachine(new MachineConfig { Id = "C" }).ProgramEncodingCodePage == 20127, "Legacy fallback");
    string text = Nc("铣削钻孔 中文，AB/12|E+E");
    byte[] bytes = ProgramTextCodec.Encode(gbk, text);
    Assert(ProgramTextCodec.Decode(gbk, bytes, bytes.Length) == text, "Chinese lossless roundtrip");
    Reject(() => ProgramTextCodec.Encode(sjis, Nc("中文")), "尚未确认");
    b.NonAsciiProgramCommentsConfirmed = true;
    Reject(() => ProgramTextCodec.Encode(sjis, Nc("铣削钻孔")), "无法用");
    Reject(() => ProgramTextCodec.Encode(sjis, Nc("¥")), "表示");
    Reject(() => ProgramTextCodec.Encode(gbk, "%\\nO1001\\nＧ01 X1\\nM30\\n%"), "第 3 行、第 1 列");
    Reject(() => ProgramTextCodec.Encode(gbk, Nc("A\\0B")), "控制字符");
    Reject(() => ProgramTextCodec.Encode(gbk, Nc("A�B")), "替代符");
    Reject(() => ProgramTextCodec.Encode(gbk, Nc("(嵌套)")), "嵌套");
    Reject(() => ProgramTextCodec.Encode(gbk, "%\\nO1001 (中文"), "未闭合");
    a.ProgramCommentMaxBytes = 4; ProgramTextCodec.Encode(gbk, Nc("中文"));
    Reject(() => ProgramTextCodec.Encode(gbk, Nc("中文名")), "字节限制");
    a.ProgramCommentMaxBytes = 0; a.ProgramLineMaxBytes = 5;
    Reject(() => ProgramTextCodec.Encode(gbk, Nc("中文")), "程序行超过");
    a.ProgramLineMaxBytes = 0;
    string id = ProgramTextCodec.ProfileId(gbk); ProgramTextCodec.RequireProfile(gbk, id);
    a.ProgramCommentMaxBytes = 40; Reject(() => ProgramTextCodec.RequireProfile(gbk, id), "配置已变化");
    Reject(() => ProgramTextCodec.Decode(gbk, new byte[] { 0x81 }, 1), "无法按机床编码");
    Assert(ProgramTextCodec.ProfileId(gbk) != ProgramTextCodec.ProfileId(sjis), "Profiles differ");
    Console.WriteLine("PASS codec: isolated profiles, Unicode roundtrip, comment policy, positions, byte limits, stale profile, invalid readback");
  }
}`;
  await writeFile(join(directory, 'CodecTests.cs'), '\uFEFF' + harness);
  const exe = join(directory, 'CodecTests.exe');
  const compiler = resolve(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
  execFileSync(compiler, ['/nologo', '/target:exe', '/platform:x86', `/out:${exe}`, '/reference:System.Web.Extensions.dll', join(root, 'ProgramTextCodec.cs'), join(root, 'GatewayConfig.cs'), join(directory, 'CodecTests.cs')], { windowsHide: true });
  assert.match(execFileSync(exe, [], { encoding: 'utf8', windowsHide: true }), /PASS codec/);
});

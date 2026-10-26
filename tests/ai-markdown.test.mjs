import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../app/components/AiMarkdown.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/import ["']\.\/ai-markdown\.css["'];?\n?/, '')
  .replace(/from (["'])([^"']+)\1/g, (_match, _quote, specifier) => `from ${JSON.stringify(pathToFileURL(require.resolve(specifier)).href)}`);
const { AiMarkdown } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const render = (text) => renderToStaticMarkup(createElement(AiMarkdown, { text }));

test('AI messages render headings, emphasis, lists, tables, links and code as semantic Markdown', () => {
  const html = render('# 设备概况\n\n**两台**设备，*待检查*，~~旧提示~~。\n\n1. 查看 `CNC-001`\n2. 确认状态\n\n- [x] 查询完成\n- [ ] 等待确认\n\n| 设备 | 状态 |\n| --- | --- |\n| CNC-001 | 就绪 |\n\n> 操作前先确认\n\n[说明](https://example.com/docs)\n\n```gcode\nG01 X1\n```');
  for (const expected of ['<h1>设备概况</h1>', '<strong>两台</strong>', '<em>待检查</em>', '<del>旧提示</del>', '<ol>', '<code>CNC-001</code>', '<table>', '<th>设备</th>', '<td>就绪</td>', '<blockquote>', 'class="language-gcode"', 'href="https://example.com/docs"', 'rel="noopener noreferrer"', 'type="checkbox"', 'disabled=""']) assert.ok(html.includes(expected), expected);
  assert.ok(html.includes('aria-label="表格，可横向滚动"'));
});

test('incremental snapshots remain renderable with incomplete Markdown and fenced code', () => {
  const text = '## 执行结果\n\n**检查完成**\n\n```gcode\nG01 X1\nG02 Y2\n```\n\n| 设备 | 状态 |\n| --- | --- |\n| CNC-001 | 已完成 |';
  for (let length = 1; length <= text.length; length++) assert.doesNotThrow(() => render(text.slice(0, length)), `snapshot ${length}`);
  const incomplete = render('读取完成\n\n```gcode\nG01 X1');
  assert.match(incomplete, /<pre[^>]*><code class="language-gcode">G01 X1\n<\/code><\/pre>/);
  const finished = render(text);
  assert.match(finished, /<strong>检查完成<\/strong>/);
  assert.match(finished, /<td>已完成<\/td>/);
});

test('untrusted model output cannot insert HTML, unsafe links or remotely loaded images', () => {
  const html = render('<script>alert(1)</script>\n\n<img src="https://tracker.example/pixel" onerror="alert(1)">\n\n[脚本](javascript:alert%281%29) [数据](data:text/html,evil) [相对接口](/api/control)\n\n![机床截图](https://tracker.example/secret?token=private)\n\n```html\n<img src=x onerror=alert(1)>\n```');
  assert.doesNotMatch(html, /<(?:script|img|iframe|object|embed)\b/);
  assert.doesNotMatch(html, /href="(?:javascript:|data:|\/api\/control)/);
  assert.doesNotMatch(html, /tracker\.example|token=private/);
  assert.ok(html.includes('[图片：机床截图]'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('脚本') && html.includes('数据') && html.includes('相对接口'));
});

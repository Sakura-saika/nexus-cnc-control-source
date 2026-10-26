import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import ts from 'typescript';

const directory = await mkdtemp(join(tmpdir(), 'nexus-controller-tests-'));
const source = await readFile(new URL('../lib/controller-name.ts', import.meta.url), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
await writeFile(join(directory, 'controller-name.mjs'), output);
after(() => rm(directory, { recursive: true }));
const { resolveControllerName } = await import(pathToFileURL(join(directory, 'controller-name.mjs')));

test('系统软件系列码 D4G3 不会被当成控制器型号', async () => {
  const systemInfo = { controllerType: '0', machineType: 'M', series: 'D4G3' };
  assert.equal(systemInfo.series, 'D4G3');
  // 该测试样例没有 addinfo，能确定 0i，但不能据软件码推测 Model F。
  assert.equal(resolveControllerName('待识别', systemInfo), 'FANUC 0i');
  assert.equal(resolveControllerName('待识别', { series: 'D4G3' }), '待识别');
  assert.equal(resolveControllerName('待识别', { series: '0iMF' }), '待识别');
});

test('使用 cnc_type、mt_type 和 addinfo 识别 0i 的加工类型与 Model', () => {
  assert.equal(resolveControllerName('待识别', { controllerType: ' 0', machineType: ' M', additionalInfo: 0x0602 }), 'FANUC 0i-MF');
  assert.equal(resolveControllerName('', { controllerType: '0', machineType: 'T', additionalInfo: 0x0402 }), 'FANUC 0i-TD');
  assert.equal(resolveControllerName(undefined, { controllerType: '0', machineType: 'TT', additionalInfo: 0x0602 }), 'FANUC 0i-F');
});

test('识别其他系列，并保留未知 Model 的不确定性', () => {
  assert.equal(resolveControllerName('待识别', { controllerType: '31', additionalInfo: 0x0202 }), 'FANUC 31i-B');
  assert.equal(resolveControllerName('待识别', { controllerType: '16', additionalInfo: 2 }), 'FANUC 16i');
  assert.equal(resolveControllerName('待识别', { controllerType: '16', additionalInfo: 0 }), 'FANUC 16');
  assert.equal(resolveControllerName('待识别', { controllerType: '0', additionalInfo: 0x7f02 }), 'FANUC 0i');
  assert.equal(resolveControllerName('待识别', { controllerType: '0', additionalInfo: null }), 'FANUC 0i');
  assert.equal(resolveControllerName('待识别', { controllerType: '0', additionalInfo: '1538' }), 'FANUC 0i');
  assert.equal(resolveControllerName('待识别', { controllerType: 'PD' }), 'FANUC Power Mate i-D');
});

test('resolveControllerName 优先保留已命名机床的控制器名称', () => {
  const info = { controllerType: '31', additionalInfo: 0x0202 };
  assert.equal(resolveControllerName('FANUC 0i-TF', info), 'FANUC 0i-TF');
  assert.equal(resolveControllerName('CHEVALIER 1160VMC-L 控制器', info), 'CHEVALIER 1160VMC-L 控制器');
});

test('缺失或未知的控制器类型保持待识别，不伪造型号', () => {
  assert.equal(resolveControllerName('待识别'), '待识别');
  assert.equal(resolveControllerName(undefined), '待识别');
  assert.equal(resolveControllerName('待识别', { controllerType: 'XX', additionalInfo: 0x0602 }), '待识别');
});

import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import test from "node:test";

test("production artifact retains persistent task runner and local database bindings", async () => {
  await access(new URL("../dist/server/index.js", import.meta.url));
  const config = JSON.parse(await readFile(new URL("../dist/server/wrangler.json", import.meta.url), "utf8"));
  assert.ok(config.d1_databases.some((binding) => binding.binding === "DB"));
  assert.ok(config.durable_objects.bindings.some((binding) => binding.name === "FLEET_RUNNER" && binding.class_name === "FleetRunner"));
  assert.ok(config.migrations.some((migration) => migration.new_sqlite_classes?.includes("FleetRunner")));
  const assets = await readdir(new URL("../dist/client/assets/", import.meta.url));
  assert.ok(assets.some((name) => /editor\.worker.*\.js$/.test(name)), "Monaco worker must ship locally for offline use");
});

test("application metadata identifies the unified Chinese CNC workspace", async () => {
  const layout = await readFile(new URL("../app/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /设备管理与控制平台/);
  assert.match(layout, /lang="zh-CN"/);
  await assert.rejects(access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)));
});

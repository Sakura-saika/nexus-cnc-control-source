import { createProgram, getMachine, getProgram, getSetting, getStoredControlData, removeMachine, saveMachine, saveProgram, updateSettingValue } from "@/db";
import { mutateFleet as mutateFleetState, readFleetState } from "@/db/fleet";
import { addFleetEvent, claimMaintenance, finishMaintenance, materialReservation, selectDemoProgram, type FleetMode, type FleetState } from "@/lib/fleet";
import { wakeFleetRunner } from "@/lib/fleet-runner-client";
import type { FleetSetting, MachineEngineeringData } from "@/lib/fleet-engineering";
import { listMachinePrograms, probeMachine, readMachineAlarms, readMachineCapabilityValidation, readMachineMacros, readMachineProgram, readMachineSnapshot, writeMachineSetting, type GatewayCapabilities } from "@/lib/gateway";
import { normalizeONumber, validateFanucProgram } from "@/lib/gcode";

import { trustedOperationContext, type OperationContext } from "./operation-context";
import { runOperation } from "./operation-request";

export type MachineOperationResult = { ok: boolean; programId?: string; program?: { oNumber: string; name?: string; content: string } };
function modeOf(value: unknown): FleetMode {
  if (value !== "demo" && value !== "live") throw new Error("必须明确指定演示或真实工作区");
  return value;
}
function text(value: unknown, label: string, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${label}不能为空，且不能超过 ${max} 字符`);
  return value.trim();
}
function macroRange(from: unknown, count: unknown) {
  const start = Number(from ?? 500); const length = Number(count ?? 10);
  if (!Number.isInteger(start) || !Number.isInteger(length) || start < 1 || start > 9999 || length < 1 || length > 100 || start + length - 1 > 9999) throw new Error("宏变量范围无效，单次最多读取 100 个");
  return { start, length };
}
function assertNoActiveOperation(state: FleetState, machineId: string, ownJobId?: string) {
  if (materialReservation(state, machineId)) throw new Error("设备已有物料派发，请先处理物料任务");
  if (state.jobs.some((job) => job.id !== ownJobId && job.tasks.some((task) => task.machineId === machineId && ["queued", "running", "uncertain"].includes(task.status)))) throw new Error("设备有待执行、执行中或结果待核对的任务，请先在任务中心处理");
}
function demoSettings(state: FleetState, machineId: string): FleetSetting[] {
  return [{ id: `${machineId}:macro-500`, label: "工件计数基准 #500", groupName: "演示宏变量白名单", value: state.demoSettings[`${machineId}:macro-500`] ?? "100", unit: "", minValue: 0, maxValue: 9999 }];
}

export async function readMachineEngineering(input: { mode: FleetMode; machineId: string; macroFrom?: number; macroCount?: number }): Promise<MachineEngineeringData> {
    const mode = modeOf(input.mode); const machineId = text(input.machineId, "设备编号");
    const { start, length } = macroRange(input.macroFrom, input.macroCount);
    const result: MachineEngineeringData = { mode, machineId, programs: [], alarms: [], macros: [], settings: [], capabilities: {}, checks: [], errors: {}, capturedAt: new Date().toISOString() };
    if (mode === "demo") {
      const { state } = await readFleetState(mode);
      const machine = state.machines.find((item) => item.id === machineId);
      if (!machine) throw new Error("设备不存在");
      result.capabilities = { snapshots: true, alarms: true, programDirectory: true, programRead: true, programWrite: machine.programWrite, macroRead: true, macroWrite: true, settingWrite: true, machineControl: true, allowedProgramNumbers: machine.allowedPrograms };
      result.settings = demoSettings(state, machineId);
      result.checks = [
        { module: "程序", function: "演示程序内存", returnCode: 0, returnLabel: "演示可用", status: "verified", detail: "仅模拟读写，不调用 FOCAS" },
        { module: "机床控制", function: "演示状态机", returnCode: 0, returnLabel: "演示可用", status: "verified", detail: "启动、暂停、复位仅影响虚拟设备" },
      ];
      if (["offline", "unknown"].includes(machine.status)) {
        for (const key of ["programs", "alarms", "macros"]) result.errors[key] = "演示设备离线，无法读取";
      } else {
        result.programs = state.machinePrograms.filter((item) => item.machineId === machineId).map((item) => ({ oNumber: item.oNumber, size: new TextEncoder().encode(item.content).byteLength, comment: item.name, modifiedAt: item.modifiedAt }));
        result.alarms = machine.alarm ? [{ number: 401, type: 3, typeLabel: "SV", axis: 1, message: machine.alarm }] : [];
        result.macros = Array.from({ length }, (_, index) => ({ number: start + index, value: start + index === 500 ? Number(result.settings[0].value) : (start + index) % 7 === 0 ? null : (index + 1) * 10, decimals: 0, available: true }));
      }
      return result;
    }
    const stored = await getStoredControlData();
    const machine = stored.machines.find((item) => item.id === machineId);
    if (!machine) throw new Error("设备不存在或已停用");
    try { result.capabilities = { ...JSON.parse(machine.capabilities_json) as Partial<GatewayCapabilities>, machineControl: false }; } catch { result.errors.capabilities = "设备能力数据无效，请重新验证连接"; }
    result.settings = stored.settings.filter((item) => item.machine_id === machineId).map((item) => ({ id: item.id, label: item.label, groupName: item.group_name, value: item.value, unit: item.unit, minValue: item.min_value, maxValue: item.max_value }));
    const reads = [
      { key: "programs", enabled: result.capabilities.programDirectory, read: async () => { result.programs = (await listMachinePrograms(machine.gateway_machine_id)).programs; } },
      { key: "alarms", enabled: result.capabilities.alarms, read: async () => { result.alarms = (await readMachineAlarms(machine.gateway_machine_id)).alarms; } },
      { key: "macros", enabled: result.capabilities.macroRead, read: async () => { result.macros = (await readMachineMacros(machine.gateway_machine_id, start, length)).macros; } },
      { key: "capabilities", enabled: true, read: async () => { const validation = await readMachineCapabilityValidation(machine.gateway_machine_id); result.capabilities = validation.capabilities; result.checks = validation.checks; } },
    ];
    await Promise.all(reads.map(async ({ key, enabled, read }) => {
      if (!enabled) { result.errors[key] = "当前设备未开放此读取能力"; return; }
      try { await read(); } catch (error) { result.errors[key] = error instanceof Error ? error.message : "读取失败"; }
    }));
    return result;
}

export async function executeMachineOperation(input: Record<string, unknown>, context: OperationContext): Promise<MachineOperationResult> {
  return runOperation(modeOf(input.mode), input, context, executeMachineAction, { readOnly: input.action === "readMachineProgram" });
}

async function executeMachineAction(input: Record<string, unknown>, context: OperationContext): Promise<MachineOperationResult> {
  const { actor } = trustedOperationContext(context);
  const mutateFleet = <T>(mode: FleetMode, change: (state: FleetState) => T) => mutateFleetState(mode, change, context);
  let mode: FleetMode | undefined;
  let machineId = ""; let action = "";
  let maintenanceJobId: string | undefined;
  let physicalWriteIssued = false;
  try {
    mode = modeOf(input.mode); machineId = text(input.machineId, "设备编号"); action = text(input.action, "操作名称", 40);
    if (!["readMachineProgram", "pullProgram", "updateSetting", "syncMachine", "removeMachine", "selectProgram"].includes(action)) throw new Error("未知设备操作");
    const { state } = await readFleetState(mode);
    let machine = mode === "live" ? await getMachine(machineId) : null;
    const demo = mode === "demo" ? state.machines.find((item) => item.id === machineId) : null;
    if ((mode === "demo" && !demo) || (mode === "live" && !machine)) throw new Error("设备不存在或已停用");
    if (!["readMachineProgram", "pullProgram"].includes(action)) assertNoActiveOperation(state, machineId);
    if (mode === "live" && ["updateSetting", "syncMachine", "removeMachine"].includes(action)) {
      const labels: Record<string, string> = { updateSetting: "写入并校验白名单设置", syncMachine: "验证连接与同步白名单", removeMachine: "停用设备登记" };
      await wakeFleetRunner(mode);
      maintenanceJobId = await mutateFleet(mode, (stored) => claimMaintenance(stored, machineId, machine!.name, labels[action], new Date().toISOString(), context).id);
      // A previous maintenance request may have disabled it after our initial
      // read, before we acquired the shared machine claim.
      machine = await getMachine(machineId);
      if (!machine) throw new Error("设备已停用，维护操作未执行");
    }
    let programId: string | undefined;
    if (action === "readMachineProgram" || action === "pullProgram") {
      const oNumber = normalizeONumber(text(input.oNumber, "程序号", 12));
      if (demo && ["offline", "unknown"].includes(demo.status)) throw new Error("演示设备离线，无法读取程序");
      const remote = mode === "demo" ? state.machinePrograms.find((item) => item.machineId === machineId && item.oNumber === oNumber) : await readMachineProgram(machine!.gateway_machine_id, oNumber);
      if (!remote?.content) throw new Error("机床程序不存在或内容为空");
      if (action === "readMachineProgram") return { ok: true, program: { oNumber, name: remote.name, content: remote.content } };
      const targetProgramId = input.targetProgramId === undefined ? undefined : text(input.targetProgramId, "目标平台程序 ID");
      if (!targetProgramId && input.expectedVersion !== undefined) throw new Error("更新已有平台程序必须明确提供 targetProgramId，不能仅按 O 号覆盖");
      const content = remote.content.replace(/\r\n?/g, "\n");
      if (new TextEncoder().encode(content).byteLength > 1_048_576) throw new Error("程序超过 1 MiB 平台限制");
      const invalid = validateFanucProgram(content, oNumber).find((item) => item.severity === "error");
      if (invalid) throw new Error(`机床程序完整性检查失败：${invalid.message}`);
      if (mode === "demo") {
        programId = await mutateFleet(mode, (stored) => {
          const existing = targetProgramId ? stored.programs.find(item => item.id === targetProgramId) : undefined;
          if (targetProgramId && (!existing || existing.machineId !== machineId || Number(existing.oNumber.slice(1)) !== Number(oNumber.slice(1)))) throw new Error("目标平台程序必须属于当前机床且 O 号相同");
          if (existing && existing.version !== input.expectedVersion) throw new Error("请携带目标平台程序当前版本号；版本已变化时请刷新");
          const now = new Date().toISOString();
          const id = existing?.id ?? crypto.randomUUID();
          if (existing) { existing.content = content; existing.version++; existing.status = "draft"; existing.updatedAt = now; }
          else stored.programs.push({ id, oNumber, machineId, name: `${machineId} · ${remote.name || oNumber}`, category: "机床导入", content, version: 1, status: "draft", updatedAt: now });
          addFleetEvent(stored, "获取机床程序", `${machineId} · ${oNumber}`, `已保存为草稿 v${existing?.version ?? 1}`, "success");
          return id;
        });
      } else {
        const existing = targetProgramId ? await getProgram(targetProgramId) : null;
        if (targetProgramId && (!existing || existing.machine_id !== machineId || Number(existing.o_number.slice(1)) !== Number(oNumber.slice(1)))) throw new Error("目标平台程序必须属于当前机床且 O 号相同");
        if (existing) {
          if (existing.version !== input.expectedVersion) throw new Error("平台已有该程序，请确认覆盖并携带当前版本号；版本已变化时请刷新");
          await saveProgram({ id: existing.id, content, expectedVersion: existing.version, message: `从 ${machineId} 获取` }, actor);
          programId = existing.id;
        } else {
          programId = await createProgram({ oNumber, content, name: `${machineId} · ${remote.name || oNumber}`, category: "机床导入", machineModel: machine!.controller, machineId }, actor);
        }
        await mutateFleet(mode, (stored) => addFleetEvent(stored, "获取机床程序", `${machineId} · ${oNumber}`, "已保存到统一程序库，待审批", "success"));
      }
    } else if (action === "selectProgram") {
      if (mode !== "demo") throw new Error("真实机床加工程序需要现场选择，网关未开放远程选择能力");
      const oNumber = normalizeONumber(text(input.oNumber, "程序号", 12));
      await mutateFleet(mode, (stored) => { assertNoActiveOperation(stored, machineId); selectDemoProgram(stored, machineId, oNumber); });
    } else if (action === "updateSetting") {
      const id = text(input.id, "设置 ID");
      const value = input.value; const reason = text(input.reason, "变更原因");
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("设置值必须是有效数字");
      if (reason.length < 4) throw new Error("变更原因至少需要 4 个字符");
      if (mode === "demo") await mutateFleet(mode, (stored) => {
        assertNoActiveOperation(stored, machineId);
        const current = stored.machines.find((item) => item.id === machineId)!;
        if (!["ready", "paused"].includes(current.status) || current.alarm) throw new Error("设备需要待机或暂停，且无报警");
        const setting = demoSettings(stored, machineId).find((item) => item.id === id);
        if (!setting || value < setting.minValue || value > setting.maxValue) throw new Error("设置不在白名单中或数值超出允许范围");
        stored.demoSettings[id] = String(value);
        addFleetEvent(stored, "修改白名单设置", `${machineId} · ${setting.label}`, `演示：${setting.value} → ${value} · ${reason}`, "warning");
      });
      else {
        const setting = await getSetting(id);
        if (!setting || setting.machine_id !== machineId || value < setting.min_value || value > setting.max_value) throw new Error("设置不在此设备白名单中或数值超出允许范围");
        const snapshot = await readMachineSnapshot(machine!.gateway_machine_id);
        if (!["ready", "paused"].includes(snapshot.status) || snapshot.alarm) throw new Error("设备需要待机或暂停，且无报警");
        const gatewayId = setting.id.startsWith(`${machineId}:`) ? setting.id.slice(machineId.length + 1) : setting.id;
        physicalWriteIssued = true;
        const result = await writeMachineSetting(machine!.gateway_machine_id, { id: gatewayId, value, reason });
        if (!result.verified || Number(result.value) !== value) throw new Error("写入后的回读值不一致，请现场核对");
        await updateSettingValue(setting, value, reason, actor);
        await mutateFleet(mode, (stored) => addFleetEvent(stored, "修改白名单设置", `${machineId} · ${setting.label}`, `${setting.value} → ${value} · ${reason}`, "warning"));
      }
    } else if (action === "syncMachine") {
      if (mode === "live") {
        const probeInput = { id: machine!.id, name: machine!.name, networkHost: machine!.network_host, focasPort: machine!.focas_port };
        const probe = await probeMachine(probeInput);
        await saveMachine({ ...probeInput, workshop: machine!.workshop }, probe, actor);
      }
      await mutateFleet(mode, (stored) => addFleetEvent(stored, "验证设备连接", machineId, mode === "demo" ? "演示设备信息已刷新；未连接实体机床" : "连接能力和设置白名单已同步", "success"));
    } else if (action === "removeMachine") {
      if (mode === "live") await removeMachine(machineId, actor);
      await mutateFleet(mode, (stored) => {
        assertNoActiveOperation(stored, machineId, maintenanceJobId);
        if (demo) { stored.machines = stored.machines.filter((item) => item.id !== machineId); stored.machinePrograms = stored.machinePrograms.filter((item) => item.machineId !== machineId); }
        addFleetEvent(stored, "移除设备", machineId, "设备已停用，历史执行记录保留", "warning");
      });
    }
    if (maintenanceJobId) await mutateFleet(mode, (stored) => finishMaintenance(stored, maintenanceJobId!, "succeeded", action === "updateSetting" ? "设置已写入，回读校验一致" : action === "removeMachine" ? "设备已停用，历史记录保留" : "设备连接与白名单已同步"));
    return { ok: true, programId };
  } catch (error) {
    const message = (error instanceof Error ? error.message : "设备操作失败") + (physicalWriteIssued ? "；写入结果需现场核对，不会自动重试" : "");
    if (mode && maintenanceJobId) await mutateFleet(mode, (stored) => finishMaintenance(stored, maintenanceJobId!, physicalWriteIssued ? "uncertain" : "failed", message)).catch(() => undefined);
    if (mode && action !== "readMachineProgram") await mutateFleet(mode, (stored) => addFleetEvent(stored, "设备操作失败", machineId || action, message, "danger")).catch(() => undefined);
    throw new Error(message);
  }
}

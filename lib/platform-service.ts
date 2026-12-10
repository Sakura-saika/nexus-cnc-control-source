import { env } from "cloudflare:workers";
import { addAudit, approveProgram, createProgram, getMachine, getProgram, getStoredControlData, saveMachine, saveProgram } from "@/db";
import { mutateFleet as mutateFleetState, readFleetState } from "@/db/fleet";
import { acknowledgeTask, addFleetEvent, cancelFleetJob, createFleetJob, type Command, type FleetMode, type FleetState, type FleetData } from "@/lib/fleet";
import { createDemoFleet } from "@/lib/fleet-demo";
import { probeMachine } from "@/lib/gateway";
import { readFleetData, readLiveFleet } from "@/lib/fleet-server";
import { wakeFleetRunner } from "@/lib/fleet-runner-client";
import { normalizeONumber, validateFanucProgram } from "@/lib/gcode";

import { trustedOperationContext, type OperationContext } from "./operation-context";
import { runOperation } from "./operation-request";
export { readMachineEngineering, executeMachineOperation } from "./machine-service";
function modeOf(value: unknown): FleetMode {
  if (value !== "demo" && value !== "live") throw new Error("必须明确指定演示或真实工作区");
  return value;
}
function text(value: unknown, label: string, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${label}不能为空，且不能超过 ${max} 字符`);
  return value.trim();
}
function idsOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 50 || value.some((id) => typeof id !== "string")) throw new Error("请选择 1–50 台设备");
  return [...new Set(value)] as string[];
}
function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error("版本或端口无效");
  return value;
}
export async function readPlatform(mode: FleetMode): Promise<FleetData> {
  modeOf(mode);
  const result = await readFleetData(mode);
  if (result.jobs.some((job) => job.tasks.some((task) => task.status === "queued" || task.status === "running"))) await wakeFleetRunner(mode);
  return result;
}

export async function executePlatform(input: Record<string, unknown>, context: OperationContext): Promise<FleetData> {
  const mode = modeOf(input.mode);
  return runOperation(mode, input, context, executePlatformAction, {
    taskCreation: input.action === "createJob",
    replay: async (result) => ({ ...await readPlatform(mode), ...(typeof result?.createdProgramId === "string" ? { createdProgramId: result.createdProgramId } : {}) }),
    ...(input.action === "createProgram" ? { receiptResult: (result: FleetData) => result.createdProgramId ? { createdProgramId: result.createdProgramId } : {} } : {}),
  });
}

async function executePlatformAction(input: Record<string, unknown>, context: OperationContext): Promise<FleetData> {
  const { actor } = trustedOperationContext(context);
  const mutateFleet = <T>(mode: FleetMode, change: (state: FleetState) => T) => mutateFleetState(mode, change, context);
  let mode: FleetMode | undefined;
  let action = "";
  let createdProgramId: string | undefined;
  try {
    mode = modeOf(input.mode); action = text(input.action, "操作名称", 40);
    if (action === "acknowledgeTask" && context.source !== "ui") throw new Error("执行结果必须由本地操作员现场核对，Agent/MCP 不可代为确认");
    if (action === "createJob") {
      const machines = idsOf(input.machineIds);
      if (mode === "live" && input.command !== "deploy") throw new Error("真实机床启动、暂停、复位尚未接入；请使用演示工作区验证流程");
      const live = mode === "live" ? await readLiveFleet() : null;
      const jobInput = { requestId: text(input.requestId, "请求标识", 80), command: input.command as Command, machineIds: machines, programId: typeof input.programId === "string" ? input.programId : undefined, expectedProgramVersion: input.expectedProgramVersion === undefined ? undefined : numberOf(input.expectedProgramVersion), reason: text(input.reason, "操作说明") };
      const currentMode = mode;
      await wakeFleetRunner(mode);
      await mutateFleet(mode, (state) => {
        if (live) { state.machines = live.machines; state.programs = live.programs; }
        createFleetJob(state, jobInput, currentMode, new Date().toISOString(), context);
        if (live) { state.machines = []; state.programs = []; }
      });
      await wakeFleetRunner(mode);
    } else if (action === "stepJob") {
      const jobId = text(input.jobId, "任务编号");
      if (!(await readFleetState(mode)).state.jobs.some((job) => job.id === jobId)) throw new Error("任务不存在");
      await wakeFleetRunner(mode);
    } else if (action === "cancelJob") {
      const jobId = text(input.jobId, "任务编号");
      await mutateFleet(mode, (state) => cancelFleetJob(state, jobId));
    } else if (action === "acknowledgeTask") {
      const jobId = text(input.jobId, "任务编号"); const machineId = text(input.machineId, "设备编号"); const note = text(input.note, "核对说明");
      await mutateFleet(mode, (state) => acknowledgeTask(state, jobId, machineId, note));
    } else if (action === "groupMachines") {
      const ids = idsOf(input.machineIds); const group = text(input.group, "分组名称", 40);
      if (mode === "live") {
        for (const id of ids) if (!await getMachine(id)) throw new Error(`设备 ${id} 不存在`);
        await (env.DB as D1Database).batch(ids.map((id) => (env.DB as D1Database).prepare("UPDATE machines SET workshop = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND enabled = 1").bind(group, id)));
        await addAudit({ action: "设备分组", target: ids.join(", "), detail: group, actor, severity: "info" });
      }
      const currentMode = mode;
      await mutateFleet(mode, (state) => {
        if (currentMode === "demo") for (const id of ids) { const machine = state.machines.find((item) => item.id === id); if (!machine) throw new Error(`设备 ${id} 不存在`); machine.group = group; }
        if (!state.groups.includes(group)) state.groups.push(group);
        addFleetEvent(state, "设备分组", `${ids.length} 台设备`, `移至 ${group}`);
      });
    } else if (action === "createGroup") {
      const group = text(input.group, "分组名称", 40);
      await mutateFleet(mode, (state) => { if (state.groups.includes(group)) throw new Error("分组已存在"); state.groups.push(group); addFleetEvent(state, "新建分组", group, "产线分组已创建"); });
    } else if (action === "setDemoMode") {
      if (mode !== "demo") throw new Error("真实机床模式需要现场切换");
      const ids = idsOf(input.machineIds); const machineMode = text(input.machineMode, "机床模式");
      if (!["EDIT", "AUTO"].includes(machineMode)) throw new Error("不支持的机床模式");
      await mutateFleet(mode, (state) => {
        for (const id of ids) { const machine = state.machines.find((item) => item.id === id); if (!machine || !["ready", "paused"].includes(machine.status)) throw new Error(`${id} 需要待机或暂停才能切换模式`); machine.mode = machineMode; }
        addFleetEvent(state, "演示模式切换", ids.join(", "), machineMode);
      });
    } else if (action === "saveProgram" || action === "approveProgram" || action === "createProgram") {
      const id = action !== "createProgram" ? text(input.id, "程序 ID") : "";
      const expectedVersion = action !== "createProgram" ? numberOf(input.expectedVersion) : 1;
      if (action === "approveProgram") {
        if (mode === "live") { const program = await getProgram(id); if (!program || program.version !== expectedVersion) throw new Error("程序版本已变化，请刷新后再批准"); await approveProgram(id, actor, expectedVersion); }
        else await mutateFleet(mode, (state) => {
          const program = state.programs.find((item) => item.id === id);
          if (!program || program.version !== expectedVersion) throw new Error("程序版本已变化，请刷新后再批准");
          const error = validateFanucProgram(program.content, program.oNumber).find((item) => item.severity === "error");
          if (error) throw new Error(error.message);
          program.status = "approved"; addFleetEvent(state, "批准程序", program.oNumber, `版本 v${program.version}`, "success");
        });
      } else {
        const content = text(input.content, "程序内容", 1_048_576).replace(/\r\n?/g, "\n");
        if (mode === "live") {
          if (action === "saveProgram") await saveProgram({ id, content, expectedVersion, message: typeof input.message === "string" ? text(input.message, "版本说明", 160) : "统一工作台保存" }, actor);
          else createdProgramId = await createProgram({ oNumber: text(input.oNumber, "程序号", 12), name: text(input.name, "程序名称", 80), category: typeof input.category === "string" ? text(input.category, "程序分类", 80) : "平台程序", machineModel: typeof input.machineModel === "string" ? text(input.machineModel, "适用控制器", 80) : "FANUC", content, ...(input.machineId === undefined ? {} : { machineId: text(input.machineId, "适用设备") }) }, actor);
        } else createdProgramId = await mutateFleet(mode, (state) => {
          if (action === "saveProgram") {
            const program = state.programs.find((item) => item.id === id);
            if (!program || program.version !== expectedVersion) throw new Error("程序版本冲突，请刷新后再保存");
            program.content = content; program.version++; program.status = "draft"; program.updatedAt = new Date().toISOString();
            addFleetEvent(state, "保存程序", program.oNumber, `版本 v${program.version}`);
          } else {
            const oNumber = normalizeONumber(text(input.oNumber, "程序号", 12));
            const machineId = input.machineId === undefined ? undefined : text(input.machineId, "适用设备");
            if (machineId && !state.machines.some(machine => machine.id === machineId)) throw new Error("适用设备不存在");
            const programId = crypto.randomUUID();
            state.programs.unshift({ id: programId, oNumber, name: text(input.name, "程序名称", 80), category: "平台程序", content, version: 1, status: "draft", updatedAt: new Date().toISOString(), ...(machineId ? { machineId } : {}) });
            addFleetEvent(state, "新建程序", oNumber, "草稿版本 v1");
            return programId;
          }
        });
      }
    } else if (action === "addMachine") {
      const id = text(input.id, "设备编号", 32).toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(id)) throw new Error("设备编号需为 2–32 位字母、数字、下划线或连字符");
      const name = text(input.name, "设备名称", 80); const group = text(input.group, "产线分组", 40);
      const host = text(input.host, "设备地址", 200); const port = numberOf(input.port);
      if (!/^[a-zA-Z0-9._:-]+$/.test(host) || port > 65535) throw new Error("设备地址或端口无效");
      if (mode === "live") {
        if (await getMachine(id)) throw new Error("设备编号已存在");
        const probe = await probeMachine({ id, name, networkHost: host, focasPort: port });
        const stored = await getStoredControlData();
        if (stored.machines.some((machine) => machine.gateway_machine_id === probe.gatewayMachineId)) throw new Error("这台网关设备已登记");
        await saveMachine({ id, name, workshop: group, networkHost: host, focasPort: port }, probe, actor, true);
      } else await mutateFleet(mode, (state) => {
        if (state.machines.some((item) => item.id === id || (item.host === host && item.port === port))) throw new Error("设备编号或地址已存在");
        state.machines.push({ ...createDemoFleet().machines[2], id, name, group, host, port, gatewayId: `demo-${id}`, status: "ready", program: null, parts: 0, progress: null });
        if (!state.groups.includes(group)) state.groups.push(group);
        addFleetEvent(state, "添加演示设备", id, name, "success");
      });
    } else if (action === "resetDemo") {
      if (mode !== "demo") throw new Error("仅可重置演示工作区");
      await mutateFleet(mode, (state) => {
        const receipts = state.operationRequests; const material = state.material;
        if (material) {
          for (const recipe of material.recipes) recipe.enabled = false;
          for (const dispatch of material.dispatches) if (["awaiting_approval", "queued", "running", "uncertain"].includes(dispatch.status)) {
            dispatch.status = "cancelled"; dispatch.message = "演示工作区已重置，收据保留且不会重放"; dispatch.finishedAt = new Date().toISOString();
          }
        }
        Object.assign(state, createDemoFleet()); state.operationRequests = receipts; state.material = material;
        addFleetEvent(state, "重置演示工作区", "演示设备", "已恢复初始演示场景，物料方案已停用", "warning");
      });
    } else throw new Error("未知操作");
    if (mode === "live" && ["approveProgram", "saveProgram", "createProgram", "addMachine"].includes(action)) {
      const labels: Record<string, string> = { approveProgram: "批准程序", saveProgram: "保存程序", createProgram: "新建程序", addMachine: "登记设备" };
      await mutateFleet(mode, (state) => addFleetEvent(state, labels[action], String(input.id ?? input.oNumber ?? "平台程序"), "操作已完成，详细版本与验证记录见关联审计", "success"));
    }
    return { ...await readFleetData(mode), ...(createdProgramId ? { createdProgramId } : {}) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "操作失败";
    if (mode) await mutateFleet(mode, (state) => addFleetEvent(state, "操作失败", action || "请求", message, "danger")).catch(() => undefined);
    throw new Error(message);
  }
}

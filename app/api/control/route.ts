import {
  getMachine,
  getProgram,
  getSetting,
  getStoredControlData,
  type MachineRecord,
} from "@/db";
import {
  GatewayError,
  gatewayState,
  listMachinePrograms,
  probeMachine,
  readMachineAlarms,
  readMachineCapabilityValidation,
  readMachineMacros,
  readMachineSnapshot,
  type MachineSnapshot,
  type ProbeRequest,
} from "@/lib/gateway";
import { focasCapabilityModules, focasSdkInventory } from "@/lib/focas-capabilities";
import { executePlatform, executeMachineOperation } from "@/lib/platform-service";
import { LOCAL_UI_CONTEXT } from "@/lib/operation-context";
import { readFleetState } from "@/db/fleet";

export const dynamic = "force-dynamic";

function offlineSnapshot(message: string): MachineSnapshot {
  return {
    status: "offline",
    mode: "—",
    program: null,
    sequence: null,
    progress: null,
    spindle: null,
    feed: null,
    positions: {},
    parts: null,
    alarm: null,
    capturedAt: new Date().toISOString(),
    latencyMs: null,
    connectionError: message,
  };
}

async function controlData() {
  const stored = await getStoredControlData();
  const state = gatewayState();
  const machines = await Promise.all(stored.machines.map(async (machine) => {
    if (!state.configured) {
      return { ...machine, snapshot: offlineSnapshot("边缘网关尚未配置") };
    }
    try {
      const snapshot = await readMachineSnapshot(machine.gateway_machine_id);
      return { ...machine, snapshot };
    } catch (error) {
      return {
        ...machine,
        snapshot: offlineSnapshot(error instanceof Error ? error.message : "无法读取机床状态"),
      };
    }
  }));
  return {
    ...stored,
    machines,
    gateway: { configured: state.configured, polledAt: new Date().toISOString() },
  };
}

export async function GET() {
  try {
    return Response.json(await controlData(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "读取控制数据失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const payload = await request.json() as Record<string, unknown>;
    const action = String(payload.action ?? "");

    if (action === "probeMachine") {
      const input = machineInput(payload);
      return Response.json({ probe: await probeMachine(input) });
    }

    if (action === "readSdkCapabilities") {
      const machineId = String(payload.machineId ?? "").trim();
      const validation = machineId
        ? await requiredMachine(machineId).then((machine) => readMachineCapabilityValidation(machine.gateway_machine_id))
        : null;
      return Response.json({ machineData: { kind: "capabilities", inventory: focasSdkInventory, modules: focasCapabilityModules, machineId: machineId || null, validation } });
    }

    if (action === "readMachineAlarms") {
      const machine = await requiredMachine(payload.machineId);
      return Response.json({ machineData: { kind: "alarms", machineId: machine.id, ...await readMachineAlarms(machine.gateway_machine_id) } });
    }

    if (action === "listMachinePrograms") {
      const machine = await requiredMachine(payload.machineId);
      return Response.json({ machineData: { kind: "programs", machineId: machine.id, ...await listMachinePrograms(machine.gateway_machine_id) } });
    }

    if (action === "readMachineMacros") {
      const machine = await requiredMachine(payload.machineId);
      const from = requiredNumber(payload.from, "宏变量起始编号");
      const count = requiredNumber(payload.count, "宏变量数量");
      if (!Number.isInteger(from) || !Number.isInteger(count) || from < 1 || from > 9999 || count < 1 || count > 100 || from + count - 1 > 9999) {
        throw new Error("宏变量范围无效，单次最多读取 100 个");
      }
      return Response.json({ machineData: { kind: "macros", machineId: machine.id, ...await readMachineMacros(machine.gateway_machine_id, from, count) } });
    }

    // Compatibility entry points delegate every equipment mutation to the same
    // durable claims and queue as the unified workspace.
    if (["syncMachine", "removeMachine", "pullProgram", "updateSetting"].includes(action)) {
      const setting = action === "updateSetting" ? await getSetting(requiredText(payload.id, "设置 ID")) : null;
      if (action === "updateSetting" && !setting) throw new Error("设置项不存在或已不在网关白名单中");
      const result = await executeMachineOperation({ ...payload, mode: "live", machineId: setting?.machine_id ?? payload.machineId, ...(action === "updateSetting" ? { value: requiredNumber(payload.value, "新值") } : {}) }, LOCAL_UI_CONTEXT);
      return Response.json({ ...await controlData(), ...(result.programId ? { programId: result.programId } : {}) }, { headers: { "cache-control": "no-store" } });
    }
    if (action === "deployProgram") {
      const program = await requiredProgram(payload.id);
      const requestId = typeof payload.requestId === "string" ? payload.requestId : crypto.randomUUID();
      const previous = (await readFleetState("live")).state.jobs.find((job) => job.requestId === requestId && (job.source ?? "ui") === LOCAL_UI_CONTEXT.source && (job.clientId ?? "local-ui") === LOCAL_UI_CONTEXT.clientId);
      const result = await executePlatform({ mode: "live", action: "createJob", command: "deploy", requestId, machineIds: [requiredText(payload.machineId, "设备编号")], programId: program.id, expectedProgramVersion: payload.expectedVersion ?? previous?.program?.version ?? program.version, reason: "兼容接口提交程序下发" }, LOCAL_UI_CONTEXT);
      const job = result.jobs.find((item) => item.requestId === requestId);
      return Response.json({ ...await controlData(), jobId: job?.id, queued: true, message: "下发已提交至统一任务中心；请查询逐台执行结果" }, { headers: { "cache-control": "no-store" } });
    }
    if (action === "addMachine") {
      const input = machineInput(payload);
      await executePlatform({ mode: "live", action: "addMachine", id: input.id, name: input.name, host: input.networkHost, port: input.focasPort, group: requiredText(payload.workshop, "车间") }, LOCAL_UI_CONTEXT);
    } else if (["createProgram", "saveProgram", "approveProgram"].includes(action)) {
      const expectedVersion = action === "approveProgram" && payload.expectedVersion === undefined
        ? (await requiredProgram(payload.id)).version : payload.expectedVersion;
      const result = await executePlatform({ ...payload, mode: "live", expectedVersion }, LOCAL_UI_CONTEXT);
      return Response.json({ ...await controlData(), ...(result.createdProgramId ? { createdProgramId: result.createdProgramId } : {}) }, { headers: { "cache-control": "no-store" } });
    } else {
      throw new Error("未知操作");
    }

    return Response.json(await controlData(), { headers: { "cache-control": "no-store" } });
  } catch (error) {
    const status = error instanceof GatewayError
      ? (error.status === 401 ? 502 : error.status)
      : 400;
    return Response.json(
      { error: error instanceof Error ? error.message : "操作失败" },
      { status: status >= 400 && status < 600 ? status : 502 },
    );
  }
}

function machineInput(payload: Record<string, unknown>): ProbeRequest {
  const port = requiredNumber(payload.focasPort, "FOCAS 端口");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("FOCAS 端口无效");
  const networkHost = requiredText(payload.networkHost, "机床地址");
  if (!/^[a-zA-Z0-9._:-]+$/.test(networkHost)) throw new Error("机床地址格式无效");
  return {
    id: requiredText(payload.id, "设备编号").toUpperCase(),
    name: requiredText(payload.name, "设备名称"),
    networkHost,
    focasPort: port,
  };
}

function requiredText(value: unknown, label: string) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${label}不能为空`);
  if (text.length > 4096 && label !== "程序内容") throw new Error(`${label}过长`);
  return text;
}

function requiredNumber(value: unknown, label: string) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label}必须是有效数字`);
  return number;
}

async function requiredMachine(value: unknown): Promise<MachineRecord> {
  const machine = await getMachine(requiredText(value, "设备编号"));
  if (!machine) throw new Error("设备不存在或已停用");
  return machine;
}

async function requiredProgram(value: unknown) {
  const program = await getProgram(requiredText(value, "程序 ID"));
  if (!program) throw new Error("程序不存在");
  return program;
}

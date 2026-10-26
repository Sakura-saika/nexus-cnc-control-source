import { emptyFleet, type FleetState, type FleetMachine, type MachineStatus } from "./fleet";

export function createDemoFleet(now = new Date().toISOString()): FleetState {
  const state = emptyFleet();
  state.groups = ["A 线 · 精密加工", "B 线 · 车削加工", "C 线 · 柔性单元"];
  const names = ["立式加工中心 01", "立式加工中心 02", "立式加工中心 03", "立式加工中心 04", "数控车床 01", "数控车床 02", "车铣复合中心", "数控车床 03", "五轴加工中心 01", "五轴加工中心 02", "卧式加工中心", "柔性加工单元"];
  const statuses: MachineStatus[] = ["running", "running", "ready", "alarm", "running", "ready", "paused", "running", "ready", "running", "offline", "ready"];
  state.machines = names.map((name, index): FleetMachine => {
    const status = statuses[index];
    return {
      id: `CNC-${String(index + 1).padStart(3, "0")}`, name, group: state.groups[Math.floor(index / 4)],
      controller: index < 4 ? "FANUC 0i-MF" : index < 8 ? "FANUC 0i-TF" : "FANUC 31i-B5",
      host: `192.168.10.${101 + index}`, port: 8193, gatewayId: `demo-${index + 1}`,
      status, mode: status === "offline" ? "—" : [2, 5, 8].includes(index) ? "EDIT" : "AUTO",
      program: status === "offline" ? null : `O${[1001, 2001, 3001][Math.floor(index / 4)]}`,
      spindle: status === "offline" ? null : status === "running" ? 3200 + index * 200 : 0,
      feed: status === "offline" ? null : status === "running" ? 800 + index * 50 : 0,
      positions: status === "offline" ? {} : { X: 125.4 + index * 2, Y: -42.65, Z: 18.2 },
      parts: status === "offline" ? null : 64 + index * 7,
      progress: status === "running" ? 32 + index * 5 : null,
      alarm: status === "alarm" ? "SV0401 · X 轴伺服准备未完成（演示）" : null,
      latency: status === "offline" ? null : 12 + index, capturedAt: now,
      programWrite: true, allowedPrograms: [1001, 2001, 3001, 7777], control: true,
    };
  });
  state.programs = [
    { id: "demo-p1", oNumber: "O1001", name: "阀体 · 精铣加工", category: "精密加工", version: 3, status: "approved" as const },
    { id: "demo-p2", oNumber: "O2001", name: "传动轴 · 外圆精车", category: "车削加工", version: 2, status: "approved" as const },
    { id: "demo-p3", oNumber: "O3001", name: "支架 · 五轴轮廓", category: "柔性加工", version: 1, status: "draft" as const },
  ].map((program) => ({ ...program, updatedAt: now, content: `%\n${program.oNumber} (DEMO ONLY - NOT FOR MACHINING)\nN10 G90 G17 G21\nN20 G40 G49 G80\nN30 G54\nN40 G00 X0 Y0\nN50 G00 Z50.\nN60 M05\nN70 M30\n%` }));
  state.machinePrograms = state.machines.flatMap((machine, index) => {
    const program = state.programs[Math.floor(index / 4)];
    return [{ machineId: machine.id, oNumber: program.oNumber, name: program.name, content: program.content, version: program.version, programId: program.id, modifiedAt: now }];
  });
  state.events = [{ id: "demo-init", at: now, action: "演示工作区就绪", target: "12 台虚拟设备", detail: "固定示例数据；全部操作仅保存在演示工作区，不连接实体机床。", level: "info" }];
  return state;
}

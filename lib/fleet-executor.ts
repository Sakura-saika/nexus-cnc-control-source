import { getMachine, getProgram, markProgramDeployed } from "@/db";
import { mutateFleet, readFleetState } from "@/db/fleet";
import { addFleetEvent, claimTask, commandLabels, executeDemoTask, expireClaims, recordDeployment, type FleetMode, type TaskStatus } from "./fleet";
import { deployMachineProgram, readMachineProgram, readMachineSnapshot, type GatewayCapabilities } from "./gateway";
import { programSha256 } from "./gcode";
import { operationContextForRecord } from "./operation-context";

export async function runLiveTask(jobId: string) {
  const claimed = await mutateFleet("live", (state) => {
    const task = claimTask(state, jobId);
    return task ? { task: { ...task }, job: structuredClone(state.jobs.find((job) => job.id === jobId)!) } : null;
  });
  if (!claimed) return;
  const { task, job } = claimed;
  let status: TaskStatus = "failed";
  let message = "";
  let writeIssued = false;
  try {
    if (job.command !== "deploy") throw new Error("现场网关未开放执行控制");
    const machine = await getMachine(task.machineId);
    if (!machine || !job.program) throw new Error("设备或程序不存在");
    const program = await getProgram(job.program.id);
    if (!program || program.version !== job.program.version || !["approved", "deployed"].includes(program.status) || await programSha256(program.content) !== await programSha256(job.program.content)) throw new Error("程序版本或批准状态已变化，请重新创建任务");
    const capabilities = JSON.parse(machine.capabilities_json) as GatewayCapabilities;
    if (!capabilities.programWrite || !capabilities.allowedProgramNumbers?.includes(Number(job.program.oNumber.slice(1)))) throw new Error("程序不在设备写入白名单");
    const snapshot = await readMachineSnapshot(machine.gateway_machine_id);
    if (!["ready", "paused"].includes(snapshot.status) || snapshot.mode !== "EDIT" || snapshot.alarm) throw new Error("设备需要 EDIT 模式、停止且无报警");
    const hash = await programSha256(job.program.content);
    writeIssued = true;
    const result = await deployMachineProgram(machine.gateway_machine_id, { oNumber: job.program.oNumber, content: job.program.content, sha256: hash });
    if (!result.accepted) throw new Error("网关未接受下发");
    const readback = await readMachineProgram(machine.gateway_machine_id, job.program.oNumber);
    if (await programSha256(readback.content) !== hash) throw new Error("回读内容与任务中的程序版本不一致");
    await markProgramDeployed(program, machine, hash, operationContextForRecord(job).actor);
    status = "succeeded";
    message = `${program.o_number} v${program.version} 已下发，SHA-256 回读一致；未选择或启动程序`;
  } catch (error) {
    status = writeIssued ? "uncertain" : "failed";
    message = (error instanceof Error ? error.message : "执行失败") + (writeIssued ? "；请现场核对，不会自动重试" : "");
  }
  await mutateFleet("live", (state) => {
    const storedTask = state.jobs.find((item) => item.id === jobId)?.tasks.find((item) => item.machineId === task.machineId);
    if (storedTask?.status !== "running") return;
    const now = new Date().toISOString();
    storedTask.status = status; storedTask.message = message; storedTask.finishedAt = now;
    if (status === "succeeded") recordDeployment(state, job, task.machineId, now);
    addFleetEvent(state, commandLabels[job.command], task.machineId, message, status === "succeeded" ? "success" : "danger", now, operationContextForRecord(job));
  });
}

// One durable alarm advances one target. Claims and their outcomes are persisted
// before/after physical I/O; a crash leaves a claim for explicit reconciliation.
export async function advanceFleetQueue(mode: FleetMode): Promise<boolean> {
  await mutateFleet(mode, (state) => expireClaims(state));
  const { state } = await readFleetState(mode);
  const job = [...state.jobs].reverse().find((item) => item.tasks.some((task) => task.status === "queued"));
  if (job) {
    if (mode === "demo") await mutateFleet(mode, (stored) => executeDemoTask(stored, job.id));
    else await runLiveTask(job.id);
  }
  const latest = (await readFleetState(mode)).state;
  return latest.jobs.some((item) => item.tasks.some((task) => task.status === "queued" || task.status === "running"));
}

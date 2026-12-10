import { getMachine, getProgram } from "@/db";
import { readFleetState } from "@/db/fleet";
import { validateFanucProgram } from "./gcode";
import { validateMachineProgramText, type ProgramTextValidation } from "./gateway";

export async function checkProgramText(input: Record<string, unknown>) {
  const { mode, machineId, programId, expectedVersion } = input;
  if ((mode !== "demo" && mode !== "live") || typeof machineId !== "string" || !machineId || typeof programId !== "string" || !programId || typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new Error("必须指定工作区、机床、平台程序 ID 和当前版本");
  if (Object.keys(input).some(key => !["mode", "machineId", "programId", "expectedVersion"].includes(key))) throw new Error("字符预检只接受程序与设备标识，不接受正文或配置覆盖");
  const demo = mode === "demo" ? (await readFleetState("demo")).state : null;
  const machine = demo ? demo.machines.find(item => item.id === machineId) : await getMachine(machineId);
  const stored = mode === "live" ? await getProgram(programId) : null;
  const program = stored ? { id: stored.id, oNumber: stored.o_number, content: stored.content, version: stored.version, machineId: stored.machine_id } : demo?.programs.find(item => item.id === programId);
  if (!machine || !program) throw new Error("设备或程序不存在");
  if (program.version !== expectedVersion) throw new Error("程序版本已变化，请刷新后重新核对");
  if (program.machineId && program.machineId !== machineId) throw new Error("程序适用机床与预检目标不一致");
  const error = validateFanucProgram(program.content, program.oNumber).find(item => item.severity === "error");
  if (error) throw new Error(`第 ${error.line} 行：${error.message}`);
  const validation: ProgramTextValidation = demo ? { ok: true, encodedBytes: new TextEncoder().encode(program.content).byteLength, textProfile: { codePage: 65001, encodingName: "utf-8", nonAsciiCommentsConfirmed: true, maxCommentBytes: 0, maxLineBytes: 0, profileId: "0".repeat(64), validationVersion: 1 } }
    : await validateMachineProgramText((machine as { gateway_machine_id: string }).gateway_machine_id, { oNumber: program.oNumber, content: program.content });
  return { ok: true, mode, machineId, programId, version: program.version, validation, message: demo ? "演示字符检查通过；不代表实体机床支持中文" : "字符检查通过；不代表刀路或加工条件已验证" };
}

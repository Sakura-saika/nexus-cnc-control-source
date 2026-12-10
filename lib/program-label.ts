import type { FleetProgram } from "./fleet";

// O numbers are controller addresses, not globally unique library identities.
export function programLabel(program: FleetProgram) {
  return `${program.oNumber} · ${program.name} · ${program.machineId ?? "未限定设备"} · v${program.version} · #${program.id.slice(0, 8)}`;
}

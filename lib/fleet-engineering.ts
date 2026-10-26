import type { FleetMode } from "./fleet";
import type { GatewayCapabilities, GatewayCapabilityCheck, MachineAlarm, MachineMacro, MachineProgramEntry } from "./gateway";

export type FleetSetting = { id: string; label: string; groupName: string; value: string; unit: string; minValue: number; maxValue: number };
export type MachineEngineeringData = {
  mode: FleetMode;
  machineId: string;
  programs: MachineProgramEntry[];
  alarms: MachineAlarm[];
  macros: MachineMacro[];
  settings: FleetSetting[];
  capabilities: Partial<GatewayCapabilities>;
  checks: GatewayCapabilityCheck[];
  errors: Record<string, string>;
  capturedAt: string;
};

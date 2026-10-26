import { executeMachineOperation, executePlatform, readMachineEngineering, readPlatform } from "./platform-service";
import type { PlatformToolServices } from "./mcp-tools";

export const mcpPlatformServices: PlatformToolServices = { executeMachineOperation, executePlatform, readMachineEngineering, readPlatform };

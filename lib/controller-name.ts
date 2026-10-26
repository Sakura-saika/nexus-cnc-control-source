const UNIDENTIFIED_PLACEHOLDER = "待识别";

export type FocasControllerInfo = {
  controllerType?: string | null;
  machineType?: string | null;
  additionalInfo?: number | null;
};

// cnc_sysinfo.series 是系统软件系列码（例如 D4G3），不能据此推断型号。
// cnc_type 指定控制器系列；addinfo 的 bit 1 标记 i 系列，高字节标记 Model。
// https://www.inventcom.net/fanuc-focas-library/misc/cnc_sysinfo
export function resolveControllerName(
  controller: string | undefined | null,
  info: FocasControllerInfo = {},
): string {
  const configured = (controller ?? "").trim();
  if (configured && configured !== UNIDENTIFIED_PLACEHOLDER) return configured;

  const type = info.controllerType?.trim();
  const flags = Number.isInteger(info.additionalInfo) ? info.additionalInfo! & 0xffff : 0;
  let family: string;
  if (type === "0") family = "0i";
  else if (type && ["30", "31", "32", "35"].includes(type)) family = `${type}i`;
  else if (type && ["15", "16", "18", "21"].includes(type)) {
    family = `${type}${flags & 2 ? "i" : ""}`;
  } else {
    const special: Record<string, string> = {
      PD: "Power Mate i-D",
      PH: "Power Mate i-H",
      PM: "Power Motion i",
    };
    return type && special[type] ? `FANUC ${special[type]}` : UNIDENTIFIED_PLACEHOLDER;
  }

  const models: Record<number, string> = { 1: "A", 2: "B", 3: "C", 4: "D", 6: "F" };
  const model = models[flags >>> 8];
  if (!model) return `FANUC ${family}`;
  const machineType = info.machineType?.trim();
  const machining = type === "0" && (machineType === "M" || machineType === "T") ? machineType : "";
  return `FANUC ${family}-${machining}${model}`;
}

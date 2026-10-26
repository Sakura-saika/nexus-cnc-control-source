export type FocasCapabilityStatus = "verified" | "implemented-locked" | "available-unverified" | "unavailable" | "restricted";

export type FocasCapabilityModule = {
  id: string;
  name: string;
  scope: string;
  status: FocasCapabilityStatus;
  access: "read" | "controlled-write" | "restricted-control";
  representativeFunctions: string[];
};

export const focasSdkInventory = {
  dll: "Fwlib32.dll 7.8.0.2 / PE32",
  totalExports: 1923,
  namespaces: [
    { name: "CNC", prefix: "cnc_*", count: 1434 },
    { name: "PMC", prefix: "pmc_*", count: 287 },
    { name: "Ethernet", prefix: "eth_*", count: 81 },
    { name: "Data Server", prefix: "ds_*", count: 46 },
    { name: "其他兼容组件", prefix: "other", count: 75 },
  ],
} as const;

export const focasCapabilityModules: FocasCapabilityModule[] = [
  { id: "status", name: "运行状态与坐标", scope: "模式、运行/保持/报警、程序号、顺序号、XYZ、主轴和进给", status: "verified", access: "read", representativeFunctions: ["cnc_statinfo", "cnc_rdposition", "cnc_acts", "cnc_actf"] },
  { id: "alarms", name: "报警与消息", scope: "当前报警明细、报警类型、轴号和控制器消息", status: "verified", access: "read", representativeFunctions: ["cnc_alarm2", "cnc_rdalmmsg"] },
  { id: "program-read", name: "程序目录与读取", scope: "程序目录、注释、大小、时间、分块读取和内容校验", status: "verified", access: "read", representativeFunctions: ["cnc_rdprogdir3", "cnc_upstart4", "cnc_upload4", "cnc_upend4"] },
  { id: "program-write", name: "程序上传与管理", scope: "O7777 已完成白名单上传和回读哈希；删除、复制、重命名、DNC 未开放", status: "verified", access: "controlled-write", representativeFunctions: ["cnc_dwnstart4", "cnc_download4", "cnc_dwnend4", "cnc_upstart4"] },
  { id: "macro", name: "宏变量", scope: "宏变量范围读取；仅对白名单变量开放写入和回读", status: "verified", access: "controlled-write", representativeFunctions: ["cnc_rdmacro", "cnc_wrmacro", "cnc_rdmacror"] },
  { id: "offsets", name: "刀具与工件坐标", scope: "刀补 #1、刀补信息及 G54 的 X/Y/Z 读取已验证；写入未开放", status: "verified", access: "controlled-write", representativeFunctions: ["cnc_rdtofsinfo", "cnc_rdtofs", "cnc_rdzofsinfo", "cnc_rdzofs"] },
  { id: "parameters", name: "参数与设置", scope: "参数 #0 与设置 #0 的只读调用已验证；参数写入未开放", status: "verified", access: "controlled-write", representativeFunctions: ["cnc_rdparam", "cnc_rdset", "cnc_wrparam", "cnc_wrset"] },
  { id: "diagnostics", name: "诊断与伺服主轴", scope: "诊断 #0 读取已验证；主轴转速已由实时快照验证，波形类接口未开放", status: "verified", access: "read", representativeFunctions: ["cnc_diagnoss", "cnc_acts", "cnc_rdspdlname", "cnc_rdsoc_wave_start"] },
  { id: "history", name: "历史与维护", scope: "报警历史、操作历史和系统软件接口现场均返回 EW_FUNC (1)", status: "unavailable", access: "read", representativeFunctions: ["cnc_rdalmhisno3", "cnc_rdophisno3", "cnc_rdsyssoft2"] },
  { id: "pmc", name: "PMC 与 I/O", scope: "G/F/X/Y/R/D 各 0～15 字节的只读调用已验证；任何 PMC 写入仍禁止", status: "verified", access: "controlled-write", representativeFunctions: ["pmc_rdpmcrng", "pmc_wrpmcrng"] },
  { id: "data-server", name: "Data Server 与文件", scope: "新旧 Data Server 模式接口均返回 EW_VERSION (-7)，当前 CNC/SDK 组合不可用", status: "unavailable", access: "controlled-write", representativeFunctions: ["cnc_dtsvgetmode", "ds_rdmode", "cnc_dsread"] },
  { id: "machine-control", name: "机床执行控制", scope: "复位、DNC、3D 检查、仿真和部分运动控制入口", status: "restricted", access: "restricted-control", representativeFunctions: ["cnc_reset", "cnc_dncstart", "cnc_3dchk_mchn_stop", "cnc_msim_start"] },
];

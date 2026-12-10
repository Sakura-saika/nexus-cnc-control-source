"use client";

import { Activity, AlertTriangle, ArrowLeft, CheckCircle2, ChevronRight, Download, FileCode2, Loader2, Pause, Play, RefreshCw, RotateCcw, Settings2, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { commandBlocker, commandLabels, statusLabels, taskLabels, type Command, type FleetData, type FleetMachine } from "@/lib/fleet";
import type { MachineEngineeringData } from "@/lib/fleet-engineering";
import "./device-workspace.css";

type DeviceWorkspaceProps = {
  data: FleetData;
  machine: FleetMachine;
  request: (payload: Record<string, unknown>) => Promise<FleetData | null>;
  onCommand: (command: Command, machineId: string) => void;
  onClose: () => void;
  onProgramImported: (programId?: string) => void;
  onRefresh: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
};
type Section = "overview" | "programs" | "alarms" | "maintenance";
type RemoteProgram = { oNumber: string; name?: string; content: string };
type MutationResult = { ok: boolean; programId?: string; program?: RemoteProgram; error?: string };
const sections = [
  { id: "overview" as const, label: "概览", icon: Activity },
  { id: "programs" as const, label: "机床程序", icon: FileCode2 },
  { id: "alarms" as const, label: "报警", icon: AlertTriangle },
  { id: "maintenance" as const, label: "维护", icon: Settings2 },
];
const fmt = (value: number | null, suffix = "") => value === null ? "—" : `${value.toLocaleString("zh-CN")}${suffix}`;
const sameProgramNumber = (left: string | null | undefined, right: string | null | undefined) => !!left && !!right && Number(left.slice(1)) === Number(right.slice(1));
function time(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleTimeString("zh-CN", { hour12: false });
}

/** A context change remounts the workspace and cancels outstanding reads. */
export function DeviceWorkspace(props: DeviceWorkspaceProps) {
  return <DeviceWorkspaceContent key={`${props.data.mode}:${props.machine.id}`} {...props} />;
}

function DeviceWorkspaceContent({ data, machine, request, onCommand, onClose, onProgramImported, onRefresh, onBusyChange }: DeviceWorkspaceProps) {
  const [section, setSection] = useState<Section>("overview");
  const [details, setDetails] = useState<MachineEngineeringData | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [remote, setRemote] = useState<RemoteProgram | null>(null);
  const [importNumber, setImportNumber] = useState<string | null>(null);
  const [macroFrom, setMacroFrom] = useState(500);
  const [macroCount, setMacroCount] = useState(10);
  const [settingId, setSettingId] = useState<string | null>(null);
  const [settingValue, setSettingValue] = useState("");
  const [settingReason, setSettingReason] = useState("");
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const reads = useRef<AbortController | null>(null);
  const writes = useRef<AbortController | null>(null);
  const active = useRef(true);
  const busyCallback = useRef(onBusyChange);
  const tabPrefix = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = loading || pending !== null;
  const online = !["offline", "unknown"].includes(machine.status);
  const activeOperation = data.jobs.some((job) => job.tasks.some((task) => task.machineId === machine.id && ["queued", "running", "uncertain"].includes(task.status)));
  const maintenanceBlocker = !["ready", "paused"].includes(machine.status) || machine.alarm ? "设备需要待机或暂停，且无报警" : activeOperation ? "请先处理本台设备待执行或待核对的任务" : "";

  useEffect(() => { busyCallback.current = onBusyChange; }, [onBusyChange]);

  const load = useCallback(async (from = 500, count = 10) => {
    reads.current?.abort();
    const controller = new AbortController();
    reads.current = controller;
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ mode: data.mode, machineId: machine.id, macroFrom: String(from), macroCount: String(count) });
      const response = await fetch(`/api/fleet/machine?${query}`, { cache: "no-store", signal: controller.signal });
      const result = await response.json() as MachineEngineeringData & { error?: string };
      if (!response.ok) throw new Error(result.error || "读取设备详情失败");
      if (result.machineId !== machine.id || result.mode !== data.mode) throw new Error("设备上下文不匹配，请刷新后重试");
      if (active.current && !controller.signal.aborted) setDetails(result);
    } catch (reason) {
      if (active.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : "读取设备详情失败");
    } finally {
      if (active.current && !controller.signal.aborted) setLoading(false);
    }
  }, [data.mode, machine.id]);

  useEffect(() => {
    active.current = true;
    heading.current?.focus();
    const timer = window.setTimeout(() => void load(), 0);
    return () => { window.clearTimeout(timer); active.current = false; reads.current?.abort(); writes.current?.abort(); busyCallback.current?.(false); };
  }, [load]);

  const mutate = async (action: string, payload: Record<string, unknown> = {}): Promise<MutationResult | null> => {
    if (pending) return null;
    const controller = new AbortController();
    writes.current = controller;
    if (action !== "readMachineProgram") busyCallback.current?.(true);
    setPending(action);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/fleet/machine", {
        method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ ...payload, mode: data.mode, machineId: machine.id, action }),
      });
      const result = await response.json() as MutationResult;
      if (!response.ok) throw new Error(result.error || "操作未完成");
      return active.current && !controller.signal.aborted ? result : null;
    } catch (reason) {
      if (active.current && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : "操作未完成");
      return null;
    } finally {
      if (active.current && !controller.signal.aborted) { setPending(null); if (action !== "readMachineProgram") busyCallback.current?.(false); }
    }
  };

  const refresh = async () => { await Promise.all([load(macroFrom, macroCount), onRefresh()]); };
  const preview = async (oNumber: string) => {
    setRemote(null);
    const result = await mutate("readMachineProgram", { oNumber });
    if (result?.program) setRemote(result.program);
  };
  const importProgram = async () => {
    if (!importNumber) return;
    const result = await mutate("pullProgram", { oNumber: importNumber });
    if (result) {
      setImportNumber(null);
      await onRefresh();
      if (active.current) onProgramImported(result.programId);
    }
  };
  const setDemoMode = async (mode: string) => {
    setPending("setDemoMode");
    try {
      const result = request({ action: "setDemoMode", machineIds: [machine.id], machineMode: mode });
      busyCallback.current?.(true);
      await result;
    } finally { if (active.current) { setPending(null); busyCallback.current?.(false); } }
  };
  const selectProgram = async (oNumber: string) => {
    const result = await mutate("selectProgram", { oNumber });
    if (result) { setNotice(`已将 ${oNumber} 设为当前加工程序`); await refresh(); }
  };
  const saveSetting = async () => {
    const result = await mutate("updateSetting", { id: settingId, value: Number(settingValue), reason: settingReason.trim() });
    if (result) { setSettingId(null); setNotice("设置已写入并完成回读校验"); await refresh(); }
  };
  const sync = async () => {
    if (await mutate("syncMachine")) { setNotice("设备连接和能力已重新同步"); await refresh(); }
  };
  const remove = async () => {
    if (await mutate("removeMachine")) { await onRefresh(); if (active.current) onClose(); }
  };
  const keyboardTabs = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % sections.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + sections.length) % sections.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = sections.length - 1;
    else return;
    event.preventDefault();
    setSection(sections[next].id);
    document.getElementById(`${tabPrefix}-${sections[next].id}`)?.focus();
  };
  const activeSetting = details?.settings.find((setting) => setting.id === settingId);
  const recentTasks = data.jobs.flatMap((job) => job.tasks.filter((task) => task.machineId === machine.id).map((task) => ({ job, task }))).slice(0, 5);
  const sectionError = (key: string) => details?.errors[key] ? <p className="dw-inline-error" role="status"><AlertTriangle size={16} />{details.errors[key]}</p> : null;

  return <section className="dw-workspace" aria-label={`${machine.id} 设备详情`}>
    <div className="dw-context">
      <div className="dw-identity"><span className="dw-kicker">当前查看设备 · {data.mode === "demo" ? "演示" : "真实"}</span><h2 ref={heading} tabIndex={-1}>{machine.id}<span>{machine.name}</span></h2><p>{machine.group} <span>·</span> {machine.controller}</p></div>
      <div className="dw-context-actions"><span className={`dw-status ${machine.status}`}><i />{statusLabels[machine.status]}</span><button className="dw-button" onClick={() => void refresh()} disabled={busy}><RefreshCw size={16} className={loading ? "dw-spin" : ""} />刷新</button><button className="dw-button" onClick={onClose} disabled={pending !== null}><ArrowLeft size={16} />返回设备列表</button></div>
    </div>
    <div className="dw-tabs" role="tablist" aria-label="设备详情分类">{sections.map(({ id, label, icon: Icon }, index) => <button key={id} id={`${tabPrefix}-${id}`} role="tab" tabIndex={section === id ? 0 : -1} aria-selected={section === id} aria-controls={`${tabPrefix}-panel`} onKeyDown={(event) => keyboardTabs(event, index)} onClick={() => setSection(id)}><Icon size={16} />{label}{id === "alarms" && machine.alarm && <span className="dw-alarm-dot" />}</button>)}<span className="dw-updated">{loading ? "读取中…" : `更新于 ${time(details?.capturedAt ?? machine.capturedAt)}`}</span></div>
    {error && <div className="dw-message error" role="alert"><AlertTriangle size={17} /><span>{error}</span><button className="dw-button" disabled={busy} onClick={() => void refresh()}>重试</button></div>}
    {notice && <div className="dw-message success" role="status"><CheckCircle2 size={17} /><span>{notice}</span><button className="dw-icon" aria-label="关闭提示" onClick={() => setNotice("")}><X size={16} /></button></div>}
    {pending && <div className="dw-pending" role="status"><Loader2 size={16} className="dw-spin" />正在处理 {machine.id} 的请求…</div>}
    <div className="dw-body" id={`${tabPrefix}-panel`} role="tabpanel" aria-labelledby={`${tabPrefix}-${section}`} tabIndex={0}>
      {section === "overview" && <>
        {machine.alarm && <div className="dw-message error"><AlertTriangle size={18} /><span>{machine.alarm}</span><button className="dw-button" onClick={() => setSection("alarms")}>查看报警</button></div>}
        <div className="dw-overview-grid">
          <div className="dw-card"><div className="dw-card-heading"><h3>运行状态</h3><span>{machine.mode} 模式</span></div><dl className="dw-values"><div><dt>当前加工程序</dt><dd>{machine.program || "未选择"}</dd></div><div><dt>主轴转速</dt><dd>{fmt(machine.spindle)}<small>r/min</small></dd></div><div><dt>进给速度</dt><dd>{fmt(machine.feed)}<small>mm/min</small></dd></div><div><dt>累计产量</dt><dd>{fmt(machine.parts)}<small>件</small></dd></div></dl><div className="dw-coordinate-heading">轴坐标 <span>mm</span></div><div className="dw-coordinates">{Object.entries(machine.positions).length ? Object.entries(machine.positions).map(([axis, value]) => <div key={axis}><span>{axis}</span><strong>{value === null ? "—" : value.toFixed(3)}</strong></div>) : <p className="dw-muted">尚无坐标数据</p>}</div></div>
          <div className="dw-card"><div className="dw-card-heading"><h3>设备操作</h3><span>仅作用于 {machine.id}</span></div><div className="dw-control-list">{(["start", "pause", "reset"] as const).map((command) => { const blocker = commandBlocker(machine, command, undefined, data.mode); const Icon = command === "start" ? Play : command === "pause" ? Pause : RotateCcw; return <div key={command}><button className={`dw-button ${command === "start" ? "primary" : ""}`} disabled={busy || Boolean(blocker)} onClick={() => onCommand(command, machine.id)}><Icon size={16} />{commandLabels[command]}{command === "pause" ? "加工" : ""}</button><span>{blocker || (command === "start" ? `启动 ${machine.program}` : command === "pause" ? "保持当前加工进度" : "清除演示报警并恢复待机")}</span></div>; })}</div>{data.mode === "demo" && <label className="dw-demo-mode">演示模式切换<select aria-label={`${machine.id} 演示工作模式`} disabled={busy || !["ready", "paused"].includes(machine.status)} value={machine.mode === "—" ? "AUTO" : machine.mode} onChange={(event) => void setDemoMode(event.target.value)}><option value="AUTO">AUTO · 自动</option><option value="EDIT">EDIT · 编辑</option></select></label>}<p className="dw-caption">{data.mode === "demo" ? "操作改变虚拟设备状态，用于验证软件流程。" : "现场执行控制尚未开放；已配置白名单的程序下发可在程序库中发起。"}</p></div>
        </div>
        <div className="dw-card"><div className="dw-card-heading"><h3>本台设备最近任务</h3><span>最多显示 5 项</span></div>{recentTasks.length ? <div className="dw-table-wrap"><table className="dw-table"><thead><tr><th>操作 / 程序版本</th><th>时间</th><th>状态</th><th>结果</th></tr></thead><tbody>{recentTasks.map(({ job, task }) => <tr key={`${job.id}:${task.machineId}`}><td><strong>{commandLabels[job.command]}</strong>{job.program && <small>{job.program.oNumber} v{job.program.version}</small>}</td><td>{time(job.createdAt)}</td><td><span className={`dw-task-status ${task.status}`}>{taskLabels[task.status]}</span></td><td>{task.message}</td></tr>)}</tbody></table></div> : <Empty text="这台设备还没有操作任务" />}</div>
      </>}
      {section === "programs" && <>
        <div className="dw-section-heading"><div><h3>机床内存中的程序</h3><p>获取到平台程序库后，可编辑、审批并选择设备下发。</p></div><span>{details?.programs.length ?? "—"} 个程序</span></div>
        {sectionError("programs")}
        {!details && loading ? <Empty text="正在读取机床程序目录…" /> : !details?.programs.length ? <Empty text={details?.errors.programs ? "程序目录未读取成功" : "机床内存中暂无程序"} /> : <div className="dw-table-wrap"><table className="dw-table"><thead><tr><th>程序号</th><th>机床注释</th><th>大小</th><th>平台程序库</th><th>操作</th></tr></thead><tbody>{details.programs.map((program) => { const local = data.programs.filter((item) => item.machineId === machine.id && sameProgramNumber(item.oNumber, program.oNumber)); return <tr key={program.oNumber}><td><strong>{program.oNumber}</strong>{sameProgramNumber(machine.program, program.oNumber) && <small className="dw-current">当前加工</small>}</td><td>{program.comment || "—"}</td><td>{program.size.toLocaleString("zh-CN")} B</td><td>{local.length ? `本机 ${local.length} 份独立程序` : "本机暂无专用程序"}</td><td><div className="dw-row-actions"><button className="dw-button" disabled={busy} onClick={() => void preview(program.oNumber)}>查看</button><button className="dw-button" disabled={busy} onClick={() => { setImportNumber(program.oNumber); setNotice(""); }}><Download size={14} />获取到库</button></div></td></tr>; })}</tbody></table></div>}
        {importNumber && <div className="dw-inline-confirm"><div><h4>获取 {importNumber} 到平台程序库</h4><p>从当前设备读取内容，创建本机的独立草稿并进入编辑器。同号平台程序保留，获取的草稿需重新审批。</p><small>来源：{machine.id} · {data.mode === "demo" ? "演示机床" : "真实机床"}</small></div><div className="dw-row-actions"><button className="dw-button" disabled={busy} onClick={() => setImportNumber(null)}>取消</button><button className="dw-button primary" disabled={busy} onClick={() => void importProgram()}>确认获取并编辑<ChevronRight size={15} /></button></div></div>}
        {remote && <div className="dw-card"><div className="dw-card-heading"><h3>{remote.oNumber} <span>· 机床内容预览</span></h3><div className="dw-row-actions">{data.mode === "demo" && <button className="dw-button" disabled={busy || !online || Boolean(maintenanceBlocker) || sameProgramNumber(machine.program, remote.oNumber)} onClick={() => void selectProgram(remote.oNumber)}>{sameProgramNumber(machine.program, remote.oNumber) ? "当前加工程序" : "设为加工程序"}</button>}<button className="dw-icon" aria-label="关闭程序预览" onClick={() => setRemote(null)}><X size={17} /></button></div></div><pre className="dw-program-preview" tabIndex={0}>{remote.content}</pre></div>}
      </>}
      {section === "alarms" && <>
        <div className="dw-section-heading"><div><h3>当前报警</h3><p>设备 {machine.id} 的报警明细与轴信息。</p></div><span>{details?.alarms.length ?? "—"} 条</span></div>{sectionError("alarms")}
        {!details ? <Empty text={loading ? "正在读取报警…" : "报警数据未读取成功，请刷新重试"} /> : details.errors.alarms ? <Empty text="报警数据未读取成功，请刷新重试" /> : !details?.alarms.length ? <div className="dw-clear-state"><CheckCircle2 size={30} /><strong>当前没有活动报警</strong><p>更新于 {time(details?.capturedAt ?? machine.capturedAt)}</p></div> : <div className="dw-alarm-list">{details.alarms.map((alarm, index) => <article key={`${alarm.type}:${alarm.number}:${index}`}><AlertTriangle size={20} /><div><strong>{alarm.typeLabel} {alarm.number}</strong><p>{alarm.message || "控制器未返回报警文本"}</p><small>{alarm.axis ? `轴 ${alarm.axis}` : "非轴报警"}</small></div></article>)}</div>}
      </>}
      {section === "maintenance" && <>
        <div className="dw-card"><div className="dw-card-heading"><h3>连接与设备能力</h3><button className="dw-button" disabled={busy} onClick={() => void sync()}><RefreshCw size={15} />重新探测</button></div><dl className="dw-connection-values"><div><dt>设备地址</dt><dd>{machine.host}:{machine.port}</dd></div><div><dt>网关设备标识</dt><dd>{machine.gatewayId}</dd></div><div><dt>响应延迟</dt><dd>{fmt(machine.latency, " ms")}</dd></div><div><dt>程序下发白名单</dt><dd>{machine.allowedPrograms.length ? machine.allowedPrograms.map((number) => `O${number}`).join("、") : "未配置"}</dd></div></dl>{sectionError("capabilities")}<p className="dw-subtle">{details?.capabilities.programTextProfile ? `程序编码：${details.capabilities.programTextProfile.encodingName}（${details.capabilities.programTextProfile.codePage}）；非 ASCII 注释：${details.capabilities.programTextProfile.nonAsciiCommentsConfirmed ? "现场配置已确认" : "尚未确认，写入会阻断"}；注释上限：${details.capabilities.programTextProfile.maxCommentBytes || "未配置"} 字节；行上限：${details.capabilities.programTextProfile.maxLineBytes || "未配置"} 字节` : "未取得程序字符配置；下发前需由新版网关检查编码。"}</p><div className="dw-capabilities">{([["snapshots", "状态读取"], ["programDirectory", "程序目录"], ["programRead", "程序获取"], ["programWrite", "程序下发"], ["alarms", "报警读取"], ["macroRead", "宏变量读取"], ["settingWrite", "白名单设置"], ["machineControl", "启动 / 暂停 / 复位"]] as const).map(([key, label]) => <div key={key}><span>{label}</span><b className={details?.capabilities[key] ? "available" : ""}>{details ? details.capabilities[key] ? "已开放" : "未开放" : loading ? "读取中" : "未读取"}</b></div>)}</div>{Boolean(details?.checks.length) && <details className="dw-diagnostics"><summary>查看能力探测记录</summary><div className="dw-table-wrap"><table className="dw-table"><thead><tr><th>能力 / 函数</th><th>返回结果</th><th>说明</th></tr></thead><tbody>{details?.checks.map((check, index) => <tr key={`${check.function}:${index}`}><td>{check.module}<small>{check.function}</small></td><td>{check.returnLabel}</td><td>{check.detail || check.error || "—"}</td></tr>)}</tbody></table></div></details>}</div>
        <div className="dw-card"><div className="dw-card-heading"><h3><ShieldCheck size={17} />白名单设置</h3><span>{data.mode === "demo" ? "演示写入与回读" : "网关声明的可写范围"}</span></div>{sectionError("settings")}{maintenanceBlocker && <p className="dw-inline-error">{maintenanceBlocker}；当前仅可查看设置。</p>}{!details?.settings.length ? <Empty text={loading ? "正在读取设置…" : "当前设备未开放可写设置；可重新探测设备能力"} /> : <div className="dw-table-wrap"><table className="dw-table"><thead><tr><th>设置项</th><th>当前值</th><th>允许范围</th><th>操作</th></tr></thead><tbody>{details.settings.map((setting) => <tr key={setting.id}><td><strong>{setting.label}</strong><small>{setting.groupName}</small></td><td>{setting.value} {setting.unit}</td><td>{setting.minValue} ～ {setting.maxValue} {setting.unit}</td><td><button className="dw-button" disabled={busy || Boolean(maintenanceBlocker)} onClick={() => { setSettingId(setting.id); setSettingValue(setting.value); setSettingReason(""); }}>修改</button></td></tr>)}</tbody></table></div>}{activeSetting && <form className="dw-setting-form" onSubmit={(event) => { event.preventDefault(); void saveSetting(); }}><h4>修改 {activeSetting.label} <span>· {machine.id}</span></h4><div className="dw-form-row"><label>新值（{activeSetting.minValue} ～ {activeSetting.maxValue} {activeSetting.unit}）<input type="number" step="any" required min={activeSetting.minValue} max={activeSetting.maxValue} value={settingValue} onChange={(event) => setSettingValue(event.target.value)} /></label><label className="dw-grow">变更原因<input required minLength={4} maxLength={200} placeholder="填写至少 4 个字的变更原因" value={settingReason} onChange={(event) => setSettingReason(event.target.value)} /></label></div><div className="dw-row-actions"><button type="button" className="dw-button" disabled={busy} onClick={() => setSettingId(null)}>取消</button><button className="dw-button primary" disabled={busy || Boolean(maintenanceBlocker) || !settingValue || settingReason.trim().length < 4}>写入并校验</button></div></form>}</div>
        <div className="dw-card"><div className="dw-card-heading"><h3>宏变量读取</h3><span>只读</span></div><form className="dw-macro-form" onSubmit={(event) => { event.preventDefault(); void load(macroFrom, macroCount); }}><label>起始编号<input type="number" min={1} max={9999} required value={macroFrom} onChange={(event) => setMacroFrom(Number(event.target.value))} /></label><label>读取数量<input type="number" min={1} max={Math.min(100, 10000 - macroFrom)} required value={macroCount} onChange={(event) => setMacroCount(Number(event.target.value))} /></label><button className="dw-button" disabled={busy}>读取</button></form>{sectionError("macros")}<div className="dw-macros">{details?.macros.map((macro) => <div key={macro.number}><span>#{macro.number}</span><strong>{macro.available && macro.value !== null ? macro.value : "不可用"}</strong></div>)}</div></div>
        <div className="dw-disable"><div><h3>停用设备</h3><p>从当前工作区移除设备连接。操作记录会保留。</p></div><button className="dw-button danger" disabled={busy} onClick={() => setRemoveConfirm(true)}>停用 {machine.id}</button></div>{removeConfirm && <div className="dw-inline-confirm danger"><div><h4>确认停用 {machine.id}？</h4><p>将从设备列表隐藏“{machine.name}”。有执行中的任务时无法停用。</p></div><div className="dw-row-actions"><button className="dw-button" disabled={busy} onClick={() => setRemoveConfirm(false)}>取消</button><button className="dw-button danger" disabled={busy} onClick={() => void remove()}>确认停用</button></div></div>}
      </>}
    </div>
  </section>;
}

function Empty({ text }: { text: string }) { return <div className="dw-empty"><FileCode2 size={24} /><p>{text}</p></div>; }

"use client";

import { Activity, AlertTriangle, ChevronRight, Cpu, Factory, FileCode2, History, ListChecks, Loader2, Menu, Network, RefreshCw, Settings2, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Command, FleetData, FleetMode } from "@/lib/fleet";
import { DeviceWorkspace } from "./components/DeviceWorkspace";
import { ProgramWorkspace } from "./components/ProgramWorkspace";
import { MaterialWorkspace } from "./components/MaterialWorkspace";
import { AiAssistant } from "./components/AiAssistant";
import { Button, Modal, formatTime } from "./components/ui";
import { FleetTable, CommandDialog } from "./components/DeviceOperations";
import { Jobs, RecentJob, Audit } from "./components/TaskCenter";
import { Settings, GroupDialog, AddMachineDialog } from "./components/SystemSettings";
import "./fleet.css";

type Page = "machines" | "programs" | "materials" | "jobs" | "settings";
type Dialog = { type: "command"; command: Command; ids: string[]; programId?: string; chooseTargets?: boolean } | { type: "group"; ids: string[] } | { type: "add" } | { type: "reset" } | { type: "mode"; next: FleetMode } | null;
type RequestFn = (payload: Record<string, unknown>) => Promise<FleetData | null>;
const pages = {
  machines: { title: "设备工作台", description: "按产线查看设备，选择目标后执行操作。", icon: Cpu },
  programs: { title: "程序库", description: "统一管理程序版本、审批与设备下发记录。", icon: FileCode2 },
  materials: { title: "物料派发", description: "按设备与物料匹配固定方案，本地确认后仅保存程序。", icon: Factory },
  jobs: { title: "任务中心", description: "跟踪每台设备的执行结果，查询完整操作过程。", icon: ListChecks },
  settings: { title: "系统设置", description: "管理设备登记、产线分组和接入能力。", icon: Settings2 },
};

export function FleetConsole() {
  const [mode, setMode] = useState<FleetMode>("demo");
  const [page, setPage] = useState<Page>("machines");
  const [data, setData] = useState<FleetData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [engineeringBusy, setEngineeringBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [group, setGroup] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [focused, setFocused] = useState("");
  const [sidebar, setSidebar] = useState(false);
  const [hasDraft, setHasDraft] = useState(false);
  const [programId, setProgramId] = useState<string>();
  const [programRequest, setProgramRequest] = useState(0);
  const [recentJobId, setRecentJobId] = useState("");
  const [jobId, setJobId] = useState("");
  const [records, setRecords] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [settingsSection, setSettingsSection] = useState<"devices" | "ai">("devices");
  const [aiSettingsRevision, setAiSettingsRevision] = useState(0);
  const [aiOpenRequest, setAiOpenRequest] = useState(0);
  const currentMode = useRef(mode);
  const busyRef = useRef(false);
  const refreshAbort = useRef<AbortController | null>(null);
  const sequence = useRef(0);

  const refresh = useCallback(async (force = true) => {
    if (busyRef.current) return;
    if (refreshAbort.current) { if (!force) return; refreshAbort.current.abort(); }
    const controller = new AbortController(); refreshAbort.current = controller;
    const requestedMode = currentMode.current;
    const ticket = ++sequence.current;
    setRefreshing(true);
    try {
      const response = await fetch(`/api/fleet?mode=${requestedMode}`, { cache: "no-store", signal: controller.signal });
      const result = await response.json() as FleetData & { error?: string };
      if (!response.ok) throw new Error(result.error || "无法读取工作区");
      if (currentMode.current === requestedMode && sequence.current === ticket) { setData(result); setError(""); }
    } catch (error) { if (!controller.signal.aborted && currentMode.current === requestedMode && sequence.current === ticket) setError(error instanceof Error ? error.message : "读取失败"); }
    finally { if (refreshAbort.current === controller) { refreshAbort.current = null; setRefreshing(false); } }
  }, []);
  const request: RequestFn = useCallback(async (payload) => {
    if (busyRef.current) return null;
    const requestedMode = currentMode.current;
    busyRef.current = true; setBusy(true); ++sequence.current;
    try {
      const response = await fetch("/api/fleet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, mode: requestedMode }) });
      const result = await response.json() as FleetData & { error?: string };
      if (!response.ok) throw new Error(result.error || "操作失败");
      if (currentMode.current === requestedMode) { setData(result); setError(""); }
      return result;
    } catch (error) { setToast(error instanceof Error ? error.message : "操作失败"); return null; }
    finally { busyRef.current = false; setBusy(false); }
  }, []);
  const pending = data?.jobs.some((job) => job.tasks.some((task) => ["queued", "running"].includes(task.status))) ?? false;
  useEffect(() => { const timer = setTimeout(() => void refresh(), 0); return () => clearTimeout(timer); }, [mode, refresh]);
  useEffect(() => { const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(false); }, pending ? 2000 : 10000); return () => clearInterval(timer); }, [pending, refresh]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 7000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    if (!hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [hasDraft]);

  const applyMode = (next: FleetMode) => {
    refreshAbort.current?.abort(); refreshAbort.current = null; setRefreshing(false);
    currentMode.current = next; ++sequence.current; setMode(next); setData(null); setError(""); setSelected([]); setFocused(""); setGroup("all"); setDialog(null); setHasDraft(false); setProgramId(undefined); setRecentJobId(""); setJobId("");
  };
  const navigate = (next: Page) => { setPage(next); setSidebar(false); };
  const selectDevice = (id: string) => { if (engineeringBusy) return; setFocused(id); navigate("machines"); };
  const closeDevice = () => {
    const id = focused; setFocused("");
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-machine-id="${CSS.escape(id)}"]`)?.focus());
  };
  const selectedIds = selected.filter((id) => data?.machines.some((machine) => machine.id === id));
  const viewed = data?.machines.find((machine) => machine.id === focused);
  const recentJob = data?.jobs.find((job) => job.id === recentJobId);
  const counts = useMemo(() => ({
    running: data?.machines.filter((machine) => machine.status === "running").length ?? 0,
    online: data?.machines.filter((machine) => !["offline", "unknown"].includes(machine.status)).length ?? 0,
    alarms: data?.machines.filter((machine) => machine.status === "alarm").length ?? 0,
    pending: data?.jobs.reduce((sum, job) => sum + job.tasks.filter((task) => ["queued", "running"].includes(task.status)).length, 0) ?? 0,
  }), [data]);
  const closeDialog = () => { if (!busy) setDialog(null); };
  const showJob = (id: string) => { setJobId(id); setRecords(false); navigate("jobs"); };
  const showAiSettings = () => { setSettingsSection("ai"); navigate("settings"); };

  return <div className="fleet-app">
    <aside className={`f-sidebar ${sidebar ? "is-open" : ""}`}>
      <button className="f-brand" disabled={engineeringBusy} onClick={() => { setFocused(""); navigate("machines"); }} aria-label="返回设备工作台"><span className="f-brand-mark">N</span><span><strong>NEXUS <small>CNC</small></strong><span>设备管理与控制平台</span></span></button>
      <div className="f-workspace"><Factory size={19} /><span><b>车间控制台</b><small>{mode === "demo" ? "演示工作区" : "真实设备工作区"}</small></span><span className={`f-environment-dot ${mode}`} /></div>
      <nav aria-label="主导航">{(Object.keys(pages) as Page[]).map((item) => { const Icon = pages[item].icon; return <button key={item} onClick={() => navigate(item)} className={page === item ? "active" : ""} aria-current={page === item ? "page" : undefined}><Icon size={19} /><span>{pages[item].title}</span>{item === "jobs" && counts.pending > 0 && <em>{counts.pending}</em>}{item === "programs" && hasDraft && <i className="f-draft-dot" title="有未保存的编辑" />}</button>; })}</nav>
      <div className="f-sidebar-bottom"><div className="f-connection"><Network size={16} /><span><b>{mode === "demo" ? "虚拟设备已就绪" : data?.gatewayConfigured ? "网关已配置" : "网关待配置"}</b><small>{mode === "demo" ? "控制指令仅作用于演示设备" : `${counts.online} 台在线 / ${data?.machines.length ?? 0} 台已登记`}</small></span></div><div className="f-profile"><span>OP</span><div><b>本地操作员</b><small>NEXUS CNC</small></div><ShieldCheck size={17} /></div></div>
    </aside>
    {sidebar && <button className="f-scrim" aria-label="关闭导航" onClick={() => setSidebar(false)} />}
    <main className="f-main">
      <header className="f-topbar"><div className="f-breadcrumb"><button className="f-mobile-toggle" aria-label="打开导航" onClick={() => setSidebar(true)}><Menu size={21} /></button><span>车间控制台</span><ChevronRight size={14} /><b>{pages[page].title}</b>{page === "machines" && viewed && <><ChevronRight size={14} /><span className="f-mono">{viewed.id}</span></>}</div><div className="f-mode-switch" aria-label="工作区切换">{(["demo", "live"] as const).map((value) => <button key={value} aria-pressed={mode === value} className={mode === value ? "active" : ""} disabled={busy || engineeringBusy} onClick={() => { if (value !== mode) { if (hasDraft) setDialog({ type: "mode", next: value }); else applyMode(value); } }}>{value === "demo" ? "演示环境" : "真实设备"}</button>)}</div></header>
      <div className={`f-environment ${mode}`}><span className="f-environment-label">{mode === "demo" ? "DEMO" : "LIVE"}</span><span>{mode === "demo" ? "演示环境 · 虚拟设备与真实设备数据隔离，当前操作不会发送到实体 CNC。" : "真实设备 · 能力以网关验证为准，启动、暂停与复位尚未接入。"}</span></div>
      <div className="f-content">
        <div className="f-page-heading"><div><h1>{pages[page].title}{page === "machines" && <span>{data?.machines.length ?? 0} 台设备</span>}</h1><p>{pages[page].description}</p></div><div className="f-heading-actions"><span className="f-updated">更新于 {data ? formatTime(data.capturedAt) : "—"}</span><Button disabled={refreshing || busy} onClick={() => void refresh()}><RefreshCw size={15} className={refreshing ? "f-spin" : ""} />刷新</Button></div></div>
        {error && <div className="f-error" role="alert"><AlertTriangle size={18} /><span>{error}；当前显示上次成功读取的数据。</span><Button onClick={() => void refresh()}>重试</Button></div>}
        {!data ? <div className="f-loading"><Loader2 size={24} className="f-spin" /><strong>正在加载{mode === "demo" ? "演示" : "真实设备"}工作区</strong></div> : <>
          <div hidden={page !== "machines"}>
            <div hidden={!!viewed}>
              <div className="f-summary-strip"><span><Network size={17} />在线 <b>{counts.online}</b><small>/ {data.machines.length}</small></span><span><Activity size={17} className="green" />运行 <b>{counts.running}</b></span><span><AlertTriangle size={17} className={counts.alarms ? "danger-text" : ""} />报警 <b>{counts.alarms}</b></span><button onClick={() => navigate("jobs")}><ListChecks size={17} />执行中 / 等待 <b>{counts.pending}</b><ChevronRight size={14} /></button></div>
              <FleetTable key={`${mode}-${generation}`} data={data} group={group} setGroup={setGroup} selected={selectedIds} selectMany={setSelected} focus={selectDevice} busy={busy} onCommand={(command) => setDialog({ type: "command", command, ids: selectedIds })} onGroup={() => setDialog({ type: "group", ids: selectedIds })} onCreateGroup={() => setDialog({ type: "group", ids: [] })} onAdd={() => setDialog({ type: "add" })} />
            </div>
            {viewed && <DeviceWorkspace key={`${mode}-${viewed.id}`} data={data} machine={viewed} request={request} onBusyChange={setEngineeringBusy} onCommand={(command, machineId) => setDialog({ type: "command", command, ids: [machineId] })} onClose={closeDevice} onRefresh={refresh} onProgramImported={(id) => { setProgramId(id); setProgramRequest((value) => value + 1); navigate("programs"); }} />}
          </div>
          <div hidden={page !== "programs"}><ProgramWorkspace key={`${mode}-${generation}`} data={data} busy={busy || engineeringBusy} request={request} onDirtyChange={setHasDraft} initialProgramId={programId} initialProgramRequest={programRequest} onBrowseMachines={() => { if (engineeringBusy) return; setFocused(""); navigate("machines"); }} onDeploy={(id) => setDialog({ type: "command", command: "deploy", ids: [], chooseTargets: true, programId: id })} /></div>
          <div hidden={page !== "jobs"}><div className="f-tabs f-page-tabs"><button className={!records ? "active" : ""} onClick={() => setRecords(false)}><ListChecks size={16} />执行任务<span>{data.jobs.length}</span></button><button className={records ? "active" : ""} onClick={() => setRecords(true)}><History size={16} />操作记录</button></div>{records ? <Audit data={data} /> : <Jobs data={data} selectedId={jobId} onSelect={setJobId} busy={busy} onCancel={async (id) => { await request({ action: "cancelJob", jobId: id }); }} onAcknowledge={async (id, machineId, note) => !!await request({ action: "acknowledgeTask", jobId: id, machineId, note })} />}</div>
          <div hidden={page !== "materials"}><MaterialWorkspace key={`${mode}-${generation}`} data={data} disabled={busy || engineeringBusy} onRefresh={refresh} onBusyChange={setEngineeringBusy} onOpenJob={showJob} /></div>
          {page === "settings" && <Settings section={settingsSection} onSectionChange={setSettingsSection} onAiSaved={() => setAiSettingsRevision((value) => value + 1)} onOpenAssistant={() => setAiOpenRequest((value) => value + 1)} data={data} disabled={busy || engineeringBusy} onAdd={() => setDialog({ type: "add" })} onCreateGroup={() => setDialog({ type: "group", ids: [] })} onDevice={selectDevice} onGroup={(name) => { setGroup(name); setFocused(""); navigate("machines"); }} onReset={() => setDialog({ type: "reset" })} />}
          {recentJob && page !== "jobs" && <RecentJob job={recentJob} onOpen={() => showJob(recentJob.id)} onDismiss={() => setRecentJobId("")} />}
        </>}
        <footer className="f-footer"><span>NEXUS CNC · 统一设备工作台</span><span><span className="f-square-dot" />{mode === "demo" ? "演示环境" : "真实设备"} · {pending ? "任务执行期间每 2 秒刷新" : "每 10 秒刷新状态"}</span></footer>
      </div>
    </main>
    {data && dialog?.type === "command" && <CommandDialog key={`${mode}-${dialog.command}-${dialog.ids.join(",")}`} data={data} command={dialog.command} ids={dialog.ids} programId={dialog.programId} chooseTargets={dialog.chooseTargets} busy={busy} onClose={closeDialog} onSubmit={async (payload) => { const result = await request(payload); if (result) { const job = result.jobs.find((item) => item.requestId === payload.requestId); if (job) setRecentJobId(job.id); setDialog(null); setToast("任务已提交，执行结果会在当前页面更新"); } }} />}
    {data && dialog?.type === "group" && <GroupDialog groups={data.groups} ids={dialog.ids} busy={busy} onClose={closeDialog} onSubmit={async (name) => { if (await request({ action: dialog.ids.length ? "groupMachines" : "createGroup", machineIds: dialog.ids, group: name })) { setDialog(null); setToast("产线分组已更新"); } }} />}
    {data && dialog?.type === "add" && <AddMachineDialog data={data} busy={busy} onClose={closeDialog} onSubmit={async (payload) => { if (await request({ action: "addMachine", ...payload })) { setDialog(null); setToast("设备已登记"); } }} />}
    {dialog?.type === "mode" && <Modal title="切换工作区" detail="程序库还有未保存的编辑。切换环境会丢弃这些编辑，已提交的后台任务会继续执行。" onClose={closeDialog}><div className="f-modal-actions"><Button onClick={closeDialog}>保留编辑</Button><Button danger onClick={() => applyMode(dialog.next)}>丢弃编辑并切换</Button></div></Modal>}
    {dialog?.type === "reset" && <Modal title="恢复初始演示数据" detail="将清除演示中的程序编辑、分组和任务，恢复初始虚拟设备。真实工作区不受影响。" onClose={closeDialog}><div className="f-modal-actions"><Button onClick={closeDialog}>取消</Button><Button danger disabled={busy} onClick={async () => { if (await request({ action: "resetDemo" })) { setDialog(null); setSelected([]); setFocused(""); setGroup("all"); setRecentJobId(""); setHasDraft(false); setGeneration((value) => value + 1); setToast("演示数据已恢复"); } }}>确认恢复演示数据</Button></div></Modal>}
    <AiAssistant mode={mode} context={{ machineIds: selectedIds, viewedMachineId: page === "machines" && viewed ? viewed.id : undefined, page: page === "materials" ? "programs" : page }} settingsRevision={aiSettingsRevision} openRequest={aiOpenRequest} onOpenSettings={showAiSettings} onOpenJob={showJob} onWorkspaceChange={refresh} />
    {toast && <div className="f-toast" role="status"><span>{toast}</span><button aria-label="关闭提示" onClick={() => setToast("")}><X size={17} /></button></div>}
  </div>;
}

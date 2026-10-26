"use client";

import { AlertTriangle, ArrowRight, Bot, Check, CheckCircle2, ChevronDown, History, Loader2, MessageSquare, Pin, PinOff, Plus, Send, Settings2, ShieldCheck, Square, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { FleetMode } from "@/lib/fleet";
import { aiRequest, type AiApproval, type AiContext, type AiMessage, type AiSession, type AiSessionData, type AiSettingsData, type AiTool } from "./ai-client";
import { AiMarkdown } from "./AiMarkdown";
import { Button, formatTime } from "./ui";
import "./ai.css";

type AssistantProps = {
  mode: FleetMode; context: AiContext; settingsRevision: number; openRequest: number;
  onOpenSettings: () => void; onOpenJob: (id: string) => void; onWorkspaceChange: () => void;
};
const viewLabels: Record<string, string> = { machines: "设备工作台", programs: "程序库", jobs: "任务中心", settings: "系统设置" };

export function AiAssistant({ mode, context, settingsRevision, openRequest, onOpenSettings, onOpenJob, onWorkspaceChange }: AssistantProps) {
  const [visibility, setVisibility] = useState({ open: false, request: openRequest });
  const [pinned, setPinned] = useState(false);
  const [running, setRunning] = useState(false);
  const [sessions, setSessions] = useState<Partial<Record<FleetMode, string>>>({});
  const panel = useRef<HTMLElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const open = visibility.open || visibility.request !== openRequest;
  const close = useCallback(() => { setVisibility({ open: false, request: openRequest }); launcher.current?.focus(); }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (!panel.current?.contains(document.activeElement) || event.defaultPrevented) return;
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key !== "Tab" || !window.matchMedia("(max-width: 760px)").matches) return;
      const controls = [...panel.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href]')].filter((element) => element.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  }, [open, close]);

  const showSettings = () => { close(); onOpenSettings(); };
  return <>
    <button ref={launcher} className={`ai-launcher ${running ? "is-running" : ""}`} onClick={() => setVisibility({ open: !open, request: openRequest })} aria-label={open ? "收起 AI 助手" : "打开 AI 助手"} aria-expanded={open} aria-controls="nexus-ai-assistant">{running ? <Loader2 size={22} className="f-spin" /> : <Bot size={23} />}</button>
    <aside id="nexus-ai-assistant" ref={panel} tabIndex={-1} hidden={!open} className={`ai-panel ${pinned ? "is-pinned" : ""}`} aria-label="AI 助手">
      <header className="ai-panel-heading"><Bot size={19} className="ai-heading-bot" /><h2>NEXUS 助手</h2><div className="ai-panel-actions"><button className={`f-icon-button ai-pin ${pinned ? "active" : ""}`} title={pinned ? "取消固定" : "固定到右侧"} aria-label={pinned ? "取消固定助手面板" : "固定助手到右侧"} aria-pressed={pinned} onClick={() => setPinned(!pinned)}>{pinned ? <PinOff size={17} /> : <Pin size={17} />}</button><button className="f-icon-button" title="AI 设置" aria-label="打开 AI 设置" onClick={showSettings}><Settings2 size={17} /></button><button className="f-icon-button" title="收起助手" aria-label="收起助手面板" onClick={close}><X size={19} /></button></div></header>
      <AiConversation key={mode} mode={mode} context={context} open={open} settingsRevision={settingsRevision} initialSessionId={sessions[mode]} onSessionChange={(id) => setSessions((previous) => ({ ...previous, [mode]: id }))} onRunningChange={setRunning} onOpenSettings={showSettings} onOpenJob={(id) => { if (window.matchMedia("(max-width: 760px)").matches) close(); onOpenJob(id); }} onWorkspaceChange={onWorkspaceChange} />
    </aside>
  </>;
}

function AiConversation({ mode, context, open, settingsRevision, initialSessionId, onSessionChange, onRunningChange, onOpenSettings, onOpenJob, onWorkspaceChange }: {
  mode: FleetMode; context: AiContext; open: boolean; settingsRevision: number; initialSessionId?: string;
  onSessionChange: (id: string) => void; onRunningChange: (value: boolean) => void;
  onOpenSettings: () => void; onOpenJob: (id: string) => void; onWorkspaceChange: () => void;
}) {
  const [settings, setSettings] = useState<AiSettingsData | null>(null);
  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [toolTitles, setToolTitles] = useState<Record<string, string>>({});
  const [sessionId, setSessionId] = useState(initialSessionId ?? "");
  const [detail, setDetail] = useState<AiSessionData | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [deciding, setDeciding] = useState("");
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState(false);
  const [lastContext, setLastContext] = useState<AiContext | null>(null);
  const alive = useRef(true);
  const pending = useRef(false);
  const selected = useRef(sessionId);
  const callbacks = useRef({ onSessionChange, onRunningChange, onWorkspaceChange });
  const seenTools = useRef(new Set<string>());
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const settingsController = useRef<AbortController | null>(null);
  const sessionController = useRef<AbortController | null>(null);
  const sessionRevision = useRef(0);
  const streamConnected = useRef(false);
  const streamSnapshotVersion = useRef(0);
  const currentDetail = detail?.session.id === sessionId ? detail : null;
  const running = !!currentDetail?.running;
  const ready = !!settings?.available && settings.configured;
  const hasDraft = !!draft.trim();
  const awaitingApproval = running && currentDetail?.messages.some((message) => message.approval?.status === "pending");
  const policyLabel = settings?.policy === "confirm-control" ? "操作需确认" : mode === "demo" && settings?.policy === "demo-control" ? "执行需确认" : "只读";

  useEffect(() => { callbacks.current = { onSessionChange, onRunningChange, onWorkspaceChange }; }, [onSessionChange, onRunningChange, onWorkspaceChange]);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; settingsController.current?.abort(); sessionController.current?.abort(); };
  }, []);
  useEffect(() => { callbacks.current.onRunningChange(running); }, [running]);

  const acceptSession = useCallback((result: AiSessionData) => {
    if (!alive.current || result.session.mode !== mode || result.session.id !== selected.current) return;
    setDetail(result);
    setSessions((previous) => [result.session, ...previous.filter((item) => item.id !== result.session.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    let changed = false;
    for (const message of result.messages) if (message.role === "tool" && message.status !== "running") {
      const key = `${message.id}:${message.status}`;
      if (!seenTools.current.has(key)) { seenTools.current.add(key); changed = true; }
    }
    if (changed) callbacks.current.onWorkspaceChange();
  }, [mode]);

  const load = useCallback(async () => {
    settingsController.current?.abort();
    const controller = new AbortController(); settingsController.current = controller;
    setLoading(true); setError("");
    const results = await Promise.allSettled([
      aiRequest<AiSettingsData>("/settings", { signal: controller.signal }),
      aiRequest<{ sessions: AiSession[] }>(`/sessions?mode=${mode}`, { signal: controller.signal }),
      aiRequest<{ tools: AiTool[] }>("/tools", { signal: controller.signal }),
    ]);
    if (!alive.current || controller.signal.aborted) return;
    const [configuration, history, inventory] = results;
    if (inventory.status === "fulfilled") setToolTitles(Object.fromEntries(inventory.value.tools.filter((tool) => tool.title).map((tool) => [tool.name, tool.title!])));
    if (configuration.status === "fulfilled") setSettings(configuration.value);
    else { setSettings(null); setError(configuration.reason instanceof Error ? configuration.reason.message : "AI 服务无法连接"); }
    if (history.status === "fulfilled") {
      const list = history.value.sessions.filter((item) => item.mode === mode);
      setSessions(list);
      if (!selected.current && list.length) { selected.current = list[0].id; setSessionId(list[0].id); callbacks.current.onSessionChange(list[0].id); }
    } else if (configuration.status === "fulfilled" && configuration.value.available) setError(history.reason instanceof Error ? history.reason.message : "无法读取会话历史");
    setLoading(false);
  }, [mode]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [open, settingsRevision, load]);

  useEffect(() => {
    if (!sessionId || !open || typeof EventSource === "undefined") return;
    const revision = sessionRevision.current;
    const stream = new EventSource(`/api/ai/sessions/${encodeURIComponent(sessionId)}/events`);
    stream.onopen = () => { streamConnected.current = true; };
    stream.onerror = () => { streamConnected.current = false; };
    stream.addEventListener("snapshot", (event) => {
      if (!alive.current || pending.current || revision !== sessionRevision.current || selected.current !== sessionId) return;
      try { acceptSession(JSON.parse((event as MessageEvent<string>).data) as AiSessionData); streamSnapshotVersion.current++; }
      catch { /* Polling remains available if a stream response is interrupted. */ }
    });
    return () => { stream.close(); streamConnected.current = false; };
  }, [sessionId, open, streamEpoch, acceptSession]);

  useEffect(() => {
    if (!sessionId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController(); sessionController.current = controller;
    const poll = async () => {
      if (pending.current) { timer = setTimeout(() => void poll(), 1000); return; }
      const revision = sessionRevision.current;
      const snapshotVersion = streamSnapshotVersion.current;
      try {
        const result = await aiRequest<AiSessionData>(`/sessions/${encodeURIComponent(sessionId)}`, { signal: controller.signal });
        if (stopped || !alive.current) return;
        if (result.session.mode !== mode) throw new Error("会话所属环境不匹配，请新建当前环境的会话。");
        if (revision === sessionRevision.current && snapshotVersion === streamSnapshotVersion.current) acceptSession(result);
        if (open || result.running) timer = setTimeout(() => void poll(), streamConnected.current ? 7000 : result.running ? open ? 1000 : 4000 : 7000);
      } catch (reason) {
        if (stopped || controller.signal.aborted) return;
        setError(reason instanceof Error ? reason.message : "无法刷新会话");
        if (open) timer = setTimeout(() => void poll(), 7000);
      }
    };
    timer = setTimeout(() => void poll(), 0);
    return () => { stopped = true; clearTimeout(timer); controller.abort(); };
  }, [sessionId, open, mode, acceptSession]);

  const messageCount = currentDetail?.messages.length ?? 0;
  const lastTextLength = currentDetail?.messages.at(-1)?.text.length ?? 0;
  useEffect(() => {
    if (open && follow.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [messageCount, lastTextLength, running, open]);

  const chooseSession = (id: string) => {
    sessionRevision.current++;
    setStreamEpoch((value) => value + 1);
    selected.current = id; setSessionId(id); setDetail(null); setError(""); setNotice(""); setLastContext(null); setHistory(false); follow.current = true;
    callbacks.current.onSessionChange(id);
  };
  const createSession = async (): Promise<AiSession | null> => {
    const session = await aiRequest<AiSession>("/sessions", { method: "POST", body: JSON.stringify({ mode }) });
    if (session.mode !== mode) throw new Error("服务返回了不同环境的会话，已停止发送。");
    if (!alive.current) return null;
    setSessions((previous) => [session, ...previous.filter((item) => item.id !== session.id)]);
    chooseSession(session.id);
    return session;
  };
  const newSession = async () => {
    if (pending.current) return;
    pending.current = true; sessionRevision.current++; setSending(true); setError("");
    try { await createSession(); }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : "无法创建会话"); }
    finally { pending.current = false; if (alive.current) { setSending(false); setStreamEpoch((value) => value + 1); } }
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!ready || pending.current || running || !draft.trim()) return;
    const text = draft.trim();
    const snapshot: AiContext = { machineIds: [...context.machineIds], viewedMachineId: context.viewedMachineId, page: context.page };
    pending.current = true; sessionRevision.current++; setSending(true); setError(""); setNotice(""); follow.current = true;
    try {
      const id = selected.current || (await createSession())?.id;
      if (!id || !alive.current) return;
      await aiRequest<{ ok: boolean }>(`/sessions/${encodeURIComponent(id)}/messages`, { method: "POST", body: JSON.stringify({ text, context: snapshot }) });
      if (!alive.current) return;
      setDraft((current) => current.trim() === text ? "" : current); setLastContext(snapshot);
      const result = await aiRequest<AiSessionData>(`/sessions/${encodeURIComponent(id)}`);
      if (alive.current) acceptSession(result);
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : "消息未能发送"); }
    finally { pending.current = false; if (alive.current) { setSending(false); setStreamEpoch((value) => value + 1); } }
  };
  const stop = async () => {
    if (!sessionId || stopping || pending.current) return;
    pending.current = true; sessionRevision.current++; setStopping(true); setError("");
    try {
      await aiRequest<{ ok: boolean }>(`/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST", body: "{}" });
      if (!alive.current) return;
      setNotice("已请求停止助手生成。已提交的 CNC 任务继续执行，可在任务中心查看。");
      const result = await aiRequest<AiSessionData>(`/sessions/${encodeURIComponent(sessionId)}`);
      if (alive.current) acceptSession(result);
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : "无法停止生成"); }
    finally { pending.current = false; if (alive.current) { setStopping(false); setStreamEpoch((value) => value + 1); } }
  };

  const decide = async (approvalId: string, decision: "approve" | "reject") => {
    if (!sessionId || pending.current || !currentDetail?.running) return;
    const id = sessionId;
    pending.current = true; sessionRevision.current++; setDeciding(approvalId); setError("");
    try {
      await aiRequest<{ ok: boolean }>(`/sessions/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approvalId)}`, { method: "POST", body: JSON.stringify({ decision }) });
      if (!alive.current) return;
      acceptSession(await aiRequest<AiSessionData>(`/sessions/${encodeURIComponent(id)}`));
    } catch (reason) {
      if (alive.current && selected.current === id) setError(reason instanceof Error ? reason.message : "无法提交操作确认");
      try { if (alive.current) acceptSession(await aiRequest<AiSessionData>(`/sessions/${encodeURIComponent(id)}`)); }
      catch { /* The existing poll will refresh a decision made in another tab. */ }
    } finally { pending.current = false; if (alive.current) { setDeciding(""); setStreamEpoch((value) => value + 1); } }
  };

  return <>
    <div className="ai-session-bar"><span className={`ai-mode ${mode}`}>{mode === "demo" ? "演示" : "真实"}</span><span className="ai-policy-label" title={settings?.policy === "confirm-control" ? "修改、执行和下发均由你确认后提交" : mode === "demo" && settings?.policy === "demo-control" ? "演示环境可操作，执行与下发需确认" : "仅查询、分析与预检"}>{policyLabel}</span><div className="ai-session-actions"><button className={`f-icon-button ${history ? "active" : ""}`} title="会话历史" aria-label="会话历史" onClick={() => setHistory(!history)} aria-expanded={history} disabled={sending}><History size={16} /></button><button className="f-icon-button" title="新建会话" aria-label="新建 AI 会话" disabled={!settings?.available || sending} onClick={() => void newSession()}><Plus size={18} /></button></div></div>
    {history && <div className="ai-history"><strong>{mode === "demo" ? "演示环境" : "真实设备"}会话</strong>{sessions.map((session) => <button key={session.id} className={session.id === sessionId ? "active" : ""} onClick={() => chooseSession(session.id)}><MessageSquare size={15} /><span><b>{session.title || "未命名会话"}</b><small>{formatTime(session.updatedAt)}</small></span>{session.id === sessionId && <Check size={14} />}</button>)}{!sessions.length && <p>当前环境还没有会话</p>}</div>}
    {!ready && <div className="ai-connect-state"><Bot size={25} /><strong>{loading ? "正在连接 Pi Agent…" : !settings?.available ? "AI 服务尚未连接" : "尚未配置模型"}</strong><p>{loading ? "读取本地服务和模型配置" : settings?.error || (!settings?.available ? "启动本地 Agent 服务后，连接真实模型即可使用。" : "在系统设置中填写模型接口与凭据。")}</p><div><Button disabled={loading} onClick={() => void load()}>重新连接</Button><Button primary onClick={onOpenSettings}>前往 AI 设置<ArrowRight size={14} /></Button></div></div>}
    {error && <div className="ai-chat-notice error" role="alert"><AlertTriangle size={15} /><span>{error}</span><button className="f-icon-button" aria-label="关闭 AI 错误提示" onClick={() => setError("")}><X size={14} /></button></div>}
    {notice && <div className="ai-chat-notice" role="status"><CheckCircle2 size={15} /><span>{notice}</span><button className="f-icon-button" aria-label="关闭 AI 提示" onClick={() => setNotice("")}><X size={14} /></button></div>}
    <div ref={transcript} className="ai-transcript" aria-label="助手对话记录" onScroll={() => { if (transcript.current) follow.current = transcript.current.scrollHeight - transcript.current.scrollTop - transcript.current.clientHeight < 90; }}>
      {!messageCount && ready && <div className="ai-welcome"><h3>有什么需要帮忙？</h3><p>查询设备、分析程序或处理任务</p><div className="ai-suggestions">{[{ label: "设备状态", prompt: "查看当前设备状态，列出需要关注的问题" }, { label: "任务分析", prompt: "分析最近任务的失败原因" }].map(({ label, prompt }) => <button key={label} onClick={() => { setDraft(prompt); composer.current?.focus(); }}>{label}<ArrowRight size={13} /></button>)}</div></div>}
      {currentDetail?.messages.map((message) => <AssistantMessage key={message.id} message={message} mode={mode} canDecide={running && !sending && !stopping && !deciding} deciding={deciding === message.approval?.id} onDecide={decide} toolTitle={message.toolTitle || (message.toolName ? toolTitles[message.toolName] : undefined)} onOpenJob={onOpenJob} />)}
      {running && <div className={`ai-working ${awaitingApproval ? "awaiting" : ""}`} role="status">{awaitingApproval ? <ShieldCheck size={15} /> : <Loader2 size={15} className="f-spin" />}<span>{awaitingApproval ? "等待你确认操作" : "正在处理…"}</span></div>}
    </div>
    <form className="ai-composer" onSubmit={(event) => void send(event)}>
      <details className="ai-send-context"><summary><b>{context.machineIds.length ? `已选 ${context.machineIds.length} 台设备` : "当前工作区"}</b><ChevronDown size={13} /></summary><div><p>当前页面：{viewLabels[context.page] || context.page}</p>{context.viewedMachineId && <p>正在查看：<code>{context.viewedMachineId}</code>（查看不等于选中）</p>}<p>操作目标：{context.machineIds.length ? context.machineIds.join("、") : "未选择设备"}</p><small>每次发送固定一份上下文。之后更改选择不会改变已发送请求。</small>{lastContext && <p className="ai-last-context">上次发送：{lastContext.machineIds.length ? lastContext.machineIds.join("、") : "未选择设备"}</p>}</div></details>
      <textarea ref={composer} aria-label="发送给 AI 助手的消息" title="Enter 发送 · Shift+Enter 换行" placeholder={!ready ? "请先连接模型" : "输入消息…"} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={12000} disabled={!ready} readOnly={sending} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} rows={2} />
      <div className="ai-composer-actions"><small title={settings?.model}>{settings?.model || "未连接模型"}</small>{running ? <button className="ai-stop" type="button" disabled={stopping || !!deciding} onClick={() => void stop()}>{stopping ? <Loader2 className="f-spin" size={14} /> : <Square size={12} />}停止生成</button> : <button type="submit" className="ai-send" aria-label="发送消息" title="发送 · Enter" disabled={!ready || sending || !hasDraft}>{sending ? <Loader2 size={15} className="f-spin" /> : <Send size={15} />}</button>}</div>
      {running && <p>停止生成不取消已提交的 CNC 任务</p>}
    </form>
  </>;
}

function AssistantMessage({ message, mode, toolTitle, canDecide, deciding, onDecide, onOpenJob }: { message: AiMessage; mode: FleetMode; toolTitle?: string; canDecide: boolean; deciding: boolean; onDecide: (id: string, decision: "approve" | "reject") => Promise<void>; onOpenJob: (id: string) => void }) {
  if (message.role === "approval" && message.approval) return <ApprovalCard approval={message.approval} text={message.text} mode={mode} canDecide={canDecide} deciding={deciding} onDecide={onDecide} />;
  if (message.role === "tool") return <div className={`ai-tool-message ${message.status || ""}`}><details open={message.status === "running" || message.status === "failed"}><summary>{message.status === "running" ? <Loader2 className="f-spin" size={14} /> : message.status === "failed" ? <AlertTriangle size={14} /> : <Wrench size={14} />}<strong title={message.toolName}>{toolTitle || "工作区工具"}</strong><span>{message.status === "running" ? "执行中" : message.status === "failed" ? "失败" : "完成"}</span></summary><div className="ai-tool-identifier">工具标识：<code>{message.toolName || "—"}</code></div><div className="ai-message-text">{message.text}</div></details>{message.jobId && <button className="ai-job-link" onClick={() => onOpenJob(message.jobId!)}>查看 CNC 任务 {message.jobId.slice(0, 8)}<ArrowRight size={13} /></button>}</div>;
  return <article className={`ai-message ${message.role}`}><div className="ai-message-author">{message.role === "user" ? <span>你</span> : message.role === "error" ? <><AlertTriangle size={14} /><span>执行提示</span></> : <><Bot size={15} /><span>NEXUS 助手</span></>}<time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</time></div>{message.role === "assistant" ? <AiMarkdown text={message.text} /> : <div className="ai-message-text">{message.text}</div>}{message.role === "user" && message.context && <details className="ai-message-context"><summary>发送时目标：{message.context.machineIds.length ? `${message.context.machineIds.slice(0, 3).join("、")}${message.context.machineIds.length > 3 ? ` 等 ${message.context.machineIds.length} 台` : ""}` : "未选择设备"}</summary><p>操作目标：{message.context.machineIds.length ? message.context.machineIds.join("、") : "未选择设备"}</p>{message.context.viewedMachineId && <p>当时查看：{message.context.viewedMachineId}（查看不等于选中）</p>}<p>页面：{viewLabels[message.context.page] || message.context.page}</p></details>}{message.jobId && <button className="ai-job-link" onClick={() => onOpenJob(message.jobId!)}>查看 CNC 任务<ArrowRight size={13} /></button>}</article>;
}


const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const asText = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";
const commandLabels: Record<string, string> = { deploy: "下发程序", start: "启动", pause: "暂停", reset: "复位" };
const approvalLabels: Record<AiApproval["status"], string> = { pending: "待确认", approved: "已确认", rejected: "已拒绝", expired: "已过期", cancelled: "已取消" };

function ApprovalCard({ approval, text, mode, canDecide, deciding, onDecide }: { approval: AiApproval; text: string; mode: FleetMode; canDecide: boolean; deciding: boolean; onDecide: (id: string, decision: "approve" | "reject") => Promise<void> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (approval.status !== "pending") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approval.status]);
  const parameters = approval.arguments;
  const preview = approval.preview ?? {};
  const program = asRecord(preview.program);
  const targets = Array.isArray(preview.targets) ? preview.targets.map(asRecord) : [];
  const targetIds = Array.isArray(parameters.machineIds) ? parameters.machineIds.map(asText).filter(Boolean) : [asText(parameters.machineId)].filter(Boolean);
  const targetRows = targets.length ? targets.map((target) => ({ id: asText(target.machineId ?? target.id), name: asText(target.machineName ?? target.name), blocker: asText(target.blocker) })) : targetIds.map((id) => ({ id, name: "", blocker: "" }));
  const command = asText(parameters.command ?? preview.command);
  const title = commandLabels[command] || approval.toolTitle;
  const programId = asText(program.id ?? parameters.programId);
  const programName = asText(program.name);
  const programVersion = asText(program.version ?? parameters.expectedProgramVersion ?? parameters.expectedVersion);
  const reason = asText(parameters.reason ?? preview.reason);
  const content = asText(parameters.content ?? parameters.programContent ?? asRecord(parameters.program).content ?? program.content);
  const expires = Date.parse(approval.expiresAt);
  const expired = approval.status === "pending" && (!Number.isFinite(expires) || now >= expires);
  const status = expired ? "expired" : approval.status;
  const active = approval.status === "pending" && !expired && canDecide;
  const environment = parameters.mode === "live" || parameters.mode === "demo" ? parameters.mode : mode;

  return <section className={`ai-approval ${status}`} aria-label={`${title}操作确认`}>
    <div className="ai-approval-heading"><ShieldCheck size={16} /><strong>{title}</strong><span>{approvalLabels[status]}</span></div>
    <div className="ai-approval-body">
      <div className="ai-approval-scope"><span className={`ai-mode ${environment}`}>{environment === "live" ? "真实设备" : "演示环境"}</span>{programId && <span>程序 {programName ? `${programName} · ` : ""}<code>{programId}</code>{programVersion && <b> v{programVersion}</b>}</span>}</div>
      {text && <p className="ai-approval-description">{text}</p>}
      {targetRows.length > 0 && <div className="ai-approval-targets"><span>目标设备 · {targetRows.length} 台</span><ul>{targetRows.map((target, index) => <li key={`${target.id}-${index}`}><span>{target.name && <b>{target.name}</b>}<code>{target.id}</code></span>{target.blocker && <small>{target.blocker}</small>}</li>)}</ul></div>}
      {reason && <p className="ai-approval-reason">原因：{reason}</p>}
      <details className="ai-approval-details"><summary>查看完整操作参数</summary>{content && <><span>程序内容</span><pre>{content}</pre></>}<span>提交参数 · {approval.toolName}</span><pre>{JSON.stringify(parameters, null, 2)}</pre>{Object.keys(preview).length > 0 && <><span>预检结果</span><pre>{JSON.stringify(preview, null, 2)}</pre></>}</details>
    </div>
    <div className="ai-approval-footer"><small>{status === "pending" ? `确认有效至 ${new Date(approval.expiresAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}` : status === "approved" ? "已确认，提交与执行结果请查看后续记录" : status === "expired" ? "确认已失效，请重新发起操作" : status === "rejected" ? "已拒绝本次操作" : "本次操作已取消"}</small>{approval.status === "pending" && !expired && <div><button type="button" className="ai-approval-reject" disabled={!active || deciding} onClick={() => void onDecide(approval.id, "reject")}>拒绝</button><button type="button" className="ai-approval-confirm" disabled={!active || deciding} onClick={() => void onDecide(approval.id, "approve")}>{deciding ? <Loader2 size={13} className="f-spin" /> : <Check size={13} />}确认{command === "deploy" ? "下发" : commandLabels[command] || "操作"}</button></div>}</div>
  </section>;
}

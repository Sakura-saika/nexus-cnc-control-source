"use client";

import { AlertTriangle, ArrowDownToLine, Check, CheckCircle2, ChevronRight, FileCode2, FolderOpen, Plus, RotateCcw, Save, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { FleetData, FleetProgram, FleetMachine } from "@/lib/fleet";
import { normalizeONumber, validateFanucProgram } from "@/lib/gcode";
import { NcEditor, type NcEditorHandle } from "./NcEditor";
import "./program-workspace.css";

type Draft = { content: string; baseContent: string; version: number };
type ProgramWorkspaceProps = {
  data: FleetData;
  busy: boolean;
  request: (payload: Record<string, unknown>) => Promise<FleetData | null>;
  onDeploy: (programId: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  initialProgramId?: string;
  initialProgramRequest?: number;
  onBrowseMachines?: () => void;
};
const approved = (program: FleetProgram) => program.status === "approved" || program.status === "deployed";
const dateLabel = (value: string) => new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

export function ProgramWorkspace({ data, busy, request, onDeploy, onDirtyChange, initialProgramId, initialProgramRequest = 0, onBrowseMachines }: ProgramWorkspaceProps) {
  const [selection, setSelection] = useState({ id: initialProgramId ?? "", requestId: initialProgramId, requestSequence: initialProgramRequest });
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [modal, setModal] = useState<"new" | "approve" | "discard" | "conflict" | null>(null);
  const [approvalVersion, setApprovalVersion] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const editorRef = useRef<NcEditorHandle>(null);
  const selectedId = selection.requestId === initialProgramId && selection.requestSequence === initialProgramRequest ? selection.id : initialProgramId;
  const program = data.programs.find((item) => item.id === selectedId) ?? data.programs[0];
  const draft = program ? drafts[program.id] : undefined;
  const content = draft?.content ?? program?.content ?? "";
  const dirty = !!draft && draft.content !== draft.baseContent;
  const conflict = !!program && !!draft && dirty && draft.version !== program.version;
  const dirtyCount = Object.values(drafts).filter((item) => item.content !== item.baseContent).length;
  const diagnostics = useMemo(() => validateFanucProgram(content, program?.oNumber), [content, program?.oNumber]);
  const errors = diagnostics.filter((item) => item.severity === "error");
  const warnings = diagnostics.filter((item) => item.severity === "warning");
  const programs = data.programs.filter((item) => `${item.oNumber} ${item.name} ${item.category} ${item.machineId ?? ""} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  const deployments = useMemo(() => {
    if (!program) return [];
    return (data.deployments ?? []).filter((item) => item.programId === program.id).sort((a, b) => a.machineId.localeCompare(b.machineId));
  }, [data.deployments, program]);

  useEffect(() => { onDirtyChange(dirtyCount > 0); }, [dirtyCount, onDirtyChange]);

  const selectProgram = (id: string) => {
    setSelection({ id, requestId: initialProgramId, requestSequence: initialProgramRequest });
    setFeedback("");
  };

  const discardDraft = () => {
    if (!program) return;
    setDrafts((previous) => { const next = { ...previous }; delete next[program.id]; return next; });
    setModal(null);
    setFeedback(`已载入 ${program.oNumber} v${program.version}，未修改程序库。`);
  };

  const save = async (expectedVersion: number) => {
    if (!program) return;
    const result = await request({ action: "saveProgram", id: program.id, content, expectedVersion });
    if (!result) { setFeedback("保存未完成，编辑内容已保留。请查看错误信息后重试。"); return; }
    const saved = result.programs.find((item) => item.id === program.id);
    setDrafts((previous) => {
      const next = { ...previous };
      const pending = previous[program.id];
      if (!pending || pending.content === content || pending.content === saved?.content) delete next[program.id];
      else next[program.id] = { content: pending.content, baseContent: saved?.content ?? content, version: saved?.version ?? expectedVersion + 1 };
      return next;
    });
    setModal(null);
    setFeedback(`${program.oNumber} 已保存为 v${saved?.version ?? expectedVersion + 1} 草稿；批准后可下发。`);
  };

  const approvalHint = !program ? "" : dirty ? "请先保存修改，再批准新版本" : errors.length ? "请先修复程序检查中的错误" : approved(program) ? "当前版本已批准" : "批准当前已保存版本";
  const deployHint = !program ? "" : dirty ? "请先保存并批准修改后的版本" : !approved(program) ? "当前版本尚未批准" : "下一步明确选择目标设备并预检";

  return <div className="pw-workspace">
    <aside className="pw-library" aria-label="平台程序库">
      <div className="pw-library-heading"><div><FolderOpen size={18} /><strong>平台程序库</strong><span>{data.programs.length}</span></div><button className="pw-icon-button" aria-label="新建程序" title="新建程序" disabled={busy} onClick={() => setModal("new")}><Plus size={18} /></button></div>
      <label className="pw-search"><Search size={16} /><input aria-label="搜索程序库" placeholder="搜索 O 号或名称" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <div className="pw-library-items">{programs.map((item) => {
        const local = drafts[item.id];
        const unsaved = !!local && local.content !== local.baseContent;
        return <button key={item.id} title={`程序 ID：${item.id}`} className={`pw-program-item ${item.id === program?.id ? "is-active" : ""}`} aria-pressed={item.id === program?.id} onClick={() => selectProgram(item.id)}><FileCode2 size={19} /><span><span className="pw-program-number">{item.oNumber}<small>v{item.version}</small>{unsaved && <i aria-label="未保存修改" title="未保存修改" />}</span><strong>{item.name}</strong><small className="pw-scope">{item.machineId ?? "未限定设备"} · #{item.id.slice(0, 8)}</small><span className={`pw-status ${approved(item) ? "approved" : "draft"}`}>{approved(item) ? "已批准" : item.status === "review" ? "待批准" : "草稿"}</span></span><ChevronRight size={14} /></button>;
      })}{!programs.length && <div className="pw-no-results">{query ? "没有匹配的程序" : "程序库尚无程序"}</div>}</div>
      <div className="pw-library-footer">{dirtyCount > 0 && <p><span className="pw-draft-dot" />{dirtyCount} 个程序有未保存修改</p>}{onBrowseMachines && <button className="pw-text-button" onClick={onBrowseMachines}><ArrowDownToLine size={15} />从设备获取程序</button>}<small>平台版本与机床内存分别管理</small></div>
    </aside>

    {program ? <section className="pw-document" aria-label={`${program.oNumber} 程序编辑`}>
      <header className="pw-document-heading"><div><span className="pw-document-number"><FileCode2 size={19} />{program.oNumber}<span className={`pw-status ${approved(program) ? "approved" : "draft"}`}>{approved(program) ? "已批准" : "草稿"}</span></span><h2>{program.name}</h2></div><div className="pw-actions"><button className="pw-button" disabled={busy || !dirty} onClick={() => conflict ? setModal("conflict") : void save(draft?.version ?? program.version)}><Save size={15} />保存版本</button><button className="pw-button" disabled={busy || dirty || !!errors.length || approved(program)} title={approvalHint} onClick={() => { setApprovalVersion(program.version); setModal("approve"); }}><ShieldCheck size={15} />批准</button><button className="pw-button primary" disabled={busy || dirty || !approved(program)} title={deployHint} onClick={() => onDeploy(program.id)}><ArrowDownToLine size={15} />下发至设备</button></div></header>
      <div className="pw-document-meta"><span>平台 v{program.version} · {dateLabel(program.updatedAt)}</span><span title={program.id}>{program.machineId ? `仅适用 ${program.machineId}` : "未限定设备，需逐机核对"} · #{program.id.slice(0, 8)}</span><span>{dirty ? `未保存 · 基于 v${draft?.version}` : "已保存"}</span><span>FANUC G-code · UTF-8</span>{dirty && <button disabled={busy} onClick={() => setModal("discard")}><RotateCcw size={13} />撤销本次修改</button>}</div>
      {conflict && <div className="pw-notice warning" role="alert"><AlertTriangle size={17} /><span>平台版本已更新为 v{program.version}。你的修改仍基于 v{draft?.version}，保存前请比较两个版本。</span><button className="pw-text-button" disabled={busy} onClick={() => setModal("conflict")}>比较版本</button></div>}
      {feedback && <div className="pw-notice" role="status"><CheckCircle2 size={16} /><span>{feedback}</span><button className="pw-icon-button" aria-label="关闭提示" onClick={() => setFeedback("")}><X size={15} /></button></div>}
      <div className="pw-editor"><NcEditor key={`${data.mode}:${program.id}`} ref={editorRef} path={`nexus://${data.mode}/${program.id}.nc`} value={content} diagnostics={diagnostics} readOnly={busy} onChange={(next) => {
        setDrafts((previous) => {
          const existing = previous[program.id];
          const baseContent = existing?.baseContent ?? program.content;
          const nextDrafts = { ...previous };
          if (next === baseContent) delete nextDrafts[program.id];
          else nextDrafts[program.id] = { content: next, baseContent, version: existing?.version ?? program.version };
          return nextDrafts;
        });
      }} /></div>
      <section className="pw-diagnostics" aria-label="程序基础检查"><div className="pw-section-heading"><strong><ShieldCheck size={15} />程序检查</strong><span className={errors.length ? "pw-error-count" : ""}>{errors.length} 错误</span><span>{warnings.length} 警告</span><small>{dirty ? "修改尚未保存，批准和下发暂不可用" : !approved(program) ? "保存 → 批准 → 选择目标设备" : "当前版本可下发；目标设备将在下一步预检"}</small></div><div className="pw-diagnostic-items">{diagnostics.map((item, index) => <button key={`${item.line}-${index}`} className={`pw-diagnostic ${item.severity}`} onClick={() => editorRef.current?.revealLine(item.line)}>{item.severity === "error" ? <X size={15} /> : item.severity === "warning" ? <AlertTriangle size={15} /> : <Check size={15} />}<span>第 {item.line} 行</span><strong>{item.message}</strong></button>)}</div><p className="pw-helper">基础检查覆盖格式与常见规则，不包含刀路仿真或碰撞检测。</p></section>
      <section className="pw-deployments" aria-label="逐台下发版本"><div className="pw-section-heading"><strong><ArrowDownToLine size={15} />设备下发版本</strong><span>{deployments.length} 台</span><small>{data.mode === "demo" ? "演示记录 · 无实体设备写入" : "每台设备分别记录最后一次成功下发"}</small></div>{deployments.length ? <div className="pw-table-scroll"><table><thead><tr><th>设备</th><th>最近下发版本</th><th>校验结果</th><th>记录时间</th></tr></thead><tbody>{deployments.map((item) => <tr key={item.machineId}><td><b>{item.machineId}</b><small>{data.machines.find((machine) => machine.id === item.machineId)?.name ?? "设备已移除"}</small></td><td><span className={`pw-version ${item.version === program.version ? "current" : "outdated"}`}>v{item.version}</span><small>{item.version === program.version ? "与平台当前版本一致" : `平台当前为 v${program.version}`}</small></td><td>{item.source === "legacy" ? <span className="pw-record-warning">历史记录 · 待核对</span> : <span className="pw-record-success">{data.mode === "demo" ? "演示下发完成" : "回读一致"}</span>}</td><td>{dateLabel(item.verifiedAt)}</td></tr>)}</tbody></table></div> : <p className="pw-empty-deployments">当前程序尚无成功下发记录。批准版本后，明确选择目标设备再下发。</p>}</section>
    </section> : <section className="pw-empty"><FileCode2 size={36} /><h2>建立统一的程序库</h2><p>新建 NC 程序，或从设备内存获取已有程序，再进行编辑、批准和下发。</p><button className="pw-button primary" disabled={busy} onClick={() => setModal("new")}><Plus size={16} />新建程序</button>{onBrowseMachines && <button className="pw-text-button" onClick={onBrowseMachines}>从设备获取程序</button>}</section>}

    {modal === "new" && <NewProgramDialog busy={busy} machines={data.machines} onClose={() => setModal(null)} onCreate={async (payload) => {
      const result = await request({ action: "createProgram", ...payload });
      if (!result) return false;
      const created = result.programs.find((item) => item.id === result.createdProgramId);
      if (created) selectProgram(created.id);
      setQuery(""); setModal(null); setFeedback("新程序已创建为草稿，可以开始编辑。"); return true;
    }} />}
    {modal === "approve" && program && <ProgramDialog title={`批准 ${program.oNumber} · v${approvalVersion}`} busy={busy} onClose={() => setModal(null)}><div className="pw-dialog-copy"><ShieldCheck size={25} /><p>批准的是当前已保存内容。之后修改会生成新的草稿版本，需要重新批准。</p></div>{approvalVersion !== program.version && <div className="pw-notice warning" role="alert"><AlertTriangle size={17} /><span>程序已更新为 v{program.version}，请关闭对话框并重新检查内容。</span></div>}{warnings.length > 0 && <div className="pw-notice warning"><AlertTriangle size={17} /><span>基础检查有 {warnings.length} 项警告，请确认已完成复核。</span></div>}<p className="pw-helper">批准本身不向设备发送程序。下发时仍需单独选择设备和检查执行条件。</p><div className="pw-dialog-actions"><button className="pw-button" disabled={busy} onClick={() => setModal(null)}>取消</button><button className="pw-button primary" disabled={busy || dirty || !!errors.length || approvalVersion !== program.version} onClick={async () => { if (await request({ action: "approveProgram", id: program.id, expectedVersion: approvalVersion })) { setModal(null); setFeedback(`${program.oNumber} v${approvalVersion} 已批准，可选择目标设备下发。`); } }}>确认批准 v{approvalVersion}</button></div></ProgramDialog>}
    {modal === "discard" && program && <ProgramDialog title="撤销未保存的修改" busy={busy} onClose={() => setModal(null)}><p>将丢弃 {program.oNumber} 在此编辑器中的未保存内容，载入平台最新 v{program.version}。已保存的版本和设备程序不会改变。</p><div className="pw-dialog-actions"><button className="pw-button" disabled={busy} onClick={() => setModal(null)}>继续编辑</button><button className="pw-button danger" disabled={busy} onClick={discardDraft}>撤销修改并载入</button></div></ProgramDialog>}
    {modal === "conflict" && program && <ProgramDialog title={`${program.oNumber} · 解决版本冲突`} wide busy={busy} onClose={() => setModal(null)}><p>平台已有 v{program.version}，你的内容基于 v{draft?.version}。请比较差异后选择保留内容。保存不会直接修改机床程序。</p><div className="pw-compare"><section><h3>平台当前版本 v{program.version}</h3><pre>{program.content}</pre></section><section><h3>我的未保存内容</h3><pre>{content}</pre></section></div><div className="pw-dialog-actions"><button className="pw-button" disabled={busy} onClick={() => setModal(null)}>返回编辑</button><button className="pw-button" disabled={busy} onClick={() => setModal("discard")}>载入平台版本</button><button className="pw-button primary" disabled={busy} onClick={() => void save(program.version)}>保留我的内容，保存为 v{program.version + 1}</button></div></ProgramDialog>}
  </div>;
}

function ProgramDialog({ title, children, onClose, busy, wide = false }: { title: string; children: ReactNode; onClose: () => void; busy: boolean; wide?: boolean }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    return () => { dialog?.close(); if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  return <dialog ref={dialogRef} className={`pw-dialog ${wide ? "wide" : ""}`} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}><header><h2 id={titleId}>{title}</h2><button className="pw-icon-button" aria-label="关闭对话框" disabled={busy} onClick={onClose}><X size={19} /></button></header><div className="pw-dialog-content">{children}</div></dialog>;
}

function NewProgramDialog({ busy, machines, onClose, onCreate }: { busy: boolean; machines: FleetMachine[]; onClose: () => void; onCreate: (payload: { oNumber: string; name: string; content: string; machineId?: string; requestId: string }) => Promise<boolean> }) {
  const [oNumber, setONumber] = useState("");
  const [name, setName] = useState("");
  const [machineId, setMachineId] = useState("");
  const submission = useRef<{ key: string; requestId: string } | null>(null);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<{ name: string; content: string } | null>(null);
  const [fileError, setFileError] = useState("");
  const [reading, setReading] = useState(false);
  const importSequence = useRef(0);
  return <ProgramDialog title="新建平台程序" busy={busy} onClose={onClose}><form onSubmit={async (event) => {
    event.preventDefault(); setError("");
    try {
      const normalized = normalizeONumber(oNumber);
      if (!name.trim()) throw new Error("请填写程序名称。");
      const input = { oNumber: normalized, name: name.trim(), content: imported?.content ?? `%\n${normalized}\n(PROGRAM DRAFT)\nG21 G17 G90\nM30\n%`, ...(machineId ? { machineId } : {}) };
      const key = JSON.stringify(input);
      if (submission.current?.key !== key) submission.current = { key, requestId: crypto.randomUUID() };
      if (!await onCreate({ ...input, requestId: submission.current.requestId })) setError("创建未完成。已保留输入，请查看错误信息后重试。");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法创建程序。"); }
  }}><label className="pw-file-import">导入 NC 文件（可选）<input type="file" accept=".nc,.cnc,.tap,.txt,text/plain" disabled={busy || reading} onChange={async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const sequence = ++importSequence.current;
    event.target.value = "";
    setReading(true); setError(""); setFileError("");
    try {
      if (file.size > 1024 * 1024) throw new Error("文件超过 1 MiB，无法导入。");
      const source = (await file.text()).replace(/\r\n?/g, "\n").replaceAll("\0", "");
      const match = source.match(/(?:^|\n)\s*(O\d{1,8})(?=[^0-9]|$)/i);
      if (!match) throw new Error("文件中没有有效的 O 程序号，请检查文件内容。");
      if (sequence !== importSequence.current) return;
      setImported({ name: file.name, content: source }); setONumber(match[1].toUpperCase()); setName(file.name.replace(/\.[^.]+$/, "").slice(0, 80));
    } catch (reason) { if (sequence === importSequence.current) { setImported(null); setFileError(reason instanceof Error ? reason.message : "无法读取此文件。"); } }
    finally { if (sequence === importSequence.current) setReading(false); }
  }} /><small>{imported ? `已读取 ${imported.name} · ${imported.content.split("\n").length} 行` : "支持 .nc / .cnc / .tap / .txt，最大 1 MiB"}</small></label>{(imported || fileError) && <button className="pw-text-button pw-clear-import" type="button" disabled={busy || reading} onClick={() => { setImported(null); setFileError(""); setError(""); }}>清除导入，使用空白模板</button>}{fileError && <p className="pw-form-error" role="alert">{fileError}</p>}<label className="pw-device-scope">适用设备<select value={machineId} onChange={event => setMachineId(event.target.value)} disabled={busy || reading}><option value="">未限定设备（需逐机核对）</option>{machines.map(machine => <option key={machine.id} value={machine.id}>{machine.id} · {machine.name}</option>)}</select><small>指定后仅允许向该设备下发；程序型号不会替代设备绑定。</small></label><div className="pw-form-fields"><label>程序号<input autoFocus value={oNumber} onChange={(event) => setONumber(event.target.value.toUpperCase())} placeholder="例如 O1001" maxLength={9} required disabled={busy || reading} readOnly={!!imported} /><small>{imported ? "使用文件中的 O 号" : "O 加 1–8 位数字；同号程序按独立 ID 管理"}</small></label><label>程序名称<input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 底座精加工" maxLength={80} required disabled={busy || reading} /></label></div><p className="pw-helper">{imported ? "文件内容将保存为程序草稿，可在编辑器中检查和修改。" : "将创建基础 NC 模板，内容保存到平台程序库。"}</p>{error && <p className="pw-form-error" role="alert">{error}</p>}<div className="pw-dialog-actions"><button className="pw-button" type="button" disabled={busy} onClick={onClose}>取消</button><button className="pw-button primary" type="submit" disabled={busy || reading || !!fileError}>{reading ? "正在读取文件…" : "创建并编辑"}</button></div></form></ProgramDialog>;
}

"use client";

import { AlertTriangle, ArrowDownToLine, CheckCircle2, ChevronRight, Cpu, Factory, FolderKanban, Loader2, Pause, Play, Plus, RotateCcw, Search, ShieldCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { commandBlocker, commandLabels, statusLabels, type Command, type FleetData, type FleetProgram } from "@/lib/fleet";
import { Button, Empty, Modal, Status, formatNumber as number } from "./ui";
import { programLabel } from "@/lib/program-label";
import { ProgramTextCheck, useProgramTextCheck } from "./ProgramTextCheck";

export function FleetTable({ data, group, setGroup, selected, selectMany, focus, busy, onCommand, onGroup, onCreateGroup, onAdd }: { data: FleetData; group: string; setGroup: (value: string) => void; selected: string[]; selectMany: (ids: string[]) => void; focus: (id: string) => void; busy: boolean; onCommand: (command: Command) => void; onGroup: () => void; onCreateGroup: () => void; onAdd: () => void }) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const filtered = data.machines.filter((machine) => (group === "all" || machine.group === group) && (filter === "all" || machine.status === filter) && `${machine.id} ${machine.name} ${machine.host} ${machine.controller}`.toLowerCase().includes(query.toLowerCase()));
  const allChecked = filtered.length > 0 && filtered.every((machine) => selected.includes(machine.id));
  const partial = !allChecked && filtered.some((machine) => selected.includes(machine.id));
  const check = useRef<HTMLInputElement>(null);
  useEffect(() => { if (check.current) check.current.indeterminate = partial; }, [partial]);
  const checkAll = () => selectMany(allChecked ? selected.filter((id) => !filtered.some((machine) => machine.id === id)) : [...new Set([...selected, ...filtered.map((machine) => machine.id)])]);
  const hiddenSelection = selected.filter((id) => !filtered.some((machine) => machine.id === id));
  const clearFilters = () => { setGroup("all"); setFilter("all"); setQuery(""); };
  return <div className="f-workbench">
    <aside className="f-group-tree" aria-label="产线筛选"><div><h2>产线 / 分组</h2><button className="f-icon-button" aria-label="新建产线分组" onClick={onCreateGroup}><Plus size={17} /></button></div><button className={group === "all" ? "active" : ""} onClick={() => setGroup("all")}><Factory size={17} /><span>全部设备</span><small>{data.machines.length}</small></button>{data.groups.map((name) => <button className={group === name ? "active" : ""} key={name} onClick={() => setGroup(name)}><FolderKanban size={16} /><span>{name}</span><small>{data.machines.filter((machine) => machine.group === name).length}</small></button>)}<p>点击设备查看详情<br />勾选设备设置操作目标</p></aside>
    <section className="f-panel f-device-list">
      <div className="f-table-toolbar"><label className="f-search"><Search size={17} /><input aria-label="搜索设备" placeholder="搜索设备名称、编号或 IP" value={query} onChange={(event) => setQuery(event.target.value)} /></label><select aria-label="设备状态筛选" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="all">全部状态</option>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><span className="f-result-count">{filtered.length} 台设备</span><Button onClick={onAdd}><Plus size={15} />登记设备</Button></div>
      <div className="f-table-scroll"><table className="f-table f-machine-table"><thead><tr><th><input ref={check} type="checkbox" aria-label="选择当前筛选中的全部设备" checked={allChecked} onChange={checkAll} disabled={!filtered.length} /></th><th>设备 / 控制器</th><th>产线</th><th>运行状态</th><th>模式</th><th>当前程序</th><th className="f-number">主轴 <small>r/min</small></th><th>连接</th><th /></tr></thead><tbody>{filtered.map((machine) => <tr key={machine.id} className={selected.includes(machine.id) ? "is-selected" : ""} onClick={() => focus(machine.id)}><td onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`选择 ${machine.id}`} checked={selected.includes(machine.id)} onChange={() => selectMany(selected.includes(machine.id) ? selected.filter((id) => id !== machine.id) : [...selected, machine.id])} /></td><td><button className="f-device-name" data-machine-id={machine.id} onClick={(event) => { event.stopPropagation(); focus(machine.id); }}><span className={`f-device-icon ${machine.status === "alarm" ? "alarm" : ""}`}><Cpu size={20} /></span><span><b>{machine.name}</b><small>{machine.id} · {machine.controller}</small></span></button></td><td className="f-secondary">{machine.group}</td><td><Status value={machine.status} /></td><td><span className="f-mode-label">{machine.mode}</span></td><td className="f-mono">{machine.program || "—"}</td><td className="f-mono f-number">{number(machine.spindle)}</td><td><span className={`f-connection-label ${machine.latency === null ? "offline" : ""}`}>{machine.latency === null ? "未连接" : `${machine.latency} ms`}</span></td><td><ChevronRight size={16} /></td></tr>)}</tbody></table></div>
      {!filtered.length && <Empty title={data.machines.length ? "没有匹配的设备" : "当前工作区还没有设备"} detail={data.machines.length ? "调整产线、状态或搜索条件。" : data.mode === "demo" ? "登记一台虚拟设备，开始验证操作流程。" : "在系统设置中登记已配置到网关的设备。"}>{data.machines.length ? <Button onClick={clearFilters}>清除筛选</Button> : <Button primary disabled={busy} onClick={onAdd}>登记设备</Button>}</Empty>}
      <div className="f-selection-area"><div className="f-selection-summary"><span><strong>{selected.length}</strong> 台操作目标</span>{selected.length > 0 ? <><div className="f-target-chips">{selected.map((id) => <button key={id} onClick={() => selectMany(selected.filter((item) => item !== id))} aria-label={`移除目标 ${id}`}>{id}<X size={12} /></button>)}</div><button className="f-text-button" onClick={() => selectMany([])}>清空</button></> : <span className="f-secondary">勾选设备后，可下发程序或执行控制</span>}</div>
        {hiddenSelection.length > 0 && <div className="f-selection-warning"><AlertTriangle size={14} />{hiddenSelection.length} 台目标位于当前筛选之外：{hiddenSelection.join("、")}<button onClick={clearFilters}>显示全部设备</button></div>}
        <div className="f-bulk-bar"><Button disabled={!selected.length || busy} onClick={onGroup}><FolderKanban size={15} />移动分组</Button><span className="f-flex-spacer" /><Button primary disabled={!selected.length || busy} onClick={() => onCommand("deploy")}><ArrowDownToLine size={15} />下发程序</Button><Button disabled={!selected.length || busy || data.mode === "live"} onClick={() => onCommand("start")}><Play size={15} />启动</Button><Button disabled={!selected.length || busy || data.mode === "live"} onClick={() => onCommand("pause")}><Pause size={15} />暂停</Button><Button disabled={!selected.length || busy || data.mode === "live"} onClick={() => onCommand("reset")}><RotateCcw size={15} />复位</Button></div>{data.mode === "live" && <p className="f-panel-note">真实设备的启动、暂停、复位尚未接入；程序下发按各设备能力与白名单逐台校验。</p>}
      </div>
    </section>
  </div>;
}

export function CommandDialog({ data, command, ids, programId, chooseTargets = false, busy, onClose, onSubmit }: { data: FleetData; command: Command; ids: string[]; programId?: string; chooseTargets?: boolean; busy: boolean; onClose: () => void; onSubmit: (payload: Record<string, unknown>) => void }) {
  const [chosen, setChosen] = useState(ids);
  const [program, setProgram] = useState(programId ?? "");
  const [frozenProgram, setFrozenProgram] = useState<FleetProgram | undefined>(() => data.programs.find((item) => item.id === programId));
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const requestId = useRef(crypto.randomUUID());
  const currentProgram = data.programs.find((item) => item.id === program);
  const versionChanged = command === "deploy" && frozenProgram && (!currentProgram || currentProgram.version !== frozenProgram.version || currentProgram.status !== frozenProgram.status);
  const targets = data.machines.filter((machine) => chosen.includes(machine.id));
  const eligible = targets.filter((machine) => !commandBlocker(machine, command, frozenProgram, data.mode));
  const textCheck = useProgramTextCheck(data.mode, command === "deploy" ? frozenProgram?.id : undefined, frozenProgram?.version, eligible.map(machine => machine.id));
  const visible = (chooseTargets ? data.machines : targets).filter((machine) => (group === "all" || machine.group === group) && `${machine.id} ${machine.name}`.toLowerCase().includes(query.toLowerCase()));
  const single = !chooseTargets && ids.length === 1;
  const title = `${single ? "" : chooseTargets ? "" : "批量"}${commandLabels[command]}${single ? ` · ${ids[0]}` : ""}`;
  return <Modal title={title} detail={`${data.mode === "demo" ? "演示环境" : "真实设备"} · ${chooseTargets ? "请明确选择本次下发的目标设备" : "仅操作以下目标设备，执行前再次检查条件"}`} wide={!single} onClose={onClose}>
    <div className="f-modal-body">
      {command === "deploy" && <label className="f-field">下发程序 / 固定版本<select disabled={busy} value={program} onChange={(event) => { setProgram(event.target.value); setFrozenProgram(data.programs.find((item) => item.id === event.target.value)); }}><option value="">请选择已批准的程序</option>{data.programs.filter((item) => ["approved", "deployed"].includes(item.status)).map((item) => <option key={item.id} value={item.id}>{programLabel(item)}</option>)}</select></label>}
      {versionChanged && <div className="f-error" role="alert">程序版本或审批状态已变化，请重新选择程序后核对。</div>}
      {chooseTargets && <div className="f-table-toolbar f-target-toolbar"><label className="f-search"><Search size={15} /><input aria-label="搜索下发目标" placeholder="搜索目标设备" value={query} onChange={(event) => setQuery(event.target.value)} /></label><select aria-label="下发目标产线" value={group} onChange={(event) => setGroup(event.target.value)}><option value="all">全部产线</option>{data.groups.map((name) => <option key={name}>{name}</option>)}</select></div>}
      <div className="f-batch-summary"><span>目标 <b>{chosen.length}</b> 台</span><span className="green">可执行 <b>{eligible.length}</b></span><span className={targets.length - eligible.length ? "orange" : "f-secondary"}>条件不符 <b>{targets.length - eligible.length}</b></span></div>
      {chooseTargets && chosen.length > 0 && <p className="f-chosen-summary">本次目标：{chosen.join("、")}</p>}
      <div className="f-batch-targets">{visible.map((machine) => { const blocker = commandBlocker(machine, command, frozenProgram, data.mode); return <label key={machine.id}>{chooseTargets && <input disabled={busy} type="checkbox" checked={chosen.includes(machine.id)} onChange={() => setChosen((current) => current.includes(machine.id) ? current.filter((id) => id !== machine.id) : [...current, machine.id])} />}<span><b>{machine.id} · {machine.name}</b><small>{blocker || "满足当前执行条件"}</small></span><Status value={machine.status} />{blocker ? <AlertTriangle size={16} className="orange" /> : <CheckCircle2 size={16} className="green" />}</label>; })}{!visible.length && <p className="f-panel-note">没有匹配的设备</p>}</div>
      {targets.length > eligible.length && <p className="f-warning-text">条件不符的设备会记录为“条件不符”，其余设备继续执行。可在任务明细中查看逐台原因。</p>}
      <label className="f-field">操作备注 <span>选填，系统会自动记录设备与操作内容</span><input disabled={busy} maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：A 线换型" /></label>
      <div className="f-modal-info"><ShieldCheck size={17} /><span>{command === "deploy" ? "下发只传输所选版本，不选择加工程序、不启动机床。真实设备回读校验，结果不明时等待核对。" : data.mode === "demo" ? "确认后只改变虚拟设备状态，结果会显示在当前页面。" : "真实机床执行控制尚未接入。"}</span></div>
      {command === "deploy" && <ProgramTextCheck check={textCheck} disabled={busy} />}
      {chosen.length > 50 && <p className="f-warning-text">每个任务最多选择 50 台设备。</p>}
    </div><div className="f-modal-actions"><Button disabled={busy} onClick={onClose}>取消</Button><Button primary disabled={busy || !!versionChanged || !eligible.length || chosen.length > 50 || (command === "deploy" && !textCheck.ready)} onClick={() => onSubmit({ action: "createJob", command, machineIds: chosen, programId: program, expectedProgramVersion: frozenProgram?.version, reason: note.trim().length >= 4 ? note.trim() : `${commandLabels[command]} · ${chosen.length} 台设备${note.trim() ? ` · ${note.trim()}` : ""}`, requestId: requestId.current })}>{busy && <Loader2 className="f-spin" size={16} />}确认{command === "deploy" ? "下发" : commandLabels[command]} · {single ? ids[0] : `${eligible.length} 台可执行`}</Button></div>
  </Modal>;
}

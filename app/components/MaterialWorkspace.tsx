"use client";
import { useRef, useState } from "react";
import type { FleetData } from "@/lib/fleet";
import { dispatchStatusLabels, type MaterialDispatch } from "@/lib/material-dispatch";
import { Button, Modal } from "./ui";
import { MaterialOverview } from "./MaterialOverview";
import { ProgramTextCheck, useProgramTextCheck } from "./ProgramTextCheck";
import { programLabel } from "@/lib/program-label";
import "./material-workspace.css";

export function MaterialWorkspace({ data, disabled, onRefresh, onBusyChange, onOpenJob }: {
  data: FleetData; disabled: boolean; onRefresh: () => Promise<void>; onBusyChange: (busy: boolean) => void; onOpenJob: (id: string) => void;
}) {
  const [tab, setTab] = useState<"dispatch" | "recipes" | "overview">("overview");
  const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false); const busyRef = useRef(false);
  const [machineId, setMachineId] = useState(""); const [materialCode, setMaterialCode] = useState("");
  const [revision, setRevision] = useState(""); const [operation, setOperation] = useState(""); const [workOrder, setWorkOrder] = useState("");
  const [name, setName] = useState(""); const [programId, setProgramId] = useState("");
  const [reviewed, setReviewed] = useState(false); const [detailId, setDetailId] = useState("");
  const [reviewedVersion, setReviewedVersion] = useState<number>();
  const [receipt, setReceipt] = useState<MaterialDispatch | null>(null);
  const submission = useRef<{ key: string; requestId: string } | null>(null);
  const workspace = data.material ?? { recipes: [], dispatches: [] };
  const detail = workspace.dispatches.find(item => item.id === detailId) ?? (receipt?.id === detailId ? receipt : null);
  const textCheck = useProgramTextCheck(data.mode, detail?.status === "awaiting_approval" ? detail.recipe?.programId : undefined, detail?.recipe?.programVersion, detail ? [detail.machineId] : []);
  const program = data.programs.find(item => item.id === programId);
  const machine = data.machines.find(item => item.id === machineId);
  const unavailable = busy || disabled;
  async function send<T = Record<string, unknown>>(input: Record<string, unknown>): Promise<T | null> {
    if (busyRef.current || disabled) return null;
    busyRef.current = true; setBusy(true); onBusyChange(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/materials", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...input, mode: data.mode }) });
      const result = await response.json() as T & { error?: string };
      if (!response.ok) throw new Error(result.error || "物料操作失败");
      return result;
    } catch (error) { setError(error instanceof Error ? error.message : "请求失败，请刷新后用相同请求重试"); return null; }
    finally { busyRef.current = false; setBusy(false); onBusyChange(false); await onRefresh(); }
  }
  async function createDispatch() {
    const input = { action: "createDispatch", machineId, materialCode, operationCode: operation, ...(revision ? { materialRevision: revision } : {}), ...(workOrder ? { workOrderNo: workOrder } : {}) };
    const key = JSON.stringify(input);
    if (submission.current?.key !== key) submission.current = { key, requestId: crypto.randomUUID() };
    const result = await send<MaterialDispatch>({ ...input, requestId: submission.current.requestId });
    if (result) { setReceipt(result); setDetailId(result.id); }
  }
  const fields = <>
    <label>目标机床<select value={machineId} disabled={unavailable} onChange={event => { setMachineId(event.target.value); setProgramId(""); setReviewed(false); }}><option value="">选择已登记设备</option>{data.machines.map(item => <option key={item.id} value={item.id}>{item.id} · {item.name}</option>)}</select></label>
    <label>物料编码<input value={materialCode} maxLength={80} disabled={unavailable} onChange={event => { setMaterialCode(event.target.value); setReviewed(false); }} placeholder="例如 MAT-001" /></label>
    <label>物料版本{tab === "dispatch" && "（可选）"}<input value={revision} maxLength={40} disabled={unavailable} onChange={event => { setRevision(event.target.value); setReviewed(false); }} placeholder={tab === "dispatch" ? "多份方案时必须填写" : "例如 A"} /></label>
    <label>工序（必填）<input value={operation} maxLength={40} required disabled={unavailable} onChange={event => { setOperation(event.target.value); setReviewed(false); }} placeholder="例如 OP10" /></label>
  </>;
  return <section className="material-workspace" aria-label="物料派发">
    <div className="material-banner"><strong>物料匹配 · 仅保存程序</strong><p>本地可独立使用。外部请求也会进入这里，需本地确认后才保存；不会选择程序或启动加工。</p></div>
    <div className="f-tabs f-page-tabs"><button className={tab === "overview" ? "active" : ""} disabled={unavailable} onClick={() => setTab("overview")}>物料工序总览</button><button className={tab === "dispatch" ? "active" : ""} disabled={unavailable} onClick={() => setTab("dispatch")}>本地派发与记录</button><button className={tab === "recipes" ? "active" : ""} disabled={unavailable} onClick={() => setTab("recipes")}>物料方案</button></div>
    {error && <p className="f-error" role="alert">{error}</p>}{notice && <p role="status" className="material-notice">{notice}</p>}
    {tab === "overview" && <MaterialOverview data={data} disabled={unavailable} onSelect={recipe => {
      setMachineId(recipe.machineId); setMaterialCode(recipe.materialCode); setRevision(recipe.materialRevision); setOperation(recipe.operationCode); setProgramId(recipe.programId); setWorkOrder(""); setReviewed(false); submission.current = null; setError(""); setNotice("已填入设备、物料版本和工序，请点击匹配方案；尚未创建派发任务。"); setTab("dispatch");
    }} />}
    <div hidden={tab === "overview"} className="material-detail-panel">
    <div className="material-card">
      <h2>{tab === "dispatch" ? "按物料查找方案" : "发布固定版本方案"}</h2>
      <p>{tab === "dispatch" ? "必须明确工序。省略物料版本时，必须只有一份匹配方案；请求 30 分钟内有效。" : "同一物料可按工序和具体机床发布多份方案。先批准各自的独立程序，再绑定固定版本。"}</p>
      <div className="material-form">{fields}{tab === "dispatch" ? <label>工单号（可选）<input value={workOrder} maxLength={80} disabled={unavailable} onChange={event => setWorkOrder(event.target.value)} /></label> : <>
        <label>方案名称<input value={name} maxLength={80} disabled={unavailable} onChange={event => { setName(event.target.value); setReviewed(false); }} /></label>
        <label>已批准的程序<select value={programId} disabled={unavailable || !machineId} onChange={event => { setProgramId(event.target.value); setReviewed(false); }}><option value="">选择程序版本</option>{data.programs.filter(item => ["approved", "deployed"].includes(item.status) && (!item.machineId || item.machineId === machineId)).map(item => <option key={item.id} value={item.id}>{programLabel(item)}</option>)}</select></label>
      </>}</div>
      {tab === "recipes" && <label className="material-review"><input type="checkbox" checked={reviewed && reviewedVersion === program?.version} disabled={unavailable} onChange={event => { setReviewed(event.target.checked); setReviewedVersion(program?.version); }} />已核对设备、物料、工序与程序版本的对应关系</label>}
      {tab === "recipes" && program && machine && <p>{program.oNumber} v{program.version} → {machine.id} · {machine.allowedPrograms.includes(Number(program.oNumber.slice(1))) && machine.programWrite ? "程序号在写入白名单中" : "程序号不在此设备写入白名单，无法发布"}</p>}
      <div className="material-actions">{tab === "dispatch" ? <>
        <Button primary disabled={unavailable || !machineId || !materialCode || !operation.trim()} onClick={() => void createDispatch()}>匹配方案</Button>
        <Button disabled={unavailable} onClick={() => { submission.current = null; setNotice("已开始新请求；下一次匹配将使用新的请求编号。"); }}>开始新请求</Button>
      </> : <Button primary disabled={unavailable || !reviewed || reviewedVersion !== program?.version || !name || !machineId || !materialCode || !revision || !operation || !program} onClick={async () => {
        const result = await send({ action: "publishRecipe", name, machineId, materialCode, materialRevision: revision, operationCode: operation, programId, expectedVersion: program?.version });
        if (result) { setReviewed(false); setNotice("方案已发布，未下发到机床。"); }
      }}>发布方案</Button>}</div>
    </div>
    {tab === "recipes" ? <div className="material-card"><h2>已发布方案 <small>{workspace.recipes.length}</small></h2>{!workspace.recipes.length ? <p>还没有物料方案。原有程序库直接下发仍可使用。</p> : <div className="material-table-wrap"><table><thead><tr><th>方案 / 物料</th><th>设备</th><th>版本 / 工序</th><th>固定程序</th><th>状态</th><th>操作</th></tr></thead><tbody>{workspace.recipes.map(item => <tr key={item.id}><td><strong>{item.name}</strong><small>{item.materialCode}</small></td><td>{item.machineId}</td><td>{item.materialRevision} / {item.operationCode}</td><td>{item.oNumber} v{item.programVersion}<small title={item.programId}>程序 ID：{item.programId}</small><small title={item.sha256}>SHA-256 {item.sha256.slice(0, 12)}…</small></td><td>{item.enabled ? "已发布" : "已停用"}</td><td><Button disabled={unavailable || !item.enabled} onClick={() => void send({ action: "disableRecipe", id: item.id })}>停用</Button></td></tr>)}</tbody></table></div>}</div> :
      <div className="material-card"><h2>派发记录 <small>{workspace.dispatches.length}</small></h2>{!workspace.dispatches.length ? <p>暂无请求。本地和外部派发记录会统一显示在这里。</p> : <div className="material-table-wrap"><table><thead><tr><th>设备 / 物料</th><th>来源</th><th>固定程序</th><th>状态 / 结果</th><th>操作</th></tr></thead><tbody>{workspace.dispatches.map(item => <tr key={item.id}><td><strong>{item.machineId}</strong><small>{item.materialCode} / {item.materialRevision ?? "—"} / {item.operationCode ?? "—"}{item.workOrderNo ? " · " + item.workOrderNo : ""}</small></td><td>{item.source === "ui" ? "本地" : item.actor}<small>{new Date(item.createdAt).toLocaleString("zh-CN")}</small></td><td>{item.recipe ? `${item.recipe.oNumber} v${item.recipe.programVersion}` : "未匹配"}</td><td><strong>{dispatchStatusLabels[item.status]}</strong><small>{item.message}</small></td><td><Button disabled={unavailable} onClick={() => setDetailId(item.id)}>{item.status === "awaiting_approval" ? "核对并确认" : "查看"}</Button></td></tr>)}</tbody></table></div>}</div>}
    </div>
    {detail && <Modal title="物料派发详情" detail={`${data.mode === "demo" ? "演示环境" : "真实设备"} · ${dispatchStatusLabels[detail.status]}`} onClose={() => { if (!busy) setDetailId(""); }}>
      <dl className="material-details"><dt>设备</dt><dd>{detail.machineId}</dd><dt>物料 / 版本 / 工序</dt><dd>{detail.materialCode} / {detail.materialRevision ?? "—"} / {detail.operationCode ?? "—"}</dd><dt>方案与程序</dt><dd>{detail.recipe ? `${detail.recipe.name} · ${detail.recipe.oNumber} v${detail.recipe.programVersion}` : "没有唯一匹配方案"}</dd><dt>平台程序 ID</dt><dd className="material-hash">{detail.recipe?.programId ?? "—"}</dd><dt>SHA-256</dt><dd className="material-hash">{detail.recipe?.sha256 ?? "—"}</dd><dt>请求编号</dt><dd className="material-hash">{detail.requestId}</dd><dt>来源</dt><dd>{detail.actor}</dd><dt>有效期至</dt><dd>{new Date(detail.expiresAt).toLocaleString("zh-CN")}</dd></dl>
      <p>{detail.message}</p>{error && <p className="f-error" role="alert">{error}</p>}
      {detail.status === "awaiting_approval" && <p className="material-notice">请核对现场设备处于 EDIT、停止且无报警。遇到同号不同内容程序会阻断，不覆盖。</p>}
      {detail.status === "awaiting_approval" && <ProgramTextCheck check={textCheck} disabled={unavailable} />}
      <div className="f-modal-actions"><Button disabled={busy} onClick={() => setDetailId("")}>关闭</Button>{detail.jobId && <Button disabled={busy} onClick={() => { setDetailId(""); onOpenJob(detail.jobId!); }}>查看任务</Button>}
        {["awaiting_approval", "queued"].includes(detail.status) && <Button disabled={unavailable} onClick={async () => { if (await send({ action: "cancelDispatch", id: detail.id })) setDetailId(""); }}>取消派发</Button>}
        {detail.status === "awaiting_approval" && <Button primary disabled={unavailable || !textCheck.ready} onClick={async () => { if (await send({ action: "approveDispatch", id: detail.id })) { setDetailId(""); setNotice("任务已提交，请以派发记录中的回读验证结果为准。"); } }}>确认仅保存，禁止运行</Button>}
      </div>
    </Modal>}
  </section>;
}

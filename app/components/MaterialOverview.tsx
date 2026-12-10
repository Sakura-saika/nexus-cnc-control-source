"use client";
import { useState } from "react";
import type { FleetData } from "@/lib/fleet";
import type { MaterialRecipe } from "@/lib/material-dispatch";
import { groupMaterialRecipes } from "@/lib/material-overview";
import { Button } from "./ui";

export function MaterialOverview({ data, disabled, onSelect }: { data: FleetData; disabled: boolean; onSelect: (recipe: MaterialRecipe) => void }) {
  const [query, setQuery] = useState("");
  const [machineId, setMachineId] = useState("");
  const groups = groupMaterialRecipes((data.material?.recipes ?? []).filter(recipe => !machineId || recipe.machineId === machineId)).filter(group => `${group.materialCode} ${group.materialRevision}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="material-overview" aria-label="物料工序总览">
    <div className="material-card"><h2>物料 → 工序 → 机床程序</h2><p>展示已发布方案。工序按编码整理，不代表加工先后或完成状态；每次只匹配选定机床的一道工序。</p><label className="material-search">查找物料<input aria-label="查找物料编码或版本" placeholder="输入物料编码或版本" value={query} onChange={event => setQuery(event.target.value)} /></label></div>
    <label className="material-search">查看机床的各道工序<select aria-label="总览机床筛选" value={machineId} onChange={event => setMachineId(event.target.value)}><option value="">全部机床</option>{data.machines.map(machine => <option key={machine.id} value={machine.id}>{machine.id} · {machine.name}</option>)}</select></label>
    {!groups.length && <div className="material-card"><p>暂无匹配的已发布方案，可在“物料方案”中按设备和工序分别发布。</p></div>}
    {groups.map(group => <article className="material-card" key={JSON.stringify([group.materialCode, group.materialRevision])}>
      <h2>{group.materialCode}<small>物料版本 {group.materialRevision} · {group.operations.length} 道工序</small></h2>
      {group.operations.map(operation => <section className="material-operation" key={operation.operationCode} aria-label={`${group.materialCode} ${operation.operationCode}`}>
        <h3>{operation.operationCode}<small>{operation.recipes.length} 台机床方案</small></h3>
        <div className="material-table-wrap"><table><thead><tr><th>具体机床</th><th>方案</th><th>独立程序 / 固定版本</th><th>有效性</th><th>操作</th></tr></thead><tbody>{operation.recipes.map(recipe => {
          const program = data.programs.find(item => item.id === recipe.programId);
          const machine = data.machines.find(item => item.id === recipe.machineId);
          const valid = !!machine && !!program && program.version === recipe.programVersion && ["approved", "deployed"].includes(program.status) && (!program.machineId || program.machineId === machine.id);
          return <tr key={recipe.id}><td><strong>{recipe.machineId}</strong><small>{machine?.name ?? "设备已移除"}</small></td><td>{recipe.name}</td><td><strong>{recipe.oNumber} v{recipe.programVersion}</strong><small>{program?.name ?? "程序已移除"}</small><small title={recipe.programId}>程序 ID：{recipe.programId}</small></td><td>{valid ? "版本有效" : "需检查并重新发布"}</td><td><Button disabled={disabled || !valid} onClick={() => onSelect(recipe)}>按此方案派发</Button></td></tr>;
        })}</tbody></table></div>
      </section>)}
    </article>)}
  </section>;
}

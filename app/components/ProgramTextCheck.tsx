"use client";
import { useEffect, useState } from "react";
import type { FleetMode } from "@/lib/fleet";
import type { ProgramTextValidation } from "@/lib/gateway";
type Row = { machineId: string; ok: boolean; message: string; validation?: ProgramTextValidation };

export function useProgramTextCheck(mode: FleetMode, programId: string | undefined, version: number | undefined, machineIds: string[]) {
  const key = programId && version && machineIds.length && machineIds.length <= 50 ? JSON.stringify({ mode, programId, expectedVersion: version, ids: [...machineIds].sort() }) : "";
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; attempt: number; rows: Row[] }>({ key: "", attempt: -1, rows: [] });
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    const input = JSON.parse(key) as { mode: FleetMode; programId: string; expectedVersion: number; ids: string[] };
    let mounted = true;
    void Promise.all(input.ids.map(async machineId => {
      try {
        const response = await fetch("/api/fleet/program-text", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify({ mode: input.mode, programId: input.programId, expectedVersion: input.expectedVersion, machineId }) });
        const result = await response.json() as { ok?: boolean; error?: string; message: string; validation: ProgramTextValidation };
        if (!response.ok || result.ok !== true) throw new Error(result.error || "字符预检失败");
        return { machineId, ok: true, message: result.message, validation: result.validation };
      } catch (error) { return { machineId, ok: false, message: controller.signal.aborted ? "字符预检超时，请重试" : error instanceof Error ? error.message : "字符预检失败" }; }
    })).then(rows => { if (mounted) setState({ key, attempt, rows }); }).finally(() => clearTimeout(timeout));
    return () => { mounted = false; clearTimeout(timeout); controller.abort(); };
  }, [key, attempt]);
  const current = state.key === key && state.attempt === attempt;
  const rows = current ? state.rows : [];
  return { rows, pending: !!key && !current, ready: !!key && current && rows.length > 0 && rows.every(row => row.ok), retry: () => setAttempt(n => n + 1) };
}

export function ProgramTextCheck({ check, disabled }: { check: ReturnType<typeof useProgramTextCheck>; disabled: boolean }) {
  return <div className="f-modal-info" aria-label="程序字符预检"><div><strong>程序字符预检</strong>{check.pending ? <p>正在检查目标机床编码，不写入程序…</p> : !check.rows.length ? <p>请选择已批准程序和可下发的目标机床。</p> : check.rows.map(row => <p key={row.machineId} className={row.ok ? "" : "f-error"}>{row.machineId}：{row.message}{row.validation ? ` · ${row.validation.textProfile.encodingName} · ${row.validation.encodedBytes} 字节` : ""}</p>)}<button className="f-button" type="button" disabled={disabled || check.pending} onClick={check.retry}>重新检查字符</button></div></div>;
}

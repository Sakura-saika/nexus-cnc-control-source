"use client";

import { AlertTriangle, Bot, CheckCircle2, Copy, KeyRound, Loader2, Plug, RefreshCw, Save, ShieldCheck, Wrench } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { aiRequest, type AiPolicy, type AiSettingsData, type AiTool } from "./ai-client";
import { Button } from "./ui";
import "./ai.css";

type SettingsForm = { provider: string; model: string; baseUrl: string; apiKey: string; policy: AiPolicy };
const formFrom = (settings: AiSettingsData): SettingsForm => ({ provider: settings.provider || "openai-compatible", model: settings.model || "", baseUrl: settings.baseUrl || "https://api.openai.com/v1", apiKey: "", policy: settings.policy || "read-only" });

export function AiSettings({ onSaved, onOpenAssistant }: { onSaved: () => void; onOpenAssistant: () => void }) {
  const [settings, setSettings] = useState<AiSettingsData | null>(null);
  const [form, setForm] = useState<SettingsForm>({ provider: "openai-compatible", model: "", baseUrl: "https://api.openai.com/v1", apiKey: "", policy: "read-only" });
  const [tools, setTools] = useState<AiTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);
  const [error, setError] = useState("");
  const [toolError, setToolError] = useState("");
  const [notice, setNotice] = useState("");
  const [verified, setVerified] = useState<boolean | null>(null);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const request = new AbortController(); controller.current = request;
    setLoading(true); setError(""); setToolError("");
    const results = await Promise.allSettled([
      aiRequest<AiSettingsData>("/settings", { signal: request.signal }),
      aiRequest<{ tools: AiTool[] }>("/tools", { signal: request.signal }),
    ]);
    if (!mounted.current || request.signal.aborted) return;
    const [configuration, inventory] = results;
    if (configuration.status === "fulfilled") { setSettings(configuration.value); setForm(formFrom(configuration.value)); }
    else setError(configuration.reason instanceof Error ? configuration.reason.message : "无法读取 AI 配置");
    if (inventory.status === "fulfilled") setTools(inventory.value.tools);
    else setToolError(inventory.reason instanceof Error ? inventory.reason.message : "工具清单暂不可用");
    setLoading(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const timer = setTimeout(() => void load(), 0);
    return () => { mounted.current = false; clearTimeout(timer); controller.current?.abort(); };
  }, [load]);

  const dirty = !!settings && (form.provider !== settings.provider || form.model !== settings.model || form.baseUrl !== settings.baseUrl || form.policy !== settings.policy || !!form.apiKey);
  const credentialTargetChanged = !!settings && (form.provider.trim() !== settings.provider || form.baseUrl.trim().replace(/\/$/, "") !== settings.baseUrl.replace(/\/$/, ""));
  const update = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) => { setForm((previous) => ({ ...previous, [key]: value })); setVerified(null); setNotice(""); };
  const save = async () => {
    setError(""); setNotice(""); setVerified(null);
    if (!form.provider.trim() || !form.model.trim() || !form.baseUrl.trim()) { setError("请填写服务提供方、模型名称和接口地址。"); return; }
    if (form.baseUrl.trim()) {
      try { if (!["http:", "https:"].includes(new URL(form.baseUrl.trim()).protocol)) throw new Error(); }
      catch { setError("接口地址需要以 http:// 或 https:// 开头。"); return; }
    }
    setBusy("save");
    try {
      const result = await aiRequest<AiSettingsData>("/settings", { method: "PUT", body: JSON.stringify({ ...form, provider: form.provider.trim(), model: form.model.trim(), baseUrl: form.baseUrl.trim(), apiKey: form.apiKey || undefined }) });
      if (!mounted.current) return;
      setSettings(result); setForm(formFrom(result)); setNotice("AI 配置已保存。可以验证连接或打开助手。"); onSaved();
    } catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { if (mounted.current) setBusy(null); }
  };
  const check = async () => {
    setBusy("check"); setError(""); setNotice("");
    try {
      const result = await aiRequest<{ ok: boolean; message: string }>("/check", { method: "POST", body: "{}" });
      if (!mounted.current) return;
      setVerified(result.ok); if (result.ok) setNotice(result.message); else setError(result.message);
      onSaved();
    } catch (reason) { if (mounted.current) { setVerified(false); setError(reason instanceof Error ? reason.message : "连接验证失败"); } }
    finally { if (mounted.current) setBusy(null); }
  };

  return <div className="ai-settings">
    <section className="f-panel">
      <div className="f-section-heading"><div><h2><Bot size={18} />AI 助手 · Pi Agent</h2><p>连接模型服务，使用当前工作区的设备、程序和任务工具。</p></div><div className={`ai-health ${settings?.available ? settings.configured ? "ready" : "pending" : "offline"}`}><i />{loading ? "读取中" : !settings?.available ? "Agent 服务未连接" : settings.configured ? "已配置模型" : "等待配置模型"}</div></div>
      <div className="ai-settings-body">
        {error && <div className="ai-notice error" role="alert"><AlertTriangle size={17} /><span>{error}</span></div>}
        {notice && <div className="ai-notice success" role="status"><CheckCircle2 size={17} /><span>{notice}</span></div>}
        {!loading && settings && !settings.available && <div className="ai-notice warning"><Plug size={17} /><span>{settings.error || "本地 Pi Agent 服务尚未启动或无法连接。启动服务后刷新即可配置和使用助手。"}</span></div>}
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) void save(); }}>
          <fieldset disabled={loading || !!busy || !settings?.available} className="ai-config-fields">
            <div className="f-form-grid"><label className="f-field">服务提供方<select value={form.provider} onChange={(event) => { const provider = event.target.value; setForm((previous) => ({ ...previous, provider, baseUrl: ["https://api.openai.com/v1", "https://api.anthropic.com"].includes(previous.baseUrl) ? provider === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1" : previous.baseUrl })); setVerified(null); setNotice(""); }}><option value="openai-compatible">OpenAI 兼容接口</option><option value="openai">OpenAI Responses</option><option value="anthropic">Anthropic</option></select><span>按模型服务使用的协议选择</span></label><label className="f-field">模型名称<input value={form.model} onChange={(event) => update("model", event.target.value)} placeholder="填写该接口可用的模型 ID" required autoComplete="off" /><span>与模型服务中的 ID 保持一致</span></label><label className="f-field full">模型接口地址<input type="url" value={form.baseUrl} onChange={(event) => update("baseUrl", event.target.value)} placeholder="https://api.openai.com/v1" required autoComplete="off" /><span>本地兼容服务例如 http://127.0.0.1:11434/v1；远程接口使用 HTTPS。</span></label><label className="f-field full">API Key<div className="ai-secret-field"><KeyRound size={16} /><input type="password" value={form.apiKey} onChange={(event) => update("apiKey", event.target.value)} placeholder={credentialTargetChanged ? "连接已更换，请重新填写所需凭据" : settings?.hasApiKey ? "同一供应商与地址，留空保留原密钥" : "输入模型服务 API Key"} autoComplete="new-password" spellCheck={false} /></div><span>{credentialTargetChanged ? "供应商或地址已改变，留空会清除旧密钥；新服务需要认证时请重新填写。本地无认证接口可留空。" : settings?.hasApiKey ? "同一供应商与接口地址下，留空保留原密钥；更换供应商或地址后需要重新填写。保存后清空输入。" : form.provider === "openai-compatible" ? "本地无认证接口可留空。前端不持久化或回显密钥。" : "密钥保存在本地 Agent 服务，前端不持久化或回显。"}</span></label></div>
            <div className="ai-policy"><h3><ShieldCheck size={16} />执行权限</h3><label className={form.policy === "read-only" ? "selected" : ""}><input type="radio" name="ai-policy" value="read-only" checked={form.policy === "read-only"} onChange={() => update("policy", "read-only")} /><span><b>只读分析</b><small>查询状态、程序和任务，解释报警与检查结果。</small></span></label><label className={form.policy === "demo-control" ? "selected" : ""}><input type="radio" name="ai-policy" value="demo-control" checked={form.policy === "demo-control"} onChange={() => update("policy", "demo-control")} /><span><b>允许演示环境操作</b><small>管理虚拟设备、程序与任务，执行和下发需逐次确认；真实环境仅查询。</small></span></label><label className={form.policy === "confirm-control" ? "selected" : ""}><input type="radio" name="ai-policy" value="confirm-control" checked={form.policy === "confirm-control"} onChange={() => update("policy", "confirm-control")} /><span><b>确认后操作 · 含真实设备</b><small>允许修改、执行和下发。每次操作先展示目标、参数与程序版本，经你确认后提交。</small></span></label></div>
          </fieldset>
          <div className="ai-config-actions"><span>{verified === true ? "连接验证成功" : dirty ? "有未保存的配置" : "先保存配置，再验证模型连接"}</span><Button disabled={loading || !!busy || dirty} onClick={() => void load()}><RefreshCw size={15} />刷新</Button><Button disabled={loading || !!busy || dirty || !settings?.available || !settings.configured} onClick={() => void check()}>{busy === "check" ? <Loader2 className="f-spin" size={15} /> : <Plug size={15} />}验证连接</Button><button className="f-button primary" type="submit" disabled={loading || !!busy || !settings?.available}>{busy === "save" ? <Loader2 className="f-spin" size={15} /> : <Save size={15} />}保存配置</button></div>
        </form>
      </div>
    </section>
    <section className="f-panel"><div className="f-section-heading"><div><h2><Plug size={18} />MCP 工具接入</h2><p>将 CNC 工作区工具提供给支持 MCP 的客户端。</p></div><Button disabled={!settings?.configured || !settings.available} onClick={onOpenAssistant}>打开助手</Button></div><div className="ai-settings-body"><label className="f-field">接入地址<div className="ai-endpoint"><input readOnly value={settings?.mcpEndpoint || "服务启动后显示 MCP 地址"} aria-label="MCP 接入地址" /><Button disabled={!settings?.mcpEndpoint} onClick={async () => { try { await navigator.clipboard.writeText(settings!.mcpEndpoint); setNotice("MCP 地址已复制。"); } catch { setError("无法访问剪贴板，请选中地址手动复制。"); } }}><Copy size={15} />复制</Button></div></label><p className="ai-help">MCP 访问凭据由服务进程的环境变量配置；界面不显示或复制凭据。AI 助手与外部 MCP 客户端共用服务端工具权限检查。</p>{toolError && <div className="ai-notice warning"><AlertTriangle size={16} /><span>{toolError}</span></div>}<div className="ai-tools-heading"><Wrench size={16} /><strong>已开放工具</strong><span>{tools.length}</span></div><div className="ai-tools">{tools.map((tool) => <details key={tool.name}><summary><strong title={tool.name}>{tool.title || tool.name}</strong><span>{tool.annotations?.readOnlyHint === true ? "读取" : "受控操作"}</span></summary><p className="ai-tool-identifier">工具标识：<code>{tool.name}</code></p><p>{tool.description}</p><pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>)}{!tools.length && !toolError && <p className="ai-help">{loading ? "正在读取工具清单…" : "服务尚未返回可用工具。"}</p>}</div></div></section>
  </div>;
}

"use client";
import { useRef, useState } from "react";
import { decodeNcFile, ncFileEncodings, type DecodedNcFile, type NcFileEncoding } from "@/lib/nc-file";
type ImportedFile = { name: string; content: string };

export function NcFileImport({ busy, onChange, onReadingChange }: { busy: boolean; onChange: (file: ImportedFile | null, error: string) => void; onReadingChange: (reading: boolean) => void }) {
  const [source, setSource] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [encoding, setEncoding] = useState<NcFileEncoding>("auto");
  const [decoded, setDecoded] = useState<DecodedNcFile | null>(null);
  const [error, setError] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [reading, setReading] = useState(false);
  const sequence = useRef(0);
  function decode(file: { name: string; bytes: Uint8Array }, selected: NcFileEncoding) {
    setReviewed(false); setDecoded(null); setError("");
    onChange(null, "请核对导入预览并勾选确认");
    try { setDecoded(decodeNcFile(file.bytes, selected)); }
    catch (reason) { const message = reason instanceof Error ? reason.message : "无法读取文件"; setError(message); onChange(null, message); }
  }
  return <div className="pw-nc-import">
    <label className="pw-file-import">导入 NC 文件（可选）<input type="file" accept=".nc,.cnc,.tap,.txt,text/plain" disabled={busy || reading} onChange={async event => {
      const file = event.target.files?.[0]; if (!file) return;
      const ticket = ++sequence.current; event.target.value = "";
      setReading(true); onReadingChange(true); setSource(null); setDecoded(null); setReviewed(false); setError(""); onChange(null, "正在读取文件");
      try {
        if (file.size > 1024 * 1024) throw new Error("文件超过 1 MiB，无法导入");
        const next = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
        if (ticket !== sequence.current) return;
        setSource(next); setEncoding("auto"); decode(next, "auto");
      } catch (reason) { if (ticket === sequence.current) { const message = reason instanceof Error ? reason.message : "无法读取文件"; setError(message); onChange(null, message); } }
      finally { if (ticket === sequence.current) { setReading(false); onReadingChange(false); } }
    }} /><small>{source?.name ?? "支持 .nc / .cnc / .tap / .txt，最大 1 MiB"}</small></label>
    {source && <>
      <label className="pw-device-scope">文件编码<select aria-label="NC 文件编码" value={encoding} disabled={busy || reading} onChange={event => { const selected = event.target.value as NcFileEncoding; setEncoding(selected); decode(source, selected); }}>{ncFileEncodings.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <p className="pw-helper">文件编码只影响导入。机床接收编码由对应网关配置；不同编码可能都能解码，请核对中文是否与原文件一致。</p>
    </>}
    {error && <p className="pw-form-error" role="alert">{error}</p>}
    {decoded && <><p className="pw-helper">已按 {decoded.encoding} 读取 · {decoded.bytes} 字节 · {decoded.content.split("\n").length} 行{decoded.nonAscii ? " · 含中文或其他非 ASCII 字符" : ""}</p><pre className="pw-import-preview" aria-label="NC 导入内容预览" tabIndex={0}>{decoded.content}</pre><label className="pw-import-review"><input type="checkbox" checked={reviewed} disabled={busy} onChange={event => { setReviewed(event.target.checked); onChange(event.target.checked ? { name: source!.name, content: decoded.content } : null, event.target.checked ? "" : "请核对导入预览并勾选确认"); }} />已核对预览中的中文、程序号及正文与原文件一致</label></>}
    {(source || error) && <button className="pw-text-button pw-clear-import" type="button" disabled={busy || reading} onClick={() => { sequence.current++; setSource(null); setDecoded(null); setReviewed(false); setError(""); onChange(null, ""); }}>清除导入，使用空白模板</button>}
  </div>;
}

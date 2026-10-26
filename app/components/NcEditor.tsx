"use client";

import Editor, { loader, type BeforeMount, type OnMount } from "@monaco-editor/react";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { ProgramDiagnostic } from "@/lib/gcode";

export type NcEditorHandle = { revealLine: (line: number) => void };

const beforeMount: BeforeMount = (monaco) => {
  if (!monaco.languages.getLanguages().some((language: { id: string }) => language.id === "fanuc-gcode")) {
    monaco.languages.register({ id: "fanuc-gcode" });
    monaco.languages.setMonarchTokensProvider("fanuc-gcode", {
      ignoreCase: true,
      tokenizer: { root: [[/\([^)]*\)/, "comment"], [/;.*$/, "comment"], [/^\s*O\d+/, "type.identifier"], [/\bG\d+(?:\.\d+)?\b/, "keyword"], [/\bM\d+\b/, "keyword.control"], [/\b[XYZABCIJKRFSHTDPQUNW][-+]?\d*\.?\d+\b/, "number"], [/#(?:\d+|\[[^\]]+\])/, "variable"], [/\b(?:IF|THEN|GOTO|WHILE|DO|END|EQ|NE|GT|LT|GE|LE|AND|OR|XOR)\b/, "operator"], [/%/, "delimiter"]] },
    });
  }
  monaco.editor.defineTheme("nexus-engineering", {
    base: "vs", inherit: true,
    rules: [{ token: "comment", foreground: "6B7A88" }, { token: "keyword", foreground: "135FAD", fontStyle: "bold" }, { token: "keyword.control", foreground: "AD4518", fontStyle: "bold" }, { token: "number", foreground: "80541B" }, { token: "variable", foreground: "7E48AA" }, { token: "type.identifier", foreground: "167852", fontStyle: "bold" }],
    colors: { "editor.background": "#FFFFFF", "editorLineNumber.foreground": "#81909C", "editorLineNumber.activeForeground": "#344554", "editor.lineHighlightBackground": "#F5F7F9", "editorCursor.foreground": "#CB5B20", "editor.selectionBackground": "#DCE9F7", "editor.inactiveSelectionBackground": "#E9EEF3" },
  });
};

export const NcEditor = forwardRef<NcEditorHandle, {
  path: string; value: string; diagnostics: ProgramDiagnostic[]; readOnly?: boolean;
  onChange: (value: string) => void;
}>(function NcEditor({ path, value, diagnostics, readOnly, onChange }, ref) {
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState(false);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const diagnosticsRef = useRef(diagnostics);

  useEffect(() => {
    let active = true;
    import("./monaco-runtime").then(({ monaco }) => {
      loader.config({ monaco });
      if (active) setReady(true);
    }).catch(() => { if (active) setFailure(true); });
    return () => { active = false; };
  }, []);

  useImperativeHandle(ref, () => ({ revealLine(line) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
  } }), []);

  const markDiagnostics = (items: ProgramDiagnostic[]) => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!model || !monaco) return;
    monaco.editor.setModelMarkers(model, "nexus-validator", items.filter((item) => item.severity !== "info").map((item) => {
      const line = Math.max(1, Math.min(item.line, model.getLineCount()));
      return { startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: model.getLineMaxColumn(line), message: item.message, severity: item.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning };
    }));
  };

  useEffect(() => {
    diagnosticsRef.current = diagnostics;
    markDiagnostics(diagnostics);
  }, [diagnostics, path]);

  if (failure) return <div className="pw-editor-fallback"><p role="status">编辑器未能加载。可继续编辑纯文本，保存与检查功能仍可使用。</p><textarea aria-label="NC 程序内容" value={value} readOnly={readOnly} spellCheck={false} onChange={(event) => onChange(event.target.value)} /></div>;
  if (!ready) return <div className="pw-editor-loading" role="status">正在加载本地 NC 编辑器…</div>;
  return <Editor height="100%" path={path} language="fanuc-gcode" theme="nexus-engineering" value={value} beforeMount={beforeMount} onMount={(editor, monaco) => { editorRef.current = editor; monacoRef.current = monaco; markDiagnostics(diagnosticsRef.current); }} onChange={(next) => onChange(next ?? "")} options={{ editContext: false, ariaLabel: "NC 程序内容", readOnly, fontSize: 14, lineHeight: 24, fontFamily: "SFMono-Regular, Consolas, monospace", minimap: { enabled: false }, automaticLayout: true, scrollBeyondLastLine: false, padding: { top: 16, bottom: 16 }, renderLineHighlight: "all", tabSize: 2, wordWrap: "off", fixedOverflowWidgets: true, bracketPairColorization: { enabled: true } }} />;
});

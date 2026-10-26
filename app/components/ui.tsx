"use client";

import { Cpu, X } from "lucide-react";
import { statusLabels, type MachineStatus } from "@/lib/fleet";
import { useEffect, useRef, type ReactNode } from "react";

export function Button({ children, onClick, disabled, primary, danger, title, className = "" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; primary?: boolean; danger?: boolean; title?: string; className?: string }) {
  return <button type="button" className={`f-button ${primary ? "primary" : ""} ${danger ? "danger" : ""} ${className}`} onClick={onClick} disabled={disabled} title={title}>{children}</button>;
}

export function Modal({ title, detail, children, onClose, wide = false }: { title: string; detail?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const container = dialog.current;
    container?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close.current(); }
      if (event.key !== "Tab" || !container) return;
      const elements = [...container.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]')].filter((element) => element.getClientRects().length > 0);
      const first = elements[0], last = elements.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === container)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === container)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", keyboard); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return <div className="f-modal-backdrop"><div ref={dialog} tabIndex={-1} className={`f-modal ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}><div className="f-modal-heading"><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div><button className="f-icon-button" aria-label="关闭对话框" onClick={onClose}><X size={20} /></button></div>{children}</div></div>;
}

export const formatTime = (value: string) => value ? new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z").toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—";
export const formatNumber = (value: number | null) => value === null ? "—" : value.toLocaleString("en-US");
export function Status({ value }: { value: MachineStatus }) { return <span className={`f-status is-${value}`}><i />{statusLabels[value]}</span>; }
export function Empty({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) { return <div className="f-empty"><Cpu size={30} /><strong>{title}</strong><p>{detail}</p>{children}</div>; }

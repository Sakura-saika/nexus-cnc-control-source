"use client";

import { memo } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import "./ai-markdown.css";

const plugins = [remarkGfm];

function safeLink(url: string) {
  const normalized = defaultUrlTransform(url);
  // Generated links may navigate only after an explicit click; images never load.
  return /^(?:https?:\/\/|mailto:|#)/i.test(normalized) ? normalized : "";
}

const components: Components = {
  a: ({ href, title, children }) => href
    ? <a href={href} title={title} target={href.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span className="ai-markdown-image">[图片{alt ? `：${alt}` : ""}]</span>,
  table: ({ children }) => <div className="ai-markdown-table" tabIndex={0} role="region" aria-label="表格，可横向滚动"><table>{children}</table></div>,
  pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
  input: ({ checked }) => <input type="checkbox" checked={!!checked} disabled aria-label={checked ? "已完成" : "未完成"} />,
};

/** Reparse each text snapshot so incomplete streamed blocks remain valid React. */
export const AiMarkdown = memo(function AiMarkdown({ text }: { text: string }) {
  return <div className="ai-markdown"><Markdown remarkPlugins={plugins} components={components} skipHtml urlTransform={safeLink}>{text}</Markdown></div>;
});

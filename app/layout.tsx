import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "NEXUS CNC · 设备管理与控制平台",
  description: "统一 CNC 设备工作台，支持程序版本、单台与批量操作、后台任务和独立演示环境。",
  applicationName: "NEXUS CNC",
  openGraph: {
    title: "NEXUS CNC · 设备管理与控制平台",
    description: "真实网关连接、NC 程序获取与受控上传、设置写入与完整审计。",
    type: "website",
    locale: "zh_CN",
  },
  twitter: {
    card: "summary_large_image",
    title: "NEXUS CNC · 设备管理与控制平台",
    description: "真实网关连接、NC 程序获取与受控上传、设置写入与完整审计。",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        {children}
      </body>
    </html>
  );
}

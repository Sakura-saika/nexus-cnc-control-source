import { FleetConsole } from "./FleetConsole";
export const dynamic = "force-dynamic";
// 本地操作员：当前工作区使用本机访问，真实操作通过服务端网关执行。
export default function Home() { return <FleetConsole />; }

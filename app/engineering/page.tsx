import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";
// Preserve existing bookmarks while all device tools live in one workspace.
export default function Engineering() {
  redirect("/");
}

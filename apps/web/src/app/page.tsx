import { redirect } from "next/navigation";
import { preload } from "react-dom";
import { Landing } from "@/components/landing/landing";
import markedPages from "@/components/landing/pages-marked.webp";
import plainPages from "@/components/landing/pages-plain.webp";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** "2026–27": a new school year starts in August. */
function schoolYear(now: Date): string {
  const start = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
}

export default async function Home() {
  if (await getSessionUser()) redirect("/dashboard");
  // The page reads them with fetch() to show real progress, so preload them the same way.
  for (const { src } of [plainPages, markedPages])
    preload(src, { as: "fetch", crossOrigin: "anonymous" });
  return <Landing schoolYear={schoolYear(new Date())} />;
}

import { redirect } from "next/navigation";
import { Landing } from "@/components/landing/landing";
import { preloadPages } from "@/components/sky/pages";
import { getSessionUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** "2026–27": a new school year starts in August. */
function schoolYear(now: Date): string {
  const start = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  return `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
}

export default async function Home() {
  if (await getSessionUser()) redirect("/dashboard");
  preloadPages();
  return <Landing schoolYear={schoolYear(new Date())} />;
}

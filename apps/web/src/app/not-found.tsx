import Link from "next/link";
import { SkyScreen } from "@/components/sky-screen";

/** A wrong address, or a task, test or study pack that is gone (or was never this student's). */
export default function NotFound() {
  return (
    <SkyScreen
      label="Page not found"
      title={["Page", "not found"]}
      lead="The link may be wrong, or the page may have been removed."
    >
      <Link className="button" href="/dashboard">
        Go to dashboard
      </Link>
    </SkyScreen>
  );
}

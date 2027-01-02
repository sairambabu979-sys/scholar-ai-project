import Link from "next/link";
import { requirePageUser } from "@/lib/session";
import { SignOutButton } from "@/components/sign-out-button";
import { DeviceTimezone } from "@/components/device-timezone";
import { savedTimeZone } from "@/lib/services";
import { AppNavigation } from "@/components/app-navigation";
import { SchoolLogo } from "@/components/school-logo";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();
  const timezone = await savedTimeZone(user.id);
  return (
    <div className="app-shell">
      <div className="app-main-column">
        <header className="app-bar">
          <Link href="/dashboard" className="brand">
            <SchoolLogo />
            <strong>DoMyDamnHW</strong>
          </Link>
          <AppNavigation />
          <div className="app-user glass">
            <span className="app-user-name" data-testid="signed-in-as">
              {user.name}
            </span>
            <SignOutButton />
          </div>
        </header>
        <main id="main" className="app-content">
          {children}
          <DeviceTimezone saved={timezone} />
        </main>
      </div>
    </div>
  );
}

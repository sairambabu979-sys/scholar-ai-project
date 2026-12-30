import Link from "next/link";
import { requirePageUser } from "@/lib/session";
import { SignOutButton } from "@/components/sign-out-button";
import { DeviceTimezone } from "@/components/device-timezone";
import { savedTimeZone } from "@/lib/services";
import { AppNavigation } from "@/components/app-navigation";
import { ProceduralBackground } from "@/components/procedural-background";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();
  const timezone = await savedTimeZone(user.id);
  return (
    <div className="app-shell">
      <ProceduralBackground />
      <aside className="app-sidebar" aria-label="Scholar AI workspace">
        <Link href="/dashboard" className="brand">
          <span className="brand-mark" aria-hidden="true">
            S
          </span>
          <span className="brand-copy">
            <strong>Scholar AI</strong>
            <span>Study workspace</span>
          </span>
        </Link>
        <p className="sidebar-label">Workspace</p>
        <AppNavigation />
        <div className="sidebar-footer">
          <span className="sidebar-footer-mark" aria-hidden="true">
            ◇
          </span>
          <p>
            <strong>Built for focus</strong>
            <span>Your work stays yours.</span>
          </p>
        </div>
      </aside>
      <div className="app-main-column">
        <header className="app-topbar">
          <span className="topbar-caption">Plan clearly. Study with confidence.</span>
          <div className="topbar-user">
            <span className="topbar-name" data-testid="signed-in-as">
              {user.name}
            </span>
            <SignOutButton />
          </div>
        </header>
        <main id="main" className="app-content">
          <DeviceTimezone saved={timezone} />
          {children}
        </main>
      </div>
    </div>
  );
}

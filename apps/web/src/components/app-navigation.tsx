"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_LINKS } from "./nav-links";

export function AppNavigation() {
  const pathname = usePathname();

  return (
    <nav className="app-nav glass" aria-label="Main">
      {NAV_LINKS.map(({ href, label }) => {
        const active =
          pathname === href ||
          (href === "/dashboard" && pathname.startsWith("/tasks/")) ||
          (href === "/study" && pathname.startsWith("/study/"));
        return (
          <Link
            key={href}
            href={href}
            className="app-nav-link"
            aria-current={active ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

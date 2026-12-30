"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/study", label: "Test prep" },
  { href: "/onboarding", label: "Setup", minor: true },
  { href: "/settings", label: "Settings", minor: true },
];

export function AppNavigation() {
  const pathname = usePathname();

  return (
    <nav className="app-nav" aria-label="Main">
      {links.map(({ href, label, minor }) => {
        const active =
          pathname === href ||
          (href === "/dashboard" && pathname.startsWith("/tasks/")) ||
          (href === "/study" && pathname.startsWith("/study/"));
        return (
          <Link
            key={href}
            href={href}
            className={minor ? "app-nav-link app-nav-minor" : "app-nav-link"}
            aria-current={active ? "page" : undefined}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

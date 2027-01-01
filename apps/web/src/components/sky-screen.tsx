import Link from "next/link";
import { Hero } from "@/components/hero";
import { SchoolLogo } from "@/components/school-logo";

/** A page outside the signed-in app: one screen of sky, with the next step floating on it. */
export function SkyScreen(props: {
  label: string;
  title: React.ComponentProps<typeof Hero>["title"];
  now?: string;
  lead: string;
  children: React.ReactNode;
}) {
  return (
    <div className="app-main-column sky-screen">
      <header className="app-bar">
        <Link href="/" className="brand">
          <SchoolLogo />
          <strong>Scholar AI</strong>
        </Link>
      </header>
      <main id="main" className="app-content">
        <Hero label={props.label} title={props.title} now={props.now}>
          <p className="hero-lead">{props.lead}</p>
          <div className="sky-screen-step">{props.children}</div>
        </Hero>
      </main>
    </div>
  );
}

import { redirect } from "next/navigation";
import { DEMO_USERS } from "@scholar/db";
import { getSessionUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { SignInForm } from "@/components/sign-in-form";
import { ProceduralBackground } from "@/components/procedural-background";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  if (await getSessionUser()) redirect("/dashboard");
  const env = serverEnv();
  const demo = env.integrationsMode === "mock" && !env.isProduction;
  return (
    <main id="main" className="sign-in-main">
      <ProceduralBackground />
      <section className="hero hero-full-bleed sign-in-hero" aria-label="Sign in">
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="brand sign-in-brand">
              <span className="brand-mark" aria-hidden="true">
                S
              </span>
              <strong>Scholar AI</strong>
            </p>
            <h1>Sign in</h1>
            <p className="hero-subhead">
              Your calm workspace for deadlines, study plans, and focused work.
            </p>
          </div>
        </div>
      </section>
      <div className="sign-in-shell">
        <SignInForm
          demoUsers={demo ? DEMO_USERS.map((u) => ({ email: u.email, name: u.name })) : []}
          googleEnabled={env.google.signInConfigured}
        />
      </div>
    </main>
  );
}

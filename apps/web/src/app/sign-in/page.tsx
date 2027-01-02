import { redirect } from "next/navigation";
import { DEMO_USERS } from "@scholar/db";
import { getSessionUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { SignInForm } from "@/components/sign-in-form";
import { SkyScreen } from "@/components/sky-screen";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  if (await getSessionUser()) redirect("/dashboard");
  const env = serverEnv();
  const demo = env.integrationsMode === "mock" && !env.isProduction;
  return (
    <SkyScreen
      label="Sign in"
      title="Sign in"
      now="to start."
      lead="Your calm workspace for deadlines, study plans, and focused work."
    >
      <SignInForm
        demoUsers={demo ? DEMO_USERS.map((u) => ({ email: u.email, name: u.name })) : []}
        googleEnabled={env.google.signInConfigured}
      />
    </SkyScreen>
  );
}

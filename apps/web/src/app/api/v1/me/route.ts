import { getProfile } from "@scholar/db";
import { apiRoute, jsonData, notFound } from "@/lib/api";
import { db } from "@/lib/db";
import { AI_DATA_USE_NOTICE_VERSION } from "@scholar/services";
import { aiAvailability, canvasAvailability, googleConnectionDeps } from "@/lib/services";
import { serverEnv } from "@/lib/server-env";

export const dynamic = "force-dynamic";

export const GET = apiRoute({}, async ({ user, requestId }) => {
  const profile = await getProfile(db(), user.id);
  if (!profile) throw notFound();
  const env = serverEnv();
  const ai = aiAvailability();
  return jsonData(
    {
      id: profile.id,
      name: profile.name,
      email: profile.email,
      timezone: profile.timezone,
      onboardingCompleted: Boolean(profile.preference.onboardingCompletedAt),
      syncEnabled: profile.preference.syncEnabled,
      consent: {
        aiDataUse:
          profile.preference.aiDataUseNoticeVersion === AI_DATA_USE_NOTICE_VERSION
            ? (profile.preference.aiDataUseConsent ?? null)
            : null,
        noticeVersion: AI_DATA_USE_NOTICE_VERSION,
      },
      aiDailyLimitUsd:
        profile.preference.aiDailyLimitUsd === null
          ? null
          : Number(profile.preference.aiDailyLimitUsd),
      noCourseMode: profile.preference.noCourseMode,
      capabilities: {
        integrationsMode: env.integrationsMode,
        googleTasksRead:
          env.integrationsMode === "mock"
            ? "mock"
            : googleConnectionDeps()
              ? "live"
              : "unavailable",
        googleTasksWrite: "unavailable",
        canvas: canvasAvailability(),
        aiAssistance: ai.available ? (ai.plan.simulated ? "mock" : "live") : "unavailable",
      },
    },
    requestId,
  );
});

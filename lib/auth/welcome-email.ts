import "server-only";
import { getAppSettings } from "@/lib/settings";
import { renderEmailTemplate } from "@/lib/email-templates";
import { sendEmailDetailed } from "@/lib/notifications/email";
import { getAuthUserState, upsertAuthUserState } from "@/lib/auth/account-state";
import { resolveAppUrl } from "@/lib/app-url";

/**
 * The welcome email for a self-registered account, sent once: when the
 * office switches the account on, or straight away for an account that was
 * already on. Recorded as sent only when the provider accepted it.
 */
export async function sendWelcomeEmailOnce(user: { id: string; email: string; name: string | null; role: string }, req?: Request): Promise<boolean> {
  const state = await getAuthUserState(user.id);
  if (state?.welcomeEmailSent) return false;
  const settings = await getAppSettings();
  const template = renderEmailTemplate(settings, "welcomeAccount", {
    userName: user.name ?? user.email,
    role: user.role.replace(/_/g, " "),
    email: user.email,
    tempPassword: "",
    welcomeNote: "",
    actionUrl: resolveAppUrl("/onboarding", req),
    actionLabel: "Complete onboarding",
  });
  const result = await sendEmailDetailed({ to: user.email, subject: template.subject, html: template.html });
  if (result.ok) await upsertAuthUserState(user.id, { welcomeEmailSent: true });
  return result.ok;
}

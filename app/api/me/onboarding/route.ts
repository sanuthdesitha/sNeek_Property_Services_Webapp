import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { getUserExtendedProfile, upsertUserExtendedProfile } from "@/lib/accounts/user-details";
import {
  getAuthUserState,
  getMissingRequiredProfileFields,
  upsertAuthUserState,
} from "@/lib/auth/account-state";
import { notifyAdminsOfNewProfile } from "@/lib/notifications/profile-created";
import { onboardingProfileSchema } from "@/lib/validations/user";
import { getValidationErrorMessage } from "@/lib/validations/errors";
import { BankDetailsError, planBankWrite } from "@/lib/banking/bank-details";
import { fillEmptyBankRecord, writeBothBankRecords } from "@/lib/banking/bank-records";
import { loadNotificationWording } from "@/lib/notifications/wording/render";

export async function GET() {
  try {
    const session = await requireSession();
    const user = await db.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, name: true, email: true, phone: true, role: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const [extendedProfile, state] = await Promise.all([
      getUserExtendedProfile(user.id),
      getAuthUserState(user.id),
    ]);
    const missingFields = getMissingRequiredProfileFields(user.role, extendedProfile);
    const tutorialSeen = state?.tutorialSeen === true;
    const requiresOnboarding = state?.requiresOnboarding === true;

    return NextResponse.json({
      user,
      extendedProfile,
      state: {
        requiresOnboarding,
        tutorialSeen,
      },
      missingFields,
      onboardingComplete: tutorialSeen && missingFields.length === 0,
    });
  } catch (err: any) {
    const status = err.message === "UNAUTHORIZED" ? 401 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const session = await requireSession();
    const body = onboardingProfileSchema.parse(await req.json().catch(() => ({})));

    const user = await db.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, role: true, name: true, phone: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    // The onboarding form is filled from the profile record. A changed number
    // must be typed twice and is then written to both bank records; untouched
    // numbers are left alone in both.
    const profileBefore = await getUserExtendedProfile(user.id);
    const bankPlan = body.bankDetails
      ? planBankWrite({
          submitted: { bsb: body.bankDetails.bsb ?? "", accountNumber: body.bankDetails.accountNumber ?? "" },
          confirmation: { bsb: body.bankDetails.bsbConfirm, accountNumber: body.bankDetails.accountNumberConfirm },
          formRecord: profileBefore?.bankDetails ?? null,
        })
      : null;

    const userUpdate: { name?: string; phone?: string | null } = {};
    if (body.name !== undefined) userUpdate.name = body.name;
    if (body.phone !== undefined) userUpdate.phone = body.phone || null;
    if (Object.keys(userUpdate).length > 0) {
      await db.user.update({ where: { id: user.id }, data: userUpdate });
    }

    const resolvedContactNumber =
      body.contactNumber !== undefined ? body.contactNumber : body.phone !== undefined ? body.phone : undefined;

    const upsertedProfile = await upsertUserExtendedProfile(user.id, {
      businessName: body.businessName,
      abn: body.abn,
      address: body.address,
      contactNumber: resolvedContactNumber,
      // Names only here. The numbers are written below, to both records.
      bankDetails: body.bankDetails
        ? {
            accountName: body.bankDetails.accountName ?? "",
            bankName: body.bankDetails.bankName ?? "",
            bsb: profileBefore?.bankDetails?.bsb ?? "",
            accountNumber: profileBefore?.bankDetails?.accountNumber ?? "",
          }
        : undefined,
    });
    if (body.bankDetails && bankPlan?.action === "write-both") {
      await writeBothBankRecords({
        userId: user.id,
        actorUserId: user.id,
        source: "onboarding",
        entry: {
          ...bankPlan.numbers,
          accountName: body.bankDetails.accountName ?? "",
          bankName: body.bankDetails.bankName ?? "",
        },
      });
    }
    if (body.bankDetails) {
      await fillEmptyBankRecord({ userId: user.id, actorUserId: user.id, source: "onboarding" });
    }
    const extendedProfile =
      (bankPlan?.action === "write-both" ? await getUserExtendedProfile(user.id) : null) ?? upsertedProfile;

    const currentState = await getAuthUserState(user.id);
    const missingFields = getMissingRequiredProfileFields(user.role as Role, extendedProfile);
    const tutorialSeen = body.tutorialSeen ?? currentState?.tutorialSeen ?? false;
    const requiresOnboarding = currentState?.requiresOnboarding
      ? !(tutorialSeen && missingFields.length === 0)
      : false;

    const wasOnboardingRequired = currentState?.requiresOnboarding === true;
    const nextState = await upsertAuthUserState(user.id, {
      tutorialSeen,
      requiresOnboarding,
    });

    if (wasOnboardingRequired && !nextState.requiresOnboarding && !currentState?.profileCreationNotified) {
      const fullUser = await db.user.findUnique({
        where: { id: user.id },
        select: { id: true, name: true, email: true, role: true, createdAt: true },
      });
      if (fullUser) {
        await notifyAdminsOfNewProfile({
          userId: fullUser.id,
          userName: fullUser.name ?? fullUser.email,
          email: fullUser.email,
          role: fullUser.role,
          createdVia: (await loadNotificationWording("office.new_profile")).line("via-onboarding", "INBOX", {}),
          createdAt: fullUser.createdAt,
        });
        await upsertAuthUserState(user.id, { profileCreationNotified: true });
      }
    }

    return NextResponse.json({
      ok: true,
      extendedProfile,
      missingFields,
      state: {
        requiresOnboarding: nextState.requiresOnboarding,
        tutorialSeen: nextState.tutorialSeen,
      },
      onboardingComplete: nextState.tutorialSeen && missingFields.length === 0,
    });
  } catch (err: any) {
    if (err instanceof BankDetailsError) {
      return NextResponse.json({ error: err.message, code: err.code, field: err.field }, { status: 400 });
    }
    const status = err.message === "UNAUTHORIZED" ? 401 : 400;
    return NextResponse.json({ error: getValidationErrorMessage(err, "Could not save onboarding.") }, { status });
  }
}

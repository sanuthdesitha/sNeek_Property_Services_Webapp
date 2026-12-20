import { NextRequest, NextResponse } from "next/server";
import { Role } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { maskPayrollIdentity } from "@/lib/accounts/bank-mask";
import { db } from "@/lib/db";
import { getUserExtendedProfile, upsertUserExtendedProfile } from "@/lib/accounts/user-details";
import { verifySensitiveAction, isSensitiveRefusal } from "@/lib/security/admin-verification";
import { updateUserByAdminSchema } from "@/lib/validations/user";
import { getValidationErrorMessage } from "@/lib/validations/errors";
import { BankDetailsError, digitsOnly, planBankWrite } from "@/lib/banking/bank-details";
import { writeBothBankRecords } from "@/lib/banking/bank-records";
import {
  normalizeClientEmail,
  syncClientContactFromPrimaryUser,
} from "@/lib/clients/contact-sync";
import { autoAssignCleanerLearning, ensureDefaultLearningPaths } from "@/lib/workforce/service";
import { assertAnotherActiveAdmin, leavesAdminSet } from "@/lib/accounts/account-status";
import { loadPersonProfile } from "@/lib/accounts/person-profile";
import { toPersonProfile } from "@/lib/accounts/person-types";
import { personCapabilities, resolveAccountsViewer } from "@/lib/accounts/viewer";
import { completeAccountApproval, type ApprovalFollowUp } from "@/lib/auth/approval-follow-up";

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN]);
    const body = updateUserByAdminSchema.parse(await req.json());

    const existing = await db.user.findUnique({
      where: { id: params.id },
      select: { id: true, email: true, role: true, isActive: true, clientId: true },
    });
    if (!existing) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    const existingExtended = await getUserExtendedProfile(existing.id);

    if (existing.id === session.user.id) {
      if (body.role && body.role !== Role.ADMIN) {
        return NextResponse.json({ error: "You cannot demote your own admin account." }, { status: 400 });
      }
      if (body.isActive === false) {
        return NextResponse.json({ error: "You cannot disable your own account." }, { status: 400 });
      }
    }

    const nextEmail = body.email !== undefined ? normalizeClientEmail(body.email) : undefined;
    if (nextEmail && nextEmail !== existing.email.toLowerCase()) {
      const conflict = await db.user.findUnique({ where: { email: nextEmail }, select: { id: true } });
      if (conflict && conflict.id !== existing.id) {
        return NextResponse.json({ error: "Email is already in use." }, { status: 409 });
      }
    }

    let nextClientId: string | null | undefined = existing.clientId;
    if (body.role && body.role !== Role.CLIENT) {
      nextClientId = null;
    }
    if (body.role === Role.CLIENT || (body.role === undefined && existing.role === Role.CLIENT)) {
      if (body.clientId !== undefined) {
        if (body.clientId === null || body.clientId === "") {
          return NextResponse.json({ error: "Client accounts must be linked to a client profile." }, { status: 400 });
        }
        const client = await db.client.findUnique({
          where: { id: body.clientId },
          select: { id: true, isActive: true },
        });
        if (!client || !client.isActive) {
          return NextResponse.json({ error: "Selected client does not exist or is inactive." }, { status: 400 });
        }
        nextClientId = client.id;
      }
      if (!nextClientId) {
        return NextResponse.json({ error: "Client accounts must be linked to a client profile." }, { status: 400 });
      }
    }

    const targetRole = body.role ?? existing.role;
    const nextBusinessName =
      body.businessName !== undefined ? body.businessName?.trim() || null : existingExtended?.businessName ?? null;
    const nextAbn = body.abn !== undefined ? body.abn?.trim() || null : existingExtended?.abn ?? null;
    const nextAddress =
      body.address !== undefined ? body.address?.trim() || null : existingExtended?.address ?? null;
    const nextContactNumber =
      body.contactNumber !== undefined
        ? body.contactNumber?.trim() || null
        : existingExtended?.contactNumber ?? null;
    const nextJobTitle =
      body.jobTitle !== undefined ? body.jobTitle?.trim() || null : existingExtended?.jobTitle ?? null;
    const nextDepartment =
      body.department !== undefined ? body.department?.trim() || null : existingExtended?.department ?? null;
    const nextBaseLocation =
      body.baseLocation !== undefined
        ? body.baseLocation?.trim() || null
        : existingExtended?.baseLocation ?? null;
    // The editor is filled from the profile record, or from the pay record
    // when there is no profile record. A changed BSB or account number must be
    // typed twice and is then written to both; untouched numbers are left
    // alone, so saving a job title never copies one record over the other.
    const payRecord = body.bankDetails
      ? await db.user.findUnique({ where: { id: existing.id }, select: { bankBsb: true, bankAccountNumber: true } })
      : null;
    const profileBank = existingExtended?.bankDetails ?? null;
    const payBank =
      payRecord?.bankBsb || payRecord?.bankAccountNumber
        ? { bsb: payRecord.bankBsb ?? "", accountNumber: payRecord.bankAccountNumber ?? "" }
        : null;
    const submittedBank = body.bankDetails
      ? { bsb: body.bankDetails.bsb ?? "", accountNumber: body.bankDetails.accountNumber ?? "" }
      : null;
    // An older editor is filled from the profile record only. Blank numbers
    // from it, when the profile record never held any, are not a request to
    // clear the pay record.
    const blankOverPayRecordOnly =
      submittedBank !== null && !profileBank && !digitsOnly(submittedBank.bsb) && !digitsOnly(submittedBank.accountNumber);
    const bankPlan =
      body.bankDetails && submittedBank && !blankOverPayRecordOnly
        ? planBankWrite({
            submitted: submittedBank,
            confirmation: { bsb: body.bankDetails.bsbConfirm, accountNumber: body.bankDetails.accountNumberConfirm },
            formRecord: profileBank ?? payBank,
          })
        : null;
    const nextBankDetails =
      body.bankDetails !== undefined
        ? body.bankDetails
          ? {
              accountName: body.bankDetails.accountName?.trim() ?? "",
              bankName: body.bankDetails.bankName?.trim() ?? "",
              bsb: body.bankDetails.bsb?.trim() ?? "",
              accountNumber: body.bankDetails.accountNumber?.trim() ?? "",
            }
          : null
        : existingExtended?.bankDetails ?? null;

    const data: Record<string, unknown> = {};
    if (body.name !== undefined) data.name = body.name;
    if (nextEmail !== undefined) data.email = nextEmail;
    if (body.phone !== undefined) data.phone = body.phone?.trim() || null;
    if (body.role !== undefined) data.role = body.role;
    if (body.isActive !== undefined) data.isActive = body.isActive;
    if (body.profileEditingEnabled !== undefined) {
      data.profileEditingEnabled = body.profileEditingEnabled;
    }
    if (nextClientId !== undefined) data.clientId = nextClientId;

    const updated = await db.$transaction(async (tx) => {
      // The last active admin can be neither disabled nor demoted. Checked
      // inside this transaction under the admin-set lock (lib/accounts/account-status).
      if (leavesAdminSet(existing, { role: body.role, isActive: body.isActive })) {
        await assertAnotherActiveAdmin(tx, existing.id);
      }
      const nextUser = await tx.user.update({
        where: { id: params.id },
        data,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          phone: true,
          isActive: true,
          emailVerified: true,
          clientId: true,
          client: { select: { id: true, name: true } },
        },
      });

      if (
        nextUser.role === Role.CLIENT &&
        nextUser.clientId &&
        (body.email !== undefined || body.phone !== undefined)
      ) {
        await syncClientContactFromPrimaryUser(tx, {
          clientId: nextUser.clientId,
          userId: nextUser.id,
          email: body.email !== undefined ? nextUser.email : undefined,
          phone: body.phone !== undefined ? (nextUser.phone ?? null) : undefined,
        });
      }

      if (body.isActive === false) {
        await tx.session.deleteMany({ where: { userId: params.id } });
      }

      return nextUser;
    });

    await upsertUserExtendedProfile(updated.id, {
      businessName: nextBusinessName,
      abn: nextAbn,
      address: nextAddress,
      contactNumber: nextContactNumber,
      jobTitle: nextJobTitle,
      department: nextDepartment,
      baseLocation: nextBaseLocation,
      bankDetails: nextBankDetails,
    });
    if (body.bankDetails && bankPlan?.action === "write-both") {
      await writeBothBankRecords({
        userId: updated.id,
        actorUserId: session.user.id,
        source: "office account editor",
        entry: {
          ...bankPlan.numbers,
          accountName: body.bankDetails.accountName?.trim() ?? "",
          bankName: body.bankDetails.bankName?.trim() ?? "",
        },
      });
    }
    if (updated.role === Role.CLEANER) {
      await ensureDefaultLearningPaths(session.user.id);
      await autoAssignCleanerLearning(updated.id, session.user.id);
    }

    const extendedProfile = await getUserExtendedProfile(updated.id);

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "UPDATE_USER_ACCOUNT",
        entity: "User",
        entityId: updated.id,
        before: existing as any,
        after: data as any,
      },
    });

    // An account waiting for approval (owner decisions 2026-12-14: a
    // self-registration, or a maintenance worker a client added): switching it
    // on ends the wait and sends its one follow-up — the welcome email, or the
    // worker's set-password invitation (lib/auth/approval-follow-up.ts).
    let registrationApproved = false;
    let approvalFollowUp: ApprovalFollowUp | null = null;
    if (body.isActive === true && updated.isActive) {
      approvalFollowUp = await completeAccountApproval(
        { id: updated.id, email: updated.email, name: updated.name ?? null, role: updated.role },
        session.user.id,
        req,
      );
      registrationApproved = approvalFollowUp.approved;
    }

    return NextResponse.json({ ...updated, extendedProfile, registrationApproved, approvalFollowUp });
  } catch (err: any) {
    if (err instanceof BankDetailsError) {
      return NextResponse.json({ error: err.message, code: err.code, field: err.field }, { status: 400 });
    }
    const status = err.message === "UNAUTHORIZED" ? 401 : err.message === "FORBIDDEN" ? 403 : 400;
    return NextResponse.json({ error: getValidationErrorMessage(err, "Update failed.") }, { status });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN]);
    const body = await req.json().catch(() => ({}));
    await verifySensitiveAction(session.user.id, body?.security);
    if (params.id === session.user.id) {
      return NextResponse.json({ error: "You cannot delete your own account." }, { status: 400 });
    }

    const existing = await db.user.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        _count: {
          select: {
            // Real operational / financial history that must be preserved —
            // these block a hard delete (disable the account instead). Since
            // 2026-12-14 (security review) the account's own audit trail also
            // blocks it: deleting the account used to delete that trail.
            jobAssignments: true,
            timeLogs: true,
            formSubmissions: true,
            payAdjustmentRequests: true,
            payAdjustmentReviews: true,
            auditLogs: true,
          },
        },
      },
    });
    if (!existing) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const protectedCount =
      existing._count.jobAssignments +
      existing._count.timeLogs +
      existing._count.formSubmissions +
      existing._count.payAdjustmentRequests +
      existing._count.payAdjustmentReviews;

    if (existing._count.auditLogs > 0) {
      return NextResponse.json(
        {
          error:
            "This account has activity history. Disable it instead — disabling logs it out and stops all notifications immediately, and the history is kept.",
          code: "ACCOUNT_HAS_HISTORY",
        },
        { status: 409 }
      );
    }

    if (protectedCount > 0) {
      return NextResponse.json(
        {
          error:
            "This account has operational history (jobs, time logs, forms or pay records). Disable it instead — disabling logs it out and stops all notifications immediately.",
        },
        { status: 409 }
      );
    }

    await db.$transaction(async (tx) => {
      // Clean up the account's personal/owned records that hold a required FK
      // back to the user, then delete the user. An account with audit rows is
      // refused above, so no history is removed here.
      await tx.notification.deleteMany({ where: { userId: params.id } });
      await tx.userNotificationPreference.deleteMany({ where: { userId: params.id } });
      await tx.pushSubscription.deleteMany({ where: { userId: params.id } });
      await tx.userPushDevice.deleteMany({ where: { userId: params.id } });
      await tx.webAuthnCredential.deleteMany({ where: { userId: params.id } });
      await tx.session.deleteMany({ where: { userId: params.id } });
      await tx.account.deleteMany({ where: { userId: params.id } });
      await tx.user.delete({ where: { id: params.id } });
    });

    await db.auditLog.create({
      data: {
        userId: session.user.id,
        action: "DELETE_USER_ACCOUNT",
        entity: "User",
        entityId: params.id,
      },
    });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    const prismaCode = err?.code ?? err?.cause?.code;
    // A remaining required foreign key (e.g. QA reviews, cases, documents the
    // account is still referenced by) — guide the admin to disable instead.
    if (prismaCode === "P2003") {
      return NextResponse.json(
        {
          error:
            "This account is still linked to other records (e.g. QA reviews, cases, or documents) and can't be fully deleted. Disable it instead — that logs it out and stops all notifications immediately.",
        },
        { status: 409 }
      );
    }
    const status =
      err.message === "UNAUTHORIZED"
        ? 401
        : err.message === "FORBIDDEN"
          ? 403
          : isSensitiveRefusal(err)
            ? 423
            : 400;
    return NextResponse.json({ error: err.message ?? "Delete failed." }, { status });
  }
}

/**
 * One account for the Accounts person panel, plus what the viewer may do with
 * it. ADMIN and OPS_MANAGER, as the account page always was. Secrets (password
 * hash, 2FA secret, invitation token, admin PIN) are never selected.
 */
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const session = await requireRole([Role.ADMIN, Role.OPS_MANAGER]);
    const raw = await loadPersonProfile(params.id);
    if (!raw) return NextResponse.json({ error: "User not found." }, { status: 404 });
    const viewer = await resolveAccountsViewer(session.user);
    const profile = toPersonProfile(raw);
    // Full bank account numbers go to administrators only (security review 2026-12-14).
    const shown = viewer.isAdmin ? profile : { ...profile, payroll: maskPayrollIdentity(profile.payroll) };
    return NextResponse.json({ profile: shown, capabilities: personCapabilities(viewer) });
  } catch (err: any) {
    const status = err?.message === "UNAUTHORIZED" ? 401 : err?.message === "FORBIDDEN" ? 403 : 500;
    return NextResponse.json({ error: status === 500 ? "Could not load this account." : err.message }, { status });
  }
}

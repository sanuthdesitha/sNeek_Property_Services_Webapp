import { z } from "zod";
import {
  optionalAbnSchema,
  optionalAccountNumberSchema,
  optionalAddressSchema,
  optionalAustralianMobileSchema,
  optionalAustralianPhoneSchema,
  optionalBsbSchema,
  optionalBusinessNameSchema,
  optionalEmailSchema,
  requiredEmailSchema,
  requiredNameSchema,
} from "@/lib/validations/common";

const adminCreateRoleSchema = z.enum([
  "ADMIN",
  "OPS_MANAGER",
  "QA_INSPECTOR",
  "CLEANER",
  "CLIENT",
  "LAUNDRY",
  "MAINTENANCE",
  // A VA is always created against a client — the superRefine below makes
  // clientId compulsory for this role. A VA with no client would reach
  // requireClientPortal() with nothing to scope to.
  "VA",
]);
const registerRoleSchema = z.enum(["CLEANER", "CLIENT"]);

const bankDetailsSchema = z
  .object({
    accountName: z.string().trim().max(160).optional(),
    bankName: z.string().trim().max(160).optional(),
    bsb: optionalBsbSchema,
    accountNumber: optionalAccountNumberSchema,
    bsbConfirm: z.string().trim().max(16).optional(),
    accountNumberConfirm: z.string().trim().max(32).optional(),
  })
  .optional();

const optionalProfileLabelSchema = z.string().trim().max(160).optional();

export const createUserByAdminSchema = z
  .object({
    name: requiredNameSchema,
    email: requiredEmailSchema,
    // When `invite` is true (default), no password is required — the
    // recipient sets one via the invitation link. When `invite` is false,
    // an admin-chosen password is required.
    invite: z.boolean().optional().default(true),
    password: z.string().min(10, "Password must be at least 10 characters").optional(),
    role: adminCreateRoleSchema,
    phone: optionalAustralianMobileSchema,
    clientId: z.string().trim().optional(),
    clientName: optionalBusinessNameSchema,
    clientAddress: optionalAddressSchema,
    clientNotes: z.string().trim().max(4000).optional(),
    businessName: optionalBusinessNameSchema,
    abn: optionalAbnSchema,
    address: optionalAddressSchema,
    contactNumber: optionalAustralianPhoneSchema,
    jobTitle: optionalProfileLabelSchema,
    department: optionalProfileLabelSchema,
    baseLocation: optionalProfileLabelSchema,
    bankDetails: bankDetailsSchema,
    /** Operations managers: starting packs at Manage (Invite person, 2026-11-16). Nothing ticked by default. */
    opsPacks: z.array(z.string().trim().max(60)).max(60).optional(),
    /** Laundry accounts: the laundry partner they work for (optional). */
    laundrySupplierId: z.string().trim().max(64).optional(),
    /** SMS with the invitation link; off unless ticked. */
    sendSms: z.boolean().optional().default(false),
    /** Repeat-safe submit: the same key from the same person returns the first result. */
    idempotencyKey: z.string().trim().regex(/^[A-Za-z0-9_-]{8,80}$/).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.invite === false && !value.password) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Password is required when not sending an invitation.",
        path: ["password"],
      });
    }
    // A VA acts on behalf of exactly one client. Without a clientId the
    // account is unreachable — requireClientPortal() has nothing to scope to —
    // so this is a hard requirement of the role, not a UI convention.
    if (value.role === "VA" && !value.clientId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A VA account must be linked to a client.",
        path: ["clientId"],
      });
    }
  });

export const registerSchema = z
  .object({
    name: requiredNameSchema,
    email: requiredEmailSchema,
    password: z.string().min(10, "Password must be at least 10 characters"),
    role: registerRoleSchema,
    phone: optionalAustralianMobileSchema,
    clientName: optionalBusinessNameSchema,
    // Optional (2026-12-18): a household client is named after the person.
    clientAddress: optionalAddressSchema,
  });

export const updateUserByAdminSchema = z.object({
  name: requiredNameSchema.optional(),
  email: optionalEmailSchema,
  phone: optionalAustralianMobileSchema.nullable().optional(),
  role: z.enum(["ADMIN", "OPS_MANAGER", "QA_INSPECTOR", "CLEANER", "CLIENT", "LAUNDRY", "MAINTENANCE"]).optional(),
  isActive: z.boolean().optional(),
  profileEditingEnabled: z.boolean().optional(),
  clientId: z.string().trim().nullable().optional(),
  businessName: optionalBusinessNameSchema.nullable().optional(),
  abn: optionalAbnSchema.nullable().optional(),
  address: optionalAddressSchema.nullable().optional(),
  contactNumber: optionalAustralianPhoneSchema.nullable().optional(),
  jobTitle: optionalProfileLabelSchema.nullable().optional(),
  department: optionalProfileLabelSchema.nullable().optional(),
  baseLocation: optionalProfileLabelSchema.nullable().optional(),
  bankDetails: bankDetailsSchema.nullable().optional(),
});

export const onboardingProfileSchema = z.object({
  name: requiredNameSchema.optional(),
  phone: optionalAustralianMobileSchema,
  businessName: optionalBusinessNameSchema,
  abn: optionalAbnSchema,
  address: optionalAddressSchema,
  contactNumber: optionalAustralianPhoneSchema,
  bankDetails: z
    .object({
      accountName: z.string().trim().max(160).optional(),
      bankName: z.string().trim().max(160).optional(),
      bsb: optionalBsbSchema,
      accountNumber: optionalAccountNumberSchema,
      // The second entry of each number (lib/banking/bank-details.ts).
      bsbConfirm: z.string().trim().max(16).optional(),
      accountNumberConfirm: z.string().trim().max(32).optional(),
    })
    .optional(),
  tutorialSeen: z.boolean().optional(),
});

export const profileUpdateSchema = z.object({
  name: requiredNameSchema.optional(),
  phone: optionalAustralianMobileSchema,
  email: optionalEmailSchema,
  image: z.string().trim().max(4000).nullable().optional(),
});

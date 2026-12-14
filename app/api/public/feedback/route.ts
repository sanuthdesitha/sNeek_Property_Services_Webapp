import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { isFeedbackTokenShape } from "@/lib/public-site/feedback-token";
import { limitPublicRequest } from "@/lib/security/public-rate-limit";

const schema = z.object({
  // cuid (old links), tk_… (earlier re-sent links) or fb_… (new links).
  token: z.string().refine(isFeedbackTokenShape, "Feedback request not found."),
  rating: z.number().int().min(1).max(5),
  // Client-perspective aspect ratings (optional) — a satisfaction review, NOT a
  // QA inspection. These never touch QAReview.
  cleanlinessRating: z.number().int().min(1).max(5).nullable().optional(),
  communicationRating: z.number().int().min(1).max(5).nullable().optional(),
  valueRating: z.number().int().min(1).max(5).nullable().optional(),
  wouldRecommend: z.boolean().nullable().optional(),
  comment: z.string().trim().max(4000).optional().default(""),
});

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const limited = await limitPublicRequest(req, "feedback");
    if (limited) return limited;
    const body = schema.parse(await req.json());

    const existing = await db.jobFeedback.findUnique({
      where: { token: body.token },
      select: { id: true, tokenExpiresAt: true },
    });

    if (!existing) {
      return NextResponse.json({ error: "Feedback request not found." }, { status: 404 });
    }
    if (new Date(existing.tokenExpiresAt).getTime() <= Date.now()) {
      return NextResponse.json({ error: "This feedback link has expired." }, { status: 400 });
    }

    const updated = await db.jobFeedback.update({
      where: { token: body.token },
      data: {
        rating: body.rating,
        cleanlinessRating: body.cleanlinessRating ?? null,
        communicationRating: body.communicationRating ?? null,
        valueRating: body.valueRating ?? null,
        wouldRecommend: body.wouldRecommend ?? null,
        comment: body.comment || null,
        submittedAt: new Date(),
      },
    });

    return NextResponse.json({ ok: true, feedback: { id: updated.id, rating: updated.rating, submittedAt: updated.submittedAt } });
  } catch (err: any) {
    return NextResponse.json({ error: err instanceof z.ZodError ? "Check your rating and try again." : "Could not save feedback." }, { status: 400 });
  }
}

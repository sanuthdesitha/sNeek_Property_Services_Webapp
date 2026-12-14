import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { limitPublicRequest } from "@/lib/security/public-rate-limit";
import { ratingTokenStatus } from "@/lib/client/ratings";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const limited = await limitPublicRequest(req, "rating");
    if (limited) return limited;
    const body = (await req.json()) as {
      jobId?: string;
      token?: string;
      score?: number;
      comment?: string;
    };
    const jobId = String(body.jobId ?? "").trim();
    const token = String(body.token ?? "").trim();
    const score = Number(body.score ?? 0);
    const comment = typeof body.comment === "string" ? body.comment.trim().slice(0, 4000) : "";
    if (!jobId || !token || !Number.isFinite(score) || score < 1 || score > 5) {
      return NextResponse.json({ error: "Invalid rating payload." }, { status: 400 });
    }

    const job = await db.job.findUnique({
      where: { id: jobId },
      select: { id: true, scheduledDate: true, property: { select: { clientId: true } } },
    });
    if (!job?.id) {
      return NextResponse.json({ error: "Job not found." }, { status: 404 });
    }
    const clientId = job.property?.clientId ?? null;
    if (!clientId) {
      return NextResponse.json({ error: "Job not found." }, { status: 404 });
    }
    const tokenStatus = ratingTokenStatus(job.id, clientId, token, { jobDate: job.scheduledDate });
    if (tokenStatus === "expired") {
      return NextResponse.json({ error: "This rating link has expired." }, { status: 410 });
    }
    if (tokenStatus !== "valid") {
      return NextResponse.json({ error: "Invalid rating token." }, { status: 403 });
    }

    const rating = await db.clientSatisfactionRating.upsert({
      where: { jobId: job.id },
      create: { jobId: job.id, clientId, score: Math.round(score), comment: comment || null },
      update: { score: Math.round(score), comment: comment || null },
    });

    return NextResponse.json({ ok: true, rating: { score: rating.score, comment: rating.comment } });
  } catch (error: any) {
    return NextResponse.json({ error: "Could not save rating." }, { status: 400 });
  }
}

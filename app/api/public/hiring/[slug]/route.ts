import { NextRequest, NextResponse } from "next/server";
import { getPublicHiringPosition, submitHiringApplication } from "@/lib/workforce/service";
import { limitPublicRequest } from "@/lib/security/public-rate-limit";
import { answersWithCheckedResume, checkedResume } from "@/lib/workforce/hiring-resume";

export async function GET(req: NextRequest, { params }: { params: { slug: string } }) {
  try {
    const limited = await limitPublicRequest(req, "hiringRead");
    if (limited) return limited;
    const position = await getPublicHiringPosition(params.slug);
    if (!position || !position.isPublished) {
      return NextResponse.json({ error: "Position not found." }, { status: 404 });
    }
    return NextResponse.json(position);
  } catch (err: any) {
    return NextResponse.json({ error: "Could not load position." }, { status: 400 });
  }
}

export async function POST(req: NextRequest, { params }: { params: { slug: string } }) {
  try {
    const limited = await limitPublicRequest(req, "hiringApply");
    if (limited) return limited;
    const body = await req.json().catch(() => ({}));
    const fullName = typeof body?.fullName === "string" ? body.fullName.trim() : "";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!fullName || !email || !email.includes("@")) {
      return NextResponse.json({ error: "Full name and valid email are required." }, { status: 400 });
    }
    const resume = checkedResume(body?.resumeKey);
    const rawAnswers = body?.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : {};
    const application = await submitHiringApplication({
      slug: params.slug,
      fullName,
      email,
      phone: typeof body?.phone === "string" ? body.phone : null,
      answers: answersWithCheckedResume(rawAnswers, body?.resumeUrl, resume),
      resumeUrl: resume.resumeUrl,
      resumeKey: resume.resumeKey,
      coverLetter: typeof body?.coverLetter === "string" ? body.coverLetter : null,
    });
    return NextResponse.json({ ok: true, applicationId: application.id });
  } catch (err: any) {
    if (err?.message === "NOT_FOUND") return NextResponse.json({ error: "Position not found." }, { status: 404 });
    return NextResponse.json({ error: "Your application could not be sent. Please try again." }, { status: 400 });
  }
}


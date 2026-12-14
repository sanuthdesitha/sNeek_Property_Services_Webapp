import { NextRequest, NextResponse } from "next/server";
import { getQuizForToken, submitQuizForToken } from "@/lib/workforce/quiz";
import { limitPublicRequest } from "@/lib/security/public-rate-limit";

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = await limitPublicRequest(req, "quizRead");
  if (limited) return limited;
  const quiz = await getQuizForToken(params.token);
  if (!quiz) return NextResponse.json({ error: "Quiz not found." }, { status: 404 });
  return NextResponse.json(quiz);
}

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  try {
    const limited = await limitPublicRequest(req, "quizSubmit", params.token.slice(0, 16));
    if (limited) return limited;
    const body = await req.json().catch(() => ({}));
    const answers = body?.answers && typeof body.answers === "object" ? body.answers : {};
    const result = await submitQuizForToken(params.token, answers);
    return NextResponse.json(result);
  } catch (err: any) {
    return NextResponse.json({ error: err.message ?? "Could not submit quiz." }, { status: 400 });
  }
}

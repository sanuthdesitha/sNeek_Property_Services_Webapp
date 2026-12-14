import { NextResponse } from "next/server";
import { checkMultipartUploadKey, type UploadKeyCaller } from "./ownership";

/**
 * Object metadata (`x-amz-meta-declared-bytes`) written when a multipart
 * upload is allocated: the whole file size the page declared. Completion
 * refuses a stored object larger than this.
 */
export const DECLARED_BYTES_METADATA = "declared-bytes";

/**
 * The 403 answer for a multipart key the caller may not use, or null when
 * the key is theirs under the allocation rules (security review 2026-12-14).
 */
export function multipartKeyRefusal(key: string, caller: UploadKeyCaller): NextResponse | null {
  const scope = checkMultipartUploadKey(key, caller);
  if (scope.allowed) return null;
  if (scope.reason === "FOLDER_NOT_ALLOWED") {
    return NextResponse.json({ error: "Your account cannot upload to that folder." }, { status: 403 });
  }
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export type DeclaredSizeCheck =
  | { state: "WITHIN" }
  | { state: "EXCEEDED"; declaredBytes: number; storedBytes: number }
  /** Allocated before 2026-12-14 (no declaration) or the size is unknown. */
  | { state: "UNDECLARED" };

/** Compare a completed object's size with the size declared at allocation. */
export function checkDeclaredSize(metadata: Record<string, string> | undefined, storedBytes: number | undefined): DeclaredSizeCheck {
  const raw = metadata?.[DECLARED_BYTES_METADATA];
  if (raw === undefined || storedBytes === undefined) return { state: "UNDECLARED" };
  const declaredBytes = Number(raw);
  if (!Number.isSafeInteger(declaredBytes) || declaredBytes <= 0) return { state: "UNDECLARED" };
  if (storedBytes > declaredBytes) return { state: "EXCEEDED", declaredBytes, storedBytes };
  return { state: "WITHIN" };
}

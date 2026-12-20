import "server-only";
import { publicUrl, resolveS3 } from "@/lib/s3";
import { isAllowedUploadContentType } from "@/lib/uploads/validate";
import { LinenError } from "./catalog";

export const LINEN_PHOTO_FOLDER = "laundry/linen";

const FILE_NAME = /^[a-f0-9-]+\.[a-z0-9]+$/i;

/**
 * A linen photo must be one this person uploaded into the linen folder and
 * must really be an image in storage. Returns its key and address.
 */
export async function verifyOwnLinenPhoto(key: string | null | undefined, actorId: string): Promise<{ photoKey: string; photoUrl: string }> {
  const prefix = `${LINEN_PHOTO_FOLDER}/${actorId}/`;
  if (!key || !key.startsWith(prefix) || !FILE_NAME.test(key.slice(prefix.length))) {
    throw new LinenError(400, "Add a photo taken from your account.");
  }
  const { client, bucket } = await resolveS3();
  let object: { ContentLength?: number; ContentType?: string };
  try {
    object = await client.headObject({ Bucket: bucket, Key: key }).promise();
  } catch {
    throw new LinenError(400, "The photo could not be checked. Add it again.");
  }
  if (!object.ContentLength || !object.ContentType?.startsWith("image/") || !isAllowedUploadContentType(object.ContentType, key)) {
    throw new LinenError(400, "The photo must be an image.");
  }
  return { photoKey: key, photoUrl: publicUrl(key) };
}

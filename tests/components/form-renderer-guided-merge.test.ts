import { describe, expect, it } from "vitest";
import { mergeCapturedMedia } from "@/components/v2/cleaner/form-renderer";
import type { CapturedMedia } from "@/components/v2/cleaner/media-capture";

const photo = (n: number): CapturedMedia => ({ key: `forms/job/c${n}/u/p${n}.jpg`, url: `/p${n}.jpg`, kind: "image", name: `p${n}.jpg` });

describe("mergeCapturedMedia (guided capture commits)", () => {
  it("adds new captures after the field's current list, in order", () => {
    expect(mergeCapturedMedia([photo(1)], [photo(2), photo(3)])).toEqual([photo(1), photo(2), photo(3)]);
  });
  it("adds a capture that is already in the field only once", () => {
    expect(mergeCapturedMedia([photo(1), photo(2)], [photo(2)])).toEqual([photo(1), photo(2)]);
  });
  it("keeps both of two commits that finish one after the other", () => {
    // Two shots finish in the same render: each commit must build on the
    // other's result, not on the list as it was when the shot was taken.
    let field: CapturedMedia[] = [];
    field = mergeCapturedMedia(field, [photo(1)]);
    field = mergeCapturedMedia(field, [photo(2)]);
    expect(field.map(item => item.key)).toEqual([photo(1).key, photo(2).key]);
  });
});

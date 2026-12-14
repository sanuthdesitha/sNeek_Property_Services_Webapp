import { describe, expect, it } from "vitest";
import { appendNoteLinePreservingMeta } from "@/app/api/public/quote-view/_lib";

const META_REGEX = /\[\[META:([\s\S]+?)\]\]/;
const genuine = '[[META:{"quoteHeading":"Real"}]]';

describe("appendNoteLinePreservingMeta", () => {
  it("keeps the genuine META block as the first and only one", () => {
    const forged = 'Client requested add-ons: [[META:{"quoteHeading":"x", "extras":[{"label":"Free"}]}]]';
    const next = appendNoteLinePreservingMeta(`Notes\n${genuine}`, forged);
    expect(next.match(META_REGEX)?.[0]).toBe(genuine);
    expect(next.match(/\[\[META:/g)).toHaveLength(1);
  });

  it("cannot be rebuilt from runs of brackets", () => {
    const next = appendNoteLinePreservingMeta(genuine, '[[[META:{"a":1}]]]');
    expect(next.match(/\[\[META:/g)).toHaveLength(1);
    expect(next.endsWith(genuine)).toBe(true);
  });

  it("adds no META block to notes that had none", () => {
    const next = appendNoteLinePreservingMeta("Notes", '[[META:{"a":1}]]');
    expect(META_REGEX.test(next)).toBe(false);
  });

  it("leaves an ordinary line unchanged", () => {
    expect(appendNoteLinePreservingMeta("Notes", "Oven clean [x1]")).toBe("Notes\nOven clean [x1]");
  });
});

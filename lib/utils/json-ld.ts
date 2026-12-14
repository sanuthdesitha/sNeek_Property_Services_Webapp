/**
 * JSON for a `<script type="application/ld+json">` tag.
 *
 * `JSON.stringify` leaves `<` as it is, so a title containing `</script>`
 * would end the tag and run whatever followed it on the public site. Writing
 * `<` as its JSON escape keeps the data identical and the tag intact.
 */
export function jsonLdScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

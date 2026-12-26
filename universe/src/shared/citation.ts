/**
 * Source of a regular expression for a path inside a citation. A path can hold
 * brackets itself, one or two deep: app/[...slug]/page.tsx, app/[[...slug]]/page.tsx.
 */
const PLAIN = "[^\\[\\]\\s#]";
export const CITED_PATH = `(?:${PLAIN}|\\[(?:${PLAIN}|\\[${PLAIN}*\\])*\\])+`;

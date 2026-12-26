/**
 * Names in code, whole and in words, so that both can be searched:
 * "StatusNotification" → "StatusNotification Status Notification".
 */
export function codeWords(text: string): string {
  return text.replace(/[\p{L}\p{N}_]+/gu, (name) => {
    const parts = name
      .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2");
    return parts === name ? name : `${name} ${parts}`;
  });
}

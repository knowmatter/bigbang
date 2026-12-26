// Replaces secrets in source code before an agent sees it. The same rules as
// skills/bigbang/scripts/lib/redact.mjs, which bigbang uses when it reads:
// keep both in step (scripts/redact_cases.json tests both). Line breaks are
// never touched, so line numbers stay right.

const PLACEHOLDER =
  /^(?:changeme|change_me|example|sample|placeholder|dummy|test|none|null|true|false|undefined|x{3,}|\*{3,}|your[-_ ].*|my[-_ ].*|<.*>|\$\{.*|\$\(.*|\$[A-Z_]+|\{\{.*|%.*%|process\.env.*|os\.environ.*|env\..*|secrets\..*)$/i;
// "token" and "secret" only as a word of their own: accessToken and AUTH_TOKEN, not jsonwebtoken.
const SECRET_KEY = /(?:password|passwd|api[-_]?key|private[-_]?key|access[-_]?key|credential)|(?:^|[-_.])(?:token|secret)/i;
const SECRET_WORD = /[a-z0-9](?:Token|Secret)/;
const NOT_A_SECRET = /(?:file|path|name|url|uri|type|length|expir\w*|ttl|header|field|id|ref|count|enabled|policy|limit|column|prefix)s?$/i;
const VERSION = /^[\^~>=<v ]*\d+(?:\.[\dx*]+){1,3}(?:[-+][\w.]+)?$/;

const SHAPES: readonly (readonly [string, RegExp])[] = [
  ["aws-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["github-token", /\b(?:gh[posu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["stripe-key", /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}/g],
  ["google-key", /\bAIza[A-Za-z0-9_-]{35}/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g],
];

const looksRandom = (v: string) => v.length >= 32 && /^[A-Za-z0-9+/=_-]+$/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v);

function redactLine(line: string): string {
  let out = line;
  for (const [kind, re] of SHAPES) out = out.replace(re, `[REDACTED:${kind}]`);
  // scheme://user:password@host
  out = out.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@"'`]*):([^\s/@"'`]+)@/gi, (m: string, scheme: string, _user: string, pass: string) =>
    PLACEHOLDER.test(pass) || /[<>{}$]/.test(pass) ? m : `${scheme}[REDACTED:credentials]@`,
  );
  // key: "value", key = value, "key": "value". Only literal values: code such as
  // `token: getToken()` or `password: string` says nothing secret.
  return out.replace(
    /(["']?)([A-Za-z_][\w.-]*)\1(\s*(?::=|=>|[:=])\s*)(?:(["'`])((?:(?!\4).)+)\4|([^\s"'`,;{}()[\]<>|]+)(?=\s*(?:[,;#}]|$)))/g,
    (m: string, q: string, key: string, sep: string, quote: string | undefined, quoted: string | undefined, bare: string | undefined) => {
      const value = quoted ?? bare ?? "";
      const secretKey = (SECRET_KEY.test(key) || SECRET_WORD.test(key)) && !NOT_A_SECRET.test(key);
      if (value.startsWith("[REDACTED") || PLACEHOLDER.test(value) || VERSION.test(value)) return m;
      const random = looksRandom(value);
      // An unquoted word after a colon is usually a type or a variable in code.
      const literal =
        quoted !== undefined
          ? !/\s/.test(value) || /pass(?:word|wd)$/i.test(key)
          : /[\d!@#$%^&*]/.test(value) || (sep.trim() === "=" && !/^[a-z]+(?:[A-Z.]\w*)*$/.test(value));
      if (!(random || (secretKey && literal && value.length > 3))) return m;
      if (random && /(?:hash|sha\d*|digest|checksum|integrity|revision|commit)$/i.test(key)) return m;
      const mask = `[REDACTED:${secretKey ? "secret" : "random"}]`;
      return `${q}${key}${q}${sep}${quote ? quote + mask + quote : mask}`;
    },
  );
}

/** Redacts a file's lines. Lines inside a private key block are replaced one by one. */
export function redactLines(lines: readonly string[]): string[] {
  let inKey = false;
  return lines.map((line) => {
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) {
      inKey = !/-----END [A-Z ]*PRIVATE KEY-----/.test(line);
      return line.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/, "[REDACTED:private-key]");
    }
    if (inKey) {
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(line)) inKey = false;
      return "[REDACTED:private-key]";
    }
    return line.length > 20000 ? line : redactLine(line);
  });
}

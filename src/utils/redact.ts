/**
 * ログや画面出力から機密情報を除去する。
 * トークン・API キー・メールアドレス・Authorization ヘッダ等をマスクする。
 */
const PATTERNS: Array<[RegExp, string]> = [
  // Authorization: Bearer xxx
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]'],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]'],
  // Anthropic / OpenAI 形式のキー
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]'],
  // GitHub トークン
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED_KEY]'],
  // key=value / "key": "value" 形式の秘密値
  [
    /(["']?(?:access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token|secret|password|authorization|session[_-]?key)["']?\s*[:=]\s*)(["']?)[^"'\s,}]+(["']?)/gi,
    '$1$2[REDACTED]$3',
  ],
  // メールアドレス
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
  // 長い 16 進 / base64 風の文字列
  [/\b[A-Fa-f0-9]{40,}\b/g, '[REDACTED_HEX]'],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  return out;
}

/** オブジェクトを再帰的にマスクする。機密キー名の値は丸ごと置換する */
const SENSITIVE_KEYS =
  /^(access_?token|refresh_?token|id_?token|api_?key|token|secret|password|authorization|cookie|email|account_?id|org_?id|org_?name|organization.*)$/i;

export function redactValue<T>(value: T): T {
  return walk(value) as T;
}

function walk(value: unknown): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[REDACTED]' : walk(v);
    }
    return out;
  }
  return value;
}

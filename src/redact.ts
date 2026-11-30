/** Removes credentials from connection strings, URLs and key=value DSNs inside any text. */
export function redactSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/@:]*)(:[^\s/@]*)?@/gi, (_m, scheme: string, user: string, pass?: string) => `${scheme}${user ? '***' : ''}${pass ? ':***' : ''}@`)
    .replace(/\b(password|pwd|passwd|pass|secret|token|api[_-]?key|access[_-]?key|auth)(\s*[=:]\s*)('[^']*'|"[^"]*"|[^\s;&]+)/gi, '$1$2***');
}

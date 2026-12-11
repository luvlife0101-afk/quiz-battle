// 짧은 시간에 너무 많이 하는 것 막기 (예: 한 사람이 방을 잔뜩 만들기)
// key(접속한 곳)마다 최근 windowMs 동안 몇 번 했는지 센다.

export class RateLimiter {
  constructor({ max, windowMs, now = () => Date.now() }) {
    Object.assign(this, { max, windowMs, now });
    this.hits = new Map(); // key → [시각, ...]
  }

  /** 이번 것을 허락하면 true (그리고 1번으로 셈), 너무 많으면 false */
  allow(key) {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(t); // 오래 켜 둬도 메모리가 계속 늘지 않게
    return true;
  }

  prune(t = this.now()) {
    for (const [k, v] of this.hits) if (!v.some((x) => t - x < this.windowMs)) this.hits.delete(k);
  }
}

/**
 * 접속한 곳(IP). 앞에 프록시(noltr 등)가 있으면 TRUST_PROXY=1 로 두고,
 * 프록시가 X-Forwarded-For 맨 뒤에 붙인 주소를 쓴다 (맨 앞은 접속자가 마음대로 쓸 수 있어서 믿지 않음).
 */
export function clientKey(socket, trustProxy = process.env.TRUST_PROXY === '1') {
  if (trustProxy) {
    const xff = String(socket.handshake?.headers?.['x-forwarded-for'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return socket.handshake?.address ?? 'unknown';
}

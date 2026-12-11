// 대결 서버 안에서 신고 자동 점검을 돌린다.
// - 신고가 기준에 닿으면 request() → 바로 점검 (이미 점검 중이면 끝난 뒤 한 번 더)
// - 켤 때 한 번, 그 뒤 sweepMs 마다 한 번씩 밀린 것을 다시 점검 (한도 초과로 못 한 것)
// - Gemini 부품이나 키가 없으면 점검하지 않는다 (그 문제는 대결에서 빠진 채로 둠)
import { checkReported } from '../factory/reportCheck.js';
import { redact } from '../config.js';

export class ReportChecker {
  /**
   * @param makeClient async () => Gemini 클라이언트 (채점 모델)
   */
  constructor({ db, makeClient, log = console.log, sweepMs = 30 * 60 * 1000, check = checkReported }) {
    Object.assign(this, { db, makeClient, log, sweepMs, check });
    this.client = null;
    this.disabled = false;
    this.running = null; // 지금 돌고 있는 점검 (Promise)
    this.again = false;
    this.timer = null;
  }

  start() {
    this.request();
    if (this.sweepMs > 0) {
      this.timer = setInterval(() => this.request(), this.sweepMs);
      this.timer.unref?.();
    }
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 점검 요청. 돌고 있으면 끝난 뒤 한 번 더. 돌려주는 값: 지금 점검이 끝나면 풀리는 Promise */
  request() {
    if (this.disabled) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.loop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async loop() {
    do {
      this.again = false;
      try {
        if (!this.client) this.client = await this.makeClient();
        await this.check({ db: this.db, client: this.client, log: this.log });
      } catch (e) {
        // Gemini 부품이 없거나 클라이언트를 못 만들면 더 시도하지 않는다
        if (!this.client) {
          this.disabled = true;
          this.log(`⚠️ 신고 자동 점검을 켜지 못했습니다 (신고 쌓인 문제는 대결에서 빠진 채로 둡니다): ${redact(e?.message ?? e)}`);
          return;
        }
        this.log(`⚠️ 신고 자동 점검 중 오류 (다음에 다시): ${redact(e?.message ?? e)}`);
      }
    } while (this.again);
  }
}

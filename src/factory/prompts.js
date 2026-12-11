// Gemini에게 보내는 지시문과 응답 형식(JSON 스키마)
import { CATEGORIES, CATEGORY_GUIDE, DIFFICULTY_GUIDE, LIMITS } from '../quiz/rules.js';

const difficultyLines = Object.entries(DIFFICULTY_GUIDE)
  .map(([d, g]) => `- ${d}: ${g}`)
  .join('\n');
const categoryLines = Object.entries(CATEGORY_GUIDE)
  .map(([c, g]) => `- ${c}: ${g}`)
  .join('\n');

// ───────────────────────── 출제 (검수 1단계: 금지 규칙) ─────────────────────────

export const GENERATE_SYSTEM = `너는 한국어 상식 퀴즈 출제자다. 실시간 퀴즈 대결 게임에 쓸 4지선다 문제를 만든다.

[형식]
- 질문 1개, 보기 정확히 4개, 정답 번호(answer_index, 0부터 시작: 0~3), 한 줄 해설.
- 질문은 60자 안팎(최대 ${LIMITS.questionMax - 20}자), 보기는 각각 짧게(최대 20자), 해설은 한 문장(최대 80자).
- 보기 4개는 서로 겹치지 않고, 같은 종류(모두 인물, 모두 나라, 모두 숫자 등)로 맞춘다.
- 오답 보기도 그럴듯해야 하지만 명백히 틀려야 한다.
- "모두 정답", "정답 없음", "알 수 없음" 같은 보기는 금지.
- 질문 속에 정답의 힌트가 드러나지 않게 한다.

[가장 중요: 시간이 지나도 답이 절대 바뀌지 않는 문제만]
다음은 절대 내지 마라.
- 현직 인물을 묻는 문제 (대통령·총리·감독·회장 등 현재 직책을 가진 사람)
- 최신·최고·최다·최초 "기록"처럼 깨지거나 갱신될 수 있는 것 (세계 기록, 역대 최다 우승, 가장 높은 건물, 가장 많이 팔린 ~ 등)
- 가격, 환율, 인구, 매출, 순위, 통계 수치, 점유율
- 진행 중인 일, 최근 출시된 제품·작품, 개수가 늘거나 줄 수 있는 것 (회원국 수, 세계유산 개수 등)
- "현재", "최근", "올해", "최신", "요즘", "지금", "작년", "오늘날", "현직" 같은 표현 (질문·보기 모두)
대신 이미 끝난 역사적 사실, 자연 법칙, 고정된 규칙·정의처럼 영원히 같은 답인 것을 묻는다.

[논쟁거리 금지]
정치 성향·정당·선거, 종교 교리의 옳고 그름, 영토·역사 분쟁처럼 의견이 갈리는 주제는 내지 마라.

[정확성]
- 정답은 딱 하나이고, 백과사전·교과서로 확인 가능한 확실한 사실이어야 한다.
- 조금이라도 헷갈리거나 학설이 갈리면 그 문제는 버리고 다른 문제를 내라.

[난이도 기준]
${difficultyLines}

[분야]
${categoryLines}`;

// 어려움 문제는 "너무 쉽다"로 탈락하는 일이 많아서, 무엇이 어려움인지 구체적으로 알려준다.
// (예시는 실제로 채점에서 "hard치고 너무 쉽다"고 판정된 주제들)
export const HARD_GUIDE = `[어려움(hard) 문제 만드는 법 — 꼭 지켜라]
- 누구나 아는 대표 사실·이름·작품·용어는 hard가 아니다. 이런 건 normal 이하로 판정되어 버려진다.
  너무 쉬웠던 예: 모나리자를 그린 화가, 인상주의 미술 사조, 체스의 체크메이트, 탁구 한 세트 점수(11점),
  나일강의 고대 문명(이집트), 3·1 운동, 산화제의 뜻, 지진 규모(리히터)
- 한 단계 더 깊이 묻는다: 대표 사실 뒤에 있는 구체적인 인물·연도·장소·작품·용어·원리,
  잘 알려지지 않았지만 백과사전으로 확실히 확인되는 사실.
- 오답 보기 3개도 같은 시대·같은 분야의 실제 이름·용어로 골라, 아는 사람만 정답을 고를 수 있게 한다.
  엉뚱해서 바로 지울 수 있는 보기는 넣지 마라.
- 질문 문장에 정답을 짐작할 단서(정답 이름의 일부, 뜻풀이, 연상되는 낱말)를 넣지 마라.
- 어렵더라도 정답은 하나이고 확실해야 한다. 학설이 갈리거나 자료마다 다른 것은 내지 마라.`;

export function buildGeneratePrompt({ difficulty, quotas, avoid }) {
  const quotaText = Object.entries(quotas)
    .filter(([, n]) => n > 0)
    .map(([c, n]) => `${c} ${n}개`)
    .join(', ');
  const total = Object.values(quotas).reduce((a, b) => a + b, 0);
  const avoidText = avoid.length
    ? avoid.map((a) => `- [${a.category}] ${a.question} → ${a.answer}`).join('\n')
    : '(아직 없음)';
  return `난이도 "${difficulty}" (${DIFFICULTY_GUIDE[difficulty]}) 문제를 정확히 ${total}개 만들어라.
분야 배분: ${quotaText}
${difficulty === 'hard' ? `
${HARD_GUIDE}
` : ''}
이미 창고에 있는 문제들이다. 아래와 같은 주제·비슷한 질문·같은 정답은 피하라:
${avoidText}

각 문제의 category는 다음 중 하나로만 쓴다: ${CATEGORIES.join(', ')}`;
}

export const GENERATE_SCHEMA = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: { type: 'string', enum: CATEGORIES },
          question: { type: 'string' },
          choices: { type: 'array', items: { type: 'string' }, minItems: 4, maxItems: 4 },
          answer_index: { type: 'integer', minimum: 0, maximum: 3 },
          explanation: { type: 'string' },
        },
        required: ['category', 'question', 'choices', 'answer_index', 'explanation'],
        propertyOrdering: ['category', 'question', 'choices', 'answer_index', 'explanation'],
      },
    },
  },
  required: ['questions'],
};

// ───────────────────────── 교차 채점 (검수 3단계) ─────────────────────────

export const CHECK_SYSTEM = `너는 꼼꼼하고 엄격한 퀴즈 검수자다. 출제자가 누구인지, 정답이 무엇인지 모른다.
각 문제를 직접 풀고, 문제의 품질을 판정하라.

판정 기준:
- chosen_number: 네가 생각하는 정답 보기 번호 (1~4)
- single_answer: 정답이 딱 하나로 확실하면 true. 정답이 둘 이상이거나, 없거나, 학설에 따라 다르거나, 애매하면 false.
- time_sensitive: 시간이 지나면 답이 바뀔 수 있으면 true (현직 인물, 기록, 가격, 인구, 순위, 개수 변화 등). 영원히 같은 답이면 false.
- difficulty_fits: 지정 난이도 기준에 맞으면 true. 기준보다 확연히 쉽거나 어려우면 false.
- suggested_difficulty: 아래 난이도 기준으로 볼 때 이 문제에 실제로 맞는 난이도 (easy / normal / hard 중 하나).
  difficulty_fits 가 true 면 지정 난이도를 그대로 쓴다.
- fact_error: 질문 문장이나 보기에 사실과 다른 내용이 하나라도 있으면 true. 정답을 고를 수 있더라도,
  질문이 깔고 있는 전제(사건의 장소·주체·연도·인물·수치 묘사 등)가 틀렸으면 true.
  예) "에디슨이 발명한 통신 기기로, 1876년 특허를 받은 것은?" → 그 해 전화기 특허는 벨이 받았으므로 true.
  확실히 틀렸다고 알 때만 true, 모든 내용이 사실이면 false.
- note: 문제가 있다면 그 이유를 한 문장으로. 문제가 없으면 빈 문자열.

[난이도 기준]
${difficultyLines}`;

export function buildCheckPrompt(items) {
  const blocks = items.map((it) => {
    const opts = it.choices.map((c, i) => `${i + 1}) ${c}`).join('\n');
    return `[${it.id}] 분야: ${it.category} / 지정 난이도: ${it.difficulty} (${DIFFICULTY_GUIDE[it.difficulty]})
질문: ${it.question}
${opts}`;
  });
  return `다음 ${items.length}개 문제를 풀고 판정하라. 결과의 id는 대괄호 안의 값을 그대로 쓴다.\n\n${blocks.join('\n\n')}`;
}

export const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          chosen_number: { type: 'integer', minimum: 1, maximum: 4 },
          single_answer: { type: 'boolean' },
          time_sensitive: { type: 'boolean' },
          difficulty_fits: { type: 'boolean' },
          suggested_difficulty: { type: 'string', enum: ['easy', 'normal', 'hard'] },
          fact_error: { type: 'boolean' },
          note: { type: 'string' },
        },
        required: ['id', 'chosen_number', 'single_answer', 'time_sensitive', 'difficulty_fits', 'suggested_difficulty', 'fact_error', 'note'],
        propertyOrdering: ['id', 'chosen_number', 'single_answer', 'time_sensitive', 'difficulty_fits', 'suggested_difficulty', 'fact_error', 'note'],
      },
    },
  },
  required: ['results'],
};

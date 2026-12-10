// 문제 규칙 (출제·검수·나중의 대결 서버가 함께 쓰는 기준)

export const DIFFICULTIES = ['easy', 'normal', 'hard'];

export const DIFFICULTY_GUIDE = {
  easy: '초등학교 고학년이 맞힐 수 있는 수준',
  normal: '일반 성인이라면 대부분 아는 상식 수준',
  hard: '상식왕 수준 (상식이 아주 풍부한 사람만 맞힐 수 있는 수준)',
};

export const CATEGORIES = ['역사', '과학', '지리', '문화·예술', '스포츠', '생활상식'];

export const CATEGORY_GUIDE = {
  역사: '한국사·세계사의 확정된 사건, 인물, 유물',
  과학: '물리·화학·생물·지구과학·천문·인체의 확립된 사실',
  지리: '나라와 수도, 대륙, 산·강·바다 등 자연 지형',
  '문화·예술': '문학, 음악, 미술, 영화의 고전 작품과 작가, 전통문화',
  스포츠: '종목의 규칙, 용어, 인원수, 이미 끝난 역사적 대회 (깨질 수 있는 기록은 제외)',
  생활상식: '음식, 언어·맞춤법, 생활 속 과학, 안전, 예절, 단위',
};

/** 한 번 실행에 저장할 수 있는 최대 문제 수 */
export const MAX_PER_RUN = 30;

/** 길이 제한 (글자 수) */
export const LIMITS = {
  questionMin: 8,
  questionMax: 100,
  choiceMax: 30,
  explanationMin: 5,
  explanationMax: 150,
};

/** 들어가면 탈락시키는 시간 표현 (시간이 지나면 답이 바뀔 위험) */
export const TIME_WORDS = [
  '현재', '최근', '올해', '최신', '가장 최근', '요즘', '지금', '작년', '내년', '금년',
  '현직', '오늘날', '현행', '이번 시즌', '역대 최다', '역대 최고',
];

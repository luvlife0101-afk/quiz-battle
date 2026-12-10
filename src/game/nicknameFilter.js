// 닉네임 금지어 검사: 욕설·성적인 말·비하 표현
//  - 띄어쓰기·특수문자·숫자를 끼워 넣거나(시 1 발, f.u.c.k) 초성(ㅅㅂ)·숫자 바꿔쓰기(s3x)로 피해 가는 경우도 잡는다.
//  - 금지어가 들어 있어도 아래 '허용 단어'의 일부면 통과 (예: 시바견, 시발점).
// 목록에 단어를 추가하려면 BANNED 에 한 줄 넣으면 된다 (띄어쓰기·대소문자 상관없음).

const BANNED = [
  // 욕설
  '씨발', '시발', '씨바', '시바', '씨빨', '시빨', '쉬발', '쓰발', '씨팔', '시팔', '씨이발', '시이발', '씹', '좆', '존나', '졸라',
  '개새', '개색', '개섀', '개세끼', '새끼', '쌔끼', '세끼', '병신', '븅신', '빙신', '지랄', '염병', '엠창', '니미', '느금', '니애미',
  '니엄마', '애미', '애비', '엿먹', '꺼져', '닥쳐', '미친', '또라이', '썅', '쌍년', '쌍놈', '개년', '개놈',
  'ㅅㅂ', 'ㅆㅂ', 'ㅄ', 'ㅂㅅ', 'ㅈㄹ', 'ㅈㄴ', 'ㅈ같', '좃', '씨ㅂ', '시ㅂ', 'ㅗㅗ', '凸',
  // 성적인 말
  '섹스', '섹수', '쎅스', '쌕스', '야동', '보지', '자지', '딸딸이', '자위', '성교', '강간', '몸캠', '오나홀', '젖꼭', '꼴리',
  '발기', '펠라', '질싸', '노모', '걸레', '창녀', '창년', '빨통', '사까시',
  // 비하·혐오
  '한남충', '김치녀', '틀딱', '급식충', '맘충', '일베', '운지', '장애새', '흑형',
  // 영어
  'fuck', 'fuk', 'fck', 'shit', 'bitch', 'btch', 'asshole', 'dick', 'cock', 'pussy', 'cunt', 'slut', 'whore', 'porn',
  'sex', 'nigger', 'nigga', 'fag', 'rape', 'penis', 'vagina', 'boob', 'tits', 'nude', 'xxx', 'milf', 'hentai',
];

// 금지어를 품고 있지만 멀쩡한 말
const ALLOWED = ['시바견', '시바이누', '시발점', '젖소', '새끼고양이', '새끼곰', '보지마', '자지마', '미친척', 'peacock', 'hancock', 'dickens', 'essex', 'sussex', 'grape', 'fukuoka'];

// 숫자·기호를 비슷한 글자로 바꿔 읽기 (영어용)
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i' };

/** 글자만 남김: 한글(완성형·자음모음 — NFKC 로 바뀐 옛한글 자모 범위 포함)과 영어, 凸 */
const onlyLetters = (s) => s.replace(/[^가-힣ㄱ-ㅎㅏ-ㅣᄀ-ᇿ㄰-㆏a-z凸]/g, '');

function variants(raw) {
  const base = String(raw ?? '').normalize('NFKC').toLowerCase();
  const plain = onlyLetters(base); // 시1발 → 시발, f.u.c.k → fuck
  const leet = onlyLetters(base.replace(/[0134578@$!]/g, (c) => LEET[c])); // s3x → sex
  return [plain, leet];
}

const BANNED_NORM = [...new Set(BANNED.map((w) => onlyLetters(w.normalize('NFKC').toLowerCase())))].filter(Boolean);
const ALLOWED_NORM = ALLOWED.map((w) => onlyLetters(w.normalize('NFKC').toLowerCase())).filter(Boolean);

/** @returns 걸린 금지어 (없으면 null) */
export function findBadWord(nick) {
  for (let text of variants(nick)) {
    for (const ok of ALLOWED_NORM) text = text.split(ok).join('·'); // 허용 단어 부분은 빼고 검사
    const hit = BANNED_NORM.find((w) => text.includes(w));
    if (hit) return hit;
  }
  return null;
}

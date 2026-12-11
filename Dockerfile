# noltr(https://noltr.bat.sarl)용. 서버(ARM64)에서 그대로 빌드되므로 --platform 을 고정하지 않는다.
# 네이티브 모듈 없음 (창고는 Node 기본 기능 node:sqlite).
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src src
COPY public public
# 처음 켤 때 /data 의 창고가 비어 있으면 이 백업으로 채운다
COPY backup backup
# /data 는 noltr.json 의 data. 재배포해도 남는 폴더 (문제 창고 quiz.db, 출제 횟수·신고 기록)
RUN mkdir -p /data && chown node:node /data
USER node
# TRUST_PROXY=1: noltr 앞단(프록시)이 붙인 X-Forwarded-For 로 접속한 곳을 구분 (방 많이 만들기 제한용)
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 QUIZ_DB_PATH=/data/quiz.db TRUST_PROXY=1
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "src/cli/serve.js"]

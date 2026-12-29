# 풀고 (pulgo)

S펜으로 푸는 문제집 앱. 개념 설명 → 관련 문제 → 단원 종합테스트 순서로 공부하고, 모르는 건 Claude 나 선생님·친구에게 묻고, 친구와 그룹스터디에서 같이 풉니다.

- 웹앱: https://pulgo.begentgroup.com
- Android 앱: `android/` (WebView 셸, 갤럭시탭 S펜 필기 그대로)
- Windows 앱: `desktop/` (Electron, 트레이 상주·알림·화면 공유)

## 기능

| 기능 | 설명 |
|---|---|
| 문제집 | 단원마다 개념·문제(객관식/단답형/서술형)·종합테스트. 마크다운 + 수식(KaTeX `$...$`). 그림 업로드 |
| 위치 동기화 | 지금 보는 문제가 서버에 저장되어 다른 기기에서 이어서 풀기 |
| 풀이 노트 | 문제 옆 S펜 캔버스 (펜만 모드, S펜 버튼=지우개). 쓴 순서가 저장되어 다시 재생 |
| 풀이 공유 | 내 풀이 노트를 친구·대화방에 보내기. 친구 질문에 직접 풀어서 풀이로 답하기 |
| AI 질문 | ① 커넥터: 내 Claude 앱·웹에 질문을 넘기면 Claude 가 MCP 로 지금 문제와 노트를 보고 설명을 앱으로 보냄 (API 요금 없음) ② 설정에 내 API 키를 넣으면 앱에서 바로 답 |
| 비슷한 문제 | Claude 가 문제·단원을 보고 비슷한 문제를 만들어 문제집에 넣음 (남의 문제집이면 나만 보이게) |
| 내 문제집 | 내가 만든 문제집 + 스토어에서 받은 문제집 (ebookreader 의 내 서재) |
| 문제집 스토어 | 내가 올린 문제집 + 나에게 공유된 문제집(그룹스터디 포함) + 전체 공개 문제집. 📥 받으면 내 문제집에 들어감. 내 문제집을 스토어에 올려 친구에게 공유하거나 전체 공개 |
| 복사·파일 | 복사해서 내 것으로, 내보내기·가져오기(`pulgo-workbook/1` JSON) |
| 학습토론 | 문제집·문제마다 토론 글 |
| 친구·대화 | 1:1·단체 대화, 음성·영상통화 (WebRTC, TURN 은 영상통화앱 coturn 공유) |
| 그룹스터디 | 내 문제집(또는 전체 공개 문제집)으로 방을 열고 초대 링크로 참가. 참가 방식은 바로 / 비밀번호 / 방장 승인 (ebookreader 독서토론과 같음). 참가자는 그 문제집을 공유받음. 진행자를 따라 같은 화면 보기, 함께 쓰는 판서, 정답 제출 피드, 통화. 전부 기록되어 나중에 재생·정리(요약) |

## 구조

```
server/        Node 24, 의존성 없음 (node:sqlite). REST + SSE 실시간 + MCP(/mcp, OAuth 2.1)
  src/         index(라우터) auth workbooks ai social rooms mcp oauth live db http
  public/      웹 클라이언트 (ES 모듈, 빌드 없음)
  test/        smoke.mjs  — npm test
android/       Kotlin WebView 셸 (PulgoNative 다리: askClaude·notify·openUrl·토큰)
desktop/       Electron 셸 (PulgoDesktop 다리)
samples/       예시 문제집
tools/         아이콘 만들기
```

## Claude 커넥터 연결

claude.ai → 설정 → 커넥터 → 커스텀 커넥터 추가 → 주소 `https://pulgo.begentgroup.com/mcp` → Begent 계정으로 로그인 후 허용.
주요 도구: `get_current_study`, `send_explanation`, `add_similar_problems`, `create_workbook`, `add_items`, `get_study_session`, `save_session_summary` 등.

## 로그인 (Begent 계정 SSO)

로그인은 Begent 통합 로그인(https://sso.begentgroup.com, OIDC + PKCE)으로 한다. 연동 계약은 형제 프로젝트 ssologin 의 `docs/SSO_INTEGRATION_GUIDE.md`.

- 서버: `server/src/sso.js` — `/auth/sso/start`, `/auth/sso/callback`, `/auth/sso/webhook`, `/api/auth/sso/session|pending|link`. 콜백에서 `users.sso_sub` 로 사용자를 찾아 원래의 세션 토큰(`pg_session`)을 발급한다.
- 처음 들어온 사람은 "예전 풀고 아이디 연결"(아이디·비밀번호 1회 확인) 또는 "새로 시작"을 고른다. 이메일·아이디가 같아도 자동 연결하지 않는다.
- 이름·비밀번호·탈퇴는 Begent 계정 관리(sso /account)에서. 역할(학생/선생님)은 풀고 설정에서.
- 아이디·비밀번호 로그인은 `LOCAL_LOGIN` (on | admin | off, SSO 를 켜면 기본 admin = 관리자 비상용). API 토큰·MCP OAuth 는 그대로.
- Android(1.0.5~)·PC(1.0.3~) 앱은 sso.begentgroup.com 을 앱 안에서 연다.
- SSO client 관리: `ssh guest 'sudo docker exec sso node src/cli.js client get pulgo'`

## 배포 (guest)

```
/opt/pulgo            서버 소스 + .env (PUBLIC_URL, HOST_PORT=8099, TURN_*, SSO_CLIENT_ID/SECRET, SSO_WEBHOOK_SECRET — git 에 넣지 않음)
docker: pulgo         127.0.0.1:8099 → 3000, 볼륨 pulgo_pulgo-data(/data)
nginx:  /etc/nginx/sites-available/pulgo.begentgroup.com  (Let's Encrypt)
```

업데이트:

```sh
cd server && tar czf - --exclude=./data --exclude=./node_modules --exclude=./test . \
  | ssh guest 'sudo tar xzf - -C /opt/pulgo && cd /opt/pulgo && sudo docker compose up -d --build'
```

## 빌드

```sh
# Android (APK: android/app/build/outputs/apk/release/app-release.apk)
cd android && JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" ./gradlew assembleRelease
# 다른 서버: ./gradlew assembleRelease -PpulgoUrl=https://...

# Windows (설치 파일: desktop/dist/Pulgo-Setup-1.0.0.exe)
cd desktop && npm install && npm run dist
# 로컬 서버로 실행: npm run start:local
```

APK 는 debug 키로 서명합니다. `server/public/assetlinks.json` 의 지문이 같아야 `/r/코드` 초대 링크가 앱으로 열립니다.

## 로컬 개발

```sh
cd server && npm start          # http://localhost:3000 (DATA_DIR=./data)
npm test                        # 서버 스모크 테스트
```

## 라이선스

[MIT](LICENSE)

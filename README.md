# 🎴 바카라 · 가상 칩

실제 돈·결제가 전혀 없는 **가상 칩 바카라(Punto Banco)** 웹 게임입니다.
텍사스 홀덤 사이트와 같은 구조(홈 대시보드 · 설정 · 쿠폰함 · 계정/Firebase · 온라인 방 · 빠른 대전)를
그대로 가져오고 **게임만 바카라**로 바꿨습니다.

- 사이트: https://kaoruko-dot.github.io/baccarat/
- 저장소: `kaoruko-dot/baccarat` (main, GitHub Pages `/`)

## 게임 규칙

- **8덱(416장) 슈**. 남은 카드가 20장 미만이 되면 다음 판 전에 자동 리셔플하고 알려 줍니다.
- 카드 점수: **A=1 · 2~9=숫자 · 10·J·Q·K=0**, 두 장 합계의 **일의 자리**가 그 손의 점수.
- 첫 두 장으로 **8·9(내추럴)** 이면 양쪽 모두 스탠드.
- **플레이어**: 0~5 히트, 6~7 스탠드.
- **뱅커**: 플레이어가 스탠드했으면 0~5 히트 / 6~7 스탠드.
  플레이어가 3번째 카드를 뽑았으면 표준 드로우 테이블(0~2 무조건, 3은 P3≠8, 4는 P3 2~7, 5는 P3 4~7, 6은 P3 6·7).
- 점수가 높은 쪽이 승리, 같으면 **타이**.

| 구역 | 배당 | 비고 |
| --- | --- | --- |
| 플레이어 | 1:1 | 원금 + 1배 |
| 뱅커 | 1:0.95 | 5% 커미션 — **칩 단위 내림** |
| 타이 | 8:1 | 무승부 시 플레이어·뱅커 베팅은 **원금 반환** |
| P 페어 / B 페어 | 11:1 | 그 손의 **첫 두 장 랭크가 같을 때** (10과 J는 다른 랭크) |

## 기능

- **홈 대시보드(3단)**: 보유 칩·전적 / 2×2 모드 카드 / 온라인 로비·접속 현황 / 초대 링크·QR
- **모드**: AI 연습(2~8인, 10판 매치) · 빠른 8인 대전(2,000칩 고정 시작, **번 만큼만 적립**) · 온라인 방(6자리 코드) · 코드 입장
- **베팅 조작**: 칩 100 / 500 / 1천 / 5천 선택 → 구역 탭 · 초기화 · 재베팅 · 2배 · 올인 · 30초 베팅 제한(자동 딜)
- **출목표·분석 패널**: 비드 플레이트, 빅 로드, P/B/T 비율, 남은 슈, 지난 판 상세(3번째 카드 이유), 구역별 손익
- **초보자 가이드 7단계** + **규칙표(배당·3번째 카드 표) 모달**
- **쿠폰함**: `WELCOME`(+2,000) `CHUNSAM777`(+5,000) `LUCKY2026`(+3,000) `BACCARAT10000`(+10,000)
  `ROYAL5000` `FLUSH5000` `ALLIN5000` `WINTER5000` `ACE5000`(+5,000). 대소문자·공백 무시, 1회 한정.
  로그인 시 `baccarat_users/{uid}.usedCoupons`, 비로그인 시 `localStorage`.
- **자산 규칙**: 신규 2,000칩, **파산 시 무료 리필 없음**(쿠폰·빠른 대전 안내), 일반 모드는 실제 손익 실시간 정산(`pagehide` 포함).
- **PWA**: 다크 에메랄드 펠트 + 골드, 단순 2D 아이콘, `manifest.json`, 상단 불투명 바·코랄색 `← 나가기`.

## 온라인 (Firebase)

`allowance-planner` 프로젝트를 그대로 쓰고, 홀덤과 겹치지 않게 컬렉션을 나눴습니다.

- `baccarat_users/{uid}` — 닉네임·칩·전적·사용한 쿠폰
- `baccarat_rooms/{roomId}` — 방 정보 + 공개 게임 상태(슈/카드/베팅/결과/출목표/presence)

방장이 진행하는 **host-authoritative** 방식이며, 15초 하트비트가 끊긴 방장은 다음 사람이 자동으로 이어받고(진행 중 판은 베팅 반환 후 새 판), 연결이 끊긴 참가자는 60초까지 기다립니다.
바카라는 모두가 같은 테이블 카드를 보므로 비공개 카드 서브컬렉션이 없습니다.

Firestore 규칙:

```
match /baccarat_users/{uid} {
  allow read, write: if request.auth != null && request.auth.uid == uid;
}
match /baccarat_rooms/{roomId} {
  allow read, create, update, delete: if request.auth != null;
}
```

## 검증

```bash
python3 tests/run_engine_tests.py     # 엔진 단위 테스트 45개 (내추럴·3번째 카드 전수·배당·커미션·페어·타이)
python3 tests/ui_test.py              # 390×844 · 1024×768 · 1200×900 화면·동작·넘침·콘솔 오류
python3 tests/game_flow_test.py       # 빠른 대전 정산·재베팅/2배/올인·10판 결산·파산 안내
python3 tests/online_mock_test.py     # 온라인 방 2-컨텍스트 (모의 Firestore)
python3 tests/extra_test.py           # 튜토리얼·사운드·자동 딜·모바일 출목표·이어하기
python3 tests/takeover_nearby_test.py # 방장 이탈 자동 위임 · 📍 근처 방 찾기
python3 tests/live_test.py            # 실서버(Firebase + GitHub Pages) 계정·쿠폰·방·정산
python3 tests/live_cleanup.py         # 실서버 테스트 계정·방 정리
```

`tests/`의 스크립트는 로컬 정적 서버를 직접 띄우므로 별도 서버가 필요 없습니다.

#!/usr/bin/env python3
"""실서버(실제 Firebase allowance-planner + GitHub Pages) 검증.

- 테스트 계정 2개 생성(bprobe####@allowance.app) → baccarat_users/{uid} 읽기/쓰기
- 쿠폰 사용 → Firestore usedCoupons 저장 확인
- 방 생성 → 6자리 코드 입장 → 라운드 진행 → baccarat_rooms/{roomId} 공개 상태 확인
- 칩 정산이 프로필 문서에 저장되는지 확인
정리: python3 tests/live_cleanup.py
"""
import json
import pathlib
import random
import sys
import time

from playwright.sync_api import sync_playwright

CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
URL = "https://kaoruko-dot.github.io/baccarat/"
OUT = pathlib.Path("/workspace/browser")
PW = "bacc1234"
ID_A = "bprobe%d" % random.randint(1000, 9999)
ID_B = "bprobe%d" % random.randint(1000, 9999)
report = {"checks": [], "ids": [ID_A, ID_B], "room": None, "errors": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else " — " + str(detail)))
    return bool(ok)


def signup(pg, uid):
    pg.evaluate("() => window.Online.openAccount()")
    pg.wait_for_selector("#authId", timeout=20000)
    pg.click('#authBody [data-act="tab"][data-v="signup"]')
    pg.fill("#authId", uid)
    pg.fill("#authPw", PW)
    pg.click('#authBody [data-act="submit"]')
    pg.wait_for_function("() => window.Online.O.user && window.Online.O.user.uid", timeout=40000)
    return pg.evaluate("() => window.Online.O.user.uid")


def read_doc(pg, path):
    return pg.evaluate("""async (p) => {
      const db = firebase.firestore();
      const s = await db.doc(p).get();
      return s.exists ? s.data() : null;
    }""", path)


def main():
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])

        def mk(w, h, mob):
            ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mob, has_touch=mob,
                                device_scale_factor=2, locale="ko-KR", timezone_id="Asia/Seoul")
            pg = ctx.new_page()
            pg.on("pageerror", lambda e: logs.append(str(e)))
            pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
            pg.goto(URL, wait_until="load")
            pg.wait_for_function("() => window.Online && window.Online.O.sdk === 'ready'", timeout=40000)
            return ctx, pg

        ctxA, A = mk(1200, 900, False)
        ctxB, B = mk(390, 844, True)
        check("라이브 접속: Firebase SDK 준비", A.evaluate("() => window.Online.O.sdk") == "ready")
        check("비로그인 홈·게임 시작 가능", A.evaluate("() => !!document.getElementById('home') && !document.getElementById('home').hidden"))

        # 1) 계정 생성
        uidA = signup(A, ID_A)
        uidB = signup(B, ID_B)
        report["uids"] = [uidA, uidB]
        check("테스트 계정 2개 생성", bool(uidA) and bool(uidB), [ID_A, ID_B])

        # 2) baccarat_users/{uid} 문서
        A.wait_for_timeout(1500)
        docA = read_doc(A, "baccarat_users/" + uidA)
        check("baccarat_users/{uid} 문서 생성·읽기", bool(docA) and docA.get("chips") == 2000, docA)
        check("계정 닉네임 저장", bool(docA) and docA.get("nickname") == ID_A, docA and docA.get("nickname"))

        # 3) 쿠폰 → Firestore usedCoupons
        A.evaluate("() => window.BaccApp.openCoupons()")
        A.wait_for_timeout(300)
        A.fill("#couponCode", "welcome")
        A.click("#btnCouponUse")
        A.wait_for_timeout(2500)
        docA2 = read_doc(A, "baccarat_users/" + uidA)
        check("쿠폰 WELCOME: 칩 4,000 반영", bool(docA2) and docA2.get("chips") == 4000, docA2 and docA2.get("chips"))
        check("쿠폰 사용 이력 Firestore 저장", bool(docA2) and "WELCOME" in (docA2.get("usedCoupons") or []), docA2 and docA2.get("usedCoupons"))
        A.click("#couponModal [data-close]")

        # 4) 방 만들기 (A)
        A.evaluate("() => window.Online.openLobby('create')")
        A.wait_for_timeout(400)
        A.fill("#roomName", "실서버 테스트 방")
        A.click('#onlineBody [data-act="create"]')
        A.wait_for_function("() => window.Online.O.roomId && window.Online.O.room", timeout=25000)
        code = A.evaluate("() => window.Online.O.roomId")
        report["room"] = code
        check("방 생성: 6자리 코드", isinstance(code, str) and len(code) == 6, code)
        roomDoc = read_doc(A, "baccarat_rooms/" + code)
        check("baccarat_rooms/{roomId} 문서 생성", bool(roomDoc) and roomDoc.get("status") == "waiting", roomDoc and roomDoc.get("status"))

        # 5) 코드로 입장 (B)
        B.evaluate("(c) => window.Online.joinByCode(c)", code)
        A.wait_for_function("() => (window.Online.O.room.seats || []).length >= 2", timeout=25000)
        check("6자리 코드로 입장: 2명", len(A.evaluate("() => window.Online.O.room.seats")) == 2)

        # 6) 시작 + 라운드
        A.evaluate("() => window.Online.startGame()")
        A.wait_for_function("() => window.Online.O.phase === 'playing' && window.__bacc.state && window.__bacc.state.phase === 'betting'", timeout=25000)
        B.wait_for_function("() => window.Online.O.phase === 'playing' && window.__bacc.state && window.__bacc.state.phase === 'betting'", timeout=25000)
        check("양쪽 테이블 열림", True)
        A.evaluate("() => window.__bacc.place('banker')")
        B.evaluate("() => window.__bacc.place('player')")
        B.wait_for_timeout(3000)
        hb = A.evaluate("() => window.__bacc.state.seats[0].bets.banker")
        gb = A.evaluate("() => window.__bacc.state.seats[1].bets.player")
        check("실서버 베팅 동기화 (뱅커/플레이어)", hb == 1000 and gb == 1000, [hb, gb])

        A.evaluate("() => window.__bacc.deal()")
        try:
            A.wait_for_function("() => window.Online.O.room && window.Online.O.room.game && window.Online.O.room.game.phase === 'result'", timeout=35000)
        except Exception as e:
            print("  ! A 상태:", A.evaluate("() => ({ roomId: window.Online.O.roomId, room: !!window.Online.O.room, phase: window.Online.O.phase, err: window.Online.O.error, st: window.__bacc.state && window.__bacc.state.phase })"), str(e)[:120])
            raise
        B.wait_for_function("() => window.Online.O.room && window.Online.O.room.game && window.Online.O.room.game.phase === 'result'", timeout=35000)
        roomDoc2 = read_doc(A, "baccarat_rooms/" + code)
        game = (roomDoc2 or {}).get("game") or {}
        check("공개 상태: 카드·결과 저장", bool(game.get("result")) and len(game.get("player") or []) >= 2, {
            "winner": (game.get("result") or {}).get("winner"), "p": len(game.get("player") or []), "b": len(game.get("banker") or [])})
        check("공개 상태: 출목표 기록", len(game.get("history") or []) >= 1, len(game.get("history") or []))
        B.wait_for_timeout(1500)
        shown = B.evaluate("() => !document.getElementById('resultModal').hidden")
        check("참가자 결과 창 표시", shown)
        B.screenshot(path=str(OUT / "baccarat-live-guest-result.png"))
        A.screenshot(path=str(OUT / "baccarat-live-host-result.png"))

        # 7) 칩 정산 → 프로필 문서
        A.wait_for_timeout(2500)
        chipsView = A.evaluate("() => window.BaccApp.walletChips()")
        docA3 = read_doc(A, "baccarat_users/" + uidA)
        check("칩 정산이 프로필에 저장", bool(docA3) and docA3.get("chips") == chipsView, {"view": chipsView, "doc": docA3 and docA3.get("chips")})
        check("전적(플레이 수) 저장", bool(docA3) and (docA3.get("handsPlayed") or 0) >= 1, docA3 and docA3.get("handsPlayed"))

        # 8) 나가기
        B.evaluate("() => window.Online.leaveRoom(false)")
        B.wait_for_timeout(800)
        A.evaluate("() => window.Online.leaveRoom(false)")
        A.wait_for_timeout(600)
        check("방 나가기 (양쪽)", B.evaluate("() => window.Online.O.roomId") is None and A.evaluate("() => window.Online.O.roomId") is None)
        A.screenshot(path=str(OUT / "baccarat-live-home-desktop.png"))

        ctxA.close(); ctxB.close(); b.close()

    errs = [l for l in logs if l and "permission" not in l.lower()]
    perm = [l for l in logs if l and "permission" in l.lower()]
    check("콘솔 오류 0 (권한 오류 제외)", not errs, errs[:4])
    if perm:
        print("  ! 권한 관련 로그:", perm[:2])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-live-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()

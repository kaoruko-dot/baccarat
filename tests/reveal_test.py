#!/usr/bin/env python3
"""순차 패 공개 검증 — 플레이어 두 장 → 뱅커 두 장 → 3번째 카드 순서, 손별 점수·조합 안내.

- 실제 딜 흐름을 80ms 간격으로 샘플링해 '동시에 열리지 않는지' 확인한다.
- 슈를 지정해(내추럴 · 페어 · 3번째 카드) 단계별 라벨 문구를 정확히 검증한다.
- 애니메이션 끄기 · 진행 속도 · 새 게임 취소 · 온라인 참가자 화면(view)까지 확인한다.
"""
import functools
import http.server
import json
import pathlib
import socketserver
import sys
import threading
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path("/workspace/browser")
OUT.mkdir(exist_ok=True)
CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
PORT = 8818
report = {"checks": [], "errors": []}


def check(name, ok, detail=""):
    report["checks"].append({"name": name, "ok": bool(ok), "detail": detail})
    print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else " — " + str(detail)))
    return bool(ok)


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


CARD_JS = """() => {
  const rk = {2:2,3:3,4:4,5:5,6:6,7:7,8:8,9:9,T:10,J:11,Q:12,K:13,A:14};
  return s => ({ r: rk[s[0]], s: s[1] });
}"""

SNAP_JS = """() => {
  const t = window.__bacc.state;
  const txt = id => { const e = document.getElementById(id); return e ? e.textContent.trim() : ''; };
  const tag = id => { const e = document.getElementById(id); return (e && !e.hidden) ? e.textContent.trim() : ''; };
  const n = id => document.querySelectorAll('#' + id + ' .card-slot').length;
  return {
    phase: t ? t.phase : '',
    stage: window.__bacc.stage || '',
    p: n('pCards'), b: n('bCards'),
    pScore: txt('pScore'), bScore: txt('bScore'),
    pCombo: tag('pCombo'), bCombo: tag('bCombo'),
    pPair: tag('pPairTag'), bPair: tag('bPairTag'),
    hint: txt('helperHint'), mmTop: txt('mmTop'), midSub: txt('midSub'), mid: txt('midResult'),
    busy: !!window.__bacc.S.busy,
    result: !document.getElementById('resultModal').hidden,
    brief: (() => { const b = window.__bacc.brief; return b ? {
      stage: b.stage ? b.stage.key : '', pTag: b.p.tag, bTag: b.b.tag, pDrew: b.pDrew, bDrew: b.bDrew
    } : null; })()
  };
}"""


def main():
    handler = functools.partial(Q, directory=str(ROOT))

    class S(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

    srv = S(("127.0.0.1", PORT), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/" % PORT
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                            device_scale_factor=2, locale="ko-KR", timezone_id="Asia/Seoul")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: logs.append(str(e)))
        pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
        pg.goto(base, wait_until="networkidle")
        pg.evaluate("() => localStorage.clear()")
        pg.reload(wait_until="networkidle")
        pg.wait_for_function("() => window.__bacc")

        # ---------- 1. 지정한 슈로 한 판: 페어 · 3번째 카드 ----------
        # P: Jh Jd (=0, 페어) → 3번째 7c → 7 / B: 9s 5d (=4) → 플레이어 3번째 7 을 보고 8h 히트 → 2
        pg.evaluate("() => { window.__bacc.setTempo('slow'); window.__bacc.S.count = 2; window.__bacc.startGame(); }")
        pg.wait_for_timeout(400)
        pg.evaluate("""() => {
          const C = (%s)();
          const B = window.Bacc, st = window.__bacc.state;
          st.shoe = ['Jh','9s','Jd','5d','7c','8h'].map(C).concat(B.createShoe(8));
        }""" % CARD_JS)
        pg.click("[data-zone='player']")
        pg.click("#btnDeal")

        stages = {}
        dur = {}
        t0 = time.time()
        while time.time() - t0 < 40:
            snap = pg.evaluate(SNAP_JS)
            key = snap["stage"]
            if snap["p"] + snap["b"] > 0 and key and key not in stages:
                stages[key] = snap
                dur[key] = round(time.time() - t0, 2)
                pg.wait_for_timeout(520)          # 카드가 자리에 놓이고 뒤집힌 뒤 촬영
                pg.screenshot(path=str(OUT / ("baccarat-seq-reveal-%d-%s.png" % (len(stages), key))))
            if snap["result"]:
                break
            time.sleep(0.08)

        order = list(stages.keys())
        check("공개 단계 순서 = 플레이어 두 장 → 뱅커 두 장 → 플레이어 3번째 → 뱅커 3번째",
              order == ["p2", "b2", "p3", "b3"], order)

        p2 = stages.get("p2", {})
        check("1단계: 플레이어 카드 2장만 공개 (뱅커 0장)", p2.get("p") == 2 and p2.get("b") == 0,
              {"p": p2.get("p"), "b": p2.get("b")})
        check("1단계: 플레이어 구역에 점수·조합 (0 · 3번째 카드 대기 · 페어)",
              p2.get("pScore") == "0" and p2.get("pCombo") == "3번째 카드 대기", p2)
        check("1단계: 플레이어 페어 표시", p2.get("pPair") == "페어", p2.get("pPair"))
        check("1단계: 상태 안내가 플레이어 조합을 알려 줌",
              p2.get("hint") == "플레이어 0 · 3번째 카드 대기 · 페어", p2.get("hint"))
        check("1단계: 가운데 표시도 플레이어", p2.get("mmTop") == "플레이어" and p2.get("mid") == "0", p2)

        b2 = stages.get("b2", {})
        check("2단계: 뱅커 카드 2장 추가 공개", b2.get("p") == 2 and b2.get("b") == 2,
              {"p": b2.get("p"), "b": b2.get("b")})
        check("2단계: 뱅커 점수·조합 안내 (4 · 플레이어 카드 대기)",
              b2.get("bScore") == "4" and b2.get("bCombo") == "대기", b2)
        check("2단계: 상태 안내가 뱅커를 알려 줌",
              b2.get("hint") == "뱅커 4 · 플레이어 카드 확인 후 결정", b2.get("hint"))
        check("2단계: 플레이어 조합은 그대로 유지", b2.get("pCombo") == "3번째 카드 대기", b2.get("pCombo"))

        p3 = stages.get("p3", {})
        check("3단계: 플레이어 3번째 카드만 추가", p3.get("p") == 3 and p3.get("b") == 2,
              {"p": p3.get("p"), "b": p3.get("b")})
        check("3단계: 갱신된 플레이어 점수 안내 (7)",
              p3.get("pScore") == "7" and p3.get("pCombo") == "3번째 카드", p3)
        check("3단계: 뱅커는 3번째 카드 대기로 바뀜", p3.get("bCombo") == "3번째 카드 대기", p3.get("bCombo"))

        b3 = stages.get("b3", {})
        check("4단계: 뱅커 3번째 카드 공개 후 최종 점수", b3.get("b") == 3 and b3.get("bScore") == "2", b3)
        check("4단계: 뱅커 조합 표시", b3.get("bCombo") == "3번째 카드", b3.get("bCombo"))

        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
        check("두 손이 모두 공개된 뒤 결과 창", True)
        pg.screenshot(path=str(OUT / "baccarat-seq-reveal-result.png"))
        res = pg.evaluate("() => ({ p: document.getElementById('resultTitle').textContent })")
        check("결과 창 제목 표시", "승" in res["p"] or "타이" in res["p"], res)

        pg.click("#btnNextHand")
        pg.wait_for_function("() => window.__bacc.state.phase === 'betting'", timeout=10000)

        # ---------- 2. 내추럴 판: 플레이어 내추럴 → 뱅커 → 스탠드 ----------
        pg.evaluate("""() => {
          const C = (%s)();
          const B = window.Bacc, st = window.__bacc.state;
          st.shoe = ['8s','2h','Kh','6d'].map(C).concat(B.createShoe(8));   // P 8 내추럴 / B 8 내추럴
        }""" % CARD_JS)
        pg.evaluate("() => window.__bacc.deal()")
        nat = {}
        t0 = time.time()
        while time.time() - t0 < 30:
            snap = pg.evaluate(SNAP_JS)
            if snap["stage"] and snap["stage"] not in nat and snap["p"] + snap["b"] > 0:
                nat[snap["stage"]] = snap
                pg.wait_for_timeout(520)
                if snap["stage"] == "p2":
                    pg.screenshot(path=str(OUT / "baccarat-seq-reveal-natural-p.png"))
                if snap["stage"] == "b2":
                    pg.screenshot(path=str(OUT / "baccarat-seq-reveal-natural-b.png"))
            if snap["result"]:
                break
            time.sleep(0.08)
        check("내추럴: 플레이어 8 내추럴 안내",
              nat.get("p2", {}).get("hint") == "플레이어 8 · 내추럴 8!" and nat.get("p2", {}).get("pCombo") == "내추럴",
              nat.get("p2", {}).get("hint"))
        check("내추럴: 뱅커 8 내추럴 안내",
              nat.get("b2", {}).get("hint") == "뱅커 8 · 내추럴 8!" and nat.get("b2", {}).get("bCombo") == "내추럴",
              nat.get("b2", {}).get("hint"))
        check("내추럴: 3번째 카드 없이 두 단계로 끝", sorted(nat.keys()) == ["b2", "p2"], list(nat.keys()))
        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
        pg.click("#btnNextHand")
        pg.wait_for_function("() => window.__bacc.state.phase === 'betting'", timeout=10000)

        # ---------- 3. 애니메이션 끄기: 모션만 줄고 순차 공개·안내는 유지 ----------
        pg.evaluate("() => { window.__bacc.setAnim(false); window.__bacc.setTempo('normal'); }")
        pg.evaluate("() => window.__bacc.deal()")
        off = {}
        t0 = time.time()
        while time.time() - t0 < 30:
            snap = pg.evaluate(SNAP_JS)
            if snap["stage"] and snap["stage"] not in off and snap["p"] + snap["b"] > 0:
                off[snap["stage"]] = snap
            if snap["result"]:
                break
            time.sleep(0.08)
        check("애니메이션 끄기: 단계 순서 유지", list(off.keys())[:2] == ["p2", "b2"], list(off.keys()))
        check("애니메이션 끄기: 조합·점수 안내 유지",
              off.get("p2", {}).get("pCombo") != "" and off.get("p2", {}).get("hint") != "", off.get("p2"))
        pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=20000)
        pg.click("#btnNextHand")
        pg.wait_for_function("() => window.__bacc.state.phase === 'betting'", timeout=10000)
        pg.evaluate("() => window.__bacc.setAnim(true)")

        # ---------- 4. 진행 속도에 따른 단계 간격 ----------
        def round_seconds():
            pg.evaluate("() => window.__bacc.deal()")
            t = time.time()
            pg.wait_for_function("() => !document.getElementById('resultModal').hidden", timeout=30000)
            sec = time.time() - t
            pg.click("#btnNextHand")
            pg.wait_for_function("() => window.__bacc.state.phase === 'betting'", timeout=10000)
            return sec

        pg.evaluate("() => window.__bacc.setTempo('fast')")
        fast = round_seconds()
        pg.evaluate("() => window.__bacc.setTempo('slow')")
        slow = round_seconds()
        check("진행 속도: 느리게가 빠르게보다 오래 걸린다", slow > fast * 1.4, {"fast": round(fast, 2), "slow": round(slow, 2)})

        # ---------- 5. 새 게임으로 공개 중단 ----------
        pg.evaluate("() => window.__bacc.setTempo('slow')")
        pg.evaluate("() => window.__bacc.deal()")
        pg.wait_for_timeout(1200)
        mid = pg.evaluate(SNAP_JS)
        pg.click("#btnNew")
        pg.wait_for_timeout(300)
        if pg.evaluate("() => !document.getElementById('leaveModal').hidden"):
            pg.click("#leaveModal [data-confirm], #btnLeaveOk, #leaveModal .btn-primary")
        pg.wait_for_timeout(500)
        pg.evaluate("() => window.__bacc.startGame({ quick: true })")
        pg.wait_for_timeout(2500)
        st2 = pg.evaluate(SNAP_JS)
        check("새 게임: 공개 중 취소 후에도 결과 창이 뜨지 않는다", st2["result"] is False and mid["result"] is False, st2)
        check("새 게임: 새 판이 멈추지 않고 베팅 단계", st2["phase"] == "betting" and st2["busy"] is False, st2)
        pg.screenshot(path=str(OUT / "baccarat-seq-reveal-newgame.png"))
        ctx.close()

        # ---------- 6. 온라인 참가자 화면(view): 같은 순서·안내 ----------
        ctx = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                            device_scale_factor=2, locale="ko-KR")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: logs.append(str(e)))
        pg.on("console", lambda m: logs.append(m.text) if m.type == "error" else None)
        pg.goto(base, wait_until="networkidle")
        pg.evaluate("() => localStorage.clear()")
        pg.reload(wait_until="networkidle")
        pg.wait_for_function("() => window.__bacc")
        mk = """(reveal) => {
          const C = (%s)();
          const bets = { player: 0, banker: 0, tie: 0, pPair: 0, bPair: 0 };
          const seq = ['p','p','b','b','p','b'];
          const cards = { p: ['Jh','Jd','7c'], b: ['9s','5d','8h'] };
          const pi = { p: 0, b: 0 };
          const steps = [];
          for (let i = 0; i < reveal; i++) {
            const to = seq[i];
            steps.push({ to: to, card: C(cards[to][pi[to]++]), n: 0 });
          }
          window.BaccApp.setModeUI('online');
          window.BaccApp.closeHome();
          window.BaccApp.setMySeat(0);
          window.BaccApp.setTable({
            roundNo: 5, phase: 'dealing', steps: steps, reveal: steps.length, stepCount: 6,
            seq: seq, playerDrew: true, bankerDrew: true,
            shoeLeft: 200, history: [], result: null, mySeat: 0,
            seats: [{ i: 0, name: '나', chips: 1000, bets: bets, net: 0, left: false }]
          });
        }""" % CARD_JS
        pg.evaluate(mk, 2)
        pg.wait_for_timeout(700)
        g1 = pg.evaluate(SNAP_JS)
        check("참가자: 플레이어 두 장 + 조합 안내",
              g1["p"] == 2 and g1["b"] == 0 and g1["pCombo"] == "3번째 카드 대기" and g1["hint"].startswith("플레이어 0"),
              g1)
        pg.screenshot(path=str(OUT / "baccarat-seq-reveal-guest-p2.png"))
        pg.evaluate(mk, 4)
        pg.wait_for_timeout(700)
        g2 = pg.evaluate(SNAP_JS)
        check("참가자: 뱅커 두 장 추가 + 뱅커 안내",
              g2["p"] == 2 and g2["b"] == 2 and g2["bCombo"] == "대기" and g2["hint"].startswith("뱅커 4"), g2)
        pg.screenshot(path=str(OUT / "baccarat-seq-reveal-guest-b2.png"))
        pg.evaluate(mk, 5)
        pg.wait_for_timeout(700)
        g3 = pg.evaluate(SNAP_JS)
        check("참가자: 플레이어 3번째 카드 → 점수 갱신", g3["p"] == 3 and g3["pScore"] == "7", g3)
        pg.evaluate(mk, 6)
        pg.wait_for_timeout(700)
        g4 = pg.evaluate(SNAP_JS)
        check("참가자: 뱅커 3번째 카드 → 최종", g4["b"] == 3 and g4["bScore"] == "2", g4)
        pg.screenshot(path=str(OUT / "baccarat-seq-reveal-guest-b3.png"))
        check("참가자: 가로 넘침 없음",
              pg.evaluate("() => document.documentElement.scrollWidth - window.innerWidth") <= 0)
        ctx.close()
        b.close()
    srv.shutdown()

    errs = [l for l in logs if l]
    check("콘솔 오류 0", not errs, errs[:5])
    ok = sum(1 for c in report["checks"] if c["ok"])
    print("\n통과 %d · 실패 %d" % (ok, len(report["checks"]) - ok))
    pathlib.Path("/workspace/baccarat-reveal-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    sys.exit(0 if ok == len(report["checks"]) else 1)


if __name__ == "__main__":
    main()

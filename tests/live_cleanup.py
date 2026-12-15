#!/usr/bin/env python3
"""테스트로 만든 바카라 방·계정 정리.

- baccarat_rooms 중 이름이 '실서버 테스트 방' · '디버그 방' 이거나 방장/좌석 닉네임이 bprobe#### · bdbg#### 인 방 삭제
- 그 방에서 찾은 bprobe#### 계정 + 인자로 준 추가 계정: baccarat_users/{uid} 문서 삭제 → Firebase 계정 삭제
- 정리용 임시 계정도 마지막에 삭제

사용: python3 tests/live_cleanup.py [bprobe12345 ...]
"""
import json
import pathlib
import random
import sys

from playwright.sync_api import sync_playwright

CHROME = "/workspace/.cache/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell"
URL = "https://kaoruko-dot.github.io/baccarat/"
PW = "bacc1234"

EXTRA_IDS = sys.argv[1:]

CLEAN_JS = r"""
async (payload) => {
  const testPw = payload.pw;
  const known = payload.known || [];
  const out = { rooms: [], deletedRooms: [], accounts: [], deletedAccounts: [], errors: [], otherRooms: [] };
  const db = firebase.firestore();
  const auth = firebase.auth();
  const isTestName = n => /^(bprobe|bdbg|bclean)\d+$/i.test(String(n || ''));

  // 1) 테스트 방 찾아 삭제
  const snap = await db.collection('baccarat_rooms').get();
  const names = new Set(known);
  const targets = [];
  snap.forEach(doc => {
    const d = doc.data() || {};
    const seats = d.seats || [];
    const seatNames = seats.map(s => s.name);
    out.rooms.push({ id: doc.id, name: d.name, host: d.hostName, status: d.status, seats: seatNames });
    const test = ['실서버 테스트 방', '디버그 방'].indexOf(String(d.name || '')) >= 0 || isTestName(d.hostName) || seatNames.some(isTestName);
    if (test) { targets.push(doc.id); seatNames.forEach(n => { if (isTestName(n)) names.add(n); }); if (isTestName(d.hostName)) names.add(d.hostName); }
    else out.otherRooms.push({ id: doc.id, name: d.name, host: d.hostName, status: d.status });
  });
  for (const id of new Set(targets)) {
    try { await db.doc('baccarat_rooms/' + id).delete(); out.deletedRooms.push(id); }
    catch (e) { out.errors.push('room ' + id + ' ' + e.code); }
  }

  // 2) 테스트 계정: 프로필 문서 삭제 후 계정 삭제
  out.accounts = [...names];
  for (const nick of out.accounts) {
    const email = String(nick).replace('…', '').toLowerCase() + '@allowance.app';
    let user = null;
    try {
      const cred = await auth.signInWithEmailAndPassword(email, testPw);
      user = cred.user;
    } catch (e) {
      out.errors.push('login ' + email + ' ' + e.code);
      continue;
    }
    try { await db.doc('baccarat_users/' + user.uid).delete(); } catch (e) { out.errors.push('userdoc ' + email + ' ' + e.code); }
    try { await user.delete(); out.deletedAccounts.push(email); }
    catch (e) { out.errors.push('delete ' + email + ' ' + e.code); }
  }

  // 3) 정리용 계정 삭제
  try {
    const cu = auth.currentUser;
    if (cu) { await db.doc('baccarat_users/' + cu.uid).delete().catch(() => {}); await cu.delete(); out.deletedAccounts.push(cu.email); }
  } catch (e) { out.errors.push('cleaner ' + e.code); }
  return out;
}
"""


def main():
    cleaner = "bclean%d" % random.randint(100000, 999999)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
        pg = b.new_page()
        pg.goto(URL, wait_until="load")
        pg.wait_for_function("() => window.Online && window.Online.O.sdk === 'ready'", timeout=40000)
        pg.evaluate("() => window.Online.openAccount()")
        pg.wait_for_selector("#authId", timeout=20000)
        pg.click('#authBody [data-act="tab"][data-v="signup"]')
        pg.fill("#authId", cleaner)
        pg.fill("#authPw", PW)
        pg.click('#authBody [data-act="submit"]')
        pg.wait_for_function("() => window.Online.O.user && window.Online.O.user.uid", timeout=40000)
        res = pg.evaluate(CLEAN_JS, {"pw": PW, "known": EXTRA_IDS})
        print(json.dumps(res, ensure_ascii=False, indent=1))
        b.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())

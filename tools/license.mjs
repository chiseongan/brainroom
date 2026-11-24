#!/usr/bin/env node
// 라이선스 코드 생성기. 결제(또는 파일럿 승인)를 확인한 뒤 코드를 만들어 교수자·팀장에게 보낸다.
//   node tools/license.mjs class        → BR-CLASS-XXXXX-NN  (수업 플랜, 활성화 후 180일)
//   node tools/license.mjs team 3       → 팀 플랜 코드 3개  (활성화 후 31일)
// 코드의 마지막 두 자리는 검사합(앞 글자 코드 합 mod 97)이라 오타는 걸러진다. 앱은 서버 없이 이 검사합만 확인하므로
// 코드가 유출되면 누구나 쓸 수 있다 — 파일럿 규모에서는 감수하고, 결제 서버를 붙이면 서버 검증으로 바꾼다.
import { randomInt } from 'node:crypto';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 헷갈리는 0·O·1·I 제외
const plan = (process.argv[2] || 'class').toUpperCase();
const n = Math.max(1, Number(process.argv[3] || 1));
if (!['CLASS', 'TEAM'].includes(plan)) { console.error('플랜은 class 또는 team'); process.exit(1); }
const checksum = s => String([...s].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 97).padStart(2, '0');
for (let i = 0; i < n; i++) {
  const body = Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const base = `BR-${plan}-${body}`;
  console.log(`${base}-${checksum(base)}`);
}

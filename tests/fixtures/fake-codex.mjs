#!/usr/bin/env node
// テスト用の偽 codex app-server。FAKE_CODEX_MODE で挙動を切り替える
const mode = process.env.FAKE_CODEX_MODE ?? 'ok';
if (mode === 'exit') process.exit(2);
if (process.env.FAKE_CODEX_PIDFILE) (await import('node:fs')).writeFileSync(process.env.FAKE_CODEX_PIDFILE, String(process.pid));
// SIGTERM を無視して居座る（SIGKILL フォールバックの確認用）
if (mode === 'ignore-term') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000); // stdin が閉じても終了しない
}
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (mode === 'hang' || mode === 'ignore-term') continue;
    if (msg.id === 1) {
      if (mode === 'init-error') process.stdout.write(JSON.stringify({ id: 1, error: { message: 'bad init' } }) + '\n');
      else process.stdout.write('not json\n' + JSON.stringify({ id: 1, result: {} }) + '\n');
    } else if (msg.id === 2) {
      if (mode === 'read-error') process.stdout.write(JSON.stringify({ id: 2, error: { message: 'not logged in' } }) + '\n');
      else
        process.stdout.write(
          JSON.stringify({
            id: 2,
            result: { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1795265514 } } },
          }) + '\n',
        );
    }
  }
});

# AI Window Scheduler (aiws)

[![CI](https://github.com/Takup23/ai-window-scheduler/actions/workflows/ci.yml/badge.svg)](https://github.com/Takup23/ai-window-scheduler/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/ai-window-scheduler)](https://www.npmjs.com/package/ai-window-scheduler)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-brightgreen)
![macOS](https://img.shields.io/badge/platform-macOS-lightgrey)

[English](README.md) | [日本語](README.ja.md)

**AI コーディングアシスタントの使用量ウィンドウを、あなたの作業時間に合わせます。**

多くの AI コーディングプランは「最初のリクエストから 5 時間」のようなローリングウィンドウで使用量を管理しています。08:00 に作業を始めても、最初のメッセージを送った時点でウィンドウが始まるため、作業の途中で上限に達してリセット待ちになることがあります。

`aiws` は作業開始前に、最小限でサンドボックス化されたリクエスト（`Reply with OK.`）を 1 回だけスケジュール実行し、作業開始時に新しいウィンドウが使える状態を目指します。ただし **プロバイダの状態から効果があると判断できる場合にのみ** 実行します。

> **aiws はタイミングを最適化するだけです。プロバイダの使用量上限を増やしたり、延長・回避したりすることはありません。**

対応プロバイダ（MVP）: **Claude Code** と **OpenAI Codex CLI**（**macOS** / launchd）

> **開発段階: 初期（0.x）。** Codex CLI は実際のリクエストで動作を確認済みです。Claude Code は使用量ウィンドウの状態を公開していないため、推定に基づいて動作します（[制限事項](#制限事項) 参照）。本プロジェクトは個人による独立したオープンソースプロジェクトであり、**Anthropic および OpenAI とは提携・承認・後援の関係にありません**。*Claude*・*Claude Code* は Anthropic の、*Codex*・*OpenAI* は OpenAI の商標です。

---

## 目次

1. [インストール](#インストール)
2. [クイックスタート](#クイックスタート)
3. [対応プロバイダ](#対応プロバイダ)
4. [コマンドリファレンス](#コマンドリファレンス)
5. [スケジューリングの仕組み](#スケジューリングの仕組み)
6. [制限事項](#制限事項)
7. [macOS のスリープについて](#macos-のスリープについて)
8. [セキュリティ](#セキュリティ)
9. [トラブルシューティング](#トラブルシューティング)
10. [アンインストール](#アンインストール)
11. [開発](#開発)
12. [コントリビュート](#コントリビュート)

---

## インストール

必要なもの: macOS、Node.js 22 以上、ログイン済みの公式 CLI（いずれか 1 つ以上）

- Claude Code — `claude auth login`
- Codex CLI — `codex login`

```bash
npm install -g ai-window-scheduler
```

API キーは不要です。各 CLI の既存のログインをそのまま利用します。

## クイックスタート

```bash
aiws init
```

ウィザードでプロバイダ、利用開始時刻（HH:mm）、タイムゾーン（自動検出・変更可）、状態不明時の動作、自動スケジュールの有効化を選びます。設定後に確認:

```bash
aiws doctor
aiws status
```

非対話での設定も可能です（LaunchAgent は `--enable` または `--yes` を指定した場合のみインストールされます）:

```bash
aiws init --yes --ready-at 08:00 --providers codex --enable
```

## 対応プロバイダ

| | Claude Code | Codex CLI |
| --- | --- | --- |
| 検証バージョン | 2.1.314 | 0.164.0 |
| 認証確認 | `claude auth status --json`（`loggedIn`） | `codex login status` |
| 現在の使用量ウィンドウの取得 | **不可** → 常に「Unknown」 | **可** — `codex app-server` の `account/rateLimits/read`（プロバイダ報告値） |
| ウィンドウの長さ | 5 時間（公式に「5 時間のセッション制限」） | 5 時間（プロバイダが `windowDurationMins: 300` を報告） |
| 「最初のリクエストで開始」 | 公式に明記なし | 公式に明記なし（トリガー後にリセット時刻を再取得して検証） |
| 既定の自動トリガー | スキップ（conservative モード） | 進行中のウィンドウがないことをプロバイダが確認した場合のみ |

詳細な調査結果: [docs/providers.md](docs/providers.md)

**Claude Code について:** Claude Code には、モデルへのリクエストを送らずに現在の使用量ウィンドウを非対話で読み取る公式手段がありません。そのため aiws は状態を `Unknown` と表示し、既定の *conservative* モードでは自動トリガーしません。結果を検証できないことを承知のうえで **best-effort** モード（`aiws schedule --mode best-effort`）を明示的に選んだ場合のみ送信します。conservative モードでは `aiws status` に Claude Code のリセット見込みは「Unknown」と表示され、best-effort モードでは常に「推定（Estimated）」と表示されます。

## コマンドリファレンス

| コマンド | 説明 |
| --- | --- |
| `aiws init` | 対話式セットアップ。CLI とタイムゾーンを自動検出。`--days` で曜日も指定可 |
| `aiws schedule [claude\|codex] --ready-at HH:mm` | 利用開始時刻の変更（全体またはプロバイダ別）。`--days`（全プロバイダ共通）、`--notifications on\|off`、`--tolerance <分>`、`--mode` も指定可 |
| `aiws status [--offline] [--json]` | インストール・認証・現在のウィンドウ（信頼度付き）・次回トリガー・直近の結果・取りこぼし。`--json` で機械可読な出力（時刻は ISO 8601 UTC） |
| `aiws doctor` | 環境診断と対処方法の表示 |
| `aiws logs [--tail N] [--provider id]` | 最近の実行ログ |
| `aiws trigger [--provider id] [--dry-run] [--yes]` | 手動トリガー（確認あり）。`--dry-run` はプロバイダに接続せず実行内容のみ表示 |
| `aiws enable` / `aiws disable` | 自動スケジュールの有効化 / 無効化 |
| `aiws uninstall-scheduler` | LaunchAgent を削除（設定とログは保持） |

**曜日の指定:** `--days` には `daily`、`weekdays`、`weekends`、`mon,wed,fri` のような列挙、`mon-fri` / `fri-mon` のような範囲を指定できます（既定は毎日）。曜日は設定タイムゾーンでの **利用開始時刻の日付** で判定します（例: `readyAt` 02:00 で `mon` なら、トリガーは日曜の夜）。対象外の日も LaunchAgent は起動しますが、プロバイダには接続せずに終了し、取りこぼしとしても記録しません。

**通知:** 自動実行で送信の失敗・取りこぼし・予期しないエラーが新たに起きると、macOS の通知で知らせます（既定でオン）。複数のプロバイダの分は 1 件にまとめ、同じ取りこぼしを二度通知することはありません。成功やスキップでは通知しません。`aiws schedule --notifications off` でオフにできます。

いずれのコマンドもプロバイダ CLI のアンインストールや認証情報の変更は行いません。

設定ファイル: `~/.config/aiws/config.json` / 状態: `~/.local/state/aiws/state.json` / ログ: `~/.local/state/aiws/logs/` / LaunchAgent: `~/Library/LaunchAgents/dev.aiws.scheduler.plist`

## スケジューリングの仕組み

```
利用開始時刻     08:00
ウィンドウ長     5 時間（プロバイダごと）
トリガー候補     03:00 = 08:00 − 5 時間
```

トリガー時刻になると launchd が `aiws run` を起動し、次の順に判定します。

1. 設定の読み込み・検証、自動スケジュールが無効なら終了
2. ロック取得（多重実行防止）
3. トリガー時刻 ±許容誤差 の範囲外（スリープ復帰後など）なら「取りこぼし」として記録し、**遅れてリクエストを送ることはしない**
4. 同じウィンドウを処理済みならスキップ（重複防止）
5. インストール・認証の確認
6. 使用量ウィンドウの確認
   - 利用開始時刻付近で終わる進行中ウィンドウあり → スキップ（既に揃っている）
   - 別の時刻に終わる進行中ウィンドウあり → スキップ（送っても新しいウィンドウは始まらない）
   - 進行中ウィンドウなしをプロバイダが確認 → 最小リクエストを送信
   - 不明 → conservative ではスキップ、best-effort（オプトイン）では送信。ただし aiws 自身が始めた窓（`aiws trigger` など）がまだ続いているはずの間は送らない
7. 結果を記録。Codex はリセット時刻を再取得して検証し、利用開始時刻と許容誤差以上ずれていれば `trigger.misaligned` 警告をログに残す
8. 送信に失敗した場合は 30 秒後に **1 回だけ** 再試行。ただし再試行が許容誤差内に収まり、ログイン状態のままで、（Codex では）既にウィンドウが始まっていない場合に限る

プロバイダごとに独立して処理します。あるプロバイダで予期しないエラーが起きても `error` として記録するだけで他のプロバイダには影響せず、状態はプロバイダごとに保存します。

夏時間の切り替え日でも実時間で 5 時間になるよう計算します。`aiws status` ではリセット時刻を **Provider-confirmed（プロバイダ確認済み）/ Estimated（ローカル推定）/ Unknown（不明）** で区別し、プロバイダが報告していない使用率は表示しません。

## 制限事項

- 自動スケジュールは macOS（launchd）のみ
- Claude Code の状態は取得できないため、自動トリガーは best-effort を選んだ場合のみで、結果は推定値
- ウィンドウの仕様はプロバイダが管理しており、予告なく変わる可能性があります
- Codex の使用量取得に使う `codex app-server` は OpenAI が experimental としている機能です。形式が変わった場合は `Unknown` として安全側（スキップ）に倒れます
- 最小リクエストは実行するたびに少量の使用量を消費します
- Node.js のアップグレードやインストール場所の変更後は `aiws enable` を再実行してください（`aiws doctor` が検出します）

## macOS のスリープについて

- **launchd はスリープ中の Mac を起こしません。** スリープ中にトリガー時刻を過ぎた場合、復帰後に一度だけジョブが実行されますが、aiws は遅延を検出して「取りこぼし」と記録し、**リクエストは送りません**（遅れて送るとウィンドウの終了が利用開始時刻より後にずれるため）。
- 確実に実行したい場合は、トリガー時刻に Mac が起きているようにしてください。例（管理者権限が必要なため、ご自身で実行してください）:

  ```bash
  sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00
  ```

  aiws が電源設定を変更することはありません。
- `aiws doctor` がこれを確認します。システムスリープが無効（`sleep 0`）か、各トリガー時刻の 30 分前までに定期起床が設定されていれば合格、なければ実行すべき `pmset` コマンドを添えて警告します（定期起床の曜日は確認せず、時刻のみを見ます）。

## セキュリティ

- プロバイダのトークンを読み取り・保存・表示せず、認証ファイルも変更しません
- 非公開エンドポイントは使用せず、aiws 自身はネットワーク通信を行いません
- サブプロセスはシェルを介さず（引数配列）、タイムアウト付きで実行します
- 最小リクエストはリポジトリ外の空ディレクトリで、ツール無効化・読み取り専用サンドボックスなどの制限付きで実行します。権限バイパス系フラグは使用しません
- ログにはモデルの応答を記録せず、機密情報はマスクされます
- 設定・状態・ログのファイル権限は `0600`

## トラブルシューティング

| 症状 | 対処 |
| --- | --- |
| `aiws: command not found` | npm のグローバル bin を `PATH` に追加 |
| Claude Code / Codex がログインしていない | `claude auth login` / `codex login` |
| LaunchAgent が読み込まれていない・古い | `aiws enable` |
| ログに *Missed trigger* | スリープ・電源オフ中だった。上記「macOS のスリープについて」参照 |
| Claude がトリガーされない | conservative モードの仕様です。必要なら `aiws schedule --mode best-effort` |

## アンインストール

パッケージを削除する**前に** LaunchAgent を削除してください。先にパッケージを消すと、存在しないファイルを指すジョブが launchd に残り、トリガー時刻のたびに失敗します。

```bash
aiws uninstall-scheduler
```

```bash
npm uninstall -g ai-window-scheduler
```

設定・状態・ログは残ります。これらも消す場合（元に戻せません）:

```bash
rm -r ~/.config/aiws ~/.local/state/aiws
```

先にパッケージを削除してしまった場合は、残ったジョブを手動で削除します:

```bash
launchctl bootout gui/$(id -u)/dev.aiws.scheduler; rm ~/Library/LaunchAgents/dev.aiws.scheduler.plist
```

`AIWS_CONFIG_DIR` / `AIWS_STATE_DIR` や XDG 変数を設定している場合は、そのディレクトリに読み替えてください。aiws は電源設定を変更しません。ご自身で設定した `pmset repeat` は `sudo pmset repeat cancel` で解除できます。

## 開発

```bash
npm install
npm run check   # 型チェック + lint + フォーマット確認 + テスト + ビルド
```

テストは実際のプロバイダに接続しません。詳細は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## コントリビュート

Issue・プルリクエストを歓迎します（英語・日本語どちらでも構いません）。[CONTRIBUTING.md](CONTRIBUTING.md) と [行動規範](CODE_OF_CONDUCT.md) をお読みください。セキュリティ上の問題は公開 Issue ではなく、[SECURITY.md](SECURITY.md) の方法で非公開でご報告ください。

## ライセンス

[MIT](LICENSE)

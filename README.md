# TETLIKE（旧 TETRIS-LIKE）リニューアル版

## ファイル構成
- index.html / style.css / manifest.json / sw.js … サイト本体（Cloudflare Pagesにそのまま置く）
- js/
  - main.js … 入口
  - ui.js … ホーム・ゲーム画面・結果・設定
  - game.js … ゲーム本体（ロックディレイ、ホールド、ライン消去、スコア）
  - pieces.js … ミノの形とSRS（回転・壁キック）
  - effects.js … 演出（揺れ・パーティクル・残像・ポップアップ）
  - input.js … キーボード／ボタン／スワイプ（押しっぱなしの連続移動）
  - audio.js … 効果音・BGM
  - ai.js / battle.js … AI観戦・AI対戦
  - online.js … オンライン対戦（Supabase Realtime の Broadcast/Presence。テーブル不要）
  - ranking.js … 世界ランキング・プレイヤー・段位認定の通信（Supabase）
  - auth.js … 端末ごとの匿名ログイン（Supabase Auth の REST を直接呼ぶ）
  - dan.js … 段位認定の進行（試合の合間の画面と通信）
  - records.js … 自分の記録（localStorage）
  - config.js … 定数（サイト名・ロックディレイ・DASなど）
  - settings.js … ユーザー設定
- supabase/functions/log-ops, verify-and-save … 操作の種類 UL（左回転）と K（自然固定）に対応させたもの

## デプロイ順（重要）
1. 先に Supabase の `log-ops` と `verify-and-save` をデプロイ
   （新しいクライアントが送る UL / K をはじかないように）
2. そのあとサイト本体をデプロイ
旧 script.js は不要になります（index.html からは読み込んでいません）。

## ローカルで動かす
ES Modules を使っているので、ファイルを直接開くのではなくサーバー経由で。
  python3 -m http.server 8000  → http://localhost:8000/

## オンライン対戦
- Supabase の Realtime 設定「Allow public access」が有効（デフォルト）なら、追加の設定はいりません
- 部屋番号ごとに `tetris-like-room-<番号>` というチャンネルに入ります。3人目は入れません
- supabase-js は、オンライン対戦を選んだときだけ esm.sh から読み込みます（オフラインでも普段のプレイには影響しない）

## v2: 段位認定・自動ランキング（2026-12）

### やること（この順番で）
1. **Supabase ダッシュボード → Authentication → Sign In / Providers（または Settings）で「Allow anonymous sign-ins」をオンにする**
   - 端末ごとの匿名IDに使う。ログイン画面は出ない
2. **SQL Editor で `supabase/schema-v2.sql` を1回だけ実行する**
   - players（名前・最高段位）、dan_challenges（段位認定）、get_ranking / dan_distribution 関数を作る
   - 旧ランキング（player_id のない scores の行）は消さない。新しいランキングには出ない
3. **Edge Function をデプロイする**（`supabase/functions/` の中身）
   - 新しく追加: `player`, `dan`, 共通コード `_shared/common.ts`
   - 書き換え: `session-start`, `verify-and-save`, `get-ranking`, `log-ops`（CORSのみ）
   - CLI なら `supabase functions deploy`（`_shared` も一緒に入る）
4. **最後にサイト本体をデプロイする**（sw.js のキャッシュ名は `tetlike-v5` に上げてある）

### 仕組み
- ランキング: ゲーム終了時、**今週の自己ベストを更新したときだけ**自動で送る（今月・全期間のベストは必ずこれに含まれる）。
  サーバーは今までどおり操作ログを検証する。表示は期間内の自己ベストで1人1行（get_ranking）
- 週は月曜0時、月は1日0時（日本時間）で切り替え
- 名前: players.name。変えるとランキングの表示も全部変わる
- 段位: 勝ち抜いた難易度の数（0=ビギナー〜6=人間卒業）。過去最高を players.dan に残す。
  1試合ごとに dan 関数へ勝敗を送り、サーバーが順番（2本先取）と試合時間（勝ちは20秒以上）を確かめる

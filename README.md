# claude-cockpit

Claude Code の mod「cockpit」。ブランチ・変更ファイル・コミット・PR/CI・対応中の issue と、
セッション情報・サブエージェント・権限・ターン・作業計画・テスト結果を 1 つのペインにまとめて表示します。
CLI（ターミナル）と Claude Desktop の Code タブ（Windows ローカルセッション）の両方で描画できる要素だけを使っています。

> 現在は基盤（#1）のみ実装済みです。各セクションは issue #2〜#13 で追加していきます。進捗は #16 を参照。

## コマンド

| コマンド | 動作 |
| --- | --- |
| `/cockpit` | ペインを開く／閉じる |
| `/cockpit refresh` | 今すぐ再取得 |

## 表示条件と更新タイミング

- 作業ディレクトリが git リポジトリで、`origin` が GitHub のときだけ git/GitHub 系のセクションを表示します。
  それ以外のフォルダでは「git/GitHub リポジトリではありません」と 1 行表示します。
- `gh` に未ログインのときは「gh auth login が必要」と表示します。
- 取得するタイミング：ペインを開いたとき、各ターンの終了時、2 分ごと（ペインを閉じている間は取得しない）、`/cockpit refresh`。
- `git` / `gh` はローカルのコマンドとして実行します。外部への通信は `gh` 経由の GitHub API だけです。

## 必要なもの

- Claude Code 2.1.348 以降
- `git`、`gh`（GitHub CLI、`gh auth login` 済み）が PATH にあること
  - Desktop（Windows ローカルセッション）で使う場合は、Windows 側の PATH に必要です。

## 開発

```sh
# このフォルダを読み込んで起動（保存すると再読み込みされる）
claude --plugin-dir /path/to/claude-cockpit

# 検証とテスト
claude plugin validate .
claude plugin test .
```

### 構成（イベント → 状態 → 描画）

```
.claude-plugin/plugin.json  マニフェスト（name: cockpit）
types/index.d.ts            $.state の契約
hooks/register.tsx          イベントの登録（session.start / command.run / turn.complete / ui.render）
hooks/core/run.ts           git / gh を $.process.run で実行（失敗は短いエラー文に）
hooks/core/repo.ts          git リポジトリ／GitHub origin／gh ログインの判定
hooks/core/refresh.ts       取得して $.state に書く
hooks/core/state.ts         $.state の定義と読み書き、イベントを各 feature の reducer に通す
hooks/core/feature.ts       セクション（feature）の型
hooks/features/index.ts     セクションの一覧（表示順）
hooks/view/pane.tsx         $.state を読んで描画
tests/                      claude plugin test のテスト
```

セクションを足すときは `hooks/features/` に `Feature` を実装し、`hooks/features/index.ts` の `FEATURES` に加えます。

- `collect(ctx)`：定期取得。`ctx.run(argv)` で git / gh を実行する。例外を投げるとそのセクションだけにエラーを表示します。
- `reduce['<event>'](prev, e, now)`：イベントから状態を組み立てる純関数（tool.call などを購読するとき）。
  新しいイベントを購読するときは、`CockpitEvents` と `register.tsx` の `applyEvent` 呼び出しに足します。
- `render(ui, { data, local }, view)`：描画。`null` を返すとセクションごと表示しません。

`claude plugin validate` の決まりで、`$` は呼び出し箇所で `$.noun.event(...)` と書く必要があり、feature には渡せません。
`$.state` の atom も、読み書きするファイル（`core/state.ts`）の中で定義します。

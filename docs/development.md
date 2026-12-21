# 開発ガイド

cockpit の開発の進め方と、実装の構成です。表示の決まりは [仕様](spec.md) を参照してください。

## 開発環境

インストールした版（リリース版）と、このリポジトリの作業中の版は名前が同じなので、両方を読み込まないようにします。
このリポジトリではリリース版を無効にし、作業中の版を `--plugin-dir` で読み込みます。

```sh
# このリポジトリでだけリリース版を無効にする（.claude/settings.local.json に書かれる。最初の 1 回だけ）
claude plugin disable cockpit@claude-cockpit --scope local

# このフォルダを読み込んで起動（保存すると再読み込みされる）
claude --plugin-dir /path/to/claude-cockpit

# 検証とテスト
claude plugin validate .
claude plugin test .
```

## 構成（イベント → 状態 → 描画）

```
.claude-plugin/plugin.json       マニフェスト（name: cockpit）
.claude-plugin/marketplace.json  marketplace（name: claude-cockpit。このリポジトリ自体を cockpit の入手元にする）
types/index.d.ts                 $.state の契約
hooks/register.tsx               イベントの登録（session.start / session.load / command.run / prompt.submit / turn.start / tool.check /
                                 tool.call / agent.spawn / vcs.isolate / turn.complete / classic.Stop / ui.open /
                                 ui.close / ui.render（Pane・フッター右側のモードラベル SessionMode））
hooks/core/run.ts                git / gh を $.process.run で実行（失敗は短いエラー文に）
hooks/core/repo.ts               git リポジトリ／GitHub origin／gh ログインの判定
hooks/core/issue.ts              対応中 issue 番号の検出と保存（$.store、キーは active-issue:<owner/name>:<branch>）
hooks/core/refresh.ts            取得して $.state に書く
hooks/core/state.ts              $.state の定義と読み書き、イベントを各 feature の reducer に通す
hooks/core/startup.ts            セッションの開始時にペインを開く（設定 openOnStart。描かれるまで取得しない）
hooks/core/events.ts             エンジンのイベントを reducer に渡す形（CockpitEvents）に変換・切り詰める
hooks/core/mask.ts               資格情報らしき文字列を *** に置き換える（maskSecrets / maskJson）
hooks/core/control.ts            表示する文字列から制御文字（ESC シーケンス・C0・C1）を取り除く（stripControl）
hooks/core/theme.ts              色の役割（ROLE：accent / ok / fail / running / attention / closed / info / subtle）と、まとまりの見出しの色・名前
hooks/core/feature.ts            セクション（feature）の型
hooks/features/                  セクション本体（session / turn / tasks / branch / files / commits / worktrees / pr /
                                 checks / agents / log / permissions / issue）
hooks/features/index.ts          セクションの一覧（表示順）
hooks/core/ticker.ts             部分だけ定期的に描き直す部品の中身（種類の一覧 TICKER_KINDS と 1 行の文字列。純関数）
hooks/view/pane.tsx              $.state を読んで描画
hooks/view/layout.ts             配置（行と左右 2 列・狭いときのタブ）
hooks/view/summary.tsx           プロンプトの上（inline）に入るときの数行の要約
hooks/view/ticker.tsx            部品を置くか止まった Text を置くかを決める（tickerLine）
hooks/view/divider.tsx           まとまりの見出しの行（━━ STATUS ━━。作業中だけ線を流す。設定 motion）
hooks/client/ticker.tsx          部品のサーフェスモジュール（ClientModule。surface.every で描き直す。$ は無い）
tests/                           claude plugin test のテスト
```

## セクションの足し方

`hooks/features/` に `Feature` を実装し、`hooks/features/index.ts` の `FEATURES` に加えます。
配置は `hooks/view/layout.ts` で決めるので、そこにも足します（足し忘れは最後に全幅、OVERVIEW タブの末尾に出ます）。
プロンプトの上（inline）の要約（`hooks/view/summary.tsx`）には自動では載りません。載せるときは、そこに 1 行を作る関数を足して `summaryLines` に並べます。

- `collect(ctx)`：定期取得。`ctx.run(argv)` で git / gh を実行する。`ctx.activeIssue` は対応中の issue 番号。
  例外を投げるとそのセクションだけにエラーを表示します。
- `reduce['<event>'](prev, e, now)`：イベントから状態を組み立てる純関数（tool.call などを購読するとき）。
  結果は feature ごとに `$.state` に保存されます。1 つの reducer が例外を投げても、その feature が今回のイベントを
  取りこぼすだけで、他の feature とツール呼び出しなど本体には影響しません。
  新しいイベントを購読するときは、`CockpitEvents`（`core/feature.ts`）と `register.tsx` の `applyEvent` 呼び出しに足します。
- `render(ui, { data, local, viewState, setViewState }, view)`：本文の描画（見出しは本体が描く。`title` は英語の大文字の短い名前にする）。
  色はテーマの色名を直接書かず、`core/theme.ts` の `ROLE`（意味ごとの色）を使います。`null` を返すとセクションごと表示しません。
  折りたたみや選択中の行など表示上の状態は `viewState` に置き、Button の `onPress` から `setViewState(prev => next)` で書き換えます。
  ほかの feature の `viewState` は読めません。サブエージェントのカードで選んでいるエージェントだけは `view.selectedAgentId` で読めます
  （ログの絞り込みに使う。選んでいない・サブエージェントのセクションを出していないときは `null`）。

## 時間で変わる部分（部品）

経過時間のように時間で変わる部分は、ペイン全体ではなくその 1 行だけを部品（`Client` + `client/ticker.tsx`）で描き直します（#22）。
feature の `render` からは `tickerLine(ui, view, id, spec, style)`（`view/ticker.tsx`）を呼ぶだけです。

- `spec` は部品の種類と値（`core/ticker.ts` の `TickerSpec`。JSON にできる値だけ）。`id` はペインの中で部品ごとに別にします（`Client` の key になる）。
- 部品を置くのは、ターミナル・Desktop で、`view.canTick` が true で、`spec` が時間で変わる（`isRunning`）ときだけ。
  それ以外は `view.now` で作った止まった `Text` を置きます（今までの表示と同じ文字列）。
- 部品は最初の描画でだけ `surface.every` を始め、props の `at`（ペインを描画したときの時刻）から時刻を進めます。
  例外が出たら props の `still`（描画したときの値）を描き、以後は描き直しません。
- `Client` を含むペインのツリーが拒否されたら、`register.tsx` の Pane フックの `.catch` がその面を覚え、`canTick: false` で描き直します。
- `Button` の中には `Client` を置けません（ツリーが拒否される）。押せる部分と部品の行は分けて並べます。
- 種類は経過時間（`elapsed`、#22）と区切り線（`flow`、#27）です。種類を足すときは `TickerSpec` と `TICKER_KINDS`（`intervalMs` / `isRunning` / `text`）に足します。
  1 行の中で色を分けるときは `segments`（見た目ごとの一続き。部品は横に並べた Text で描く）も書きます。
  `text` には `TickerFrame`（時刻・領域の幅・`isMotionReduced`・描き直しの回数）が渡ります。置き方・動かし方・失敗時の扱いは共通です。
- テストでは、部品が描いた Text は `ui.findAll({ type: 'Text', in: key })` で読みます（`tests/helpers.ts` の `shownIn` はペインと部品の Text をまとめて返す）。
  部品の時計は `ui.advance(ms)` で進みます。

## 購読できるイベント

`CockpitEvents` の値は JSON にできる形で、文字列は制御文字（ESC シーケンスなど）を取り除き、長いものは 4000 字で切り詰め済みです。
`agentId` はサブエージェントの id で、メインのループなら `null` です。

| イベント | いつ | 主な値 |
| --- | --- | --- |
| `turn.start` | ターンの開始（メイン・サブエージェント） | `turnId`, `agentId`, `text` |
| `turn.complete` | ターンの終了（メイン・サブエージェント） | エンジンの `TurnCompleteInput`（`answer` は切り詰め済み、`usage` など） |
| `tool.check` | 権限チェックの判定 | `tool`, `toolUseId`, `agentId`, `input`, `decision`（allow / ask / deny）, `reason`, `rule` |
| `tool.call` | ツールの実行後 | `tool`, `toolUseId`, `agentId`, `input`（ツールの引数）, `outcome`（ok / error / denied）, `text`, `tail`（text を切り詰めたときの末尾）, `result` |
| `agent.start` | サブエージェントの起動（再開を含む） | `agentId`, `subagentType`, `description`, `prompt`, `model`, `parentAgentId`, `toolUseId`, `isResume` ほか |
| `agent.usage` | サブエージェントのツール呼び出し後・終了時 | `agentId`, `model`, `tokens`, `contextWindow`（`$.agent.list()` の値） |
| `agent.end` | サブエージェントの終了（その `turn.complete`） | `agentId`, `ok`, `reason`, `answer`, `durationMs` |
| `vcs.isolate` | 作業用コピー（ワークツリー）の作成 | `name`, `from`, `for`, `agentId`, `path`, `vcs`, `branch`, `denied` |

`tool.check` の `ask` のあとに人が承認したか拒否したかは届きません（承認されればその `toolUseId` の `tool.call` が続きます）。

## validate の決まり

- `$` は呼び出し箇所で `$.noun.event(...)` と書く必要があり、feature には渡せません。
- `$.state` の atom も、読み書きするファイル（`core/state.ts`）の中で定義します。

## テストの決まり

- 資格情報らしい文字列（トークン、`-----BEGIN PRIVATE KEY-----`、`Authorization:`、`Bearer` など）は、
  `'ghp_' + 'a1B2…'`、`'-----BEGIN ' + 'PRIVATE KEY-----'` のように分けて書きます。
  そのまま並べると、ソースの秘密情報の検出や Claude Code の自動モードの安全チェックに止められることがあります。
- 値は作り物にし、実在するトークンや鍵を写さないでください。

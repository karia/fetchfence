# LLMエージェント向けHTTPクライアント 設計

## 概要

LLMエージェントがWebページを取得するためのCLIであるfetchfenceを作る。指定したURLの内容を加工せずに標準出力へ書き出し、通信先は許可リストに載ったFQDNだけに制限する。

- 実装はTypeScript、パッケージ管理はpnpmとする。

## 目的

- エージェントがHTTP/HTTPSでコンテンツを取得し、生のHTMLのまま受け取れる。
- 通信先を許可リスト方式で制限できる。許可リストはワイルドカードを含むFQDNで書ける。
- エージェントが`--help`の出力だけを読んで、使い方と結果の判定方法を理解できる。

## 対象外

- HTMLのMarkdown変換、本文抽出、JavaScriptの実行。
- GET以外のHTTPメソッド、リクエストボディの送信。
- DNSリバインディング対策。許可判定はホスト名で行い、名前解決の結果は検証しない。

## コマンド体系

サブコマンドを必須とする。サブコマンドなしで実行した場合は全体のhelpを表示し、終了コード2で終わる。`fetchfence config`もサブコマンドなしで実行した場合は`config`のhelpを表示し、終了コード2で終わる。

### サブコマンド一覧

| コマンド | 動作 |
|---|---|
| `fetchfence fetch <url>` | URLの内容を取得し、レスポンスボディを標準出力へ書き出す |
| `fetchfence config show` | 有効な設定ファイルのパスと許可リストを表示する |
| `fetchfence config add-host <pattern>` | 許可リストにパターンを追加する |
| `fetchfence config remove-host <pattern>` | 許可リストから登録済みのパターンを完全一致で削除する |
| `fetchfence config check <url>` | URLが許可されるかを、通信せずに判定する |

### fetch

```console
$ fetchfence fetch https://example.com/
<!doctype html>
<html>
...
```

- レスポンスボディはバイト列のまま標準出力へ書き出す。文字コード変換やHTMLの整形はしない。
  - `Content-Encoding`（gzip等）の展開だけは行う。
- ステータス行とレスポンスヘッダーは、`--include`を指定したときだけ標準エラー出力へ書き出す。リダイレクト途中のレスポンスを含め、受信したレスポンスごとに書き出す。標準出力をボディだけに保ち、パイプで扱いやすくするため。

#### fetchのオプション

| オプション | 既定値 | 内容 |
|---|---|---|
| `--include` | 無効 | 受信した各レスポンスのステータス行とヘッダーを標準エラー出力へ書き出す |
| `--header <name:value>` | なし | リクエストヘッダーを追加する。複数回指定できる。オリジンが変わるリダイレクトでは削除する |
| `--timeout <秒>` | 30 | 最初の接続からリダイレクトを経てボディの受信が完了するまでの合計制限時間 |
| `--max-bytes <バイト数>` | 5000000 | 展開後のボディの上限。超えた時点で打ち切り、標準出力には先頭から上限バイト数までを書き出す |
| `--max-redirects <回数>` | 5 | リダイレクトを追う回数の上限 |

`--max-bytes`は、巨大なレスポンスでエージェントのコンテキストを使い切らないための上限である。

`--timeout`は正の有限値とし、小数秒も指定できる。ミリ秒に換算した値も有限であることを要する。`--max-bytes`と`--max-redirects`は0以上の安全な整数とする。

### 終了コード

エージェントが標準エラー出力の文言を解釈しなくても結果を判定できるよう、失敗の種類ごとに終了コードを分ける。

| 終了コード | 意味 |
|---|---|
| 0 | 2xxのレスポンスを受信した、設定操作が成功した、または`--help`でhelpを表示した、または標準出力への書き込みがEPIPEで失敗した |
| 2 | 引数や設定ファイルが不正、サブコマンドが未指定、またはリダイレクト先のスキームが未対応 |
| 3 | 2xx以外のレスポンスを受信した。ボディは標準出力へ書き出す |
| 4 | 許可リストにないホストへの通信を拒否した |
| 5 | 名前解決・接続・TLS・タイムアウトのいずれかで失敗した、またはリダイレクト回数の上限を超えた |
| 6 | `--max-bytes`を超えた |

標準出力への書き込みがEPIPEで失敗した場合は、進行中のHTTP接続を閉じ、終了コード0で直ちに終了する。標準エラー出力にエラーを書き出さない。この規則はボディ、help、設定操作を含むすべての標準出力に適用する。

それ以外の失敗時は、標準エラー出力に1行で理由を書く（例：`denied: host "evil.example.net" is not in allowlist`）。

## 許可リスト

### パターンの書式

| パターン | 一致するホスト | 一致しないホスト |
|---|---|---|
| `example.com` | `example.com` | `www.example.com` |
| `*.example.com` | `www.example.com`、`a.b.example.com` | `example.com` |

- `*`はパターンの先頭ラベルにだけ置ける。`www.*.com`や`*`単独はエラーとする。
- `example.com`とそのサブドメインの両方を許可するときは、2つのパターンを登録する。
- 比較の前に、ホスト名を小文字化し、末尾のドットを除き、国際化ドメイン名をPunycodeに変換する。変換はWHATWG URLパーサー（Node.jsの`URL`）に任せる。
- IPアドレスのホストは、IPアドレスそのものが登録されているときだけ許可する。ワイルドカードはIPアドレスに一致しない。
- 許可判定はホスト名だけで行い、ポート番号は制限しない。許可リストのパターンにポート番号は指定できない。

パターンの削除は、ホスト名の正規化後に登録済みのパターンと完全一致で照合する。ホストを指定しても、そのホストを含むワイルドカードの登録は削除しない。許可リストに拒否エントリーは設けず、登録されていないホストへの通信は拒否する。

### 判定のタイミング

- 最初のURLに加え、リダイレクト先のURLも1回ごとに判定する。リダイレクトは自動追従させず、`fetch`の`redirect: "manual"`で受けて自前で追う。
- 許可するスキームは`http`と`https`だけとする。リダイレクト先がそれ以外のスキームの場合も終了コード2で終わる。
- オリジン（スキーム、ホスト、ポート）が変わるリダイレクトでは、リクエストヘッダーの`Authorization`、`Cookie`、`Proxy-Authorization`、`Host`に加え、`--header`で指定したすべてのヘッダーを削除する。同一オリジン内のリダイレクトでは保持する。削除したヘッダーは、元のオリジンに戻る場合も含め、以降のリダイレクトで復元しない。
- 許可リストが空の場合は、すべての通信を拒否する。

> [!IMPORTANT]
> エージェントが自分で許可リストを広げられると制限の意味がなくなる。エージェントには`fetch`と`config check`だけを使わせ、`config add-host`と`config remove-host`は人間が実行する運用を前提とする。

## 設定ファイル

JSON形式とする。

```json
{
  "allow": ["example.com", "*.github.com"]
}
```

設定ファイルの読み書き先は`<home>/.config/fetchfence/config.json`に固定する。`<home>`には`os.userInfo().homedir`が返すOSアカウントのホームディレクトリを使う。`HOME`を含む環境変数によるパスの変更は認めない。テストでは関数の引数などでホームディレクトリを注入する。

設定ファイルが存在しない場合は、許可リストが空とみなす。設定ファイルのJSONや許可リストの形式が不正な場合、または読み込みに失敗した場合は終了コード2で終わる。不正な設定ファイルは上書きしない。

## help

各サブコマンドの`--help`には、エージェントが判断に使う情報を必ず含める。

- 何をするコマンドか、何をしないか
- 標準出力と標準エラー出力にそれぞれ何が出るか
- 終了コードの一覧
- 実行例

`fetch --help`の出力例を示す。

```text
Usage: fetchfence fetch [options] <url>

Fetch a URL over HTTP/HTTPS and write the raw response body to stdout.
The body is not converted or summarized. Only hosts in the allowlist
can be reached; redirects are checked against the allowlist too.
All --header values are dropped when a redirect changes origin (scheme, host, or port);
same-origin redirects keep them.

Output:
  stdout  raw decompressed response body (may be partial on errors or limits)
  stderr  error message; status/headers for each response with --include

Exit codes:
  0  2xx response or stdout pipe closed
  2  invalid arguments or configuration
  3  non-2xx response (body is still written to stdout)
  4  host not in allowlist (run `fetchfence config check <url>` to test)
  5  network, TLS, timeout, or redirect-limit error
  6  response exceeded --max-bytes

Options:
  --include                 write each response's status and headers to stderr
  --header <name:value>     add a request header (repeatable; dropped on cross-origin redirects)
  --timeout <seconds>       total time limit (default: 30)
  --max-bytes <n>           max decompressed body bytes (default: 5000000)
  --max-redirects <n>       max redirects to follow (default: 5)

Examples:
  fetchfence fetch https://example.com/
  fetchfence fetch --include https://example.com/ 2>headers.txt
```

helpの文面は英語とする。エージェントが読む前提で、多くのモデルで解釈が安定するため。

## 実装方針

### 配布・インストール

パッケージはnpmへ公開せず、リポジトリからインストールする。リポジトリ内で次のコマンドを実行する。

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm build
mise exec -- node dist/cli.js --help
```

パッケージ名と`bin`エントリーは`fetchfence`とする。

### 技術選定

| 用途 | 採用するもの |
|---|---|
| ランタイム | Node.js 24 |
| HTTP通信 | Node.js組み込みの`fetch` |
| 引数解析とhelp生成 | commander |
| テスト | Node.js組み込みのテストランナー（`node --test`） |
| ビルド | `tsc` |

- 依存パッケージはcommanderだけとする。Node.js組み込みの`util.parseArgs`はサブコマンドとhelp生成を持たないため、commanderを使う。
- 実行環境はmiseで固定する。

### ディレクトリ構成

```text
src/
  cli.ts        commanderの定義とサブコマンドの振り分け
  fetch.ts      リダイレクト追従、上限チェック、出力
  allowlist.ts  パターンの検証とホストの判定
  config.ts     設定ファイルのパス解決と読み書き
test/
  allowlist.test.ts
  fetch.test.ts
```

### テスト

- `allowlist.test.ts`：パターン書式の表に挙げた一致・不一致、IPアドレス、大文字小文字、末尾ドット、国際化ドメイン名を確かめる。
- `fetch.test.ts`：`node:http`でローカルサーバーを立て、許可されないホストへのリダイレクトが終了コード4で止まること、`--max-bytes`の打ち切り、終了コードの対応を確かめる。

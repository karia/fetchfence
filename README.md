# fetchfence

A GET-only HTTP/HTTPS CLI for agents. It writes the original response bytes to
stdout, decompressing Content-Encoding, and checks every destination against a
hostname allowlist, including redirects. It does not convert HTML or execute JS.

## Install

Install from this repository; the package is not published to npm.
With [mise](https://mise.jdx.dev/) installed, build from this checkout:

```sh
mise install
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm build
mise exec -- node dist/cli.js --help
```

The examples use `fetchfence` as shorthand for `mise exec -- node dist/cli.js`
from this checkout. Node.js 24 is required. The package declares a `fetchfence` bin entry.

## Usage

```sh
fetchfence config add-host example.com
fetchfence config add-host '*.example.com'
fetchfence config show
fetchfence config check https://example.com/
fetchfence fetch https://example.com/ > page.html
fetchfence fetch --include --header 'Accept:text/html' --timeout 10 \
  --max-bytes 100000 --max-redirects 3 https://example.com/ 2> headers.txt
fetchfence config remove-host '*.example.com'
```

Each command's `--help` explains its output, exit codes, and examples.

Redirects that change origin (scheme, host, or port) drop every header supplied
with `--header`, including credentials and custom headers. Same-origin redirects
keep them. Dropped headers stay absent on later redirects, even back to the
original origin.

## Running under an agent

Allow the agent to run only `fetchfence fetch` and `fetchfence config check`.
Humans manage the allowlist with `fetchfence config add-host` and
`fetchfence config remove-host`. Do not allow the agent to run commands prefixed with
environment variable assignments, such as `NAME=value fetchfence fetch ...`.

## Allowlist and configuration

`example.com` matches only that host; `*.example.com` matches all its subdomains,
but not the base host. Register both to allow both. Only a complete first label
may be `*`. IP literals require exact entries; wildcards never match IPs.
Hostnames normalize to lowercase/Punycode with the trailing dot removed.
`config remove-host` removes the registered pattern after this normalization;
removing a host does not remove a wildcard that covers it. The allowlist has no
deny entries: anything not listed is already blocked.
Ports are unrestricted; DNS rebinding protection is outside the scope.

Config is JSON, for example `{"allow":["example.com","*.example.com"]}`. It is
always read from and written to `<home>/.config/fetchfence/config.json`, where
`<home>` is `os.userInfo().homedir`, the operating system account home directory.
Environment variables, including `HOME`, cannot change the config path.
A missing file means an empty allowlist, which denies all requests.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | 2xx response, successful config operation, help, or stdout pipe closed |
| 2 | Invalid arguments or configuration; missing subcommand |
| 3 | Non-2xx response; body still written to stdout |
| 4 | Host denied by allowlist |
| 5 | Network, TLS, timeout, or redirect-limit error |
| 6 | Decompressed body exceeded `--max-bytes`; output is partial |

If the stdout reader closes the pipe (EPIPE), fetchfence stops immediately with
code 0 and no error message, closing any in-flight HTTP connection. This applies
to body, help, and config output, including pipelines such as
`fetchfence fetch https://example.com/ | head -1`.

Defaults: 30 seconds total, 5,000,000 decompressed bytes, 5 redirects. Failures
produce a one-line stderr reason. `--include` also writes status and headers to
stderr for each response. See [docs/design.md](docs/design.md) for the design.

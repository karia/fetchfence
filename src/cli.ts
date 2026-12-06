#!/usr/bin/env node
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { isAllowed, parseUrl } from './allowlist.ts';
import { configPath, readConfig, updateConfig } from './config.ts';
import { errorMessage, fetchUrl } from './fetch.ts';

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

const fetchCodes = `  0  2xx response or stdout pipe closed
  2  invalid arguments or configuration
  3  non-2xx response (body is still written to stdout)
  4  host not in allowlist (use fetchfence config check <url> to test)
  5  network, TLS, timeout, or redirect-limit error
  6  response exceeded --max-bytes`;
const configCodes = `  0  success or stdout pipe closed
  2  invalid arguments or configuration`;

function help(command: Command, output: string, codes: string, examples: string): void {
  command.addHelpText('after', `\nOutput:\n${output}\n\nExit codes:\n${codes}\n\nExamples:\n${examples}`);
}

function number(value: string): number {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value) || !Number.isFinite(Number(value))) {
    throw new InvalidArgumentError('expected a finite nonnegative decimal number');
  }
  return Number(value);
}

const program = new Command()
  .name('fetchfence')
  .description(`Fetch raw HTTP/HTTPS bodies from allowlisted hosts and manage the allowlist.
No HTML conversion, summarization, JavaScript execution, or non-GET requests.
Only hostnames are checked; ports and DNS results are not restricted.
Humans should run config add-host and config remove-host;
agents should use only fetch and config check.
Config: <home>/.config/fetchfence/config.json, using os.userInfo().homedir.
Environment variables cannot change this path. A missing file means an empty allowlist.`)
  .allowExcessArguments(false)
  .addHelpCommand(false)
  .exitOverride()
  .configureOutput({ outputError: message => process.stderr.write(`${errorMessage(message).trim()}\n`) })
  .action(() => { program.outputHelp(); process.exitCode = 2; });
help(program,
  '  stdout  response body, config results, or help (depending on subcommand)\n  stderr  one-line errors; status/headers with fetch --include',
  fetchCodes.replace('2xx response', '2xx response, successful config operation, or help'),
  '  fetchfence config add-host example.com\n  fetchfence config check https://example.com/\n  fetchfence fetch https://example.com/');

const fetchCommand = program.command('fetch')
  .description(`Fetch a URL over HTTP/HTTPS and write the raw response body to stdout.
The body is not converted or summarized. Content-Encoding is decompressed.
Only hosts in the allowlist can be reached; every redirect is checked too.
All --header values are dropped when a redirect changes origin (scheme, host, or port);
same-origin redirects keep them.`)
  .argument('<url>', 'absolute HTTP/HTTPS URL')
  .option('--include', 'write status line and response headers to stderr')
  .option('--header <name:value>', 'add a request header (repeatable; dropped on cross-origin redirects)', (value: string, previous: string[]) => [...previous, value], [])
  .option('--timeout <seconds>', 'total time limit through all redirects and body reception (positive)', number, 30)
  .option('--max-bytes <n>', 'max decompressed body bytes (nonnegative integer; output may be partial)', number, 5000000)
  .option('--max-redirects <n>', 'max redirects to follow (nonnegative integer)', number, 5)
  .action(async (url, options) => {
    const config = await readConfig(configPath());
    process.exitCode = await fetchUrl(url, { ...options, headers: options.header, allow: config.allow });
  });
help(fetchCommand,
  '  stdout  raw response body (may be partial after a transfer error or limit)\n  stderr  one-line error; status/headers for each response with --include',
  fetchCodes,
  '  fetchfence fetch https://example.com/\n  fetchfence fetch --include https://example.com/ 2>headers.txt\n  fetchfence fetch --header "Accept:text/html" --max-bytes 100000 https://example.com/');

const config = program.command('config')
  .description('Inspect or update the local allowlist. These commands make no network requests.')
  .action(() => { config.outputHelp(); process.exitCode = 2; });
help(config,
  '  stdout  config path/list, updated allowlist, or allowed/denied verdict\n  stderr  one-line error or denial reason',
  `${configCodes}\n  4  config check: host not in allowlist`,
  '  fetchfence config show\n  fetchfence config add-host example.com\n  fetchfence config check https://example.com/');

const show = config.command('show')
  .description('Show the effective config path and allowlist without modifying it or making network requests.')
  .action(async () => {
    const path = configPath();
    const value = await readConfig(path);
    console.log(`Config: ${path}\n${JSON.stringify(value, null, 2)}`);
  });
help(show, '  stdout  effective config file path and JSON allowlist\n  stderr  one-line error', configCodes, '  fetchfence config show');

for (const [name, add] of [['add-host', true], ['remove-host', false]] as const) {
  const command = config.command(name)
    .description(`${add ? 'Add a pattern to' : 'Remove a pattern from'} the allowlist without network requests.
Patterns are exact hosts or *.example.com (subdomains only). Wildcards must
occupy the first label. IP addresses require exact entries. Hosts normalize
to lowercase/Punycode without a trailing dot. Repeated operations are harmless.${add ? '\nHumans should run this command; granting agents access defeats the restriction.' : '\nRemoves a pattern exactly as it was registered.\nThe allowlist has no deny entries: anything not listed is already blocked.'}`)
    .argument('<pattern>', 'exact hostname/IP or leading-label wildcard')
    .action(async (pattern: string) => {
      const path = configPath();
      await updateConfig(path, pattern, add);
      console.log(JSON.stringify(await readConfig(path), null, 2));
    });
  help(command, '  stdout  updated JSON allowlist\n  stderr  one-line error', configCodes,
    `  fetchfence config ${name} example.com\n  fetchfence config ${name} '*.example.com'`);
}

const check = config.command('check')
  .description('Check whether an HTTP/HTTPS URL is allowed, without contacting it or changing configuration.')
  .argument('<url>', 'absolute HTTP/HTTPS URL')
  .action(async (value: string) => {
    const url = parseUrl(value);
    const { allow } = await readConfig(configPath());
    const allowed = isAllowed(url.hostname, allow);
    console.log(allowed ? 'allowed' : 'denied');
    if (!allowed) {
      process.stderr.write(`denied: host "${url.hostname}" is not in allowlist\n`);
      process.exitCode = 4;
    }
  });
help(check, '  stdout  allowed or denied\n  stderr  one-line error or denial reason',
  `${configCodes}\n  4  host not in allowlist`, '  fetchfence config check https://example.com/');

try {
  await program.parseAsync();
} catch (error) {
  if (error instanceof CommanderError) {
    process.exitCode = error.exitCode === 0 ? 0 : 2;
  } else {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 2;
  }
}

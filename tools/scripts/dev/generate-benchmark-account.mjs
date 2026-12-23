import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildBenchmarkAccountRecord } from '../../lib/fixtures/benchmark-account.mjs';
import { isMainModule, parseCliArgs } from '../../lib/shared/cli.mjs';

const MAX_ACCOUNT_BUNDLE_BYTES = 32 * 1024 * 1024;
const DEFAULT_OUTPUT = 'artifacts/full-c6-benchmark.account.json';
const USAGE = 'node tools/scripts/dev/generate-benchmark-account.mjs [--output <path>] [--compact] [--timestamp <iso>] [--help]';

async function main() {
  const { flags, options } = parseCliArgs(process.argv.slice(2), {
    flags: ['compact', 'help'],
    options: ['output', 'timestamp'],
    usage: USAGE,
  });
  if (flags.help) {
    console.log(`Usage: ${USAGE}`);
    return;
  }

  const output = options.output ?? DEFAULT_OUTPUT;
  const timestamp = options.timestamp;
  if (timestamp !== undefined && !Number.isFinite(Date.parse(timestamp))) {
    throw new Error('Invalid ISO timestamp in --timestamp');
  }

  const targetPath = resolve(process.cwd(), output);
  const { record, bundle, schemas } = await buildBenchmarkAccountRecord({ timestamp });

  let serialized = flags.compact ? `${JSON.stringify(bundle)}\n` : schemas.formatJson(bundle);
  let byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > MAX_ACCOUNT_BUNDLE_BYTES && !flags.compact) {
    serialized = `${JSON.stringify(bundle)}\n`;
    byteLength = Buffer.byteLength(serialized, 'utf8');
  }
  if (byteLength > MAX_ACCOUNT_BUNDLE_BYTES) {
    throw new Error(`Generated bundle exceeds 32 MiB limit (${byteLength} bytes).`);
  }

  await mkdir(dirname(targetPath), { recursive: true });
  await writeFile(targetPath, serialized, 'utf8');

  const mb = (byteLength / (1024 * 1024)).toFixed(2);
  console.log(
    `Generated benchmark account at ${targetPath} (${record.account.characters.length} characters, `
    + `${record.account.artifacts.length} artifacts, ${record.extras.teams.length} teams, ${byteLength} bytes / ${mb} MiB)`,
  );
}

if (isMainModule(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}

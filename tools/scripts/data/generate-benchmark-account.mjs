import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildBenchmarkAccountRecord } from '../../lib/audit/benchmark/benchmark-account.mjs';

const MAX_ACCOUNT_BUNDLE_BYTES = 32 * 1024 * 1024;
const DEFAULT_OUTPUT = 'artifacts/full-c6-benchmark.account.json';

function parseArgs(argv) {
  let output = DEFAULT_OUTPUT;
  let compact = false;
  let timestamp;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' || arg === '-o') {
      output = argv[++i] ?? '';
      if (!output) throw new Error('Missing path after --output');
    } else if (arg.startsWith('--output=')) {
      output = arg.slice('--output='.length);
    } else if (arg === '--compact') {
      compact = true;
    } else if (arg === '--timestamp') {
      timestamp = argv[++i] ?? '';
      if (!timestamp || !Number.isFinite(Date.parse(timestamp))) {
        throw new Error('Invalid ISO timestamp after --timestamp');
      }
    } else if (arg.startsWith('--timestamp=')) {
      timestamp = arg.slice('--timestamp='.length);
      if (!Number.isFinite(Date.parse(timestamp))) {
        throw new Error('Invalid ISO timestamp in --timestamp');
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node tools/scripts/data/generate-benchmark-account.mjs [--output <path>] [--compact] [--timestamp <iso>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { output, compact, timestamp };
}

async function main() {
  const { output, compact, timestamp } = parseArgs(process.argv.slice(2));
  const targetPath = resolve(process.cwd(), output);
  const { record, bundle, schemas } = await buildBenchmarkAccountRecord({ timestamp });

  let serialized = compact ? `${JSON.stringify(bundle)}\n` : schemas.formatJson(bundle);
  let byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > MAX_ACCOUNT_BUNDLE_BYTES && !compact) {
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

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

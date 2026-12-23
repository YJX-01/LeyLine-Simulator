import { readFileSync } from 'node:fs';
import { readJson, repoPath } from '../shared/repo.mjs';

const captureDir = 'tools/data/sources/asset-capture';

export function readAssetCapture() {
  const raw = readFileSync(repoPath(captureDir, 'inputs.tsv'), 'utf8').trimEnd();
  const [header, ...lines] = raw.split(/\r?\n/);
  const keys = header.split('\t');
  const inputs = new Map(
    lines.map(line => {
      const cells = line.split('\t');
      const row = Object.fromEntries(cells.map((value, index) => [keys[index], value]));
      return [row.file, row];
    }),
  );
  return { inputs, ...readJson(repoPath(captureDir, 'settings.json')) };
}

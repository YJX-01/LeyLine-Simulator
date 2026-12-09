export const BENCHMARK_ACCOUNT_ID: string;
export const BENCHMARK_ACCOUNT_NAME: string;
export const BENCHMARK_ACCOUNT_NOTE: string;

export function packBenchmarkAccountBundle(
  records: readonly unknown[],
  scope: 'single' | 'all',
  activeAccountId: string | undefined,
  schemas: Record<string, unknown>,
): unknown;

export function buildBenchmarkAccountRecord(options?: { timestamp?: string }): Promise<{
  record: Record<string, unknown>;
  bundle: unknown;
  schemas: Record<string, unknown>;
}>;

/**
 * Browser download helpers for exporting JSON payloads and pre-formatted JSON text.
 */
import { formatJson } from '@leyline/schema';

/** Format a value with canonical `formatJson` and trigger a browser download as `filename`. */
export function downloadJson(value: unknown, filename: string) {
  downloadJsonText(formatJson(value), filename);
}

/** Trigger a browser download for a JSON string, deferring blob URL revocation so navigation starts cleanly. */
export function downloadJsonText(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

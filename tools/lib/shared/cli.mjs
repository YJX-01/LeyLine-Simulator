import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function createUsageError(message, usage) {
  return new Error(usage ? `${message}\nUsage: ${usage}` : message);
}

/**
 * Parse CLI arguments strictly against declared boolean flags, string options, and positional bounds.
 * Supports `--flag`, `--key=value`, and `--key value`.
 */
export function parseCliArgs(argv, schema = {}) {
  const {
    flags = [],
    options = [],
    allowPositionals = false,
    minPositionals = 0,
    maxPositionals = Infinity,
    usage,
  } = schema;
  const flagSet = new Set(flags);
  const optionSet = new Set(options);
  for (const name of options) {
    if (flagSet.has(name)) {
      throw new Error(`CLI option --${name} cannot be declared as both flag and option`);
    }
  }

  const parsedFlags = Object.fromEntries(flags.map(name => [name, false]));
  const parsedOptions = Object.fromEntries(options.map(name => [name, undefined]));
  const positionals = [];
  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash || !token.startsWith('--')) {
      positionals.push(token);
      continue;
    }

    const eqIndex = token.indexOf('=');
    const name = eqIndex === -1 ? token.slice(2) : token.slice(2, eqIndex);
    if (!name) {
      throw createUsageError(`Invalid argument: ${token}`, usage);
    }

    if (eqIndex !== -1) {
      const value = token.slice(eqIndex + 1);
      if (optionSet.has(name)) {
        if (!value || value.startsWith('--')) {
          throw createUsageError(`Missing or invalid value for option --${name}`, usage);
        }
        parsedOptions[name] = value;
      } else if (flagSet.has(name)) {
        throw createUsageError(`Flag --${name} does not accept a value`, usage);
      } else {
        throw createUsageError(`Unknown option: --${name}`, usage);
      }
      continue;
    }

    if (flagSet.has(name)) {
      parsedFlags[name] = true;
    } else if (optionSet.has(name)) {
      const next = argv[i + 1];
      if (next === undefined || !next || next.startsWith('--')) {
        throw createUsageError(`Missing value for option --${name}`, usage);
      }
      parsedOptions[name] = next;
      i++;
    } else {
      throw createUsageError(`Unknown option: --${name}`, usage);
    }
  }

  if (!allowPositionals && positionals.length > 0) {
    throw createUsageError(`Unexpected positional argument: ${positionals[0]}`, usage);
  }
  if (positionals.length < minPositionals) {
    throw createUsageError(
      `Expected at least ${minPositionals} positional argument(s), received ${positionals.length}`,
      usage,
    );
  }
  if (positionals.length > maxPositionals) {
    throw createUsageError(
      `Expected at most ${maxPositionals} positional argument(s), received ${positionals.length}`,
      usage,
    );
  }

  return {
    flags: parsedFlags,
    options: parsedOptions,
    positionals,
  };
}

export function isMainModule(importMetaUrl) {
  if (!process.argv[1]) return false;
  return resolve(process.argv[1]) === resolve(fileURLToPath(importMetaUrl));
}

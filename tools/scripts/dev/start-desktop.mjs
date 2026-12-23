import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { desktopExecutable } from '../../lib/build/desktop-location.mjs';

const executable = await desktopExecutable();
if (!existsSync(executable)) {
  throw new Error('Desktop build missing. Run pnpm desktop:build first.');
}

const launchEnvironment = { ...process.env };
delete launchEnvironment.ELECTRON_RUN_AS_NODE;

const child = spawn(executable, [], { stdio: 'inherit', env: launchEnvironment });
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', code => {
  process.exitCode = code ?? 1;
});

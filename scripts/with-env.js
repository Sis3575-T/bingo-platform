import { spawn } from 'node:child_process';
import { resolveAppEnv } from '../src/config/env.js';

const [, , rawTargetAppEnv, command, ...args] = process.argv;

let targetAppEnv;
try {
  targetAppEnv = resolveAppEnv(rawTargetAppEnv, { required: true });
} catch (err) {
  console.error(`[env] ${err instanceof Error ? err.message : 'Invalid APP_ENV.'}`);
  process.exit(1);
}

if (!command) {
  console.error('[env] Missing command to execute.');
  process.exit(1);
}

const existingAppEnv = process.env.APP_ENV?.trim();
if (existingAppEnv && existingAppEnv !== targetAppEnv) {
  console.error(
    `[env] Refusing to override already-defined APP_ENV="${existingAppEnv}" with "${targetAppEnv}".`,
  );
  process.exit(1);
}

const executable = command === 'node' ? process.execPath : command;
const child = spawn(executable, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    APP_ENV: targetAppEnv,
  },
});

child.on('error', (err) => {
  console.error(`[env] Failed to start command (${err.code ?? 'UNKNOWN'}).`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});

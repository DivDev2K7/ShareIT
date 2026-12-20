import { spawn } from 'node:child_process';

const children = [
  spawn('npm', ['--workspace=@shareit/api', 'run', 'dev'], { stdio: 'inherit', shell: true }),
  spawn('npm', ['--workspace=@shareit/web', 'run', 'dev'], { stdio: 'inherit', shell: true }),
];

function shutdown() {
  for (const child of children) {
    child.kill('SIGTERM');
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

import { spawn } from 'node:child_process';
import { benchRequested, buildServer } from './index.ts';
import { recordingsDirectory } from './simulation.ts';

const uiPort = Number(process.env.CIVIL_UI_PORT ?? 5173);
const { app, port } = buildServer({ uiPort, envKey: process.env.OPENAI_API_KEY, recordings: recordingsDirectory, ...benchRequested() ? { bench: {} } : {} });
await app.listen({ host: '127.0.0.1', port });
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'apps/viewer/vite.config.ts'], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => vite.kill(signal));
vite.on('exit', async code => { await app.close(); process.exitCode = code ?? 0; });

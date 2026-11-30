import type { ChronicleSetup } from '../../packages/contracts/index.ts';

const base = '/api/v1';
let token: string;
export async function read<T>(path: string): Promise<T> {
  const response = await fetch(base + path);
  return result<T>(response);
}
export async function initialize() {
  const session = await read<{ token: string; demo: string | null; fixtures: boolean; societyVersion?: ChronicleSetup['society'] }>('/session');
  token = session.token;
  return session;
}
async function result<T>(response: Response): Promise<T> {
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || 'The local server could not finish the command.');
  return json as T;
}
export async function send<T>(path: string, body: object = {}, keepalive = false) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Civil-Session': token }, keepalive,
    body: JSON.stringify({ commandId: crypto.randomUUID(), ...body }),
  });
  return (await result<{ result: T }>(response)).result;
}
export function stream(path: string) { return new EventSource(base + path); }

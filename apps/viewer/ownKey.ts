// Own-key setup: an opt-in copy of the player's API key in this browser's local storage, so it goes in once.
// It is read only to reconnect this local server on load. It is never sent anywhere else and never part of an export
// (exports are built on the server from run records, which never hold the key). Storage can be unavailable (private
// windows, blocked site data): every access is guarded, and the viewer works without it.
//
// Public (hosted) mode: a key is never remembered in the browser. It is typed for this tab's session, sent once to the
// server (which holds it in memory for this session only), and any copy a local install left here is removed.

const slot = 'civil:own-key';
let publicMode = false;
function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
/** Set by `initialize` (api.ts) from the server's session: public mode turns remembering off and clears any stored copy. */
export function setPublicKeyMode(value: boolean) {
  publicMode = value;
  if (value) rememberedKey.clear();
}
export const keyRemembering = () => !publicMode;
export const rememberedKey = {
  read(): string | null { if (publicMode) return null; try { return storage()?.getItem(slot) ?? null; } catch { return null; } },
  write(key: string) { if (publicMode) return; try { storage()?.setItem(slot, key.trim()); } catch { /* Not remembered. */ } },
  clear() { try { storage()?.removeItem(slot); } catch { /* Nothing stored. */ } },
  present(): boolean { return !!this.read(); },
};

// Own-key setup: an opt-in copy of the player's API key in this browser's local storage, so it goes in once.
// It is read only to reconnect this local server on load. It is never sent anywhere else and never part of an export
// (exports are built on the server from run records, which never hold the key). Storage can be unavailable (private
// windows, blocked site data): every access is guarded, and the viewer works without it.

const slot = 'civil:own-key';
function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
export const rememberedKey = {
  read(): string | null { try { return storage()?.getItem(slot) ?? null; } catch { return null; } },
  write(key: string) { try { storage()?.setItem(slot, key.trim()); } catch { /* Not remembered. */ } },
  clear() { try { storage()?.removeItem(slot); } catch { /* Nothing stored. */ } },
  present(): boolean { return !!this.read(); },
};

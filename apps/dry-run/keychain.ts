export interface TokenStore {
  read(): Promise<string | null>;
  save(value: string): Promise<void>;
  remove(): Promise<void>;
}

export function keychain(clientId: string): TokenStore {
  const key = { service: "app.musync.desktop.spotify", name: clientId };
  return {
    async read() {
      try {
        return await Bun.secrets.get(key);
      } catch {
        throw Error(
          "Unable to read Spotify from Keychain. Unlock it and retry.",
        );
      }
    },
    async save(value) {
      try {
        await Bun.secrets.set({ ...key, value });
      } catch {
        throw Error(
          "Could not save the Spotify session to Keychain. Unlock it and reconnect.",
        );
      }
    },
    async remove() {
      try {
        await Bun.secrets.delete(key);
      } catch {
        throw Error(
          "Could not remove Spotify from Keychain. Unlock it and disconnect again.",
        );
      }
    },
  };
}

export interface TokenStore {
  read(): Promise<string | null>;
  save(value: string): Promise<void>;
  remove(): Promise<void>;
}

export function keychain(clientId: string): TokenStore {
  return tokenStore("app.ulwimbosync.desktop.spotify", clientId);
}

export function playlistKeychain(clientId: string): TokenStore {
  return tokenStore("app.ulwimbosync.desktop.spotify.playlist", clientId);
}

export function likesKeychain(clientId: string): TokenStore {
  return tokenStore("app.ulwimbosync.desktop.spotify.likes", clientId);
}

export function likesWriteKeychain(clientId: string): TokenStore {
  return tokenStore("app.ulwimbosync.desktop.spotify.likes.write", clientId);
}

function tokenStore(service: string, clientId: string): TokenStore {
  const key = { service, name: clientId };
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

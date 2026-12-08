// Zipper's own persistent state, kept on the daemon host:
//   <PASEO_HOME>/plugin-data/zipper/state.json    profiles, boxes, runs, activity
//   <PASEO_HOME>/plugin-data/zipper/secrets.json  API key, notification tokens (mode 600)
// Paseo settings are readable by every connected app, so secrets never go there.
import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function dataDir(): string {
  const home = process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo");
  return join(home, "plugin-data", "zipper");
}

/** A small JSON key/value file with atomic writes. Reads are served from memory. */
export class JsonStore {
  private data: Record<string, unknown>;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly mode: number,
  ) {
    mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    this.data = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  }

  get<T = unknown>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  list(prefix: string): string[] {
    return Object.keys(this.data).filter((key) => key.startsWith(prefix)).sort();
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data[key] = structuredClone(value);
    await this.flush();
  }

  async delete(key: string): Promise<void> {
    if (!(key in this.data)) return;
    delete this.data[key];
    await this.flush();
  }

  private flush(): Promise<void> {
    // Serialize writes; each one writes the latest snapshot.
    this.chain = this.chain.then(() => {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: this.mode });
      chmodSync(tmp, this.mode);
      renameSync(tmp, this.file);
    });
    return this.chain;
  }
}

export interface Stores {
  state: JsonStore;
  secrets: JsonStore;
}

export function openStores(): Stores {
  const dir = dataDir();
  return {
    state: new JsonStore(join(dir, "state.json"), 0o600),
    secrets: new JsonStore(join(dir, "secrets.json"), 0o600),
  };
}

import { NotmuchRunner } from "./runner.js";
import { ScribeClient } from "./scribe-client.js";
import { parseSettings, type PluginConfig } from "./settings.js";

const clients = new Map<string, ScribeClient>();

/**
 * Get the client for a plugin config, building it the first time.
 *
 * @param config - The raw plugin config, or undefined.
 * @returns A ready client.
 * @throws NotmuchError when the config is malformed.
 */
export function clientFor(config: PluginConfig | undefined): ScribeClient {
    const settings = parseSettings(config);
    const key = JSON.stringify(settings);
    let client = clients.get(key);
    if (client === undefined) {
        client = new ScribeClient(settings, new NotmuchRunner(settings));
        clients.set(key, client);
    }
    return client;
}

/** Forget every kept client. Tests use this. */
export function resetClients(): void {
    clients.clear();
}

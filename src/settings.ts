import { NotmuchError } from "./errors.js";

/** The plugin settings as OpenClaw hands them over, before they are checked. */
export type PluginConfig = {
    sshHost?: string;
    notmuchConfig?: string;
    notmuchBinary?: string;
    timeoutSeconds?: number;
    selfAddresses?: string[];
};

/** Checked settings with defaults filled in. */
export type Settings = {
    sshHost?: string;
    notmuchConfig?: string;
    notmuchBinary: string;
    timeoutSeconds: number;
    selfAddresses: string[];
};

export const DEFAULT_TIMEOUT_SECONDS = 120;
const HOST_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9._@:%[\]-]*$/;
const ADDRESS_PATTERN = /^[^\s<>,;()"]+@[^\s<>,;()"]+$/;

/**
 * True if the text has an ASCII control character, including a newline or a null byte.
 *
 * @param text - Any text.
 * @returns Whether a control character is present.
 * @example
 * hasControlCharacter("a\nb"); // true
 */
export function hasControlCharacter(text: string): boolean {
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 32 || code === 127) {
            return true;
        }
    }
    return false;
}

function cleanText(value: unknown, name: string): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "string") {
        throw new NotmuchError(`The ${name} setting must be text.`);
    }
    const text = value.trim();
    if (!text) {
        return undefined;
    }
    if (hasControlCharacter(text)) {
        throw new NotmuchError(`The ${name} setting has control characters.`);
    }
    return text;
}

/**
 * Check the plugin config and fill in defaults.
 *
 * @param config - The raw plugin config, or undefined when nothing is set.
 * @returns Checked settings. Addresses in `selfAddresses` are lower-cased.
 * @throws NotmuchError when a setting is malformed. The message names the setting, never its value.
 * @example
 * parseSettings({ sshHost: "mail-host" }).timeoutSeconds; // 120
 */
export function parseSettings(config: PluginConfig | undefined): Settings {
    const sshHost = cleanText(config?.sshHost, "sshHost");
    if (sshHost !== undefined && !HOST_PATTERN.test(sshHost)) {
        throw new NotmuchError("The sshHost setting must be a plain host name or SSH alias.");
    }
    const timeoutSeconds = config?.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 900) {
        throw new NotmuchError("The timeoutSeconds setting must be a whole number from 1 to 900.");
    }
    const rawSelf = config?.selfAddresses ?? [];
    if (!Array.isArray(rawSelf)) {
        throw new NotmuchError("The selfAddresses setting must be a list.");
    }
    const selfAddresses = rawSelf.map((item) => {
        if (typeof item !== "string" || !ADDRESS_PATTERN.test(item.trim())) {
            throw new NotmuchError(
                "The selfAddresses setting has an entry that is not an address.",
            );
        }
        return item.trim().toLowerCase();
    });
    return {
        sshHost,
        notmuchConfig: cleanText(config?.notmuchConfig, "notmuchConfig"),
        notmuchBinary: cleanText(config?.notmuchBinary, "notmuchBinary") ?? "notmuch",
        timeoutSeconds,
        selfAddresses,
    };
}

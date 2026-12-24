import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import plugin from "./index.js";

const manifest = JSON.parse(
    readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"),
) as {
    contracts: { tools: string[] };
    skills: string[];
    configSchema: { properties: Record<string, unknown> };
};

describe("plugin wiring", () => {
    it("loads", () => {
        expect(plugin).toBeDefined();
    });

    it("declares exactly the three read-only tools", () => {
        expect(manifest.contracts.tools).toEqual([
            "notmuch_scribe_check",
            "notmuch_scribe_list",
            "notmuch_scribe_thread",
        ]);
        for (const name of manifest.contracts.tools) {
            expect(name).not.toMatch(/send|write|delete|move|draft|reply|forward|export|sync/);
        }
    });

    it("bundles its skill and takes its settings through the config", () => {
        expect(manifest.skills).toEqual(["./skills"]);
        expect(Object.keys(manifest.configSchema.properties).toSorted()).toEqual([
            "notmuchBinary",
            "notmuchConfig",
            "selfAddresses",
            "sshHost",
            "timeoutSeconds",
        ]);
    });
});

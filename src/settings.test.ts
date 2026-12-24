import { describe, expect, it } from "vitest";
import { NotmuchError } from "./errors.js";
import { hasControlCharacter, parseSettings } from "./settings.js";

describe("parseSettings", () => {
    it("fills in defaults", () => {
        expect(parseSettings(undefined)).toEqual({
            sshHost: undefined,
            notmuchConfig: undefined,
            notmuchBinary: "notmuch",
            timeoutSeconds: 120,
            selfAddresses: [],
        });
    });

    it("lower-cases the owner's addresses", () => {
        expect(parseSettings({ selfAddresses: [" Me@Example.com "] }).selfAddresses).toEqual([
            "me@example.com",
        ]);
    });

    it.each([
        [{ sshHost: "-oProxyCommand=x" }],
        [{ sshHost: "a b" }],
        [{ sshHost: 5 as unknown as string }],
        [{ notmuchConfig: "a\nb" }],
        [{ timeoutSeconds: 0 }],
        [{ timeoutSeconds: 1000 }],
        [{ selfAddresses: ["not an address"] }],
        [{ selfAddresses: "me@example.com" as unknown as string[] }],
    ])("rejects %j", (config) => {
        expect(() => parseSettings(config)).toThrow(NotmuchError);
    });

    it("treats blank text as unset", () => {
        expect(parseSettings({ sshHost: "  " }).sshHost).toBeUndefined();
    });

    it("spots control characters", () => {
        expect(hasControlCharacter("ok")).toBe(false);
        expect(hasControlCharacter("a\u0000b")).toBe(true);
    });
});

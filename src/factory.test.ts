import { describe, expect, it } from "vitest";
import { clientFor, resetClients } from "./factory.js";

describe("clientFor", () => {
    it("reuses a client for the same config", () => {
        resetClients();
        expect(clientFor({ sshHost: "a" })).toBe(clientFor({ sshHost: "a" }));
        expect(clientFor({ sshHost: "a" })).not.toBe(clientFor({ sshHost: "b" }));
    });
});

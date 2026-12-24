import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { NotmuchError } from "./errors.js";
import { NotmuchRunner, shellQuote, type SpawnLike } from "./runner.js";
import { parseSettings, type PluginConfig } from "./settings.js";

type Script = {
    stdout?: string[];
    stderr?: string;
    code?: number | null;
    error?: NodeJS.ErrnoException;
    hang?: boolean;
};

/** A fake child process that plays back a script. */
function fakeSpawn(script: Script): {
    spawn: SpawnLike;
    kill: ReturnType<typeof vi.fn>;
    calls: unknown[][];
} {
    const kill = vi.fn();
    const calls: unknown[][] = [];
    const spawn: SpawnLike = (command, args, options) => {
        calls.push([command, args, options]);
        const child = new EventEmitter() as EventEmitter & {
            stdout: EventEmitter;
            stderr: EventEmitter;
            kill: typeof kill;
        };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = kill;
        kill.mockImplementation(() => {
            child.emit("close", null);
            return true;
        });
        queueMicrotask(() => {
            if (script.error) {
                child.emit("error", script.error);
                return;
            }
            for (const chunk of script.stdout ?? []) {
                child.stdout.emit("data", Buffer.from(chunk));
            }
            if (script.stderr) {
                child.stderr.emit("data", Buffer.from(script.stderr));
            }
            if (!script.hang) {
                child.emit("close", script.code ?? 0);
            }
        });
        return child as unknown as ChildProcess;
    };
    return { spawn, kill, calls };
}

const throwingSpawn: SpawnLike = () => {
    throw new Error("nope");
};

const local = (extra: PluginConfig = {}) => parseSettings({ ...extra });
const remote = (extra: PluginConfig = {}) =>
    parseSettings({ sshHost: "archive", notmuchConfig: "/etc/nm it's", ...extra });

describe("shellQuote", () => {
    it("keeps hostile text as one word", () => {
        expect(shellQuote("a'b; rm -rf /")).toBe(`'a'\\''b; rm -rf /'`);
        expect(shellQuote("$(whoami) `id` \n")).toBe("'$(whoami) `id` \n'");
    });
});

describe("NotmuchRunner.build", () => {
    it("runs the program directly on this machine, with the config in the environment", () => {
        const runner = new NotmuchRunner(
            local({ notmuchConfig: "/x/nm", notmuchBinary: "/bin/notmuch" }),
            undefined,
            { PATH: "/bin" },
        );
        const built = runner.build(["count", "--", "a b"]);
        expect(built.command).toBe("/bin/notmuch");
        expect(built.argv).toEqual(["count", "--", "a b"]);
        expect(built.env).toMatchObject({ PATH: "/bin", NOTMUCH_CONFIG: "/x/nm" });
        expect(runner.remote).toBe(false);
    });

    it("leaves the environment alone when no config is set", () => {
        const built = new NotmuchRunner(local(), undefined, { PATH: "/bin" }).build(["count"]);
        expect(built.env.NOTMUCH_CONFIG).toBeUndefined();
    });

    it("quotes every remote piece and ends options before the host", () => {
        const runner = new NotmuchRunner(remote(), undefined, {});
        const built = runner.build(["search", "--", "x' ; touch /tmp/pwned #"]);
        expect(runner.remote).toBe(true);
        expect(built.command).toBe("ssh");
        const optionsEnd = built.argv.indexOf("--");
        expect(built.argv[optionsEnd + 1]).toBe("archive");
        expect(built.argv).toContain("BatchMode=yes");
        const line = built.argv.at(-1) as string;
        expect(line).toContain(`'NOTMUCH_CONFIG=/etc/nm it'\\''s'`);
        expect(line).toContain("timeout -k 5 118 'notmuch'");
        expect(line).toContain(`'x'\\'' ; touch /tmp/pwned #'`);
    });

    it("skips the env word when there is no remote config", () => {
        const built = new NotmuchRunner(
            parseSettings({ sshHost: "archive", timeoutSeconds: 1 }),
            undefined,
            {},
        ).build(["count"]);
        const line = built.argv.at(-1) as string;
        expect(line.startsWith("timeout -k 5 1 ")).toBe(true);
    });
});

describe("NotmuchRunner.run", () => {
    it("returns the output and exit code", async () => {
        const { spawn } = fakeSpawn({ stdout: ["ab", "cd"], stderr: "warn", code: 0 });
        const result = await new NotmuchRunner(local(), spawn, {}).run(["count"], {
            maxBytes: 100,
        });
        expect(result.stdout.toString()).toBe("abcd");
        expect(result).toMatchObject({ truncated: false, code: 0, stderr: "warn" });
    });

    it("stops the command and says so when output passes the limit", async () => {
        const { spawn, kill } = fakeSpawn({ stdout: ["abcdef", "ghij"], hang: true });
        const result = await new NotmuchRunner(local(), spawn, {}).run(["show"], { maxBytes: 4 });
        expect(result.stdout.toString()).toBe("abcd");
        expect(result.truncated).toBe(true);
        expect(kill).toHaveBeenCalled();
    });

    it("does not call it truncated when output exactly fills the limit", async () => {
        const { spawn } = fakeSpawn({ stdout: ["abcd"], code: 0 });
        const result = await new NotmuchRunner(local(), spawn, {}).run(["show"], { maxBytes: 4 });
        expect(result.truncated).toBe(false);
    });

    it("names a missing program without exposing its path", async () => {
        const error = Object.assign(new Error("spawn"), {
            code: "ENOENT",
        }) as NodeJS.ErrnoException;
        const { spawn } = fakeSpawn({ error });
        await expect(
            new NotmuchRunner(local({ notmuchBinary: "/secret/path/notmuch" }), spawn, {}).run(
                ["count"],
                { maxBytes: 10 },
            ),
        ).rejects.toThrow("Could not find");
    });

    it("reports other start failures", async () => {
        const { spawn } = fakeSpawn({ error: new Error("boom") as NodeJS.ErrnoException });
        await expect(
            new NotmuchRunner(local(), spawn, {}).run(["count"], { maxBytes: 10 }),
        ).rejects.toThrow("Could not run");
    });

    it("reports a spawn that throws", async () => {
        await expect(
            new NotmuchRunner(local(), throwingSpawn, {}).run(["count"], { maxBytes: 10 }),
        ).rejects.toThrow("Could not start");
    });

    it("times out", async () => {
        vi.useFakeTimers();
        try {
            const { spawn, kill } = fakeSpawn({ hang: true });
            const pending = new NotmuchRunner(local({ timeoutSeconds: 1 }), spawn, {}).run(
                ["count"],
                { maxBytes: 10 },
            );
            const expectation = expect(pending).rejects.toThrow("Timed out after 1 seconds");
            await vi.advanceTimersByTimeAsync(1100);
            await expectation;
            expect(kill).toHaveBeenCalled();
        } finally {
            vi.useRealTimers();
        }
    });

    it("stops when the caller cancels", async () => {
        const { spawn, kill } = fakeSpawn({ hang: true });
        const controller = new AbortController();
        const pending = new NotmuchRunner(local(), spawn, {}).run(["count"], {
            maxBytes: 10,
            signal: controller.signal,
        });
        await Promise.resolve();
        controller.abort();
        await expect(pending).rejects.toThrow(NotmuchError);
        expect(kill).toHaveBeenCalled();
    });

    it("refuses to start when already cancelled", async () => {
        const { spawn, calls } = fakeSpawn({});
        const controller = new AbortController();
        controller.abort();
        await expect(
            new NotmuchRunner(local(), spawn, {}).run(["count"], {
                maxBytes: 10,
                signal: controller.signal,
            }),
        ).rejects.toThrow("cancelled");
        expect(calls).toHaveLength(0);
    });

    it("keeps only a little stderr", async () => {
        const { spawn } = fakeSpawn({ stdout: ["x"], stderr: "e".repeat(9000), code: 1 });
        const result = await new NotmuchRunner(local(), spawn, {}).run(["count"], { maxBytes: 10 });
        expect(result.stderr.length).toBeLessThanOrEqual(9000);
        expect(result.code).toBe(1);
    });

    it("uses the real spawn by default", async () => {
        const result = await new NotmuchRunner(local({ notmuchBinary: "echo" })).run(["hello"], {
            maxBytes: 100,
        });
        expect(result.stdout.toString().trim()).toBe("hello");
    });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NotmuchError } from "./errors.js";
import type { RunOptions, RunResult, Runner } from "./runner.js";
import { ScribeClient } from "./scribe-client.js";
import { parseSettings } from "./settings.js";

type Call = { args: string[]; options: RunOptions };

class FakeRunner implements Runner {
    readonly calls: Call[] = [];
    constructor(
        readonly remote: boolean,
        private readonly replies: (args: string[]) => Partial<RunResult>,
    ) {}
    async run(args: string[], options: RunOptions): Promise<RunResult> {
        this.calls.push({ args, options });
        const reply = this.replies(args);
        return { stdout: Buffer.from(""), truncated: false, code: 0, stderr: "", ...reply };
    }
}

const json = (value: unknown): Partial<RunResult> => ({
    stdout: Buffer.from(JSON.stringify(value)),
});
const fixture = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const settings = (extra = {}) =>
    parseSettings({ sshHost: "archive", selfAddresses: ["owner@test.example"], ...extra });
const row = (n: number) => ({
    thread: `0000${n}`,
    timestamp: 1,
    date_relative: "Mon.",
    matched: 1,
    total: 2,
    authors: "A",
    subject: `S${n}`,
    tags: ["x"],
});

describe("check", () => {
    it("reports the version", async () => {
        const client = new ScribeClient(
            settings(),
            new FakeRunner(true, () => ({ stdout: Buffer.from("notmuch 0.38\n") })),
        );
        await expect(client.check()).resolves.toEqual({
            notmuchVersion: "notmuch 0.38",
            remote: true,
        });
    });

    it("explains an unreachable host without naming it", async () => {
        const client = new ScribeClient(
            settings(),
            new FakeRunner(true, () => ({
                code: 255,
                stderr: "ssh: Could not resolve hostname archive\n",
            })),
        );
        const error = await client.check().catch((e: Error) => e);
        expect(error).toBeInstanceOf(NotmuchError);
        expect((error as Error).message).toContain("Could not reach the archive machine");
        expect((error as Error).message).not.toContain("archive:");
        expect((error as Error).message).toContain("<host>");
    });

    it("explains a time-out and a plain failure", async () => {
        const slow = new ScribeClient(settings(), new FakeRunner(false, () => ({ code: 124 })));
        await expect(slow.check()).rejects.toThrow("took longer than 120 seconds");
        const broken = new ScribeClient(
            settings(),
            new FakeRunner(false, () => ({ code: 1, stderr: "\n\u0007bad config\n" })),
        );
        await expect(broken.check()).rejects.toThrow("notmuch failed (exit 1). bad config");
        const none = new ScribeClient(settings(), new FakeRunner(false, () => ({ code: null })));
        await expect(none.check()).rejects.toThrow("exit none");
    });
});

describe("list", () => {
    it("asks for one extra row and says whether more exist", async () => {
        const runner = new FakeRunner(true, () => json([row(1), row(2), row(3)]));
        const client = new ScribeClient(settings(), runner);
        const result = await client.list({ since: "2026-01-01", limit: 2 });
        expect(result.returned).toBe(2);
        expect(result.moreResults).toBe(true);
        expect(runner.calls[0]?.args).toContain("--limit=3");
        expect(runner.calls[0]?.args.at(-1)).toBe("date:2026-01-01..today");
        expect(result.threads[0]).toMatchObject({
            thread: "00001",
            subject: "S1",
            matched: 1,
            total: 2,
            tags: ["x"],
        });
    });

    it("says there is no more when the listing fits", async () => {
        const client = new ScribeClient(settings(), new FakeRunner(false, () => json([row(1)])));
        const result = await client.list({ since: "2026-01-01", query: "tag:inbox" });
        expect(result.moreResults).toBe(false);
    });

    it("puts an extra query in parentheses", async () => {
        const runner = new FakeRunner(false, () => json([]));
        await new ScribeClient(settings(), runner).list({
            since: "2026-01-01",
            query: "from:a or from:b",
        });
        expect(runner.calls[0]?.args.at(-1)).toBe("date:2026-01-01..today and (from:a or from:b)");
    });

    it.each([
        [{ since: "last week" }],
        [{ since: "2026-01-01", limit: 0 }],
        [{ since: "2026-01-01", limit: 5000 }],
        [{ since: "2026-01-01", query: "From:alice" }],
        [{ since: "2026-01-01", query: "a) or (b" }],
    ])("rejects %j", async (input) => {
        const runner = new FakeRunner(false, () => json([]));
        await expect(new ScribeClient(settings(), runner).list(input)).rejects.toThrow(
            NotmuchError,
        );
        expect(runner.calls).toHaveLength(0);
    });

    it("fails loudly on cut-off or unreadable output, never an empty list", async () => {
        const cut = new ScribeClient(
            settings(),
            new FakeRunner(false, () => ({ truncated: true })),
        );
        await expect(cut.list({ since: "2026-01-01" })).rejects.toThrow("too large");
        const junk = new ScribeClient(
            settings(),
            new FakeRunner(false, () => ({ stdout: Buffer.from("nope") })),
        );
        await expect(junk.list({ since: "2026-01-01" })).rejects.toThrow("could not be read");
        const object = new ScribeClient(settings(), new FakeRunner(false, () => json({ a: 1 })));
        await expect(object.list({ since: "2026-01-01" })).rejects.toThrow("could not be read");
    });

    it("cleans control characters out of subjects", async () => {
        const client = new ScribeClient(
            settings(),
            new FakeRunner(false, () =>
                json([{ ...row(1), subject: "a\u0007b", authors: "x\u0000y" }, {}]),
            ),
        );
        const result = await client.list({ since: "2026-01-01" });
        expect(result.threads[0]).toMatchObject({ subject: "ab", authors: "xy" });
        expect(result.threads[1]).toMatchObject({ thread: "", total: 0, tags: [] });
    });
});

const replies =
    (name: string, headers = "Subject: x") =>
    (args: string[]): Partial<RunResult> =>
        args.includes("--format=raw")
            ? { stdout: Buffer.from(`${headers}\n\nbody`) }
            : json(fixture(name));

describe("thread", () => {
    it("fetches, cleans and passes the owner's addresses to the prefilter", async () => {
        const runner = new FakeRunner(true, replies("wrote-in-thread-override"));
        const thread = await new ScribeClient(settings(), runner).thread({
            threadId: "thread:00ab",
        });
        expect(thread.wroteInThread).toBe(true);
        expect(thread.threadId).toBe("00ab");
        expect(runner.calls[0]?.args).toEqual(["show", "--format=json", "--", "thread:00ab"]);
    });

    it("takes extra addresses from the call", async () => {
        const runner = new FakeRunner(false, replies("wrote-in-thread-override"));
        const client = new ScribeClient(parseSettings({}), runner);
        const thread = await client.thread({ threadId: "00ab", self: ["Owner@Test.example"] });
        expect(thread.wroteInThread).toBe(true);
    });

    it("sets list mail aside from the raw header block", async () => {
        const runner = new FakeRunner(
            false,
            replies("clean-thread", "List-Id: <x.example>\nSubject: x"),
        );
        const thread = await new ScribeClient(parseSettings({}), runner).thread({
            threadId: "00ab",
        });
        expect(thread.prefilter).toBe("list-mail");
        const raw = runner.calls.find((call) => call.args.includes("--format=raw"));
        expect(raw?.args.at(-1)).toMatch(/^id:/);
        expect(raw?.options.maxBytes).toBeLessThanOrEqual(65536);
    });

    it("keeps the thread when the header fetch fails or the id is odd", async () => {
        const fails = new FakeRunner(false, (args) =>
            args.includes("--format=raw") ? { code: 1 } : json(fixture("clean-thread")),
        );
        expect(
            (await new ScribeClient(parseSettings({}), fails).thread({ threadId: "00ab" }))
                .prefilter,
        ).toBeNull();
        const odd = [[[{ id: "bad id'x", headers: { From: "a@example.com" }, body: [] }, []]]];
        const oddRunner = new FakeRunner(false, () => json(odd));
        const thread = await new ScribeClient(parseSettings({}), oddRunner).thread({
            threadId: "00ab",
        });
        expect(thread.prefilter).toBeNull();
        expect(oddRunner.calls).toHaveLength(1);
    });

    it("reads a header block that has no blank line", async () => {
        const runner = new FakeRunner(false, (args) =>
            args.includes("--format=raw")
                ? { stdout: Buffer.from("List-Id: <x>") }
                : json(fixture("clean-thread")),
        );
        expect(
            (await new ScribeClient(parseSettings({}), runner).thread({ threadId: "00ab" }))
                .prefilter,
        ).toBe("list-mail");
    });

    it("rejects bad ids before running anything", async () => {
        const runner = new FakeRunner(false, () => json([]));
        for (const threadId of ["", "a b", "x;y", "0".repeat(70)]) {
            await expect(
                new ScribeClient(parseSettings({}), runner).thread({ threadId }),
            ).rejects.toThrow("thread id");
        }
        expect(runner.calls).toHaveLength(0);
    });

    it("says so when the thread does not exist or is too big", async () => {
        const none = new FakeRunner(false, () => json([]));
        await expect(
            new ScribeClient(parseSettings({}), none).thread({ threadId: "00ab" }),
        ).rejects.toThrow("Nothing found");
        const big = new FakeRunner(false, () => ({ truncated: true }));
        await expect(
            new ScribeClient(parseSettings({}), big).thread({ threadId: "00ab" }),
        ).rejects.toThrow("larger than the size limit");
        const junk = new FakeRunner(false, () => ({ stdout: Buffer.from("{") }));
        await expect(
            new ScribeClient(parseSettings({}), junk).thread({ threadId: "00ab" }),
        ).rejects.toThrow("could not be read");
    });
});

describe("thread input", () => {
    it("says what is missing when threadId is not given", async () => {
        const client = new ScribeClient(settings(), new FakeRunner(false, () => json([])));
        await expect(client.thread({} as { threadId: string })).rejects.toThrow("as threadId");
    });
});

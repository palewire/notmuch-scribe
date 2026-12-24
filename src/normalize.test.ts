import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    classifyHeaders,
    flattenMessages,
    fromAddress,
    isAutomatedAddress,
    normalizeThread,
    stripHtml,
    stripQuoted,
} from "./normalize.js";

const fixture = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const noHeaders = async (): Promise<string | undefined> => undefined;
const OWNER = "owner@test.example";

describe("normalizeThread", () => {
    it("sets an automated sender aside without asking for headers", async () => {
        let asked = 0;
        const thread = await normalizeThread(fixture("automated-sender"), {
            threadId: "t1",
            selfAddresses: [OWNER],
            fetchHeaders: async () => {
                asked += 1;
                return undefined;
            },
        });
        expect(thread.prefilter).toBe("automated-sender");
        expect(thread.triageRequest).toBeUndefined();
        expect(asked).toBe(0);
    });

    it("keeps a clean thread and asks the two triage questions", async () => {
        const thread = await normalizeThread(fixture("clean-thread"), {
            threadId: "t2",
            selfAddresses: [OWNER],
            fetchHeaders: noHeaders,
        });
        expect(thread.prefilter).toBeNull();
        expect(thread.triageRequest?.questions.ingest).toContain("worth remembering");
        expect(thread.threadId).toBe("t2");
        expect(thread.messageCount).toBe(thread.messages.length);
    });

    it("never sets aside a thread the owner wrote in, even if the newest message looks automated", async () => {
        const thread = await normalizeThread(fixture("wrote-in-thread-override"), {
            selfAddresses: [OWNER.toUpperCase()],
            fetchHeaders: noHeaders,
        });
        expect(thread.wroteInThread).toBe(true);
        expect(thread.prefilter).toBeNull();
        expect(thread.triageRequest).toBeDefined();
    });

    it("sets the same thread aside when the owner's address is not given", async () => {
        const thread = await normalizeThread(fixture("wrote-in-thread-override"), {
            selfAddresses: [],
            fetchHeaders: noHeaders,
        });
        expect(thread.wroteInThread).toBe(false);
        expect(thread.prefilter).toBe("automated-sender");
    });

    it("uses the header block to find list mail, newest message first", async () => {
        const asked: string[] = [];
        const thread = await normalizeThread(fixture("clean-thread"), {
            selfAddresses: [],
            fetchHeaders: async (id) => {
                asked.push(id);
                return "List-Id: <news.example.org>\nSubject: x";
            },
        });
        expect(thread.prefilter).toBe("list-mail");
        expect(thread.triageRequest).toBeUndefined();
        expect(asked.length).toBeGreaterThan(0);
    });

    it("keeps a thread when the header fetch fails", async () => {
        const thread = await normalizeThread(fixture("clean-thread"), {
            selfAddresses: [],
            fetchHeaders: async () => {
                throw new Error("ssh down");
            },
        });
        expect(thread.prefilter).toBeNull();
    });

    it("throws when there are no messages", async () => {
        await expect(
            normalizeThread([], { selfAddresses: [], fetchHeaders: noHeaders }),
        ).rejects.toThrow("No messages");
    });

    it("falls back to HTML text and a placeholder subject", async () => {
        const thread = await normalizeThread(
            [
                [
                    [
                        {
                            id: "a@x",
                            headers: { From: "Ann <ann@example.com>" },
                            body: [
                                {
                                    "content-type": "text/html",
                                    content: "<p>Hello&nbsp;<b>there</b></p>",
                                },
                            ],
                        },
                        [],
                    ],
                ],
            ],
            { selfAddresses: [], fetchHeaders: noHeaders },
        );
        expect(thread.subject).toBe("(no subject)");
        expect(thread.messages[0]?.text).toBe("Hello there");
    });

    it("reads text inside nested parts", async () => {
        const thread = await normalizeThread(
            [
                [
                    [
                        {
                            id: "a@x",
                            headers: { From: "ann@example.com", Subject: "S" },
                            body: [
                                {
                                    "content-type": "multipart/alternative",
                                    content: [
                                        { "content-type": "text/plain", content: "Inner text" },
                                    ],
                                },
                            ],
                        },
                        [],
                    ],
                ],
            ],
            { selfAddresses: [], fetchHeaders: noHeaders },
        );
        expect(thread.messages[0]?.text).toBe("Inner text");
    });
});

describe("helpers", () => {
    it("flattens nested replies in thread order", () => {
        const ids = flattenMessages([[[{ id: "a" }, [[{ id: "b" }, [[{ id: "c" }, []]]]]]]]).map(
            (m) => m.id,
        );
        expect(ids).toEqual(["a", "b", "c"]);
    });

    it("ignores things that are not messages", () => {
        expect(flattenMessages("x")).toEqual([]);
        expect(
            flattenMessages([
                ["nope", []],
                [null, []],
            ]),
        ).toEqual([]);
    });

    it("strips quoted replies and quote headers", () => {
        expect(stripQuoted("Yes.\n\nOn Mon, Ann wrote:\n> hi")).toBe("Yes.");
        expect(stripQuoted("Fine\n> old\n\n\n\nEnd")).toBe("Fine\n\nEnd");
        expect(stripQuoted("Ok\n-----Original Message-----\nold")).toBe("Ok");
    });

    it("strips HTML", () => {
        expect(stripHtml("<style>p{}</style><p>A &amp; B</p><script>x()</script>")).toBe("A & B");
    });

    it("drops script and style blocks however their end tags are written", () => {
        expect(stripHtml("a<SCRIPT type=x>alert(1)</script >b")).toBe("a b");
        expect(stripHtml("a<style>p{}</STYLE\n>b")).toBe("a b");
        expect(stripHtml("a<script>never closed")).toBe("a");
        expect(stripHtml("a<script>x</script")).toBe("a");
    });

    it("never lets a tag-like fragment through", () => {
        expect(stripHtml("text <b unclosed")).toBe("text");
        expect(stripHtml("no tags here")).toBe("no tags here");
        expect(stripHtml("keep <script<script>>x</script> end")).not.toContain("<script");
    });

    it("reads addresses", () => {
        expect(fromAddress("Ann <ANN@Example.com>")).toBe("ann@example.com");
        expect(fromAddress("bob@example.com")).toBe("bob@example.com");
        expect(fromAddress(undefined)).toBe("");
    });

    it("spots automated senders and bulk headers", () => {
        expect(isAutomatedAddress("no-reply@example.com")).toBe(true);
        expect(isAutomatedAddress("ann@example.com")).toBe(false);
        expect(classifyHeaders("Precedence: bulk")).toBe("bulk-category");
        expect(classifyHeaders("List-Unsubscribe: <x>")).toBe("list-mail");
        expect(classifyHeaders("Subject: hi")).toBeNull();
    });
});

import { NotmuchError } from "./errors.js";
import { type NormalizedThread, normalizeThread } from "./normalize.js";
import { QueryChecker } from "./query.js";
import type { RunResult, Runner } from "./runner.js";
import type { Settings } from "./settings.js";

export const DEFAULT_LIMIT = 200;
export const MAX_LIMIT = 1000;
export const MAX_THREAD_BYTES = 4_000_000;
const MAX_LIST_BYTES = 8_000_000;
const MAX_HEADER_BYTES = 65_536;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const THREAD_ID_PATTERN = /^[A-Za-z0-9]{1,64}$/;
const MESSAGE_ID_PATTERN = /^[^\s"'\\]{1,500}$/;

/** Options every call takes. */
export type CallOptions = { signal?: AbortSignal };

/** One thread in a listing. */
export type ThreadSummary = {
    thread: string;
    timestamp: number | undefined;
    date: string;
    matched: number;
    total: number;
    authors: string;
    subject: string;
    tags: string[];
};

type RawSummary = {
    thread?: unknown;
    timestamp?: unknown;
    date_relative?: unknown;
    matched?: unknown;
    total?: unknown;
    authors?: unknown;
    subject?: unknown;
    tags?: unknown;
};

/**
 * Lists and fetches threads from a notmuch archive for the scribe, read-only.
 *
 * Only three commands ever run: `notmuch --version`, `notmuch search` and `notmuch show`.
 * Mail text goes back as data. Errors never contain mail text or the SSH host name.
 */
export class ScribeClient {
    private readonly settings: Settings;
    private readonly runner: Runner;
    private readonly checker = new QueryChecker();

    constructor(settings: Settings, runner: Runner) {
        this.settings = settings;
        this.runner = runner;
    }

    /**
     * Confirm the archive can be reached.
     *
     * @param options - An optional abort signal.
     * @returns The notmuch version line.
     * @throws NotmuchError when the archive machine cannot be reached or notmuch fails.
     */
    async check(options: CallOptions = {}): Promise<{ notmuchVersion: string; remote: boolean }> {
        const result = await this.exec(["--version"], 4096, options);
        return { notmuchVersion: this.decode(result).trim(), remote: this.runner.remote };
    }

    /**
     * List threads with mail since a date.
     *
     * @param input - `since` as YYYY-MM-DD, an optional extra notmuch query and a limit.
     * @param options - An optional abort signal.
     * @returns Thread summaries, newest first, and whether more exist.
     * @throws NotmuchError on a bad date, a bad query or a failed search.
     * @example
     * await client.list({ since: "2026-01-01", query: "tag:inbox" });
     */
    async list(
        input: { since: string; query?: string; limit?: number },
        options: CallOptions = {},
    ): Promise<{ threads: ThreadSummary[]; returned: number; moreResults: boolean }> {
        if (!DATE_PATTERN.test(input.since)) {
            throw new NotmuchError("The since date must look like 2026-01-31.");
        }
        const limit = input.limit ?? DEFAULT_LIMIT;
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
            throw new NotmuchError(`The limit must be a whole number from 1 to ${MAX_LIMIT}.`);
        }
        let query = `date:${input.since}..today`;
        const extra = input.query?.trim();
        if (extra) {
            this.checker.check(extra);
            query += ` and (${extra})`;
        }
        // Ask for one more than the limit so "more results" is true only when it is.
        const result = await this.exec(
            ["search", "--output=summary", "--format=json", `--limit=${limit + 1}`, "--", query],
            MAX_LIST_BYTES,
            options,
        );
        if (result.truncated) {
            throw new NotmuchError(
                "The listing was too large. Narrow it with a query or a later date.",
            );
        }
        const rows = this.parseArray(result, "search listing");
        const threads = rows.slice(0, limit).map((row) => this.summary(row as RawSummary));
        return { threads, returned: threads.length, moreResults: rows.length > limit };
    }

    /**
     * Fetch one thread, clean it and decide whether it can be skipped.
     *
     * @param input - The thread id and optional extra owner addresses.
     * @param options - An optional abort signal.
     * @returns The cleaned thread. Threads that pass the prefilter carry a triage request.
     * @throws NotmuchError on a bad id, a missing thread or a thread over the size limit.
     * @example
     * await client.thread({ threadId: "0000000000001234" });
     */
    async thread(
        input: { threadId: string; self?: string[] },
        options: CallOptions = {},
    ): Promise<NormalizedThread> {
        if (typeof input.threadId !== "string") {
            throw new NotmuchError(
                "Give a notmuch thread id as threadId, such as 0000000000001234.",
            );
        }
        const threadId = input.threadId.trim().replace(/^thread:/, "");
        if (!THREAD_ID_PATTERN.test(threadId)) {
            throw new NotmuchError("Give a notmuch thread id, such as 0000000000001234.");
        }
        const result = await this.exec(
            ["show", "--format=json", "--", `thread:${threadId}`],
            MAX_THREAD_BYTES,
            options,
        );
        if (result.truncated) {
            throw new NotmuchError(
                "That thread is larger than the size limit, so it was not read.",
            );
        }
        const json = this.parseJson(result, "thread");
        const self = [
            ...this.settings.selfAddresses,
            ...(input.self ?? []).map((a) => a.toLowerCase()),
        ];
        try {
            return await normalizeThread(json, {
                threadId,
                selfAddresses: self,
                fetchHeaders: (id) => this.headers(id, options),
            });
        } catch (error) {
            if (error instanceof NotmuchError) {
                throw error;
            }
            throw new NotmuchError("Nothing found for that thread id.");
        }
    }

    private async headers(messageId: string, options: CallOptions): Promise<string | undefined> {
        if (!MESSAGE_ID_PATTERN.test(messageId)) {
            return undefined;
        }
        const result = await this.runner.run(["show", "--format=raw", "--", `id:${messageId}`], {
            maxBytes: MAX_HEADER_BYTES,
            signal: options.signal,
        });
        if (!result.truncated && result.code !== 0) {
            return undefined;
        }
        const text = this.decode(result);
        const end = text.search(/\r?\n\r?\n/);
        return end === -1 ? text : text.slice(0, end);
    }

    private summary(row: RawSummary): ThreadSummary {
        return {
            thread: String(row.thread ?? ""),
            timestamp: typeof row.timestamp === "number" ? row.timestamp : undefined,
            date: String(row.date_relative ?? ""),
            matched: Number(row.matched ?? 0),
            total: Number(row.total ?? 0),
            authors: this.stripControls(String(row.authors ?? "")),
            subject: this.stripControls(String(row.subject ?? "")),
            tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
        };
    }

    private async exec(args: string[], maxBytes: number, options: CallOptions): Promise<RunResult> {
        const result = await this.runner.run(args, { maxBytes, signal: options.signal });
        if (!result.truncated && result.code !== 0) {
            const detail = this.cleanError(result.stderr);
            if (this.runner.remote && result.code === 255) {
                throw new NotmuchError(
                    `Could not reach the archive machine over SSH. Check the network, the sshHost setting and the key. ${detail}`.trim(),
                );
            }
            if (result.code === 124) {
                throw new NotmuchError(
                    `The command took longer than ${this.settings.timeoutSeconds} seconds and was stopped on the archive machine. Narrow it with a later date or a query.`,
                );
            }
            throw new NotmuchError(
                `notmuch failed (exit ${result.code ?? "none"}). ${detail}`.trim(),
            );
        }
        return result;
    }

    private cleanError(text: string): string {
        for (const raw of text.split("\n")) {
            let line = this.stripControls(raw, " ").trim();
            if (this.settings.sshHost) {
                line = line.replaceAll(this.settings.sshHost, "<host>");
            }
            if (line) {
                return line.slice(0, 300);
            }
        }
        return "";
    }

    private decode(result: RunResult): string {
        const text = result.stdout.toString("utf8");
        return result.truncated ? text.replace(/\uFFFD$/, "") : text;
    }

    private stripControls(text: string, replacement = ""): string {
        let out = "";
        for (const char of text) {
            const code = char.charCodeAt(0);
            if (code === 9 || code === 10) {
                out += char;
            } else if (code < 32 || code === 127) {
                out += replacement;
            } else {
                out += char;
            }
        }
        return out;
    }

    private parseJson(result: RunResult, what: string): unknown {
        try {
            return JSON.parse(this.decode(result));
        } catch {
            throw new NotmuchError(
                `notmuch gave an answer for the ${what} that could not be read.`,
            );
        }
    }

    private parseArray(result: RunResult, what: string): unknown[] {
        const json = this.parseJson(result, what);
        if (!Array.isArray(json)) {
            throw new NotmuchError(
                `notmuch gave an answer for the ${what} that could not be read.`,
            );
        }
        return json;
    }
}

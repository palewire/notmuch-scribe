/** One message from `notmuch show --format=json`, reduced to the fields we read. */
export type RawMessage = {
    id: string;
    timestamp?: number;
    headers?: Record<string, string>;
    body?: RawPart[];
};

/** One MIME part. `content` is text for a leaf and a list of parts for a container. */
export type RawPart = {
    "content-type"?: string;
    content?: string | RawPart[];
};

/** Why a thread was set aside without asking a model. */
export type Prefilter = "automated-sender" | "list-mail" | "bulk-category" | null;

/** One cleaned message. */
export type NormalizedMessage = {
    id: string;
    from: string;
    to: string;
    date: string;
    timestamp: number | undefined;
    text: string;
};

/** The questions a model answers for a thread that passed the prefilter. */
export type TriageRequest = {
    subject: string;
    participants: string[];
    excerpts: { from: string; date: string; excerpt: string }[];
    questions: { ingest: string; kind: string };
};

/** A cleaned thread. */
export type NormalizedThread = {
    threadId: string | null;
    subject: string;
    messageCount: number;
    participants: string[];
    wroteInThread: boolean;
    prefilter: Prefilter;
    messages: NormalizedMessage[];
    triageRequest?: TriageRequest;
};

export const MAX_EXCERPT_CHARS = 300;
export const MAX_MESSAGES_EXCERPTED = 3;

// Local parts that are almost never worth remembering on their own.
const AUTOMATED_SENDER =
    /(^|[._-])(no-?reply|do-?not-?reply|notification|mailer-daemon|bounce|forms?)([._-]|@)/i;
const QUOTE_HEADER =
    /\n[ \t]*On .{0,80} wrote:[\s\S]*$|\n[ \t]*-{2,}\s*Original Message\s*-{2,}[\s\S]*$|\nFrom:.{0,120}\nSent:[\s\S]*$/i;

/**
 * Turn notmuch's nested `[message, [replies]]` pairs into one list in thread order.
 *
 * @param threadJson - The parsed output of `notmuch show --format=json`.
 * @returns Every message, depth first.
 * @example
 * flattenMessages([[[{ id: "a" }, [[{ id: "b" }, []]]]]]).map((m) => m.id); // ["a", "b"]
 */
export function flattenMessages(threadJson: unknown): RawMessage[] {
    const out: RawMessage[] = [];
    const walk = (nodes: unknown): void => {
        if (!Array.isArray(nodes)) {
            return;
        }
        for (const node of nodes) {
            if (!Array.isArray(node)) {
                continue;
            }
            const [message, replies] = node as [RawMessage | null, unknown];
            if (message && typeof message === "object" && "id" in message) {
                out.push(message);
            } else if (Array.isArray(message)) {
                walk([message]);
            }
            walk(replies);
        }
    };
    walk(threadJson);
    return out;
}

function extractText(parts: RawPart[] | undefined): { plain?: string; html?: string } {
    let plain: string | undefined;
    let html: string | undefined;
    for (const part of parts ?? []) {
        const type = (part["content-type"] ?? "").toLowerCase();
        if (type === "text/plain" && typeof part.content === "string") {
            plain ??= part.content;
        } else if (type === "text/html" && typeof part.content === "string") {
            html ??= part.content;
        } else if (Array.isArray(part.content)) {
            const nested = extractText(part.content);
            plain ??= nested.plain;
            html ??= nested.html;
        }
    }
    return { plain, html };
}

/**
 * Strip tags from HTML crudely, so a message with only an HTML part still yields text.
 *
 * It scans the text once instead of using patterns, so odd markup such as `</script >` or an
 * unclosed tag cannot slip through. The contents of `script` and `style` elements are dropped.
 *
 * @param html - HTML text.
 * @returns Plain text on one line.
 * @example
 * stripHtml("<p>A &amp; B</p><script>x()</script>"); // "A & B"
 */
export function stripHtml(html: string): string {
    const lower = html.toLowerCase();
    let out = "";
    let index = 0;
    while (index < html.length) {
        const open = html.indexOf("<", index);
        if (open === -1) {
            out += html.slice(index);
            break;
        }
        out += html.slice(index, open);
        const close = html.indexOf(">", open);
        if (close === -1) {
            // An unclosed tag: drop the rest, which is markup and not text.
            break;
        }
        const closing = html.startsWith("</", open);
        const name = /^<\/?\s*([A-Za-z][A-Za-z0-9]*)/
            .exec(html.slice(open, close + 1))?.[1]
            ?.toLowerCase();
        index = close + 1;
        out += " ";
        if ((name === "script" || name === "style") && !closing) {
            const end = lower.indexOf(`</${name}`, index);
            if (end === -1) {
                break;
            }
            const endClose = html.indexOf(">", end);
            index = endClose === -1 ? html.length : endClose + 1;
        }
    }
    return out.replaceAll("&nbsp;", " ").replaceAll("&amp;", "&").replace(/\s+/g, " ").trim();
}

/**
 * Remove quoted-reply text: lines that start with `>` and everything after an
 * "On ... wrote:" or Outlook "From: ... Sent:" header.
 *
 * @param text - A message body.
 * @returns The body without the quoted part.
 * @example
 * stripQuoted("Yes.\n\nOn Mon, A wrote:\n> hi"); // "Yes."
 */
export function stripQuoted(text: string): string {
    const body = text
        .replace(QUOTE_HEADER, "")
        .split("\n")
        .filter((line) => !/^\s*>/.test(line))
        .join("\n");
    return body.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Get the bare lower-case address from a From header.
 *
 * @param header - A header such as `Ann <ann@example.com>`.
 * @returns `ann@example.com`, or an empty string.
 */
export function fromAddress(header: string | undefined): string {
    const match = /<([^>]+)>/.exec(header ?? "");
    return (match?.[1] ?? header ?? "").trim().toLowerCase();
}

/**
 * Decide from a raw header block whether mail is a mailing list or bulk mail.
 *
 * @param rawHeaders - Everything up to the first blank line of a message.
 * @returns "list-mail", "bulk-category" or null.
 */
export function classifyHeaders(rawHeaders: string): Prefilter {
    if (/^List-Id:/im.test(rawHeaders) || /^List-Unsubscribe:/im.test(rawHeaders)) {
        return "list-mail";
    }
    if (/^Precedence:\s*(bulk|list)/im.test(rawHeaders)) {
        return "bulk-category";
    }
    return null;
}

/** True if the address looks like a machine sender. */
export function isAutomatedAddress(address: string): boolean {
    return AUTOMATED_SENDER.test(address);
}

/** Fetches the raw header block of one message. Used for the list and bulk checks. */
export type HeaderFetcher = (messageId: string) => Promise<string | undefined>;

/**
 * Clean one thread and decide whether it can be skipped without asking a model.
 *
 * A thread the owner wrote in is never skipped. Otherwise the newest message is checked
 * first, because a live thread usually turns on the latest reply. If a header fetch
 * fails, the message is kept: a thread we could not classify is not dropped.
 *
 * @param threadJson - Parsed `notmuch show --format=json` output.
 * @param options - The thread id, the owner's addresses and a header fetcher.
 * @returns A cleaned thread. Threads that pass the prefilter carry a triage request.
 * @throws Error when the input holds no messages.
 */
export async function normalizeThread(
    threadJson: unknown,
    options: { threadId?: string; selfAddresses: string[]; fetchHeaders: HeaderFetcher },
): Promise<NormalizedThread> {
    const messages = flattenMessages(threadJson);
    if (messages.length === 0) {
        throw new Error("No messages found in the thread.");
    }
    const self = new Set(options.selfAddresses.map((address) => address.toLowerCase()));
    const subject = messages[0]?.headers?.Subject || "(no subject)";
    const participants = new Set<string>();
    let wroteInThread = false;
    for (const message of messages) {
        const from = fromAddress(message.headers?.From);
        if (from) {
            participants.add(from);
        }
        if (self.has(from)) {
            wroteInThread = true;
        }
    }

    let prefilter: Prefilter = null;
    if (!wroteInThread) {
        for (let index = messages.length - 1; index >= 0 && prefilter === null; index -= 1) {
            const message = messages[index] as RawMessage;
            if (isAutomatedAddress(fromAddress(message.headers?.From))) {
                prefilter = "automated-sender";
                continue;
            }
            const raw = await options.fetchHeaders(message.id).catch(() => undefined);
            prefilter = raw === undefined ? null : classifyHeaders(raw);
        }
    }

    const normalized: NormalizedMessage[] = messages.map((message) => {
        const { plain, html } = extractText(message.body);
        return {
            id: message.id,
            from: message.headers?.From ?? "",
            to: message.headers?.To ?? "",
            date: message.headers?.Date ?? "",
            timestamp: message.timestamp,
            text: stripQuoted(plain ?? (html ? stripHtml(html) : "")),
        };
    });

    const thread: NormalizedThread = {
        threadId: options.threadId ?? null,
        subject,
        messageCount: messages.length,
        participants: [...participants],
        wroteInThread,
        prefilter,
        messages: normalized,
    };
    if (prefilter === null) {
        thread.triageRequest = {
            subject,
            participants: [...participants],
            excerpts: normalized.slice(-MAX_MESSAGES_EXCERPTED).map((message) => ({
                from: message.from,
                date: message.date,
                excerpt: message.text.slice(0, MAX_EXCERPT_CHARS),
            })),
            questions: {
                ingest: "Does this thread hold something worth remembering: a decision, a commitment or request in either direction, or news about people or projects? (true/false)",
                kind: "If ingest is true, what kind of mail is this: commitment, decision, relationship, project, scheduling, or routine?",
            },
        };
    }
    return thread;
}

import { NotmuchError } from "./errors.js";

/** Search prefixes that notmuch itself understands. */
export const KNOWN_PREFIXES: ReadonlySet<string> = new Set([
    "attachment",
    "body",
    "date",
    "folder",
    "from",
    "id",
    "is",
    "lastmod",
    "mimetype",
    "path",
    "property",
    "query",
    "subject",
    "tag",
    "thread",
    "to",
]);

/** Words people often type that notmuch does not know, with the right way to say it. */
const SUGGESTIONS: Record<string, string> = {
    status: "For unread mail use tag:unread.",
    label: "Labels are tags. Use tag:<name>.",
    sender: "Use from:<address or name>.",
    recipient: "Use to:<address or name>.",
    cc: "to: also matches Cc and Bcc recipients.",
    bcc: "to: also matches Cc and Bcc recipients.",
    before: "Use a range: date:..2024-01-31.",
    after: "Use a range: date:2024-01-31...",
    since: "Use a range: date:2024-01-31...",
    has: "For attachments use attachment:<name> or mimetype:<type>.",
};

const TAG_TERM = /^[A-Za-z0-9_.@+-]+$/;
const PREFIXED = /^([A-Za-z_][A-Za-z0-9_]*):(.*)$/;

/** What a query mentions. */
export type QueryTerms = {
    prefixes: string[];
    tags: string[];
};

/**
 * Checks a notmuch query before it is sent.
 *
 * notmuch treats a misspelled prefix such as `From:` or `status:unread` as an ordinary word that
 * no message contains, so a typo looks exactly like an empty mailbox. This class turns those
 * silent misses into errors that say how to fix the query. It also rejects unbalanced
 * parentheses, which would let a query escape the scope it is combined with.
 */
export class QueryChecker {
    private readonly extraPrefixes: ReadonlySet<string>;

    constructor(extraPrefixes: string[] = []) {
        this.extraPrefixes = new Set(extraPrefixes);
    }

    /**
     * Check one query.
     *
     * @param query - A notmuch query.
     * @returns The prefixes and simple tag names the query uses.
     * @throws NotmuchError when parentheses or quotes are unbalanced or a prefix is not recognized.
     */
    check(query: string): QueryTerms {
        const tokens = this.tokenize(query);
        const terms: QueryTerms = { prefixes: [], tags: [] };
        for (const token of tokens) {
            const match = PREFIXED.exec(token);
            const prefix = match?.[1];
            const rest = match?.[2];
            if (prefix === undefined || rest === undefined || rest.startsWith("//")) {
                continue;
            }
            this.checkPrefix(prefix);
            terms.prefixes.push(prefix);
            const lower = prefix.toLowerCase();
            if ((lower === "tag" || lower === "is") && TAG_TERM.test(rest)) {
                terms.tags.push(rest);
            }
        }
        return terms;
    }

    /** Split a query into unquoted words, checking quotes and parentheses on the way. */
    private tokenize(query: string): string[] {
        const tokens: string[] = [];
        let token = "";
        let depth = 0;
        let inQuote = false;
        const flush = (): void => {
            if (token) {
                tokens.push(token);
                token = "";
            }
        };
        for (const char of query) {
            if (inQuote) {
                inQuote = char !== '"';
                continue;
            }
            if (char === '"') {
                inQuote = true;
                token += char;
            } else if (char === "(") {
                depth += 1;
                flush();
            } else if (char === ")") {
                depth -= 1;
                if (depth < 0) {
                    throw new NotmuchError(
                        "The query has a closing parenthesis with no opening one.",
                    );
                }
                flush();
            } else if (/\s/.test(char)) {
                flush();
            } else {
                token += char;
            }
        }
        flush();
        if (inQuote) {
            throw new NotmuchError("The query has a quotation mark that is never closed.");
        }
        if (depth !== 0) {
            throw new NotmuchError("The query has an opening parenthesis that is never closed.");
        }
        return tokens;
    }

    private checkPrefix(prefix: string): void {
        if (this.extraPrefixes.has(prefix)) {
            return;
        }
        const lower = prefix.toLowerCase();
        if (KNOWN_PREFIXES.has(prefix)) {
            return;
        }
        if (KNOWN_PREFIXES.has(lower)) {
            throw new NotmuchError(`Prefixes are lowercase. Use ${lower}: instead of ${prefix}:.`);
        }
        const hint = SUGGESTIONS[lower] ?? "";
        const known = [...KNOWN_PREFIXES].toSorted().join(", ");
        throw new NotmuchError(
            `${prefix}: is not a notmuch search prefix, so it would match nothing. ${hint} Known prefixes: ${known}.`.replace(
                "  ",
                " ",
            ),
        );
    }
}

/**
 * Combine a scope, a query and excluded tags into one notmuch query.
 *
 * Every piece is wrapped in parentheses, so an `or` in one cannot leak past the others.
 * Run the query through {@link QueryChecker.check} first, which rejects unbalanced parentheses.
 *
 * @param query - The caller's query, or `*` for everything.
 * @param scopeQuery - A scope's base query, if one applies.
 * @param excludeTags - Tags whose messages are always left out.
 * @returns A single query string.
 *
 * @example
 * composeQuery("from:a or from:b", "tag:work", ["spam"]);
 * // "(tag:work) and (from:a or from:b) and not tag:spam"
 */
export function composeQuery(
    query: string,
    scopeQuery: string | undefined,
    excludeTags: string[],
): string {
    const parts: string[] = [];
    if (scopeQuery !== undefined && scopeQuery !== "*") {
        parts.push(`(${scopeQuery})`);
    }
    if (query.trim() !== "*") {
        parts.push(`(${query.trim()})`);
    }
    for (const tag of excludeTags) {
        parts.push(`not tag:${tag}`);
    }
    return parts.length > 0 ? parts.join(" and ") : "*";
}

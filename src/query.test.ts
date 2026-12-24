import { describe, expect, it } from "vitest";
import { QueryChecker, composeQuery } from "./query.js";

describe("QueryChecker", () => {
    const checker = new QueryChecker(["List"]);

    it("reports prefixes and simple tags", () => {
        expect(checker.check("from:a and tag:work and (is:unread or subject:hi)")).toEqual({
            prefixes: ["from", "tag", "is", "subject"],
            tags: ["work", "unread"],
        });
    });

    it("accepts configured extra prefixes", () => {
        expect(checker.check("List:announce").prefixes).toEqual(["List"]);
    });

    it("ignores prefixes inside quotes and URLs", () => {
        expect(checker.check('"status:ok is fine" https://example.org/x').prefixes).toEqual([]);
    });

    it("skips tag checks for quoted or regex terms", () => {
        expect(checker.check('tag:"two words"').tags).toEqual([]);
    });

    it("rejects capitalized prefixes and says the fix", () => {
        expect(() => checker.check("From:alice")).toThrow("Use from: instead of From:");
    });

    it("rejects unknown prefixes with a suggestion", () => {
        expect(() => checker.check("status:unread")).toThrow("tag:unread");
        expect(() => checker.check("zzz:1")).toThrow("Known prefixes");
    });

    it.each(["a) or (b", "(a", "a)", 'say "hello'])("rejects the unbalanced query %s", (query) => {
        expect(() => checker.check(query)).toThrow();
    });

    it("lets a balanced query with quoted parentheses through", () => {
        expect(() => checker.check('subject:"a (b" and from:x')).not.toThrow();
    });
});

describe("composeQuery", () => {
    it("wraps every piece so an or cannot escape", () => {
        expect(composeQuery("from:a or from:b", "tag:work", ["spam"])).toBe(
            "(tag:work) and (from:a or from:b) and not tag:spam",
        );
    });

    it("leaves out a match-everything query", () => {
        expect(composeQuery("*", undefined, ["spam", "junk"])).toBe(
            "not tag:spam and not tag:junk",
        );
        expect(composeQuery(" * ", undefined, [])).toBe("*");
    });

    it("ignores a scope that matches everything", () => {
        expect(composeQuery("from:a", "*", [])).toBe("(from:a)");
    });
});

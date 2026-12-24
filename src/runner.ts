import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { NotmuchError } from "./errors.js";
import type { Settings } from "./settings.js";

/** Limits for one command. */
export type RunOptions = {
    maxBytes: number;
    signal?: AbortSignal;
};

/** What a command produced. `code` is null when we stopped the command ourselves. */
export type RunResult = {
    stdout: Buffer;
    truncated: boolean;
    code: number | null;
    stderr: string;
};

/** The one thing the client needs from a runner. Tests pass a fake. */
export type Runner = {
    readonly remote: boolean;
    run(args: string[], options: RunOptions): Promise<RunResult>;
};

export type SpawnLike = (
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; stdio: ["ignore", "pipe", "pipe"] },
) => ChildProcess;

const STDERR_LIMIT = 4000;

/**
 * Quote text for a POSIX shell, so the remote side sees it as one plain word.
 *
 * @param text - Any text.
 * @returns The text inside single quotes, with inner quotes escaped.
 */
export function shellQuote(text: string): string {
    return `'${text.replaceAll("'", `'\\''`)}'`;
}

/**
 * Runs notmuch on this machine, or on another one over SSH.
 *
 * It never uses a shell on this machine: arguments go straight to the program. Over SSH the
 * remote shell does read the command line, so every piece is quoted first.
 */
export class NotmuchRunner implements Runner {
    private readonly settings: Settings;
    private readonly spawnImpl: SpawnLike;
    private readonly baseEnv: NodeJS.ProcessEnv;

    constructor(
        settings: Settings,
        spawnImpl: SpawnLike = nodeSpawn as SpawnLike,
        baseEnv: NodeJS.ProcessEnv = process.env,
    ) {
        this.settings = settings;
        this.spawnImpl = spawnImpl;
        this.baseEnv = baseEnv;
    }

    get remote(): boolean {
        return this.settings.sshHost !== undefined;
    }

    /**
     * Work out the program and its arguments.
     *
     * @param args - Arguments for notmuch, such as `["count", "--", "from:a"]`.
     * @returns The program to start, its arguments and its environment.
     */
    build(args: string[]): { command: string; argv: string[]; env: NodeJS.ProcessEnv } {
        const { sshHost, notmuchConfig, notmuchBinary, timeoutSeconds } = this.settings;
        if (sshHost === undefined) {
            const env = { ...this.baseEnv };
            if (notmuchConfig !== undefined) {
                env.NOTMUCH_CONFIG = notmuchConfig;
            }
            return { command: notmuchBinary, argv: args, env };
        }
        // The remote side stops notmuch just before we give up, so an abandoned search
        // does not keep running on the archive machine.
        const remoteLimit = Math.max(timeoutSeconds - 2, 1);
        const remote = [
            ...(notmuchConfig === undefined
                ? []
                : ["env", shellQuote(`NOTMUCH_CONFIG=${notmuchConfig}`)]),
            "timeout",
            "-k",
            "5",
            String(remoteLimit),
            shellQuote(notmuchBinary),
            ...args.map(shellQuote),
        ].join(" ");
        return {
            command: "ssh",
            argv: [
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ClearAllForwardings=yes",
                "--",
                sshHost,
                remote,
            ],
            env: this.baseEnv,
        };
    }

    /**
     * Run one command and keep at most `maxBytes` of its output.
     *
     * @param args - Arguments for notmuch.
     * @param options - Output limit and an optional abort signal.
     * @returns The result. If output passed the limit the command is stopped and `truncated` is true.
     * @throws NotmuchError when the program is missing, the time limit passes or the call is cancelled.
     */
    run(args: string[], options: RunOptions): Promise<RunResult> {
        const { command, argv, env } = this.build(args);
        return new Promise<RunResult>((resolve, reject) => {
            if (options.signal?.aborted) {
                reject(new NotmuchError("The request was cancelled."));
                return;
            }
            let child: ChildProcess;
            try {
                child = this.spawnImpl(command, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
            } catch {
                reject(new NotmuchError(`Could not start ${command}.`));
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            let truncated = false;
            let stderr = "";
            let timedOut = false;
            let settled = false;
            const finish = (action: () => void): void => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                options.signal?.removeEventListener("abort", onAbort);
                action();
            };
            const timer = setTimeout(() => {
                timedOut = true;
                child.kill("SIGKILL");
            }, this.settings.timeoutSeconds * 1000);
            const onAbort = (): void => {
                finish(() => reject(new NotmuchError("The request was cancelled.")));
                child.kill("SIGKILL");
            };
            options.signal?.addEventListener("abort", onAbort, { once: true });
            child.stdout?.on("data", (chunk: Buffer) => {
                if (truncated) {
                    return;
                }
                const room = options.maxBytes - size;
                if (chunk.length > room) {
                    chunks.push(chunk.subarray(0, room));
                    size += room;
                    truncated = true;
                    child.kill("SIGKILL");
                } else {
                    chunks.push(chunk);
                    size += chunk.length;
                }
            });
            child.stderr?.on("data", (chunk: Buffer) => {
                if (stderr.length < STDERR_LIMIT) {
                    stderr += chunk.toString("utf8");
                }
            });
            child.on("error", (error: NodeJS.ErrnoException) => {
                const message =
                    error.code === "ENOENT"
                        ? `Could not find the ${command} program.`
                        : `Could not run the ${command} program.`;
                finish(() => reject(new NotmuchError(message)));
            });
            child.on("close", (code: number | null) => {
                finish(() => {
                    if (timedOut) {
                        reject(
                            new NotmuchError(
                                `Timed out after ${this.settings.timeoutSeconds} seconds.`,
                            ),
                        );
                        return;
                    }
                    resolve({ stdout: Buffer.concat(chunks), truncated, code, stderr });
                });
            });
        });
    }
}

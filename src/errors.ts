/** A failure the agent can read and act on. Messages never contain mail text or the SSH host. */
export class NotmuchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "NotmuchError";
    }
}

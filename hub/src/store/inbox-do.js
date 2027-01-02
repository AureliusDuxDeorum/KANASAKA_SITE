/** One person's inbox (inbox.js), keyed by their user key (u<id>). Repos write pointers into it; the Worker reads it as that person. */
import { DurableObject } from "cloudflare:workers";
import * as inbox from "../inbox.js";

export class Inbox extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(inbox.INBOX_SCHEMA);
  }
  add(list) {
    this.ctx.storage.transactionSync(() => inbox.add(this.sql, list));
    return { ok: true };
  }
  list(q) {
    return inbox.list(this.sql, q || {});
  }
  mark(keys, flags) {
    return this.ctx.storage.transactionSync(() => inbox.mark(this.sql, keys, flags || {}));
  }
  counts() {
    return inbox.counts(this.sql);
  }
  /** The account is deleted: every pointer goes. */
  async erase() {
    await this.ctx.storage.deleteAll();
    this.sql.exec(inbox.INBOX_SCHEMA);
    return { ok: true };
  }
}

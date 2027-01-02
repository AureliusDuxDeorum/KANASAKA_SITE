/** A repo store held in memory: what the tests run against, with the same contract as the Durable Object's store. */
import { SHA1, zeroOf } from "../git/bytes.js";

export function memoryStore({ format = SHA1 } = {}) {
  const ZERO = zeroOf(format);
  const objects = new Map();
  const refs = new Map();
  return {
    objects,
    refs,
    format,
    async getObject(oid) {
      return objects.get(oid) ?? null;
    },
    async sizeOf(oid) {
      return objects.get(oid)?.data.length ?? null;
    },
    async putObjects(list) {
      for (const o of list) objects.set(o.oid, { type: o.type, data: o.data });
    },
    async listRefs() {
      return new Map(refs);
    },
    async head() {
      return "refs/heads/main";
    },
    async updateRefs(updates) {
      return updates.map((u) => {
        const now = refs.get(u.name) ?? ZERO;
        if (now !== u.old) return { name: u.name, ok: false, reason: "fetch first" };
        if (u.new === ZERO) refs.delete(u.name);
        else refs.set(u.name, u.new);
        return { name: u.name, ok: true };
      });
    },
  };
}

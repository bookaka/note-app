/**
 * Test helper (never imported by app code): the server's notes, folders, change feed and bodies,
 * in memory, as routes of a FakeServer. It follows the contract closely enough for sync tests:
 * client-chosen ids, server versions, last write wins with `superseded`, idempotency keys (a replay
 * gets the stored answer, another request with the key gets 422), soft delete with deleted_with,
 * restore, delete now, folder cycles and unavailable folders, body appends that bump the note's
 * version, and a feed whose upsert rows carry the current live item and tombstone rows the binned
 * one. One user unless a FakeAuth decides who is calling.
 */
import { base64ToBytes, bytesToBase64 } from "@note/shared";
import {
  errorReply,
  type FakeAuth,
  type FakeReply,
  type FakeRequest,
  type FakeServer,
} from "./fake-server";

interface Item {
  id: string;
  owner: string;
  version: number;
  deleted_at: string | null;
  purge_after: string | null;
  deleted_with: string | null;
  purged: boolean;
  created_at: string;
  updated_at: string;
}

export interface FakeNote extends Item {
  title: string;
  folder_id: string | null;
  tags: string[];
}

export interface FakeFolder extends Item {
  name: string;
  parent_id: string | null;
}

interface Change {
  seq: number;
  owner: string;
  entity: "note" | "folder";
  kind: "upsert" | "tombstone" | "purged";
  id: string;
  version: number;
}

const DAY = 86_400_000;

export class FakeData {
  readonly notes = new Map<string, FakeNote>();
  readonly folders = new Map<string, FakeFolder>();
  readonly bodies = new Map<string, Uint8Array[]>();
  readonly log: Change[] = [];
  private readonly keys = new Map<string, { hash: string; reply: FakeReply }>();
  /** Injected answers, consumed in order: a route that matches answers this instead of working. */
  readonly failures: { method: string; path: RegExp; reply: FakeReply; after?: boolean }[] = [];

  constructor(
    private readonly server: FakeServer,
    private readonly auth?: FakeAuth,
    private readonly fixedUser = "u1",
  ) {
    const s = server;
    s.on("POST", "/v1/notes", (r) => this.keyed(r, (u) => this.createNote(u, r)));
    s.on("PATCH", "/v1/notes/:id", (r, p) => this.keyed(r, (u) => this.patchNote(u, p.id!, r)));
    s.on("DELETE", "/v1/notes/:id", (r, p) =>
      this.keyed(r, (u) => this.deleteItem(u, "note", p.id!, r)),
    );
    s.on("POST", "/v1/notes/:id/restore", (r, p) =>
      this.keyed(r, (u) => this.restoreItem(u, "note", p.id!)),
    );
    s.on("DELETE", "/v1/notes/:id/permanent", (r, p) =>
      this.keyed(r, (u) => this.purgeItem(u, "note", p.id!)),
    );
    s.on("POST", "/v1/notes/:id/updates", (r, p) =>
      this.guard(r, (u) => this.appendBody(u, p.id!, r)),
    );
    s.on("GET", "/v1/notes/:id/doc", (r, p) => this.guard(r, (u) => this.doc(u, p.id!)));
    s.on("POST", "/v1/folders", (r) => this.keyed(r, (u) => this.createFolder(u, r)));
    s.on("PATCH", "/v1/folders/:id", (r, p) => this.keyed(r, (u) => this.patchFolder(u, p.id!, r)));
    s.on("DELETE", "/v1/folders/:id", (r, p) =>
      this.keyed(r, (u) => this.deleteItem(u, "folder", p.id!, r)),
    );
    s.on("POST", "/v1/folders/:id/restore", (r, p) =>
      this.keyed(r, (u) => this.restoreItem(u, "folder", p.id!)),
    );
    s.on("DELETE", "/v1/folders/:id/permanent", (r, p) =>
      this.keyed(r, (u) => this.purgeItem(u, "folder", p.id!)),
    );
    s.on("GET", "/v1/changes", (r) => this.guard(r, (u) => this.changes(u, r)));
  }

  /** Answers the next matching request with `reply`; `after: true` does the work first (then
   * answers the failure, as a server that committed and then failed to answer). */
  fail(method: string, path: RegExp, reply: FakeReply, after = false): void {
    this.failures.push({ method, path, reply, after });
  }

  private now(): string {
    return new Date(this.server.now()).toISOString();
  }

  private user(r: FakeRequest): string | null {
    return this.auth ? this.auth.authorize(r) : this.fixedUser;
  }

  private async guard(r: FakeRequest, work: (user: string) => FakeReply): Promise<FakeReply> {
    const user = this.user(r);
    if (!user) return errorReply(401, "unauthenticated");
    const i = this.failures.findIndex((f) => f.method === r.method && f.path.test(r.path));
    if (i >= 0) {
      const [f] = this.failures.splice(i, 1);
      if (f!.after) work(user);
      return f!.reply;
    }
    return Promise.resolve(work(user));
  }

  private keyed(r: FakeRequest, work: (user: string) => FakeReply): Promise<FakeReply> {
    return this.guard(r, (user) => {
      const key = r.headers["idempotency-key"];
      if (!key) return work(user);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) return errorReply(400, "validation_failed"); // the contract's rule
      const hash = JSON.stringify([r.method, r.path, r.query.toString(), r.body ?? null]);
      const stored = this.keys.get(`${user}:${key}`);
      if (stored)
        return stored.hash === hash ? stored.reply : errorReply(422, "idempotency_mismatch");
      const reply = work(user);
      if (reply.status < 500) this.keys.set(`${user}:${key}`, { hash, reply });
      return reply;
    });
  }

  private append(owner: string, entity: "note" | "folder", kind: Change["kind"], it: Item): void {
    this.log.push({
      seq: this.log.length + 1,
      owner,
      entity,
      kind,
      id: it.id,
      version: it.version,
    });
  }

  private liveFolder(user: string, id: string | null | undefined): boolean {
    if (id == null) return true;
    const f = this.folders.get(id);
    return !!f && f.owner === user && f.deleted_at === null;
  }

  private item(entity: "note" | "folder", id: string): FakeNote | FakeFolder | undefined {
    return entity === "note" ? this.notes.get(id) : this.folders.get(id);
  }

  private base(user: string, id: string): Item {
    const t = this.now();
    return {
      id,
      owner: user,
      version: 1,
      deleted_at: null,
      purge_after: null,
      deleted_with: null,
      purged: false,
      created_at: t,
      updated_at: t,
    };
  }

  private exists(user: string, entity: "note" | "folder", id: string): FakeReply | null {
    const it = this.item(entity, id);
    if (!it) return null;
    return it.owner === user && !it.purged
      ? errorReply(409, "conflict")
      : errorReply(409, "id_unavailable");
  }

  private createNote(user: string, r: FakeRequest): FakeReply {
    const b = r.body as { id: string; title?: string; folder_id?: string | null; tags?: string[] };
    const taken = this.exists(user, "note", b.id);
    if (taken) return taken;
    if (!this.liveFolder(user, b.folder_id)) return errorReply(409, "folder_unavailable");
    const n: FakeNote = {
      ...this.base(user, b.id),
      title: b.title ?? "",
      folder_id: b.folder_id ?? null,
      tags: b.tags ?? [],
    };
    this.notes.set(n.id, n);
    this.append(user, "note", "upsert", n);
    return { status: 201, body: { note: this.show(n), superseded: false } };
  }

  private createFolder(user: string, r: FakeRequest): FakeReply {
    const b = r.body as { id: string; name: string; parent_id?: string | null };
    const taken = this.exists(user, "folder", b.id);
    if (taken) return taken;
    if (!this.liveFolder(user, b.parent_id)) return errorReply(409, "folder_unavailable");
    const f: FakeFolder = {
      ...this.base(user, b.id),
      name: b.name,
      parent_id: b.parent_id ?? null,
    };
    this.folders.set(f.id, f);
    this.append(user, "folder", "upsert", f);
    return { status: 201, body: { folder: this.show(f), superseded: false } };
  }

  private own<T extends Item>(user: string, it: T | undefined): T | FakeReply {
    if (!it || it.owner !== user) return errorReply(404, "forbidden_or_missing");
    if (it.purged) return errorReply(410, "note_purged");
    return it;
  }

  private patchNote(user: string, id: string, r: FakeRequest): FakeReply {
    const n = this.own(user, this.notes.get(id));
    if ("status" in n) return n;
    if (n.deleted_at !== null) return errorReply(409, "note_deleted");
    const b = r.body as {
      base_version: number;
      title?: string;
      tags?: string[];
      folder_id?: string | null;
    };
    if ("folder_id" in b && !this.liveFolder(user, b.folder_id))
      return errorReply(409, "folder_unavailable");
    const superseded = b.base_version !== n.version;
    if (b.title !== undefined) n.title = b.title;
    if (b.tags !== undefined) n.tags = b.tags;
    if ("folder_id" in b) n.folder_id = b.folder_id ?? null;
    this.bump(n);
    this.append(user, "note", "upsert", n);
    return { status: 200, body: { note: this.show(n), superseded } };
  }

  private patchFolder(user: string, id: string, r: FakeRequest): FakeReply {
    const f = this.own(user, this.folders.get(id));
    if ("status" in f) return f;
    if (f.deleted_at !== null) return errorReply(409, "folder_unavailable");
    const b = r.body as { base_version: number; name?: string; parent_id?: string | null };
    if ("parent_id" in b && b.parent_id != null) {
      if (!this.liveFolder(user, b.parent_id)) return errorReply(409, "folder_unavailable");
      for (
        let p: string | null = b.parent_id;
        p !== null;
        p = this.folders.get(p)?.parent_id ?? null
      ) {
        if (p === id) return errorReply(409, "folder_cycle");
      }
    }
    const superseded = b.base_version !== f.version;
    if (b.name !== undefined) f.name = b.name;
    if ("parent_id" in b) f.parent_id = b.parent_id ?? null;
    this.bump(f);
    this.append(user, "folder", "upsert", f);
    return { status: 200, body: { folder: this.show(f), superseded } };
  }

  private deleteItem(
    user: string,
    entity: "note" | "folder",
    id: string,
    r: FakeRequest,
  ): FakeReply {
    const it = this.own(user, this.item(entity, id));
    if ("status" in it) return it;
    const withId = r.query.get("deleted_with");
    if (withId !== null) {
      const top = this.folders.get(withId);
      if (!top || top.owner !== user || top.purged) return errorReply(400, "validation_failed");
    }
    if (it.deleted_at === null) {
      it.deleted_at = this.now();
      it.purge_after = new Date(this.server.now() + 30 * DAY).toISOString();
      it.deleted_with = withId;
      this.bump(it);
      this.append(user, entity, "tombstone", it);
    }
    return { status: 200, body: { [entity]: this.show(it), superseded: false } };
  }

  private restoreItem(user: string, entity: "note" | "folder", id: string): FakeReply {
    const it = this.own(user, this.item(entity, id));
    if ("status" in it) return it;
    if (it.deleted_at !== null) {
      it.deleted_at = null;
      it.purge_after = null;
      it.deleted_with = null;
      if (entity === "note") {
        const n = it as FakeNote;
        if (!this.liveFolder(user, n.folder_id)) n.folder_id = null;
      } else {
        const f = it as FakeFolder;
        if (!this.liveFolder(user, f.parent_id)) f.parent_id = null;
      }
      this.bump(it);
      this.append(user, entity, "upsert", it);
    }
    return { status: 200, body: { [entity]: this.show(it), superseded: false } };
  }

  private purgeItem(user: string, entity: "note" | "folder", id: string): FakeReply {
    const it = this.own(user, this.item(entity, id));
    if ("status" in it) return it;
    it.purged = true;
    it.deleted_at ??= this.now();
    this.bump(it);
    this.bodies.delete(id);
    this.append(user, entity, "purged", it);
    return { status: 204 };
  }

  private appendBody(user: string, id: string, r: FakeRequest): FakeReply {
    const n = this.own(user, this.notes.get(id));
    if ("status" in n) return n;
    if (n.deleted_at !== null) return errorReply(409, "note_deleted");
    const list = this.bodies.get(id) ?? [];
    list.push(base64ToBytes((r.body as { update: string }).update));
    this.bodies.set(id, list);
    this.bump(n);
    this.append(user, "note", "upsert", n);
    return { status: 200, body: { head: list.length } };
  }

  private doc(user: string, id: string): FakeReply {
    const n = this.own(user, this.notes.get(id));
    if ("status" in n) return n;
    if (n.deleted_at !== null) return errorReply(409, "note_deleted");
    const list = this.bodies.get(id) ?? [];
    return {
      status: 200,
      body: { snapshot: null, updates: list.map(bytesToBase64), head: list.length },
    };
  }

  private changes(user: string, r: FakeRequest): FakeReply {
    const cursor = Number(r.query.get("cursor") ?? 0);
    const limit = Number(r.query.get("limit") ?? 50);
    const rows = this.log.filter((c) => c.owner === user && c.seq > cursor);
    const page = rows.slice(0, limit);
    return {
      status: 200,
      body: {
        changes: page.map((c) => {
          const it = this.item(c.entity, c.id)!;
          const live = !it.purged && it.deleted_at === null;
          const binned = !it.purged && it.deleted_at !== null;
          const embed =
            (c.kind === "upsert" && live) || (c.kind === "tombstone" && binned)
              ? this.show(it)
              : null;
          return c.entity === "note"
            ? {
                seq: c.seq,
                entity: "note",
                kind: c.kind,
                note_id: c.id,
                version: c.version,
                note: embed,
              }
            : {
                seq: c.seq,
                entity: "folder",
                kind: c.kind,
                folder_id: c.id,
                version: c.version,
                folder: embed,
              };
        }),
        next_cursor: page.at(-1)?.seq ?? cursor,
        has_more: rows.length > page.length,
      },
    };
  }

  private bump(it: Item): void {
    it.version++;
    it.updated_at = this.now();
  }

  /** The item as the API shows it. */
  show(it: FakeNote | FakeFolder): Record<string, unknown> {
    const out: Record<string, unknown> = { ...it };
    if ("title" in it) {
      // Notes carry their owner and the caller's access (this fake server has no shares).
      out.owner_id = it.owner;
      out.access = "owner";
    }
    delete out.owner;
    delete out.purged;
    return out;
  }

  /** Server-side edits (another device), straight into the data. */
  editNote(id: string, change: Partial<Pick<FakeNote, "title" | "tags" | "folder_id">>): void {
    const n = this.notes.get(id)!;
    Object.assign(n, change);
    this.bump(n);
    this.append(n.owner, "note", "upsert", n);
  }

  liveNotes(user = this.fixedUser): FakeNote[] {
    return [...this.notes.values()].filter(
      (n) => n.owner === user && !n.purged && n.deleted_at === null,
    );
  }
}

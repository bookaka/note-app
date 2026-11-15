import { describe, expect, it } from "vitest";
import type { OutboxRow } from "../store/outbox";
import { toRequest } from "./requests";

const NOTE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FOLDER = "f0000000-0000-4000-8000-00000000000a";
const TOP = "f0000000-0000-4000-8000-00000000000b";

function row(
  entity: "note" | "folder",
  op: OutboxRow["op"],
  payload: Record<string, unknown> = {},
): OutboxRow {
  const id = entity === "note" ? NOTE : FOLDER;
  return {
    id: 1,
    entity,
    entityId: id,
    op,
    payload,
    idempotencyKey: `k-${op}`,
    createdAt: 1,
    attemptedAt: null,
  };
}

describe("toRequest", () => {
  it("maps note rows", () => {
    expect(
      toRequest(row("note", "create", { id: NOTE, title: "T", tags: ["a"], folderId: FOLDER }), {
        version: 0,
      }),
    ).toEqual({
      method: "POST",
      path: "/v1/notes",
      body: { id: NOTE, title: "T", tags: ["a"], folder_id: FOLDER },
      idempotencyKey: "k-create",
    });
    expect(toRequest(row("note", "update", { title: "T2", tags: [] }), { version: 4 })).toEqual({
      method: "PATCH",
      path: `/v1/notes/${NOTE}`,
      body: { base_version: 4, title: "T2", tags: [] },
      idempotencyKey: "k-update",
    });
    expect(toRequest(row("note", "move", { folderId: null }), { version: 5 })?.body).toEqual({
      base_version: 5,
      folder_id: null,
    });
    expect(toRequest(row("note", "delete"), { version: 5 })).toEqual({
      method: "DELETE",
      path: `/v1/notes/${NOTE}`,
      idempotencyKey: "k-delete",
    });
    expect(toRequest(row("note", "delete", { deletedWith: TOP }), { version: 5 })?.path).toBe(
      `/v1/notes/${NOTE}?deleted_with=${TOP}`,
    );
    expect(toRequest(row("note", "restore"), { version: 5 })).toEqual({
      method: "POST",
      path: `/v1/notes/${NOTE}/restore`,
      idempotencyKey: "k-restore",
    });
    expect(toRequest(row("note", "purge"), { version: 5 })).toEqual({
      method: "DELETE",
      path: `/v1/notes/${NOTE}/permanent`,
      idempotencyKey: "k-purge",
    });
  });

  it("maps folder rows", () => {
    expect(
      toRequest(row("folder", "create", { id: FOLDER, name: "Work", parentId: TOP }), {
        version: 0,
      })?.body,
    ).toEqual({
      id: FOLDER,
      name: "Work",
      parent_id: TOP,
    });
    expect(
      toRequest(row("folder", "create", { id: FOLDER, name: "Work", parentId: null }), {
        version: 0,
      })?.path,
    ).toBe("/v1/folders");
    expect(toRequest(row("folder", "update", { name: "W2" }), { version: 2 })).toEqual({
      method: "PATCH",
      path: `/v1/folders/${FOLDER}`,
      body: { base_version: 2, name: "W2" },
      idempotencyKey: "k-update",
    });
    expect(toRequest(row("folder", "move", { parentId: null }), { version: 3 })?.body).toEqual({
      base_version: 3,
      parent_id: null,
    });
    expect(toRequest(row("folder", "delete", { deletedWith: FOLDER }), { version: 3 })).toEqual({
      method: "DELETE",
      path: `/v1/folders/${FOLDER}?deleted_with=${FOLDER}`,
      idempotencyKey: "k-delete",
    });
    expect(toRequest(row("folder", "restore"), { version: 3 })?.path).toBe(
      `/v1/folders/${FOLDER}/restore`,
    );
    expect(toRequest(row("folder", "purge"), { version: 3 })).toMatchObject({
      method: "DELETE",
      path: `/v1/folders/${FOLDER}/permanent`,
    });
  });

  it("sends nothing for an empty patch or a create without its id", () => {
    expect(toRequest(row("note", "update", {}), { version: 1 })).toBeNull();
    expect(toRequest(row("folder", "create", { name: "x" }), { version: 0 })).toBeNull();
  });
});

describe("idempotency keys", () => {
  it("are at most 64 URL-safe characters; an older, longer key is shortened the same way every time", () => {
    const long = `create-${NOTE}-${"c".repeat(8)}-cccc-4ccc-8ccc-cccccccccccc`;
    const r = { ...row("note", "create", { id: NOTE }), idempotencyKey: long };
    const a = toRequest(r, { version: 0 })!.idempotencyKey;
    const b = toRequest(r, { version: 0 })!.idempotencyKey;
    expect(a).toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(toRequest(row("note", "purge"), { version: 1 })!.idempotencyKey).toBe("k-purge");
  });
});

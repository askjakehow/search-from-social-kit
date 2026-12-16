import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FolderSource, InstagramSource, persistItems } from "../src/ingest/index.js";
import { ROOT } from "../src/config/index.js";
import { parseCaptions } from "../src/media/index.js";
import { freshDb, tmpDir } from "./helpers.js";
afterEach(() => vi.unstubAllGlobals());
describe("ingestion", () => {
  it("pairs caption/transcript sidecars once per fictional post with no video", async () => {
    const posts = await new FolderSource(join(ROOT, "examples/sample-posts")).list();
    expect(posts).toHaveLength(4); expect(posts.every(p => p.transcript?.includes("fictional sample data"))).toBe(true);
    expect(posts.every(p => p.mediaPath === undefined)).toBe(true);
    const { db } = freshDb();
    try { expect(persistItems(db, "example", posts).inserted).toHaveLength(4); expect(persistItems(db, "example", posts).duplicates).toBe(4); } finally { db.close(); }
  });
  it("handles plain caption-only posts and standalone transcripts", async () => {
    const dir = tmpDir(); writeFileSync(join(dir, "caption.caption.txt"), "Fictional sample coffee caption only."); writeFileSync(join(dir, "speech.txt"), "Fictional sample coffee transcript only.");
    const posts = await new FolderSource(dir).list(); expect(posts).toHaveLength(2);
    expect(posts.some(p => !!p.caption && !p.transcript)).toBe(true); expect(posts.some(p => !!p.transcript)).toBe(true);
  });
  it("reads an unzipped Instagram export and resolves media relative to its root", async () => {
    const dir = tmpDir(); mkdirSync(join(dir, "media")); writeFileSync(join(dir, "media/post.mp4"), "Fictional sample placeholder");
    writeFileSync(join(dir, "media/post.vtt"), "WEBVTT\n\nNOTE Fictional sample data\n\n00:00.000 --> 00:01.000\nFictional coffee transcript.");
    writeFileSync(join(dir, "posts_1.json"), JSON.stringify([{ title: "Fictional sample coffee post", creation_timestamp: 1767225600, media: [{ uri: "media/post.mp4" }] }]));
    const posts = await new FolderSource(dir).list(); expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ caption: "Fictional sample coffee post", mediaPath: join(dir, "media/post.mp4"), transcript: "Fictional coffee transcript." });
  });
  it("rejects traversal in export media paths", async () => {
    const dir = tmpDir(); writeFileSync(join(dir, "posts.json"), JSON.stringify([{ title: "Fictional sample", media: [{ uri: "../private.mp4" }] }]));
    await expect(new FolderSource(dir).list()).rejects.toThrow(/escapes/);
  });
  it("parses caption timing and repeated subtitle lines", () => {
    expect(parseCaptions("WEBVTT\n\n00:00.000 --> 00:01.000\nFictional sample\nFictional sample\n\n00:01.000 --> 00:02.000\ncoffee notes")).toBe("Fictional sample coffee notes");
  });
  it("paginates owned Instagram videos and keeps the token out of URLs", async () => {
    const f = vi.fn(async (url: string | URL) => new Response(JSON.stringify(f.mock.calls.length === 1 ? { data: [{ id: "fictional-one", media_type: "VIDEO", caption: "Fictional sample" }], paging: { next: "https://graph.instagram.com/next?access_token=your-token-here" } } : { data: [{ id: "fictional-two", media_type: "VIDEO" }, { id: "fictional-image", media_type: "IMAGE" }] })));
    expect(await new InstagramSource("fictional-user", "your-token-here", f as typeof fetch).list()).toHaveLength(2);
    for (const [url] of f.mock.calls) expect(String(url)).not.toContain("your-token-here");
  });
  it("refuses off-host pagination and redacts provider errors", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ data: [], paging: { next: "https://example.invalid/steal" } })));
    await expect(new InstagramSource("fictional", "your-token-here", f as typeof fetch).list()).rejects.toThrow(/pagination host/);
    const error = async () => new Response("your-token-here", { status: 401 });
    await expect(new InstagramSource("fictional", "your-token-here", error as typeof fetch).list()).rejects.toThrow(/HTTP 401/);
  });
});

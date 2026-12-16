import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "../src/db/index.js";
import { setClock } from "../src/util/index.js";
export const NOW = new Date("2026-12-16T12:00:00.000Z");
export function pinClock() { setClock(() => NOW); }
export function tmpDir(prefix = "test-") { const root = join(tmpdir(), "sfs-kit-tests"); mkdirSync(root, { recursive: true }); return mkdtempSync(join(root, prefix)); }
export function freshDb() { const dir = tmpDir("db-"); return { db: openDb(":memory:"), dir }; }

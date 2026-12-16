import type { Client } from "../config/index.js";
import { env } from "../config/index.js";

/** The words a run report and the activity log use when site changes wait for open PRs to clear. */
export const HELD_REASON = "open-PR cap reached";

/** Thrown before any work when opening one more site PR would go over `prCap`. Nothing is pushed. */
export class OpenPrCapReached extends Error {
  constructor(readonly open: number, readonly cap: number) {
    super(`held: ${HELD_REASON} (${open} open Search From Social PR${open === 1 ? "" : "s"} on the site, cap ${cap})`);
  }
}

type Fetch = typeof fetch;

/** Branches of open PRs Search From Social opened on a site repo (every engine branch starts with `sfs/`). */
export async function openSfsPrBranches(repo: string, token: string, fetchImpl: Fetch = fetch): Promise<string[]> {
  const headers = { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" };
  const out: string[] = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/pulls?state=open&per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`GitHub GET /pulls ${res.status}: request failed`);
    const prs = (await res.json()) as { head?: { ref?: string; repo?: { full_name?: string } | null } }[];
    for (const p of prs) {
      const ref = p.head?.ref ?? "";
      const from = p.head?.repo?.full_name;
      if (ref.startsWith("sfs/") && (!from || from.toLowerCase() === repo.toLowerCase())) out.push(ref);
    }
    if (prs.length < 100) return out;
  }
  throw new Error("Too many open PRs to safely check the cap");
}

/**
 * Caps how many PRs the engine keeps open on one client's site (`prCap`, default 2;
 * null turns the cap off). Asked once per run and then counted locally as PRs open, so a run that
 * starts at the cap opens nothing, and one that starts below it stops when it gets there.
 * Existing open proposals are reused, preserving their branches. Held articles and their clips
 * wait for a later run.
 */
export class OpenPrGate {
  private branches: Promise<Set<string>> | null = null;
  constructor(readonly cap: number | null, private list: () => Promise<string[]>) {}

  static forClient(client: Client, fetchImpl?: Fetch): OpenPrGate {
    const p = client.config;
    return new OpenPrGate(p.publisher === "pull_request" ? p.prCap : null, async () => {
      const token = env("SFS_GITHUB_TOKEN") ?? env("GITHUB_TOKEN");
      if (!token || !p.repo) throw new Error("pull_request mode needs GITHUB_TOKEN and repo");
      return openSfsPrBranches(p.repo, token, fetchImpl ?? fetch);
    });
  }

  private open() {
    this.branches ??= this.list().then((b) => new Set(b)).catch((e) => { this.branches = null; throw e; });
    return this.branches;
  }

  /** How many engine PRs are open now, and whether one more would go over the cap. */
  async status(): Promise<{ open: number; cap: number | null; reached: boolean }> {
    if (this.cap == null) return { open: 0, cap: null, reached: false };
    const open = (await this.open()).size;
    return { open, cap: this.cap, reached: open >= this.cap };
  }

  /** Throws OpenPrCapReached when a PR for `branch` would be one too many. Call before doing the work. */
  async check(branch: string): Promise<void> {
    if (this.cap == null) return;
    const open = await this.open();
    if (open.has(branch)) return;
    if (open.size >= this.cap) throw new OpenPrCapReached(open.size, this.cap);
  }

  /** Records a PR this run opened, so the next check counts it. */
  async opened(branch: string): Promise<void> {
    if (this.cap == null || !this.branches) return;
    (await this.branches).add(branch);
  }
}

// Reads a GitLab project's files and history straight from the browser (GitLab's API allows
// cross-origin requests). The token is sent only to the GitLab server the user entered.

export interface GitLabConn {
  /** Origin of the GitLab server, e.g. https://gitlab.example.org */
  base: string;
  /** Project path, e.g. group/subgroup/project */
  path: string;
  /** Personal access token with read_api; empty for public projects. */
  token: string;
}

export interface Project {
  id: number;
  name: string;
  path_with_namespace: string;
  default_branch: string;
  web_url: string;
}

export interface Commit {
  id: string;
  short_id: string;
  title: string;
  committed_date: string;
  author_name: string;
}

export class GitLabError extends Error {}

/** Accepts a project's web URL (also with /-/tree/... or .git) or its SSH clone URL. */
export function parseProjectUrl(input: string): { base: string; path: string } | null {
  const s = input.trim();
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(s);
  if (ssh) return { base: `https://${ssh[1]}`, path: ssh[2] };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) return null;
  const path = url.pathname
    .split("/-/")[0]
    .replace(/\.git$/, "")
    .replace(/^\/+|\/+$/g, "");
  if (!path.includes("/")) return null;
  return { base: url.origin, path };
}

/** Page in GitLab where a read_api token can be created, with the form filled in. */
export function tokenPageUrl(base: string): string {
  return `${base}/-/user_settings/personal_access_tokens?name=Paperate&scopes=read_api`;
}

const enc = encodeURIComponent;

export class GitLab {
  readonly conn: GitLabConn;
  private readonly root: string;

  constructor(conn: GitLabConn) {
    this.conn = conn;
    this.root = `${conn.base}/api/v4/projects/${enc(conn.path)}`;
  }

  private async get(url: string): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: this.conn.token ? { "PRIVATE-TOKEN": this.conn.token } : {},
        cache: "no-store",
      });
    } catch {
      throw new GitLabError(
        `Could not reach ${new URL(this.conn.base).host}. If it is only reachable from the university network, connect to the VPN.`,
      );
    }
    if (res.ok) return res;
    if (res.status === 401) {
      throw new GitLabError(this.conn.token
        ? "GitLab rejected the token: it may have expired or lack the read_api scope."
        : "This project needs a token.");
    }
    if (res.status === 404) throw new GitLabError("Not found, or the token has no access to this project.");
    if (res.status === 429) throw new GitLabError("GitLab is rate-limiting requests; try again in a minute.");
    throw new GitLabError(`GitLab answered ${res.status} ${res.statusText}.`);
  }

  private async json<T>(url: string): Promise<T> {
    return (await (await this.get(url)).json()) as T;
  }

  /** All pages of a list endpoint, up to `max` entries. */
  private async paged<T>(url: string, max = 2000): Promise<T[]> {
    const out: T[] = [];
    let page = "1";
    while (page && out.length < max) {
      const res = await this.get(`${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      out.push(...((await res.json()) as T[]));
      page = res.headers.get("X-Next-Page") ?? "";
    }
    return out;
  }

  project(): Promise<Project> {
    return this.json<Project>(this.root);
  }

  async branches(): Promise<string[]> {
    const list = await this.paged<{ name: string }>(`${this.root}/repository/branches`, 500);
    return list.map((b) => b.name);
  }

  /** Commits on `ref` that changed `file`, newest first. */
  commitsTouching(file: string, ref: string): Promise<Commit[]> {
    return this.paged<Commit>(`${this.root}/repository/commits?ref_name=${enc(ref)}&path=${enc(file)}`, 500);
  }

  /** Paths of all files at `ref`. */
  async files(ref: string): Promise<string[]> {
    const list = await this.paged<{ path: string; type: string }>(`${this.root}/repository/tree?recursive=true&ref=${enc(ref)}`, 5000);
    return list.filter((e) => e.type === "blob").map((e) => e.path);
  }

  async raw(file: string, ref: string): Promise<Uint8Array> {
    const res = await this.get(`${this.root}/repository/files/${enc(file)}/raw?ref=${enc(ref)}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

// ---------------------------------------------------------------- settings

const PROJECT_KEY = "paperate:gitlab:project";
const TOKEN_KEY = "paperate:gitlab:token";

/** The saved connection. The token is in sessionStorage unless the user chose to remember it. */
export function loadConn(): { url: string; token: string; remember: boolean } {
  const remembered = localStorage.getItem(TOKEN_KEY);
  const session = sessionStorage.getItem(TOKEN_KEY);
  return {
    url: localStorage.getItem(PROJECT_KEY) ?? "",
    token: remembered ?? session ?? "",
    // Remembered by default; only a token kept for this tab alone means "do not remember".
    remember: remembered !== null || session === null,
  };
}

export function saveConn(url: string, token: string, remember: boolean) {
  localStorage.setItem(PROJECT_KEY, url);
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
  if (token) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
}

export function forgetToken() {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
}

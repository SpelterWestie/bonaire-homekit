/**
 * Opens issues in one private GitHub repository for the app's problem reports (ADR-022). Only used
 * when the config names a repository. It refuses a public one: a report shows when someone used
 * the app and what they changed.
 */
export interface Issue {
  number: number;
  url: string;
}

export interface GitHubOptions {
  /** owner/name */
  repo: string;
  /** A fine-grained token for that repository only, with Issues: read and write. */
  token: string;
  /** For tests. */
  api?: string;
}

export class GitHubError extends Error {
  override name = 'GitHubError';
}

export class GitHubIssues {
  readonly repo: string;
  /** What stands in the way of posting, in words for the log and ops/bridge-status.mjs. */
  problem: string | undefined = 'not checked yet';

  constructor(private readonly options: GitHubOptions) {
    this.repo = options.repo;
  }

  /** Whether issues can go there: the token works, and the repository is private. */
  async ready(): Promise<boolean> {
    this.problem = await this.check();
    return this.problem === undefined;
  }

  async open(title: string, body: string): Promise<Issue> {
    return issueFrom(await this.call('POST', '/issues', { title, body }));
  }

  /** Adds to an issue, or returns undefined when it has been closed, moved or deleted. */
  async comment(number: number, body: string): Promise<Issue | undefined> {
    let issue: Record<string, unknown>;
    try {
      issue = await this.call('GET', `/issues/${number}`);
    } catch (err) {
      if (err instanceof GitHubError) return undefined;
      throw err;
    }
    if (issue.state !== 'open') return undefined;
    await this.call('POST', `/issues/${number}/comments`, { body });
    return issueFrom(issue);
  }

  private async check(): Promise<string | undefined> {
    let repo: Record<string, unknown>;
    try {
      repo = await this.call('GET', '');
    } catch (err) {
      return (err as Error).message;
    }
    if (repo.private !== true) return `${this.repo} is public, so reports aren't posted there`;
    if (repo.has_issues === false) return `issues are turned off in ${this.repo}`;
    return undefined;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(
        `${this.options.api ?? 'https://api.github.com'}/repos/${this.repo}${path}`,
        {
          method,
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${this.options.token}`,
            'user-agent': 'homebridge-bonaire-local',
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          signal: AbortSignal.timeout(20_000),
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
    } catch {
      throw new Error("couldn't reach GitHub");
    }
    if (res.ok) return (await res.json()) as Record<string, unknown>;
    await res.body?.cancel();
    if (res.status === 401)
      throw new GitHubError('GitHub refused the token (HTTP 401): it may have expired');
    if (res.status === 403 || res.status === 404 || res.status === 410)
      throw new GitHubError(
        `GitHub won't let this token use ${this.repo} (HTTP ${res.status}): check the name, and that the token covers it with Issues: read and write`,
      );
    throw new Error(`GitHub answered HTTP ${res.status}`);
  }
}

function issueFrom(data: Record<string, unknown>): Issue {
  if (typeof data.number !== 'number' || typeof data.html_url !== 'string')
    throw new Error("GitHub's answer has no issue in it");
  return { number: data.number, url: data.html_url };
}

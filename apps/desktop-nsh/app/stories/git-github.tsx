/**
 * Standalone story for the Git pane's GitHub view (`GitHubView`), on a stubbed client. The detail
 * requests wait for the story's buttons: Release answers every waiting request newest first (so
 * an older answer lands last), Fail rejects them, and the readout counts them. `params.narrow`
 * gives the phone's one-column page, `params.remote` a view on a remote link (one request at a
 * time), and `params.instant` answers details at once. Issue #487's text shows a picture on
 * GitHub, which the stub answers with a checkerboard, and one on another host, which it refuses
 * as the runtime does; `images` counts the pictures asked for. `params.dir` instead
 * makes a project session for that folder on the runtime the story runs on and shows its real
 * GitHub view, with nothing stubbed.
 */
import type {
  GitHubIssueDetail,
  GitHubIssueSummary,
  GitHubPrDetail,
  GitHubPrSummary,
  GitHubRelatedResponse,
  GitHubRepoStatus,
} from "@real-bot/protocol";
import { cleanup, effect, host, signal, Text, untracked, View } from "nsh";
import { runtime } from "../src/runtime";
import { GitHubView } from "../src/ui/git/GitHubView";

const AT = "2026-11-29T08:00:00.000Z";

const STATUS: GitHubRepoStatus = {
  state: "ok",
  host: "github.com",
  owner: "story",
  repo: "repo",
  upstream_owner: null,
  upstream_repo: null,
  current_branch: "main",
  remote_url: "https://github.com/story/repo.git",
  login: "story",
  error: null,
  checked_at: AT,
};

const issue = (number: number, title: string): GitHubIssueSummary => ({
  number,
  title,
  state: "OPEN",
  url: `https://github.com/story/repo/issues/${number}`,
  author: `author${number}`,
  labels: [],
  assignees: [],
  updated_at: AT,
  source: "list",
});

const pr = (number: number, title: string): GitHubPrSummary => ({
  number,
  title,
  state: "OPEN",
  is_draft: false,
  url: `https://github.com/story/repo/pull/${number}`,
  author: `author${number}`,
  head_ref: `feat/${number}`,
  base_ref: "main",
  review_decision: null,
  updated_at: AT,
  additions: 3,
  deletions: 1,
  changed_files: 1,
  checks: null,
  source: "list",
});

const ISSUES = [
  issue(339, "Handle navbar item click dynamically"),
  issue(334, "More examples needed"),
  issue(310, "Code Block Component"),
  issue(487, "On this page highlights one anchor"),
];
const PRS = [pr(486, "Version Packages")];
const CLOSING = issue(12, "Closing issue of this branch");

/** A GitHub upload as an issue's text writes it, and a picture on another host. */
const PICTURE = "https://github.com/user-attachments/assets/57c7f0ca-03fb-43f2-8883-93192c8e13a0";
const ELSEWHERE = "https://example.com/elsewhere.png";
/** A 64×36 checkerboard, what the stubbed runtime answers for a picture on GitHub. */
const CHECKERBOARD =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAkCAIAAAC2bqvFAAAAUklEQVR42u3WMQ0AIAwEwPrCHTZxgABGgoGy03BJxx9603+MudNrfaX3Wj4AAACKA6o8essDAABUB+gBAAAAW0iRAQDYQnoAAADAFlJkAABfAg4BDhQtDJEEOgAAAABJRU5ErkJggg==";

const body = (number: number) =>
  number === 487
    ? `Under this scenario, only the first title gets highlighted. See the screenshot.\n\n` +
      `<img width="1682" height="1506" alt="image" src="${PICTURE}" />\n\n` +
      `### Reproduction\n\nUse a small page with more than one anchor.\n\n![a chart](${ELSEWHERE})\n\nAfter the pictures.\n`
    : `Body of #${number}.\n\n\`\`\`\nBuild failed with 1 error:\n  at minifyCSS (node.js:32172:59)\n\`\`\`\n`;

const issueDetail = (s: GitHubIssueSummary): GitHubIssueDetail => ({
  ...s,
  body: body(s.number),
  comments: [{ author: "reviewer", body: `Comment on #${s.number}`, created_at: AT, url: null }],
  comments_truncated: false,
});

const prDetail = (s: GitHubPrSummary): GitHubPrDetail => ({
  ...s,
  body: body(s.number),
  labels: [],
  closing_issues: [],
  comments: [],
  comments_truncated: false,
});

type Waiting = { resolve: () => void; reject: (err: Error) => void };

export default function GitHubStory() {
  const params = host.params as { narrow?: boolean; remote?: boolean; instant?: boolean; dir?: string };
  const narrow = params.narrow === true;
  const ready = signal(false);
  const sessionId = signal("story-git-github");
  const waiting: Waiting[] = [];
  const pending = signal(0);
  const calls = signal(0);
  const images = signal(0);

  const answer = <T,>(make: () => T, signal?: AbortSignal): Promise<T> => {
    calls.set(calls() + 1);
    if (params.instant === true) return Promise.resolve(make());
    return new Promise<T>((resolve, reject) => {
      const entry: Waiting = {
        resolve: () => resolve(make()),
        reject: (err) => reject(err),
      };
      waiting.push(entry);
      pending.set(waiting.length);
      signal?.addEventListener("abort", () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) waiting.splice(at, 1);
        pending.set(waiting.length);
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  };

  effect(() => {
    void runtime.connection;
    const client = runtime.client;
    if (!client) return;
    if (params.dir) {
      const dir = params.dir;
      untracked(() => {
        void client.createProjectSession({ dir }).then((session) => {
          sessionId.set(session.id);
          ready.set(true);
        });
      });
      return;
    }
    const orig = {
      githubRelated: client.githubRelated.bind(client),
      githubIssues: client.githubIssues.bind(client),
      githubPulls: client.githubPulls.bind(client),
      githubIssueDetail: client.githubIssueDetail.bind(client),
      githubPrDetail: client.githubPrDetail.bind(client),
      githubImage: client.githubImage.bind(client),
    };
    // The runtime reads pictures from GitHub's hosts only; any other it refuses.
    client.githubImage = async (_sid, url) => {
      images.set(images() + 1);
      if (url !== PICTURE) throw new Error("url is not on GitHub");
      return new Blob([Uint8Array.from(atob(CHECKERBOARD), (c) => c.charCodeAt(0))], { type: "image/png" });
    };
    client.githubRelated = async (): Promise<GitHubRelatedResponse> => ({
      status: STATUS,
      branch_pr: null,
      closing_issues: [{ ...CLOSING, source: "closing" }],
      referenced_issues: [],
      referenced_prs: [],
      stale: false,
      fetched_at: AT,
      error: null,
    });
    client.githubIssues = async () => ({ items: ISSUES, filter: "open", stale: false, fetched_at: AT, error: null });
    client.githubPulls = async () => ({ items: PRS, filter: "open", stale: false, fetched_at: AT, error: null });
    client.githubIssueDetail = (_sid, number, _opts, signal) => {
      const s = [...ISSUES, CLOSING].find((i) => i.number === number) ?? issue(number, `Issue ${number}`);
      return answer(() => issueDetail(s), signal);
    };
    client.githubPrDetail = (_sid, number, _opts, signal) => {
      const s = PRS.find((p) => p.number === number) ?? pr(number, `PR ${number}`);
      return answer(() => prDetail(s), signal);
    };
    untracked(() => ready.set(true));
    cleanup(() => Object.assign(client, orig));
  });

  const release = () => {
    const all = waiting.splice(0).reverse();
    pending.set(0);
    for (const w of all) w.resolve();
  };
  const fail = () => {
    const all = waiting.splice(0);
    pending.set(0);
    for (const w of all) w.reject(new Error("gh exited with code 1"));
  };

  const button = (id: string, label: string, onPress: () => void) => (
    <View
      role="button"
      testID={id}
      onPress={onPress}
      class="cursor-pointer select-none h-[24px] px-[10px] rounded-(--radius-sm) border border-line items-center justify-center hover:bg-row-hover"
    >
      <Text class="text-[11px] text-ink">{label}</Text>
    </View>
  );

  return (
    <View class="flex-1 min-h-0 bg-pane">
      <View class="flex-row items-center gap-[8px] px-[8px] py-[4px] border-b border-line shrink-0">
        {button("gh-story-release", "Release", release)}
        {button("gh-story-fail", "Fail", fail)}
        <Text testID="gh-story-pending" class="text-[11px] text-ink-muted">
          {`pending ${pending()} calls ${calls()}`}
        </Text>
        <Text testID="gh-story-images" class="text-[11px] text-ink-muted">
          {`images ${images()}`}
        </Text>
      </View>
      <If when={ready()}>
        <GitHubView
          sessionId={sessionId()}
          projectDir={params.dir ?? "/tmp/deskfolk-story-github"}
          repo={null}
          worktree={null}
          host={narrow ? "page" : "pane"}
          narrow={narrow}
          isRemote={params.remote === true}
          reloadToken={0}
          forceRefreshToken={0}
        />
      </If>
    </View>
  );
}

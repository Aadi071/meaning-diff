import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import { cli, commit, git, readText, repo, temporaryFolder, write } from "./fixture.js";

const servers: Server[] = [];
afterAll(() => servers.forEach((server) => server.close()));

interface Comment {
  id: number;
  body: string;
  user: { type: string };
  author_association: string;
}

/** The part of GitHub's API that is used. A fork gets a token that can read but not write. */
async function github({ fork = false, comments = [] as Comment[], author = { type: "Bot", association: "NONE" } } = {}) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    let data = "";
    request.on("data", (chunk) => (data += chunk));
    request.on("end", () => {
      const { method, url = "" } = request;
      requests.push(`${method} ${url.split("?")[0]}`);
      const reply = (status: number, body: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      };
      if (method === "GET") return reply(200, comments);
      if (fork) return reply(403, { message: "Resource not accessible by integration" });
      const { body } = JSON.parse(data) as { body: string };
      if (method === "POST") {
        comments.push({ id: comments.length + 1, body, user: { type: author.type }, author_association: author.association });
        return reply(201, comments.at(-1));
      }
      const comment = comments.find(({ id }) => url.endsWith(`/comments/${id}`))!;
      comment.body = body;
      return reply(200, comment);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, comments, requests };
}

const zip = (more: string): { "zip.js": string } => ({ "zip.js": `export const ZIP = /^\\d{5}${more}$/;\n` });

function pullRequest() {
  const dir = repo(zip(""), zip("-?"));
  const events = temporaryFolder();
  const push = async (url: string, more: NodeJS.ProcessEnv = {}, base = git(dir, "rev-parse", "main")) => {
    const shas = { base: { sha: base }, head: { sha: git(dir, "rev-parse", "HEAD") } };
    write(events, { "event.json": JSON.stringify({ pull_request: { number: 7, ...shas } }), "summary.md": "" });
    const result = await cli(["--format", "github"], dir, {
      GITHUB_API_URL: url,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_EVENT_PATH: path.join(events, "event.json"),
      GITHUB_REPOSITORY: "me/app",
      GITHUB_STEP_SUMMARY: path.join(events, "summary.md"),
      GITHUB_TOKEN: "token",
      ...more,
    });
    return { ...result, summary: readText(path.join(events, "summary.md")) };
  };
  return { dir, push };
}

test.for([
  ["the job's own token", { type: "Bot", association: "NONE" }],
  ["a personal token", { type: "User", association: "MEMBER" }],
] as const)("F11: three pushes with %s leave one comment, which is up to date", async ([, author]) => {
  const outsider = { id: 99, body: "<!-- meaning-diff -->\nnot yours", user: { type: "User" }, author_association: "NONE" };
  const { url, comments } = await github({ comments: [outsider], author });
  const { dir, push } = pullRequest();
  expect((await push(url)).code).toBe(0);
  expect(comments).toHaveLength(2);
  expect(comments[1]!.body).toContain('- Now matches: `"12345-"`');

  write(dir, zip("x?"));
  commit(dir, "second");
  await push(url);
  expect(comments[1]!.body).toContain('- Now matches: `"12345x"`');
  write(dir, zip(""));
  commit(dir, "third: undo");
  await push(url);
  expect(comments).toHaveLength(2);
  expect(comments[1]!.body).toContain("No changed regex or schedule found.");
  expect(comments[0]!.body).toBe(outsider.body);
});

test("F11: a pull request from a fork still shows the result in the job summary", async () => {
  const { url, comments, requests } = await github({ fork: true });
  const { code, stdout, summary } = await pullRequest().push(url);
  expect(code).toBe(0);
  expect(requests).toContain("POST /repos/me/app/issues/7/comments");
  expect(comments).toEqual([]);
  expect(summary).toContain('- Now matches: `"12345-"`');
  expect(stdout).toContain("this job may not write comments");
});

test("no comment is made when there is nothing to compare, or without a token", async () => {
  const { url, comments, requests } = await github();
  const { dir, push } = pullRequest();
  expect((await push(url, { GITHUB_TOKEN: "" })).summary).toContain("Now matches");
  expect(requests).toEqual([]);
  write(dir, { "zip.js": `${zip("")["zip.js"]}export const NEW = /new/;\n` });
  commit(dir, "only an added regex");
  expect((await push(url)).summary).toContain("Nothing to compare: 1 added.");
  expect(comments).toEqual([]);
});

test("a check that cannot finish corrects the older comment", async () => {
  const { url, comments } = await github();
  const { push } = pullRequest();
  await push(url);
  const { code, summary } = await push(url, {}, "0".repeat(40));
  expect(code).toBe(2);
  expect(summary).toContain("could not finish");
  expect(comments).toHaveLength(1);
  expect(comments[0]!.body).toContain("could not finish");
});

test("pull_request_target is refused", async () => {
  const { url, requests } = await github();
  const { code, stderr } = await pullRequest().push(url, { GITHUB_EVENT_NAME: "pull_request_target" });
  expect(code).toBe(2);
  expect(stderr).toContain('Use the "pull_request" trigger');
  expect(requests).toEqual([]);
});

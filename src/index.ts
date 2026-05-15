import { Worker } from "@notionhq/workers";
import { j } from "@notionhq/workers/schema-builder";

const worker = new Worker();
export default worker;

worker.tool("getOpenPRCount", {
  title: "Open PR 数を取得",
  description:
    "GitHub リポジトリの現在の Open PR 数を確認したい時に使う。PdM や CS が未対応 PR の状況を Notion 上で確認するためのもの。",
  schema: j.object({
    repo: j
      .string()
      .describe("GitHub リポジトリ名（owner/repo 形式、例: komlock-lab/team-portal）"),
  }),
  hints: { readOnlyHint: true },
  execute: async ({ repo }) => {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
    };
    if (process.env.GITHUB_TOKEN) {
      headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    }
    const res = await fetch(
      `https://api.github.com/repos/${repo}/pulls?state=open&per_page=100`,
      { headers },
    );
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`GitHub API error ${res.status}: ${body}`);
    }
    const prs = (await res.json()) as Array<{ number: number; title: string }>;
    return {
      repo,
      openCount: prs.length,
      latest: prs.slice(0, 3).map((p) => ({ number: p.number, title: p.title })),
    };
  },
});

worker.webhook("onStripeEvent", {
	title: "Stripe 決済通知レシーバ",
	description: "Stripe の checkout.session.completed イベントを処理する",
	execute: async (deliveries) => {
		for (const { body } of deliveries) {
			const event = body as Record<string, unknown>;
			if (event.type !== "checkout.session.completed") continue;
			const data = event.data as Record<string, unknown>;
			const s = data.object as Record<string, unknown>;
			console.log(
				`[Payment] ${s.customer_email} paid ` +
				`${(Number(s.amount_total) / 100).toFixed(2)} ${String(s.currency).toUpperCase()} ` +
				`(session: ${s.id})`,
			);
		}
	},
});

import * as Schema from "@notionhq/workers/schema";
import * as Builder from "@notionhq/workers/builder";

const issues = worker.database("issues", {
	type: "managed",
	initialTitle: "GitHub Issues",
	primaryKeyProperty: "Issue Number",
	schema: {
		properties: {
			Title: Schema.title(),
			"Issue Number": Schema.richText(),
			URL: Schema.url(),
			Status: Schema.select([{ name: "open" }, { name: "closed" }]),
		},
	},
});

const githubApi = worker.pacer("githubApi", { allowedRequests: 10, intervalMs: 1000 });

worker.sync("githubIssuesSync", {
	database: issues,
	mode: "replace",
	schedule: "30m",
	execute: async (state: { page?: number } | undefined) => {
		const page = state?.page ?? 1;
		const headers: Record<string, string> = {
			Accept: "application/vnd.github+json",
		};
		if (process.env.GITHUB_TOKEN) {
			headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
		}
		await githubApi.wait();
		const res = await fetch(
			`https://api.github.com/repos/${process.env.GITHUB_REPO}/issues?state=open&per_page=100&page=${page}`,
			{ headers },
		);
		if (!res.ok) {
			const body = await res.text();
			throw new Error(`GitHub API error ${res.status}: ${body}`);
		}
		const items = (await res.json()) as Array<{
			number: number;
			title: string;
			html_url: string;
			state: string;
		}>;
		return {
			changes: items.map((i) => ({
				type: "upsert" as const,
				key: String(i.number),
				properties: {
					Title: Builder.title(i.title),
					"Issue Number": Builder.richText(String(i.number)),
					URL: Builder.url(i.html_url),
					Status: Builder.select(i.state),
				},
			})),
			hasMore: items.length === 100,
			nextState: items.length === 100 ? { page: page + 1 } : undefined,
		};
	},
});
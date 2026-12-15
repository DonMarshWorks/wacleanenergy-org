import { defineCollection, z } from "astro:content";
import { file, glob } from "astro/loaders";
import { claimSchema } from "./lib/comment/claims";
import { parseClaimsYaml } from "./lib/comment/claims-file";
import { settings as commentSettings } from "./comment-tool/settings";

// News posts — one Markdown file per post, flat directory. The entry id
// (filename without extension) is the public URL slug; see src/lib/news.ts.
const news = defineCollection({
  loader: glob({ pattern: "*.md", base: "./src/content/news" }),
  schema: z
    .object({
      title: z.string().min(1),
      pubDate: z.coerce.date(),
      description: z.string().min(1),
      tags: z.array(z.string()).default([]),
      draft: z.boolean().default(false),
      // Optional advocacy outcome — added to a post when a result lands,
      // often months after the filing. Renders as a status callout.
      // date is optional because older results are hard to pin down.
      outcome: z
        .object({
          status: z.enum(["win", "setback", "mixed", "pending"]),
          text: z.string().min(1),
          date: z.coerce.date().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
});

// Comment assistant claim bank — one YAML file volunteers edit. The parser
// applies every rule (schema, figures, placeholders, duplicate ids) and
// throws with plain-words messages, so a bad edit fails the build.
const claims = defineCollection({
  loader: file("src/comment-tool/claims.yaml", {
    parser: (text) =>
      parseClaimsYaml(
        text,
        commentSettings.themes.map((t) => t.id),
        { launched: commentSettings.launched },
      ) as unknown as Record<string, unknown>[],
  }),
  schema: claimSchema,
});

export const collections = { news, claims };

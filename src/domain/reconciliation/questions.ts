// Question classification and ordering for merged graph output. Server rules
// outrank everything the model asked, and the model's per-task archive or
// review prompts collapse into one grouped question.

const stopwords = new Set([
  "a",
  "an",
  "the",
  "of",
  "to",
  "for",
  "from",
  "on",
  "in",
  "by",
  "and",
  "at",
  "with",
]);

// "Restore reporting server snapshot from 18 July" and "Restore reporting
// server from 18 July snapshot" name the same task: compare token sets.
export function titleTokenSet(title: string) {
  return new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token && !stopwords.has(token)),
  );
}

export function sameTitleTokens(a: string, b: string) {
  const left = titleTokenSet(a);
  const right = titleTokenSet(b);
  return left.size === right.size && [...left].every((t) => right.has(t));
}

const archiveReview =
  /\b(archiv\w*|review\w*|cancel\w*|retire\w*|remove\w*)\b/i;

export function orderQuestions(input: {
  rule: string[];
  model: string[];
  tasks: { title: string }[];
}) {
  const groupedTitles: string[] = [];
  const rest: string[] = [];
  for (const question of input.model) {
    const titles = new Set(
      input.tasks
        .filter(({ title }) => title && question.includes(title))
        .map(({ title }) => title),
    );
    if (titles.size === 1 && archiveReview.test(question)) {
      const [title] = [...titles];
      if (!groupedTitles.includes(title)) groupedTitles.push(title);
    } else rest.push(question);
  }
  const grouped = groupedTitles.length
    ? [
        `Should these existing tasks be archived or reviewed? ${groupedTitles
          .map((title) => `“${title}”`)
          .join("; ")}`,
      ]
    : [];
  const seen = new Set<string>();
  return [...input.rule, ...grouped, ...rest].filter((question) => {
    if (seen.has(question)) return false;
    seen.add(question);
    return true;
  });
}

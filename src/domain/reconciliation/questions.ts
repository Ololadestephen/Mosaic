// Question classification and ordering for merged graph output. Server rules
// outrank everything the model asked, the model's per-task archive or review
// prompts collapse into one grouped question, and rule-B "no change was
// proposed" prompts collapse into numbered grouped questions.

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

// One trailing "s" is dropped so "kiosks" matches "kiosk"; only meaningful
// tokens stem, so "bus" or "gas" stay whole below the length floor.
const stemToken = (token: string) =>
  token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token;

export const stemmedTokenSet = (text: string) =>
  new Set([...titleTokenSet(text)].map(stemToken));

const archiveReview =
  /\b(archiv\w*|review\w*|cancel\w*|retire\w*|remove\w*)\b/i;

const noChangeQuestion =
  /^This passage may change an existing task, but no change was proposed: “(.*)”\. Which task should change\?$/;
const groupedNoChangeLead =
  "These passages may change existing tasks, but no change was proposed. Which tasks should change?";
const questionMaxLength = 1000;
const groupedPassageClip = 120;

// A question "mentions" a task when enough of the title's stemmed tokens
// appear: "Rebuild reporting server VM from scratch" matches "the
// reporting-server rebuild" (3/5) while a 2/10 overlap does not.
function matchingTitles(question: string, tasks: { title: string }[]) {
  const questionTokens = stemmedTokenSet(question);
  return tasks
    .filter(({ title }) => {
      const titleTokens = stemmedTokenSet(title);
      if (!titleTokens.size) return false;
      const overlap = [...titleTokens].filter((token) =>
        questionTokens.has(token),
      ).length;
      return overlap >= 2 && overlap / titleTokens.size >= 0.6;
    })
    .map(({ title }) => title);
}

// Every grouped question stays under the contract's 1000-character limit;
// numbering continues across groups when the passages do not fit in one.
function packNoChange(passages: string[]) {
  const groups: string[] = [];
  let entries: string[] = [];
  let number = 0;
  const flush = () => {
    if (entries.length)
      groups.push(`${groupedNoChangeLead} ${entries.join("; ")}`);
    entries = [];
  };
  for (const passage of passages) {
    number += 1;
    const entry = `${number}) “${passage.trim().slice(0, groupedPassageClip)}”`;
    const candidate = `${groupedNoChangeLead} ${[...entries, entry].join("; ")}`;
    if (candidate.length > questionMaxLength) flush();
    entries.push(entry);
  }
  flush();
  return groups;
}

export function orderQuestions(input: {
  rule: string[];
  model: string[];
  tasks: { title: string }[];
}) {
  const firstNoChange = input.rule.findIndex((question) =>
    noChangeQuestion.test(question),
  );
  const groupedNoChange =
    firstNoChange === -1
      ? []
      : packNoChange(
          input.rule.flatMap((question) => {
            const match = noChangeQuestion.exec(question);
            return match ? [match[1]] : [];
          }),
        );
  const rule = input.rule.flatMap((question, index) => {
    if (!noChangeQuestion.test(question)) return [question];
    return index === firstNoChange ? groupedNoChange : [];
  });
  const groupedTitles: string[] = [];
  const rest: string[] = [];
  for (const question of input.model) {
    const titles = matchingTitles(question, input.tasks);
    if (titles.length === 1 && archiveReview.test(question)) {
      if (!groupedTitles.includes(titles[0])) groupedTitles.push(titles[0]);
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
  return [...rule, ...grouped, ...rest].filter((question) => {
    if (seen.has(question)) return false;
    seen.add(question);
    return true;
  });
}

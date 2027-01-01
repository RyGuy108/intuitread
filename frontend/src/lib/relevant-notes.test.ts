import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import type { ReaderNote } from "./api";
import { relevantNotes } from "./notebook-notes";
import { readMeanings } from "./word-meanings";

// Invented notes of one research, and what a writer would want beside each paragraph. It guards how
// well the notes are picked, with the table of word meanings that the app uses.
const QUESTION = "How does poor sleep change the gut microbiome of teenagers?";
const NOTES: Array<[quote: string, text: string]> = [
  ["Total sleep time was measured with wrist actigraphy over seven nights.", "Objective, unlike diaries."],
  ["Self-reported bedtimes were on average 48 minutes earlier than the recorded ones.", "Diaries are biased."],
  ["Stool samples were frozen at -80 degrees within two hours of collection.", ""],
  ["Short sleepers had lower bacterial richness than long sleepers.", "Key finding."],
  ["", "Adolescents have a later body clock, so school start times cut their nights short."],
  ["Firmicutes to Bacteroidetes ratio rose after two nights of partial sleep deprivation.", ""],
  ["", "Diet was not controlled! Tired people eat more sugar, which alone would shift the bacteria."],
  ["Participants who took antibiotics in the last three months were excluded.", ""],
  ["Melatonin is also produced by cells in the intestinal wall.", "Possible mechanism?"],
  ["Cortisol was higher on the evening after sleep loss.", "Stress pathway."],
  ["The study enrolled 31 healthy men aged 20 to 30.", "Tiny sample, no women, no teens."],
  ["Taxonomy was assigned from 16S rRNA amplicon sequencing.", ""],
  ["Mice given the microbiota of sleep-deprived donors performed worse in a maze.", "Causal evidence, but only in rodents."],
  ["P values were corrected with the Benjamini-Hochberg procedure.", ""],
  ["Butyrate producers were depleted in people with insomnia.", ""],
  ["", "Cross-sectional, so we cannot say which came first."],
  ["Parents gave written consent and children gave assent.", ""],
  ["Blue light from phones in the evening delays the onset of sleep.", ""],
  ["Inflammatory markers such as IL-6 increased after restricted nights.", ""],
  ["Probiotic supplements improved subjective sleep quality in a small trial.", "Funded by the maker."],
  ["The authors declare no competing interests.", ""],
  ["Caffeine intake was recorded each morning by questionnaire.", ""],
];
/** A heading, a paragraph, the notes it is after, and others that are fair to show. */
const WRITTEN: Array<[heading: string, paragraph: string, wanted: number[], fair: number[]]> = [
  ["Methods", "We track nights with a watch instead of asking students when they went to bed.", [0, 1], [21]],
  ["Ethics", "Because they are minors, their families have to agree first.", [16], []],
  ["Limitations", "What participants eat could explain the difference in bacteria just as well.", [6], [21, 3, 5]],
  ["Limitations", "An observational design cannot establish the direction of cause and effect.", [15], [12]],
  ["Background", "Teenagers go to bed late for biological reasons and must still get up early.", [4], [17, 1]],
  ["Methods", "We adjust for multiple comparisons.", [13], []],
  ["Results", "People who slept little had a less diverse gut community.", [3], [5, 14]],
  ["Mechanism", "Losing sleep raises stress hormones and inflammation.", [9, 18], [8]],
  ["Limitations", "Most earlier work tested few people, all of them adult men.", [10], []],
  ["Methods", "DNA from each sample was sequenced to identify the species present.", [11], [2]],
  ["Discussion", "Using phones at night may be one cause of short sleep.", [17], [4]],
  ["Discussion", "Transplanting bacteria into animals suggests that the microbiome affects cognition.", [12], []],
  ["Notes", "Remember to renew the parking permit next month.", [], []],
  ["Notes", "The train to Berlin leaves from platform nine.", [], []],
];

it("picks notes that go with each paragraph, and none for what has nothing to do with them", () => {
  const table = readFileSync("public/meaning/vectors.bin");
  const meanings = readMeanings(readFileSync("public/meaning/words.txt", "utf8"), new Uint8Array(table).buffer);
  const notes = NOTES.map(([quote, text], id) => ({ id: String(id), kind: quote ? "highlight" : "margin", paper_id: "p", page_number: 1, quote, text, color: null, tags: [], created_at: "2026-12-01", updated_at: "2026-12-01" }) as ReaderNote);
  let shown = 0;
  let fitting = 0;
  let wanted = 0;
  let found = 0;
  for (const [heading, paragraph, after, fair] of WRITTEN) {
    const listed = relevantNotes(notes, { selection: "", paragraph, heading, question: QUESTION }, meanings);
    if (!after.length) {
      expect(listed, paragraph).toEqual([]);
      continue;
    }
    const good = listed.filter((each) => each.good).map(({ note }) => Number(note.id));
    shown += good.length;
    fitting += good.filter((id) => after.includes(id) || fair.includes(id)).length;
    wanted += after.length;
    found += after.filter((id) => listed.some(({ note }) => Number(note.id) === id)).length;
  }
  expect(fitting / shown).toBeGreaterThan(0.55);
  expect(found / wanted).toBeGreaterThan(0.75);
});

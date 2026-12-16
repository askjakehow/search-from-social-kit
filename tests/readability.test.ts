import { describe, expect, it } from "vitest";
import { analyzeReadability, applyMechanicalFixes, syllables, paragraphsFromHtml } from "../src/readability/index.js";

const CLEAN = "<p>Keep your grind coarse. Clean your jar with care. Keep the bag dry, not in the sun.</p><p>Use a clean spoon. Keep the lid on the jar.</p>";

describe("analyzeReadability", () => {
  it("passes short, plain, active prose", () => {
    const r = analyzeReadability(CLEAN, { gradeTarget: 7 });
    expect(r.pass).toBe(true);
    expect(r.longSentences).toEqual([]);
    expect(r.passive).toEqual([]);
    expect(r.cliches).toEqual([]);
    expect(r.flaggedParagraphs).toEqual([]);
    expect(r.paragraphs).toBe(2);
    expect(r.sentences).toBe(5);
  });

  it("flags long sentences by severity", () => {
    const hard = Array.from({ length: 28 }, (_, i) => `word${i}`).join(" ") + ".";
    const veryHard = Array.from({ length: 40 }, (_, i) => `term${i}`).join(" ") + ".";
    const r = analyzeReadability(`<p>${hard}</p><p>${veryHard}</p>`);
    expect(r.longSentences.map((s) => [s.words, s.severity])).toEqual([[28, "hard"], [40, "very_hard"]]);
    expect(r.paragraphReports[1].issues).toContain("very long sentence");
  });

  it("flags passive voice, including irregular participles", () => {
    const r = analyzeReadability("<p>The method was taught by the team. The process is led by the team. You lead the team.</p>");
    expect(r.passive).toEqual(["was taught", "is led"]);
    expect(r.paragraphReports[0].issues).toContain("passive voice");
  });

  it("flags AI clichés and fails the gate on any cliché", () => {
    const r = analyzeReadability("<p>Let's dive into the world of coffee. Whether you're a beginner or not, this will elevate your brewing.</p>");
    expect(r.cliches).toEqual(expect.arrayContaining(["dive into", "whether you're a", "elevate your"]));
    expect(r.pass).toBe(false);
    expect(r.flaggedParagraphs).toEqual([0]);
    expect(r.paragraphReports[0].issues).toContain("generic AI phrasing");
  });

  it("flags complex words with plain suggestions", () => {
    const r = analyzeReadability("<p>Utilize your frame in order to lead.</p>");
    expect(r.complexWords).toEqual(expect.arrayContaining([{ word: "utilize", suggestion: "use" }, { word: "in order to", suggestion: "to" }]));
  });

  it("accepts plain text split on blank lines", () => {
    const r = analyzeReadability("Keep it small.\n\nLook up.");
    expect(r.paragraphs).toBe(2);
  });

  it("helpers: syllables and paragraph extraction", () => {
    expect(syllables("cat")).toBe(1);
    expect(syllables("coffee")).toBe(2);
    expect(paragraphsFromHtml("<h2>Head</h2><p>One</p><ul><li>Two</li></ul>")).toEqual(["One", "Two"]);
  });
});

describe("applyMechanicalFixes", () => {
  it("swaps wordy phrases and complex words, preserving initial capitals", () => {
    const { html, changes } = applyMechanicalFixes("<p>Utilize the frame in order to lead. Prior to class, obtain water.</p>");
    expect(html).toBe("<p>Use the frame to lead. Before class, get water.</p>");
    expect(changes).toEqual(expect.arrayContaining(["utilize → use", "in order to → to", "prior to → before", "obtain → get"]));
  });

  it("leaves clean copy untouched", () => {
    expect(applyMechanicalFixes(CLEAN)).toEqual({ html: CLEAN, changes: [] });
  });

  it("does not touch em dashes or clichés (those are left to the rewrite step and QA)", () => {
    const src = "<p>Small steps — always. Dive into the basics.</p>";
    expect(applyMechanicalFixes(src).html).toBe(src);
  });

  it("replaces every occurrence, not just the first", () => {
    expect(applyMechanicalFixes("<p>utilize this, utilize that</p>").html).toBe("<p>use this, use that</p>");
  });
});

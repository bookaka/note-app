import { describe, expect, it } from "vitest";
import { tagSummary } from "./tag-summary";

describe("tagSummary", () => {
  it("shows the first two tags and how many more", () => {
    expect(tagSummary([])).toBe("");
    expect(tagSummary(["aws"])).toBe("#aws");
    expect(tagSummary(["aws", "s3"])).toBe("#aws  #s3");
    expect(tagSummary(["aws", "s3", "ec2", "iam"])).toBe("#aws  #s3  +2");
    expect(tagSummary(["aws", "s3", "ec2"], 1)).toBe("#aws  +2");
  });
});

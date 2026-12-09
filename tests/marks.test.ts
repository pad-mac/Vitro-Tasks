import { describe, expect, it } from "vitest";
import { serverMarks } from "../src/lib/marks";

const marks = (...names: string[]) => [...serverMarks(names.map((name, i) => ({ id: String(i), name }))).values()];

describe("server marks", () => {
  it("are one letter, two where those clash, and tell similar names apart", () => {
    expect(marks("Work", "Home")).toEqual(["W", "H"]);
    expect(marks("Home", "HU")).toEqual(["Ho", "HU"]);
    expect(marks("Home", "Household")).toEqual(["Hm", "Hu"]);
    expect(marks("Private", "Private", "Shared")).toEqual(["P1", "P2", "S"]);
  });
});

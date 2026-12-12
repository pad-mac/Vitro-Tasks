import { describe, expect, it } from "vitest";
import { icsFileTasks, icsTasks, momentOf, parseIcs, wallClock } from "../src/lib/ics";

const TODAY = "2026-12-12"; // Saturday
const NOW = Date.UTC(2026, 11, 12, 9, 0); // 10:00 in Vienna
const TZ = "Europe/Vienna";
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");
const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");

describe("ics", () => {
  it("reads folded lines, escapes, times in UTC and in a zone", () => {
    const text = cal(
      ev("UID:a@x", "SUMMARY:Team call\\, weekly", "DESCRIPTION:Line one\\nLine two with a long", "  folded tail", "DTSTART:20261215T140000Z", "DTEND:20261215T150000Z", "LOCATION:Room 3.12"),
      ev("UID:b@x", "SUMMARY:Dentist", "DTSTART;TZID=America/New_York:20261216T090000", "DTEND;TZID=America/New_York:20261216T100000"),
      ev("UID:c@x", "SUMMARY:Floating", "DTSTART:20261217T083000", "DURATION:PT45M"),
    );
    const t = icsTasks(parseIcs(text), { tz: TZ, today: TODAY, now: NOW });
    expect(t[0]).toMatchObject({ title: "Team call, weekly", start_date: "2026-12-15", start_time: "15:00", end_time: "16:00", status: 0 });
    expect(t[0].notes).toContain("Line one\nLine two with a long folded tail");
    expect(t[0].notes).toContain("Room 3.12");
    expect(t[1]).toMatchObject({ start_date: "2026-12-16", start_time: "15:00", end_time: "16:00" });
    expect(t[2]).toMatchObject({ start_date: "2026-12-17", start_time: "08:30", end_time: "09:15" });
  });

  it("reads whole days with their exclusive end, and Windows zone names", () => {
    const t = icsTasks(
      parseIcs(cal(ev("UID:d", "SUMMARY:Holiday", "DTSTART;VALUE=DATE:20261224", "DTEND;VALUE=DATE:20261227"), ev("UID:e", "SUMMARY:One day", "DTSTART;VALUE=DATE:20261220", "DTEND;VALUE=DATE:20261221"), ev("UID:f", "SUMMARY:Outlook", 'DTSTART;TZID="W. Europe Standard Time":20261218T100000'))),
      { tz: TZ, today: TODAY, now: NOW },
    );
    expect(t[0]).toMatchObject({ start_date: "2026-12-24", end_date: "2026-12-26", start_time: null });
    expect(t[1]).toMatchObject({ start_date: "2026-12-20", end_date: null });
    expect(t[2]).toMatchObject({ start_date: "2026-12-18", start_time: "10:00" });
  });

  it("starts a series at its next occurrence and keeps its exceptions", () => {
    const text = cal(
      ev("UID:s@x", "SUMMARY:Tischtennis", "DTSTART;TZID=Europe/Vienna:20250905T183000", "DTEND;TZID=Europe/Vienna:20250905T200000", "RRULE:FREQ=WEEKLY;BYDAY=FR;WKST=MO", "EXDATE;TZID=Europe/Vienna:20261218T183000"),
      ev("UID:s@x", "RECURRENCE-ID;TZID=Europe/Vienna:20261225T183000", "SUMMARY:Tischtennis (moved)", "DTSTART;TZID=Europe/Vienna:20261226T183000", "DTEND;TZID=Europe/Vienna:20261226T200000"),
      ev("UID:n@x", "SUMMARY:Twenty times", "DTSTART;VALUE=DATE:20261201", "RRULE:FREQ=DAILY;COUNT=20"),
      ev("UID:o@x", "SUMMARY:Ten times", "DTSTART;VALUE=DATE:20261201", "RRULE:FREQ=DAILY;COUNT=10"),
    );
    const t = icsTasks(parseIcs(text), { tz: TZ, today: TODAY, now: NOW });
    // Dec 18 is left out, Dec 25 moved: the series goes on on Jan 1, the dates behind it dropped from the rule.
    expect(t[0]).toMatchObject({ title: "Tischtennis", start_date: "2027-01-01", start_time: "18:30", end_time: "20:00", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=FR", status: 0 });
    expect(t[1]).toMatchObject({ title: "Tischtennis (moved)", start_date: "2026-12-26", repeat: null });
    // COUNT turned into an end date, from the next occurrence on.
    expect(t[2]).toMatchObject({ start_date: TODAY, repeat: "FREQ=DAILY;INTERVAL=1;UNTIL=20261220" });
    // A series that is over: its first date, done.
    expect(t[3]).toMatchObject({ start_date: "2026-12-01", repeat: null, status: 1 });
  });

  it("leaves out cancelled and long past events, and marks ended ones done", () => {
    const text = cal(
      ev("UID:x", "SUMMARY:Cancelled", "STATUS:CANCELLED", "DTSTART:20261220T100000Z"),
      ev("UID:y", "SUMMARY:Long ago", "DTSTART:20250101T100000Z"),
      ev("UID:z", "SUMMARY:Yesterday", "DTSTART:20261211T100000Z", "DTEND:20261211T110000Z"),
    );
    const t = icsTasks(parseIcs(text), { tz: TZ, today: TODAY, now: NOW });
    expect(t.map((x) => x.title)).toEqual(["Yesterday"]);
    expect(t[0]).toMatchObject({ status: 1 });
    // A file of only old events brings them all.
    expect(icsFileTasks(cal(ev("UID:y", "SUMMARY:Long ago", "DTSTART:20250101T100000Z")), { tz: TZ, today: TODAY, now: NOW })).toHaveLength(1);
  });

  it("reads to-dos and HTML descriptions", () => {
    const text = cal(["BEGIN:VTODO", "UID:t1", "SUMMARY:File taxes", "DUE;VALUE=DATE:20261230", "PRIORITY:1", "END:VTODO"].join("\r\n"), ev("UID:h", "SUMMARY:Html", "DTSTART:20261220T100000Z", "DESCRIPTION:<p>Hi<br>there <a href=\"https://x.y\">link</a></p>"));
    const t = icsTasks(parseIcs(text), { tz: TZ, today: TODAY, now: NOW });
    expect(t[0]).toMatchObject({ title: "File taxes", start_date: "2026-12-30", priority: 3, status: 0 });
    expect(t[1].notes).toBe("Hi\nthere [link](https://x.y)");
  });

  it("converts wall clocks between zones across DST", () => {
    expect(wallClock(momentOf("2026-07-01", "12:00:00", "Europe/Vienna"), "UTC")).toEqual({ date: "2026-07-01", time: "10:00" });
    expect(wallClock(momentOf("2026-01-01", "12:00:00", "Europe/Vienna"), "UTC")).toEqual({ date: "2026-01-01", time: "11:00" });
  });
});

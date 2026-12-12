import { describe, expect, it } from "vitest";
import { matchList, parseQuick, quickPatch, repeatSuggestions } from "../src/lib/quickparse";

// Monday
const TODAY = "2026-11-16";

describe("parseQuick", () => {
  it("keeps a plain title untouched", () => {
    const r = parseQuick("Write abstract for the volume", TODAY);
    expect(r.title).toBe("Write abstract for the volume");
    expect(r.start_date).toBeNull();
    expect(r.deadline_date).toBeNull();
    expect(r.priority).toBe(0);
  });

  it("reads planned date, time, priority and list", () => {
    const r = parseQuick("Call printer tomorrow 14:30 !high #kassung", TODAY);
    expect(r).toMatchObject({
      title: "Call printer",
      start_date: "2026-11-17",
      start_time: "14:30",
      priority: 3,
      listQuery: "kassung",
    });
  });

  it("reads a deadline separately from the planned date", () => {
    const r = parseQuick("Draft chapter wed ^30.11.", TODAY);
    expect(r.title).toBe("Draft chapter");
    expect(r.start_date).toBe("2026-11-18");
    expect(r.deadline_date).toBe("2026-11-30");
  });

  it("attaches a time to the deadline when it follows the deadline", () => {
    const r = parseQuick("Submit form ^fri 12:00", TODAY);
    expect(r.deadline_date).toBe("2026-11-20");
    expect(r.deadline_time).toBe("12:00");
    expect(r.start_date).toBeNull();
  });

  it("treats a weekday equal to today as next week", () => {
    expect(parseQuick("Review mon", TODAY).start_date).toBe("2026-11-23");
  });

  it("rolls a past day.month into next year", () => {
    expect(parseQuick("Taxes 01.03.", TODAY).start_date).toBe("2027-03-01");
  });

  it("supports ISO dates, relative spans and German words", () => {
    expect(parseQuick("A 2026-12-24", TODAY).start_date).toBe("2026-12-24");
    expect(parseQuick("B in 3 days", TODAY).start_date).toBe("2026-11-19");
    expect(parseQuick("C in 2 weeks", TODAY).start_date).toBe("2026-11-30");
    expect(parseQuick("D morgen", TODAY).start_date).toBe("2026-11-17");
  });

  it("does not eat German two-letter words in the middle of a title", () => {
    const r = parseQuick("so do it", TODAY);
    expect(r.title).toBe("so do it");
    expect(r.start_date).toBeNull();
  });

  it("ignores invalid dates and times", () => {
    const r = parseQuick("Meeting 31.02. 25:00", TODAY);
    expect(r.title).toBe("Meeting 31.02. 25:00");
    expect(r.start_date).toBeNull();
  });

  it("a bare time implies today", () => {
    expect(parseQuick("Standup 09:00", TODAY)).toMatchObject({ start_date: TODAY, start_time: "09:00", dateImplied: true });
    expect(parseQuick("Standup 09:00 fri", TODAY)).toMatchObject({ start_date: "2026-11-20", dateImplied: false });
  });
});

describe("matchList", () => {
  const lists = [
    { id: "1", name: "Research" },
    { id: "2", name: "Seminars - Add" },
    { id: "3", name: "Seminars" },
  ];
  it("prefers exact, then prefix, then substring", () => {
    expect(matchList("seminars", lists)?.id).toBe("3");
    expect(matchList("res", lists)?.id).toBe("1");
    expect(matchList("add", lists)?.id).toBe("2");
    expect(matchList("nope", lists)).toBeNull();
  });
});

describe("repeats in quick add", () => {
  // TODAY is Monday 2026-11-16.
  const rep = (text: string) => {
    const r = parseQuick(text, TODAY);
    return { title: r.title, repeat: r.repeat, start: r.start_date };
  };
  it("reads English phrases", () => {
    expect(rep("Standup daily")).toEqual({ title: "Standup", repeat: "FREQ=DAILY;INTERVAL=1", start: TODAY });
    expect(rep("Water plants every day")).toMatchObject({ title: "Water plants", repeat: "FREQ=DAILY;INTERVAL=1" });
    expect(rep("Review every week")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=1", start: TODAY });
    expect(rep("Pay rent every month")).toMatchObject({ repeat: "FREQ=MONTHLY;INTERVAL=1" });
    expect(rep("Taxes yearly")).toMatchObject({ repeat: "FREQ=YEARLY;INTERVAL=1" });
    expect(rep("Sheets every other week")).toMatchObject({ title: "Sheets", repeat: "FREQ=WEEKLY;INTERVAL=2" });
    expect(rep("Backup every second day")).toMatchObject({ repeat: "FREQ=DAILY;INTERVAL=2" });
    expect(rep("Filter every 3 months")).toMatchObject({ repeat: "FREQ=MONTHLY;INTERVAL=3" });
    expect(rep("Check every third week")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=3" });
    expect(rep("Gym every mon and thu")).toEqual({ title: "Gym", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH", start: TODAY });
    expect(rep("Yoga every tuesday")).toEqual({ title: "Yoga", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=TU", start: "2026-11-17" });
    expect(rep("Team call every 2 weeks on mon, wed")).toMatchObject({ title: "Team call", repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE" });
    expect(rep("Mail every weekday")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR" });
    expect(rep("Hike every weekend")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=SA,SU", start: "2026-11-21" });
    expect(rep("Invoice every 15th")).toMatchObject({ title: "Invoice", repeat: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15", start: "2026-12-15" });
    expect(rep("Jour fixe every first monday")).toMatchObject({ title: "Jour fixe", repeat: "FREQ=MONTHLY;INTERVAL=1;BYDAY=1MO", start: "2026-12-07" });
    expect(rep("Report every last friday")).toMatchObject({ repeat: "FREQ=MONTHLY;INTERVAL=1;BYDAY=-1FR", start: "2026-11-27" });
    expect(rep("Cleaning every other saturday")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SA" });
  });

  it("reads German phrases", () => {
    expect(rep("Müll montags")).toMatchObject({ title: "Müll", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO", start: TODAY });
    expect(rep("Lesen täglich")).toMatchObject({ repeat: "FREQ=DAILY;INTERVAL=1" });
    expect(rep("Sport jeden Montag und Donnerstag")).toMatchObject({ title: "Sport", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TH" });
    expect(rep("Putzen jede zweite Woche")).toMatchObject({ title: "Putzen", repeat: "FREQ=WEEKLY;INTERVAL=2" });
    expect(rep("Gießen alle 3 Tage")).toMatchObject({ title: "Gießen", repeat: "FREQ=DAILY;INTERVAL=3" });
    expect(rep("Miete jeden Monat")).toMatchObject({ repeat: "FREQ=MONTHLY;INTERVAL=1" });
    expect(rep("Abrechnung jeden 15.")).toMatchObject({ repeat: "FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=15" });
    expect(rep("Mails werktags")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR" });
    expect(rep("Treffen jeden do")).toMatchObject({ title: "Treffen", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=TH", start: "2026-11-19" });
  });

  it("takes a typed date and time along, and leaves ordinary words alone", () => {
    expect(rep("Review weekly fri")).toMatchObject({ repeat: "FREQ=WEEKLY;INTERVAL=1", start: "2026-11-20" });
    const r = parseQuick("Call every monday 9:00 !high", TODAY);
    expect(r).toMatchObject({ title: "Call", start_date: TODAY, start_time: "09:00", priority: 3, repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO" });
    expect(rep("Read every book")).toEqual({ title: "Read every book", repeat: null, start: null });
    expect(rep("Rechnungen für alle")).toEqual({ title: "Rechnungen für alle", repeat: null, start: null });
    expect(rep("Termine alle verschieben")).toMatchObject({ repeat: null });
  });

  it("suggests phrases while one is typed", () => {
    expect(repeatSuggestions("Gym every ", TODAY)?.items.map((x) => x.phrase).slice(0, 3)).toEqual(["every day", "every weekday", "every week"]);
    expect(repeatSuggestions("Gym every w", TODAY)?.items.map((x) => `${x.phrase}: ${x.label}`)).toEqual([
      "every weekday: Every weekday", "every week: Weekly on Mo", "every weekend: Every weekend", "every wednesday: Weekly on We",
    ]);
    expect(repeatSuggestions("Putzen alle 2", TODAY)?.items.map((x) => x.phrase)).toEqual(["alle 2 Tage", "alle 2 Wochen", "alle 2 Monate", "alle 2 Jahre"]);
    expect(repeatSuggestions("Sport jeden m", TODAY)?.items.map((x) => x.phrase)).toEqual(["jeden Monat", "jeden Montag", "jeden Mittwoch"]);
    expect(repeatSuggestions("Gym every", TODAY)).toBeNull();
    expect(repeatSuggestions("für alle ", TODAY)).toBeNull();
    expect(repeatSuggestions("Read every book", TODAY)).toBeNull();
  });
});

describe("priority shorthands", () => {
  it("reads ! !! !!! as low, medium, high and p1 p2 p3 as high, medium, low", () => {
    expect(parseQuick("Call ! ", "2026-11-16")).toMatchObject({ title: "Call", priority: 1 });
    expect(parseQuick("Call !!", "2026-11-16")).toMatchObject({ title: "Call", priority: 2 });
    expect(parseQuick("Call !!! tomorrow", "2026-11-16")).toMatchObject({ title: "Call", priority: 3, start_date: "2026-11-17" });
    expect(parseQuick("Call p1", "2026-11-16").priority).toBe(3);
    expect(parseQuick("Call P2", "2026-11-16").priority).toBe(2);
    expect(parseQuick("p3 Call", "2026-11-16")).toMatchObject({ title: "Call", priority: 1 });
    expect(parseQuick("Call !1", "2026-11-16").priority).toBe(3);
    expect(parseQuick("Call !3", "2026-11-16").priority).toBe(1);
    expect(parseQuick("Call !hoch", "2026-11-16").priority).toBe(3);
    expect(parseQuick("Call !niedrig", "2026-11-16").priority).toBe(1);
    expect(parseQuick("Call !mittel", "2026-11-16").priority).toBe(2);
    expect(parseQuick("Wow!! great", "2026-11-16")).toMatchObject({ title: "Wow!! great", priority: 0 });
    expect(parseQuick("Read p4 and p12", "2026-11-16")).toMatchObject({ title: "Read p4 and p12", priority: 0 });
  });
});

describe("places in quick add", () => {
  const q = (s: string) => {
    const p = parseQuick(s, "2026-11-28");
    return { title: p.title, location: p.location, start_date: p.start_date, start_time: p.start_time };
  };
  it("takes 'at' before a capitalised word as a place, up to the next token", () => {
    expect(q("Dinner at Luigi's tomorrow 19:00 !high")).toEqual({ title: "Dinner", location: "Luigi's", start_date: "2026-11-29", start_time: "19:00" });
    expect(q("Meet Anna at Café Central")).toMatchObject({ title: "Meet Anna", location: "Café Central" });
    expect(parseQuick("Workshop at Room 3.12 #research", "2026-11-28")).toMatchObject({ title: "Workshop", location: "Room 3.12", listQuery: "research" });
  });
  it("ends a place at a comma or a joining word, which go on with the title", () => {
    expect(q("Lunch at Luigi's with Anna")).toMatchObject({ title: "Lunch with Anna", location: "Luigi's" });
    expect(q("Talk at University of Vienna, bring slides")).toMatchObject({ title: "Talk bring slides", location: "University of Vienna" });
  });
  it("keeps 'at' in titles where no place follows, and drops it before a time", () => {
    expect(q("Look at the report")).toMatchObject({ title: "Look at the report", location: null });
    expect(q("Call at 14:00")).toEqual({ title: "Call", location: null, start_date: "2026-11-28", start_time: "14:00" });
  });
  it("takes '@' as a place in any case, and quotes as one place", () => {
    expect(q("Coffee @home fri")).toMatchObject({ title: "Coffee", location: "home", start_date: "2026-12-04" });
    expect(q('Dinner at "Zum Schwarzen Kameel" 20:00')).toMatchObject({ title: "Dinner", location: "Zum Schwarzen Kameel", start_time: "20:00" });
  });
});

describe("more dates, times and spans", () => {
  // Monday 2026-11-16, 10:15
  const NOW = new Date(2026, 10, 16, 10, 15);
  const q = (s: string) => parseQuick(s, TODAY, NOW);
  it("reads weeks as horizons", () => {
    expect(q("Plan trip this week")).toMatchObject({ title: "Plan trip", horizon: "week:2026-11-16", start_date: null });
    expect(q("Plan trip next week")).toMatchObject({ title: "Plan trip", horizon: "week:2026-11-23", start_date: null });
    expect(q("Steuer diese Woche")).toMatchObject({ title: "Steuer", horizon: "week:2026-11-16" });
    expect(q("Steuer nächste Woche")).toMatchObject({ title: "Steuer", horizon: "week:2026-11-23" });
    expect(q("Steuer in der nächsten Woche")).toMatchObject({ title: "Steuer", horizon: "week:2026-11-23" });
    expect(q("Steuer kommende Woche !high")).toMatchObject({ title: "Steuer", horizon: "week:2026-11-23", priority: 3 });
    // A day wins over a week; a repeat starts in the week.
    expect(q("Call next week fri")).toMatchObject({ horizon: null, start_date: "2026-11-20" });
    expect(q("Gym every wed next week")).toMatchObject({ title: "Gym", horizon: null, start_date: "2026-11-25" });
  });
  it("reads next / this weekday, weekends and relative words", () => {
    expect(q("A next fri").start_date).toBe("2026-11-27");
    expect(q("A this fri").start_date).toBe("2026-11-20");
    expect(q("A this mon").start_date).toBe(TODAY);
    expect(q("A nächsten Freitag").start_date).toBe("2026-11-27");
    expect(q("A am Freitag")).toMatchObject({ title: "A", start_date: "2026-11-20" });
    expect(q("A on fri")).toMatchObject({ title: "A", start_date: "2026-11-20" });
    expect(q("A übermorgen").start_date).toBe("2026-11-18");
    expect(q("A day after tomorrow")).toMatchObject({ title: "A", start_date: "2026-11-18" });
    expect(q("A this weekend").start_date).toBe("2026-11-21");
    expect(q("A next weekend").start_date).toBe("2026-11-28");
    expect(q("A am Wochenende")).toMatchObject({ title: "A", start_date: "2026-11-21" });
    expect(q("A next month").start_date).toBe("2026-12-01");
    expect(q("A next year").start_date).toBe("2027-01-01");
    expect(q("A end of month").start_date).toBe("2026-11-30");
    expect(q("A eom").start_date).toBe("2026-11-30");
    expect(q("A Monatsende").start_date).toBe("2026-11-30");
    expect(q("A in a week").start_date).toBe("2026-11-23");
    expect(q("A in einer Woche").start_date).toBe("2026-11-23");
    expect(q("A in 3 Tagen").start_date).toBe("2026-11-19");
    expect(q("A in 2 months").start_date).toBe("2027-01-16");
    expect(q("A in 2 hours")).toMatchObject({ title: "A", start_date: TODAY, start_time: "12:15", dateImplied: false });
    expect(q("A in 30 min")).toMatchObject({ start_time: "10:45" });
    expect(q("Treffen Mo 14:00")).toMatchObject({ title: "Treffen", start_date: "2026-11-23", start_time: "14:00" });
  });
  it("reads month names in both orders and languages", () => {
    expect(q("A 24 dec").start_date).toBe("2026-12-24");
    expect(q("A dec 24").start_date).toBe("2026-12-24");
    expect(q("A December 24th, 2027")).toMatchObject({ title: "A", start_date: "2027-12-24" });
    expect(q("A 24. Dezember 2027")).toMatchObject({ title: "A", start_date: "2027-12-24" });
    expect(q("A 3 jan").start_date).toBe("2027-01-03");
    expect(q("A am 3. März").start_date).toBe("2027-03-03");
    expect(q("A on the 20th").start_date).toBe("2026-11-20");
    expect(q("A am 10.").start_date).toBe("2026-12-10");
    expect(q("Call Jan tomorrow")).toMatchObject({ title: "Call Jan", start_date: "2026-11-17" });
  });
  it("reads times in many forms", () => {
    expect(q("A 3pm").start_time).toBe("15:00");
    expect(q("A 3:30 pm").start_time).toBe("15:30");
    expect(q("A 12am").start_time).toBe("00:00");
    expect(q("A 12pm").start_time).toBe("12:00");
    expect(q("A 15 Uhr")).toMatchObject({ title: "A", start_time: "15:00" });
    expect(q("A um 15.30 Uhr")).toMatchObject({ title: "A", start_time: "15:30" });
    expect(q("A 15h").start_time).toBe("15:00");
    expect(q("A at 9")).toMatchObject({ title: "A", start_time: "09:00" });
    expect(q("A um 15")).toMatchObject({ title: "A", start_time: "15:00" });
    expect(q("Lunch at noon")).toMatchObject({ title: "Lunch", start_time: "12:00" });
    expect(q("A tomorrow at 3pm")).toMatchObject({ title: "A", start_date: "2026-11-17", start_time: "15:00" });
  });
  it("reads time spans and durations", () => {
    expect(q("A 14:00-15:30")).toMatchObject({ title: "A", start_time: "14:00", end_time: "15:30" });
    expect(q("A 2-4pm")).toMatchObject({ title: "A", start_time: "14:00", end_time: "16:00" });
    expect(q("A 14 bis 16 Uhr")).toMatchObject({ title: "A", start_time: "14:00", end_time: "16:00" });
    expect(q("A von 14 bis 16 Uhr")).toMatchObject({ title: "A", start_time: "14:00", end_time: "16:00" });
    expect(q("A from 2 to 4pm")).toMatchObject({ title: "A", start_time: "14:00", end_time: "16:00" });
    expect(q("A 14:00 to 15:00")).toMatchObject({ title: "A", start_time: "14:00", end_time: "15:00" });
    expect(q("A fri 22:00-02:00")).toMatchObject({ start_date: "2026-11-20", end_date: "2026-11-21", end_time: "02:00" });
    expect(q("A 14:00 for 90 min")).toMatchObject({ title: "A", start_time: "14:00", end_time: "15:30" });
    expect(q("A for 2h at 9:00")).toMatchObject({ title: "A", start_time: "09:00", end_time: "11:00" });
    expect(q("A 10:00 für eine halbe Stunde")).toMatchObject({ title: "A", end_time: "10:30" });
    expect(q("Read for 2 hours")).toMatchObject({ title: "Read for 2 hours", start_time: null });
    expect(q("Trip next weekend for 2 days")).toMatchObject({ title: "Trip", start_date: "2026-11-28", end_date: "2026-11-29" });
    expect(q("Kur am 1.12. für 2 Wochen")).toMatchObject({ title: "Kur", start_date: "2026-12-01", end_date: "2026-12-14" });
    expect(q("Stay for 3 days")).toMatchObject({ title: "Stay for 3 days", start_date: null });
    expect(q("A 23:00 for 2h")).toMatchObject({ start_time: "23:00", end_time: "01:00", end_date: "2026-11-17" });
  });
  it("reads date spans and deadlines", () => {
    expect(q("Holiday 24.12.-30.12.")).toMatchObject({ title: "Holiday", start_date: "2026-12-24", end_date: "2026-12-30" });
    expect(q("Holiday 24.12. bis 30.12.")).toMatchObject({ title: "Holiday", start_date: "2026-12-24", end_date: "2026-12-30" });
    expect(q("Trip fri to sun")).toMatchObject({ title: "Trip", start_date: "2026-11-20", end_date: "2026-11-22" });
    // On a Saturday "sun" alone is tomorrow: as the end of a span it is the Sunday after the start.
    expect(parseQuick("Trip fri to sun", "2026-11-21")).toMatchObject({ title: "Trip", start_date: "2026-11-27", end_date: "2026-11-29" });
    expect(parseQuick("Trip Freitag bis Sonntag", "2026-11-22")).toMatchObject({ title: "Trip", start_date: "2026-11-27", end_date: "2026-11-29" });
    expect(q("Report by fri")).toMatchObject({ title: "Report", deadline_date: "2026-11-20", start_date: null });
    expect(q("Report bis Freitag")).toMatchObject({ title: "Report", deadline_date: "2026-11-20" });
    expect(q("Report due 24.12. 12:00")).toMatchObject({ title: "Report", deadline_date: "2026-12-24", deadline_time: "12:00" });
    expect(q("Report fällig am Montag")).toMatchObject({ title: "Report", deadline_date: "2026-11-23" });
    expect(q("Report ^next fri")).toMatchObject({ title: "Report", deadline_date: "2026-11-27" });
    expect(q("Report ^next week")).toMatchObject({ title: "Report", deadline_date: "2026-11-29", horizon: null });
    expect(q("Report ^24 dec")).toMatchObject({ title: "Report", deadline_date: "2026-12-24" });
  });
  it("reads sections and repeat ends", () => {
    expect(q("A #work/admin")).toMatchObject({ title: "A", listQuery: "work", sectionQuery: "admin" });
    expect(q("A /admin")).toMatchObject({ title: "A", listQuery: null, sectionQuery: "admin" });
    expect(q("Gym every mon until 31.12.")).toMatchObject({ title: "Gym", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20261231" });
    expect(q("Pill daily 5 times")).toMatchObject({ title: "Pill", repeat: "FREQ=DAILY;INTERVAL=1;COUNT=5" });
    expect(q("Gym jeden Montag 18:00 bis 31.12.")).toMatchObject({ title: "Gym", start_time: "18:00", repeat: "FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20261231" });
  });
  it("leaves ordinary words alone", () => {
    for (const t of [
      "Read 5 pages", "Pages 14-16", "Chapter 1-3", "Plan next steps", "This is it", "Plan the weekend", "Talk to Tom", "Call Tom",
      "Read the march report", "May I ask", "Buy 2 apples", "Fix bug 3 in parser", "Deadline report", "Walk this morning",
      "Thanks for the help", "Version 2.0", "Room 3.12", "Meet at 10 Downing Street", "Done by hand", "bis bald",
    ]) {
      const r = q(t);
      expect([t, r.title, r.start_date, r.start_time, r.deadline_date, r.horizon, r.priority]).toEqual([t, t, null, null, null, null, 0]);
    }
  });
});

describe("quickPatch", () => {
  const lists = [{ id: "L1", name: "Work" }, { id: "L2", name: "Home" }];
  const sections = [{ id: "S1", list_id: "L1", name: "Admin" }, { id: "S2", list_id: "L2", name: "Admin" }];
  const NOW = new Date(2026, 10, 16, 10, 15);
  const qp = (s: string, base: Record<string, unknown> = {}) => quickPatch(parseQuick(s, TODAY, NOW), base, lists, sections, TODAY);
  it("keeps a swept span's length when a time is typed", () => {
    expect(qp("Meet 15:00", { start_date: "2026-11-18", start_time: "09:00", end_time: "10:30" })).toMatchObject({
      title: "Meet", start_date: "2026-11-18", start_time: "15:00", end_time: "16:30",
    });
    expect(qp("Meet fri", { start_date: "2026-11-18", end_date: "2026-11-19" })).toMatchObject({ start_date: "2026-11-20", end_date: "2026-11-21" });
  });
  it("finds sections in the typed list, or the base's", () => {
    expect(qp("A #home/admin")).toMatchObject({ list_id: "L2", section_id: "S2" });
    expect(qp("A /admin", { list_id: "L1" })).toMatchObject({ list_id: "L1", section_id: "S1" });
  });
  it("puts a week in place of a day, and a day in place of a week", () => {
    expect(qp("A next week", { start_date: TODAY, start_time: "09:00" })).toMatchObject({ horizon: "week:2026-11-23", start_date: null, start_time: null });
    expect(qp("A fri", { horizon: "week:2026-11-16" })).toMatchObject({ horizon: null, start_date: "2026-11-20" });
  });
});

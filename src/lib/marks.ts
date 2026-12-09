// Short marks for the sync servers (spaces), shown beside a list's name.

/**
 * Short marks for the sync servers: the first letter of each name, two letters
 * where first letters clash ("Home", "HU" → "Ho", "HU"), and where those clash
 * too, the first letter and the first one that tells them apart ("Home",
 * "Household" → "Hm", "Hu"); the same name twice gets a number.
 */
export function serverMarks(servers: { id: string; name: string }[]): Map<string, string> {
  const first = (n: string) => (n.trim()[0] ?? "?").toUpperCase();
  const two = (n: string) => {
    const words = n.trim().split(/\s+/);
    return words.length > 1 ? (words[0][0] + words[1][0]).toUpperCase() : n.trim().slice(0, 2).replace(/^./, (c) => c.toUpperCase());
  };
  const out = new Map<string, string>();
  for (const x of servers) out.set(x.id, servers.filter((y) => first(y.name) === first(x.name)).length > 1 ? two(x.name) : first(x.name));
  const base = new Map(out);
  for (const x of servers) {
    const mark = base.get(x.id)!;
    const clash = servers.filter((y) => y.id !== x.id && base.get(y.id)?.toLowerCase() === mark.toLowerCase());
    if (!clash.length || mark.length < 2) continue;
    const name = x.name.trim().toLowerCase();
    const others = clash.map((y) => y.name.trim().toLowerCase());
    let i = 1;
    while (i < name.length && others.some((o) => o.slice(0, i + 1) === name.slice(0, i + 1))) i++;
    out.set(x.id, i < name.length ? first(x.name) + name[i] : first(x.name) + String(servers.filter((y) => y.name.trim().toLowerCase() === name).findIndex((y) => y.id === x.id) + 1));
  }
  return out;
}

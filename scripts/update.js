// Builds arsenal.json (last result + next fixture) from TheSportsDB's free API.
// The free "last result" feed for a team can lag by days, so this script
// remembers every upcoming match it sees (state.json) and, once kick-off has
// passed, looks up that exact match for its final score.
// Times are converted from UTC to the TZ below.

const fs = require("fs");
const path = require("path");

const TEAM_ID = process.env.TEAM_ID || "133604"; // Arsenal on TheSportsDB
const TZ = process.env.FEED_TZ || "Asia/Kuala_Lumpur";
const API = "https://www.thesportsdb.com/api/v1/json/123/";
const root = path.join(__dirname, "..");
const statePath = path.join(root, "state.json");
const outPath = path.join(root, "arsenal.json");
const FINISHED = new Set(["FT", "AET", "PEN", "Match Finished", "After Extra Time", "After Penalties"]);

const fetchJson = async (p) => {
  const res = await fetch(API + p, { headers: { "cache-control": "no-cache" } });
  if (!res.ok) throw new Error(`${p}: HTTP ${res.status}`);
  return res.json();
};
const asUtc = (e) => new Date((e.strTimestamp || `${e.dateEvent}T${e.strTime || "00:00:00"}`).replace(/Z?$/, "Z"));
const fmt = (d, opts) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...opts }).format(d);
const isDone = (e) => FINISHED.has(e.strStatus) || (e.intHomeScore != null && e.intAwayScore != null && asUtc(e) < Date.now() - 2.5 * 3600e3);

async function main() {
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { pending: [], last: null };
  const prevOut = fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : {};

  // 1. Next fixture
  const nextList = (await fetchJson(`eventsnext.php?id=${TEAM_ID}`)).events || [];
  const next = nextList[0] || null;
  if (next && !state.pending.includes(next.idEvent)) state.pending.push(next.idEvent);

  // 2. Results: check every remembered match whose kick-off has passed
  const candidates = [];
  const stillPending = [];
  for (const id of state.pending) {
    const ev = ((await fetchJson(`lookupevent.php?id=${id}`)).events || [])[0];
    if (!ev) continue;
    if (isDone(ev)) candidates.push(ev);
    else if (asUtc(ev) > Date.now() - 3 * 86400e3) stillPending.push(id); // keep waiting up to 3 days
  }
  state.pending = stillPending.slice(-10);

  // 3. Also consider the official "last" feed, in case it is fresher
  try {
    const l = ((await fetchJson(`eventslast.php?id=${TEAM_ID}`)).results || [])[0];
    if (l && isDone(l)) candidates.push(l);
  } catch (e) { console.warn("eventslast failed:", e.message); }
  if (state.last) candidates.push(state.last);

  const last = candidates.sort((a, b) => asUtc(b) - asUtc(a))[0] || null;
  if (last) state.last = last;

  const out = {
    last: last && {
      home: last.strHomeTeam,
      away: last.strAwayTeam,
      homeScore: String(last.intHomeScore ?? ""),
      awayScore: String(last.intAwayScore ?? ""),
      status: last.strStatus || "FT",
      league: last.strLeague,
      venue: last.strVenue,
      date: fmt(asUtc(last), { day: "2-digit", month: "2-digit", year: "numeric" })
    },
    next: next && {
      event: `${next.strHomeTeam} vs ${next.strAwayTeam}`,
      home: next.strHomeTeam,
      away: next.strAwayTeam,
      league: next.strLeague,
      venue: next.strVenue,
      date: fmt(asUtc(next), { day: "2-digit", month: "2-digit", year: "numeric" }),
      time: fmt(asUtc(next), { hour: "2-digit", minute: "2-digit", hour12: false }),
      day: fmt(asUtc(next), { weekday: "short" })
    },
    timezone: TZ,
    updated: fmt(new Date(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
  };

  // Keep the previous values if the API returned nothing this time
  if (!out.last && prevOut.last) out.last = prevOut.last;
  if (!out.next && prevOut.next) out.next = prevOut.next;

  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n");
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });

/**
 * rationaleBuilder.js - Plain-English Rationale Formatter + Optional BYOK Gemini Flash Tiebreaker
 * Never stores API keys in repo — reads strictly from browser localStorage.
 */

const GEMINI_KEY_STORAGE = "capybara_draft_gemini_api_key";

export function getSavedGeminiKey() {
  try {
    return localStorage.getItem(GEMINI_KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

export function saveGeminiKey(key) {
  try {
    if (!key) localStorage.removeItem(GEMINI_KEY_STORAGE);
    else localStorage.setItem(GEMINI_KEY_STORAGE, key.trim());
  } catch {
    // ignore storage errors
  }
}

/**
 * Generates a concise executive summary sentence for why a player sits at their current rank.
 */
export function buildHeadlineSummary(rankedItem, rankIndex, snipeInfo) {
  const { player, drivers } = rankedItem;
  const topDriver = drivers[0];
  const snipePhrase =
    snipeInfo && snipeInfo.snipePct >= 65
      ? ` High urgency: ${snipeInfo.snipePct}% chance ${snipeInfo.topThreat || "a rival"} snipes before your next turn.`
      : snipeInfo && snipeInfo.snipePct <= 20 && snipeInfo.picksBetween > 0
      ? ` Likely survives (${snipeInfo.survivalPct}% chance) to your next pick.`
      : "";
  return `#${rankIndex + 1} on our board: ${player.name} (${player.position} - ${player.proTeam}, Bye W${player.byeWeek || "?"}). ${topDriver.text}${snipePhrase}`;
}

/**
 * Optional BYOK live Gemini Flash tiebreaker — compares the selected player against the top alternative
 * in ~1-2 seconds using the exact Cousins and Peeps rules & current draft state.
 */
export async function askGeminiTiebreaker({ apiKey, selectedItem, compareItem, round, overallPick, myRoster, upcomingRivals }) {
  if (!apiKey) {
    throw new Error("Please add your Gemini API key in Settings (stored only in your browser).");
  }
  const p1 = selectedItem.player;
  const p2 = compareItem?.player;

  const rosterSummary = myRoster.length
    ? myRoster.map((p) => `${p.name} (${p.position}-${p.proTeam}, Bye W${p.byeWeek})`).join(", ")
    : "Empty (Pick 1)";
  const upcomingStr = upcomingRivals.slice(0, 6).map((u) => `${u.teamName} (Rd${u.round}.${u.pickInRound})`).join(" -> ");

  const prompt = [
    "You are an expert fantasy football draft coach for an 8-team Half-PPR league (Cousins and Peeps: 1QB/2RB/2WR/1TE/1FLEX/1DST/1K, 7 bench, 1 IR, 14-week regular season).",
    "Strategy rules: Hero RB (early/mid) or WR-WR (late), Bimodal Onesie (Tier-1 TE/QB or punt Rd 10+, with Rd 7-9 fallen-elite QB exception), offense-environment tiebreaker (favor top-half offenses in Rds 2-7), steep ADP discounts in Rd 7-14, and light uniform bye-week tiebreaker (stacks exempt themselves but count as 2 core starters).",
    `Current pick: Round ${round}, Overall #${overallPick}.`,
    `My current roster: ${rosterSummary}`,
    `Upcoming rivals before my next turn: ${upcomingStr || "Back-to-back turn!"}`,
    `Candidate A: ${p1.name} (${p1.position}-${p1.proTeam}, Off #${p1.teamOffense?.rank ?? "?"}, Bye W${p1.byeWeek}, ADP ${p1.adpFormatted}, BC Tier ${p1.bcTier ?? "N/A"}, Usage: snaps ${p1.usage?.snapPct ?? "?"}%, rush ${p1.usage?.rushShare ?? "?"}%, tgt ${p1.usage?.targetShare ?? "?"}%, WOPR ${p1.usage?.wopr ?? "?"})`,
    p2
      ? `Candidate B: ${p2.name} (${p2.position}-${p2.proTeam}, Off #${p2.teamOffense?.rank ?? "?"}, Bye W${p2.byeWeek}, ADP ${p2.adpFormatted}, BC Tier ${p2.bcTier ?? "N/A"}, Usage: snaps ${p2.usage?.snapPct ?? "?"}%, rush ${p2.usage?.rushShare ?? "?"}%, tgt ${p2.usage?.targetShare ?? "?"}%, WOPR ${p2.usage?.wopr ?? "?"})`
      : "",
    "Give a crisp, decisive 3-bullet verdict in under 90 words: (1) Who to draft RIGHT NOW, (2) Ceiling/fit rationale, (3) Risk or bye/snipe warning.",
  ].join("\n");

  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 250 },
    }),
  });

  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`Gemini API error (${resp.status}): ${errTxt.slice(0, 140)}`);
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("No response text returned from Gemini.");
  return text.trim();
}

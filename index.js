require("dotenv").config();
const Mustache = require("mustache");
const fs = require("fs");
const path = require("path");
const { Octokit } = require("@octokit/rest");

const githubUsername = process.env.GH_USERNAME || "miezlearning";
const authToken = process.env.GH_ACCESS_TOKEN || process.env.GITHUB_TOKEN || undefined;

const ASSETS_DIR = path.join(__dirname, "assets");
const TEMPLATE_PATH = path.join(__dirname, "main.mustache");
const README_PATH = path.join(__dirname, "README.md");

const HIDE_LIVE_REPOS = new Set(["cheat-ais"]);

const THEMES = {
  light: {
    surface: "#ffffff",
    subtle: "#f7f7f7",
    primary: "#18181b",
    muted: "#5c5c64",
    border: "#e4e4e7",
    marker: "#7a1b0c",
    markerInk: "#faf8f5",
    segments: ["#4e86d6", "#27272a", "#52525b", "#71717a", "#a1a1aa", "#d4d4d8"],
  },
  dark: {
    surface: "#101012",
    subtle: "#1b1b1f",
    primary: "#f4f4f5",
    muted: "#a1a1aa",
    border: "#27272c",
    marker: "#7a1b0c",
    markerInk: "#faf8f5",
    segments: ["#4e86d6", "#e4e4e7", "#a1a1aa", "#71717a", "#52525b", "#3f3f46"],
  },
};

const SANS_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO_STACK =
  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

const octokit = new Octokit({
  auth: authToken,
  userAgent: "miezlearning-profile-updater/3.1.0",
  baseUrl: "https://api.github.com",
  log: {
    warn: console.warn,
    error: console.error,
  },
});

function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncate(text, maxLen) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function toHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatShortDate(dateInput) {
  if (!dateInput) return "N/A";
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "N/A";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatCount(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return "N/A";
  }
  return Number(value).toLocaleString("en-US");
}

async function fetchRepositories(username) {
  const repos = [];
  let page = 1;

  while (true) {
    try {
      const response = await octokit.rest.repos.listForUser({
        username,
        per_page: 100,
        page,
        type: "owner",
        sort: "pushed",
      });

      if (!response.data || response.data.length === 0) break;
      repos.push(...response.data);
      if (response.data.length < 100) break;
      page++;
    } catch (err) {
      console.error(`Error fetching repos page ${page}:`, err.message);
      if (page === 1) throw err;
      break;
    }
  }

  return repos;
}

async function fetchCommitCounts(username) {
  let totalCommits = null;
  let totalCommitsInPastYear = null;

  try {
    const totalResult = await octokit.rest.search.commits({
      q: `author:${username}`,
    });
    totalCommits = totalResult.data.total_count;
  } catch (err) {
    console.warn("Could not fetch total commits via search API:", err.message);
  }

  try {
    const oneYearAgo = new Date();
    oneYearAgo.setUTCFullYear(oneYearAgo.getUTCFullYear() - 1);
    const cutoffDateStr = oneYearAgo.toISOString().split("T")[0];

    const pastYearResult = await octokit.rest.search.commits({
      q: `author:${username} committer-date:>${cutoffDateStr}`,
    });
    totalCommitsInPastYear = pastYearResult.data.total_count;
  } catch (err) {
    console.warn("Could not fetch past year commits via search API:", err.message);
  }

  return { totalCommits, totalCommitsInPastYear };
}

function getLiveUrl(repo) {
  const repoNameLower = String(repo.name || "").toLowerCase();
  if (HIDE_LIVE_REPOS.has(repoNameLower)) return null;
  return toHttpUrl(repo.homepage);
}

function analyzeRepositories(repos, username) {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const profileRepoLower = username.toLowerCase();

  const totalRepos = repos.length;
  const forkedRepos = repos.filter((r) => Boolean(r.fork)).length;
  const archivedRepos = repos.filter((r) => Boolean(r.archived)).length;
  const originalReposList = repos
    .filter((r) => !r.fork && !r.archived)
    .sort((a, b) => new Date(b.pushed_at || 0) - new Date(a.pushed_at || 0));

  const originalRepos = originalReposList.length;
  const totalStars = repos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0);

  let activeLast30Days = 0;
  let activeLast90Days = 0;
  let activeLastYear = 0;
  let liveProjectsCount = 0;

  const languageCounts = new Map();

  for (const repo of originalReposList) {
    if (repo.pushed_at) {
      const ageDays = (now - new Date(repo.pushed_at).getTime()) / dayMs;
      if (ageDays <= 30) activeLast30Days++;
      if (ageDays <= 90) activeLast90Days++;
      if (ageDays <= 365) activeLastYear++;
    }

    if (getLiveUrl(repo)) {
      liveProjectsCount++;
    }

    if (repo.language) {
      languageCounts.set(repo.language, (languageCounts.get(repo.language) || 0) + 1);
    }
  }

  const sortedLanguages = Array.from(languageCounts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const typedRepoCount = sortedLanguages.reduce((sum, item) => sum + item.count, 0);

  let languages = [];
  if (sortedLanguages.length > 5) {
    const topFive = sortedLanguages.slice(0, 5);
    const otherCount = sortedLanguages.slice(5).reduce((sum, item) => sum + item.count, 0);
    languages = [...topFive, { name: "Other", count: otherCount }];
  } else {
    languages = sortedLanguages;
  }

  languages = languages.map((item) => ({
    ...item,
    pct: typedRepoCount > 0 ? Math.round((item.count / typedRepoCount) * 100) : 0,
    ratio: typedRepoCount > 0 ? item.count / typedRepoCount : 0,
  }));

  const topLanguagesSummary =
    sortedLanguages
      .slice(0, 3)
      .map((item) => item.name)
      .join(", ") || "N/A";

  const nonProfileOriginal = originalReposList.filter(
    (r) => String(r.name || "").toLowerCase() !== profileRepoLower
  );

  const latestRepoCandidate = nonProfileOriginal[0];
  const latestRepo = latestRepoCandidate
    ? {
        name: latestRepoCandidate.name,
        pushedShort: formatShortDate(latestRepoCandidate.pushed_at),
      }
    : {
        name: "N/A",
        pushedShort: "N/A",
      };

  const topStarredCandidate = [...nonProfileOriginal].sort(
    (a, b) =>
      (b.stargazers_count || 0) - (a.stargazers_count || 0) ||
      new Date(b.pushed_at || 0) - new Date(a.pushed_at || 0)
  )[0];

  const topStarredRepo = topStarredCandidate
    ? {
        name: topStarredCandidate.name,
        stars: topStarredCandidate.stargazers_count || 0,
        starsLabel: formatCount(topStarredCandidate.stargazers_count || 0),
      }
    : {
        name: "N/A",
        stars: 0,
        starsLabel: "0",
      };

  return {
    totalRepos,
    originalRepos,
    forkedRepos,
    archivedRepos,
    totalStars,
    activeLast30Days,
    activeLast90Days,
    activeLastYear,
    liveProjectsCount,
    typedRepoCount,
    languages,
    topLanguagesSummary,
    latestRepo,
    topStarredRepo,
  };
}

function buildAnalysisSvg(themeKey, analysis, commitCounts, updatedDate) {
  const t = THEMES[themeKey];

  const titleText = "Repository Analysis";
  const titleX = 36;
  const titleY = 38;
  const titleTextLength = 166;

  // Signature Aris Porto partial stabilo swipe on the trailing "sis" of "Analysis".
  const markerX = 176;
  const markerY = 21;
  const markerWidth = 28;
  const markerHeight = 22;
  const markerCx = markerX + markerWidth / 2;
  const markerCy = markerY + markerHeight / 2;
  const markerTransform = `rotate(-1.2 ${markerCx} ${markerCy})`;
  const titleClipId = `analysis-marker-clip-${themeKey}`;

  const barX = 36;
  const barY = 188;
  const barW = 374;
  const barH = 9;
  const barGap = 2;
  const barClipId = `lang-bar-clip-${themeKey}`;

  const kpis = [
    {
      x: 36,
      label: "ORIGINAL REPOS",
      value: formatCount(analysis.originalRepos),
      sub: `of ${formatCount(analysis.totalRepos)} public`,
    },
    {
      x: 238,
      label: "TOTAL STARS",
      value: formatCount(analysis.totalStars),
      sub: "across public repos",
    },
    {
      x: 420,
      label: "COMMITS",
      value: formatCount(commitCounts.totalCommits),
      sub:
        commitCounts.totalCommitsInPastYear === null
          ? "search API unavailable"
          : `${formatCount(commitCounts.totalCommitsInPastYear)} past year`,
    },
    {
      x: 602,
      label: "ACTIVE (90D)",
      value: formatCount(analysis.activeLast90Days),
      sub: `${formatCount(analysis.liveProjectsCount)} live sites`,
    },
  ];

  const kpiSvg = kpis
    .map(
      (kpi) => `
  <text x="${kpi.x}" y="80" font-family="${SANS_STACK}" font-size="10" font-weight="600" letter-spacing="0.08em" fill="${t.muted}">${escapeXml(kpi.label)}</text>
  <text x="${kpi.x}" y="110" font-family="${SANS_STACK}" font-size="26" font-weight="700" fill="${t.primary}">${escapeXml(kpi.value)}</text>
  <text x="${kpi.x}" y="128" font-family="${SANS_STACK}" font-size="11" fill="${t.muted}">${escapeXml(kpi.sub)}</text>`
    )
    .join("");

  let barSegmentsSvg = "";
  if (analysis.languages.length > 0) {
    const totalGap = Math.max(0, analysis.languages.length - 1) * barGap;
    const usableW = Math.max(0, barW - totalGap);
    let cursorX = barX;

    barSegmentsSvg = analysis.languages
      .map((lang, idx) => {
        const isLast = idx === analysis.languages.length - 1;
        const segW = isLast
          ? Math.max(0, barX + barW - cursorX)
          : Math.max(2, Math.round(lang.ratio * usableW * 100) / 100);
        const color = t.segments[idx % t.segments.length];
        const rect = `    <rect x="${cursorX.toFixed(2)}" y="${barY}" width="${segW.toFixed(2)}" height="${barH}" fill="${color}" />`;
        cursorX += segW + barGap;
        return rect;
      })
      .join("\n");
  } else {
    barSegmentsSvg = `    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" fill="${t.subtle}" />`;
  }

  const legendSvg = analysis.languages
    .slice(0, 6)
    .map((lang, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const colX = col === 0 ? 36 : 232;
      const valX = col === 0 ? 212 : 410;
      const rowY = 222 + row * 26;
      const color = t.segments[idx % t.segments.length];
      const name = truncate(lang.name, 18);
      const countText = `${lang.count} (${lang.pct}%)`;

      return `
  <rect x="${colX}" y="${rowY - 8}" width="8" height="8" rx="2" fill="${color}" />
  <text x="${colX + 14}" y="${rowY}" font-family="${SANS_STACK}" font-size="11.5" font-weight="500" fill="${t.primary}">${escapeXml(name)}</text>
  <text x="${valX}" y="${rowY}" text-anchor="end" font-family="${MONO_STACK}" font-size="11" fill="${t.muted}">${escapeXml(countText)}</text>`;
    })
    .join("");

  const latestPushValue = truncate(
    `${analysis.latestRepo.name} (${analysis.latestRepo.pushedShort})`,
    29
  );
  const topStarredValue = truncate(
    `${analysis.topStarredRepo.name} (${analysis.topStarredRepo.starsLabel} stars)`,
    29
  );
  const activeRatioValue = `${formatCount(analysis.activeLast30Days)} / ${formatCount(analysis.activeLastYear)} repos`;
  const primaryStackValue = truncate(analysis.topLanguagesSummary, 34);

  const snapshotRows = [
    { label: "Latest push", value: latestPushValue, y: 202, ruleY: 214 },
    { label: "Most starred", value: topStarredValue, y: 232, ruleY: 244 },
    { label: "Active 30d / 1y", value: activeRatioValue, y: 262, ruleY: 274 },
    { label: "Primary stack", value: primaryStackValue, y: 292, ruleY: null },
  ];

  const snapshotSvg = snapshotRows
    .map((row) => {
      const rule = row.ruleY
        ? `\n  <line x1="454" y1="${row.ruleY}" x2="764" y2="${row.ruleY}" stroke="${t.border}" stroke-width="1" />`
        : "";
      return `
  <text x="454" y="${row.y}" font-family="${SANS_STACK}" font-size="11.5" fill="${t.muted}">${escapeXml(row.label)}</text>
  <text x="764" y="${row.y}" text-anchor="end" font-family="${SANS_STACK}" font-size="11.5" font-weight="600" fill="${t.primary}">${escapeXml(row.value)}</text>${rule}`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="316" viewBox="0 0 800 316" role="img" aria-labelledby="analysis-title-${themeKey}">
  <title id="analysis-title-${themeKey}">Repository Analysis for ${escapeXml(githubUsername)}</title>
  <defs>
    <clipPath id="${titleClipId}">
      <rect x="${markerX}" y="${markerY}" width="${markerWidth}" height="${markerHeight}" rx="2.5" transform="${markerTransform}" />
    </clipPath>
    <clipPath id="${barClipId}">
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="4.5" />
    </clipPath>
  </defs>

  <rect x="0.5" y="0.5" width="799" height="315" rx="14" fill="${t.surface}" stroke="${t.border}" stroke-width="1" />

  <rect x="${markerX}" y="${markerY}" width="${markerWidth}" height="${markerHeight}" rx="2.5" fill="${t.marker}" transform="${markerTransform}" />
  <text x="${titleX}" y="${titleY}" font-family="${SANS_STACK}" font-size="18" font-weight="800" letter-spacing="-0.02em" textLength="${titleTextLength}" lengthAdjust="spacing" fill="${t.primary}">${escapeXml(titleText)}</text>
  <text x="${titleX}" y="${titleY}" font-family="${SANS_STACK}" font-size="18" font-weight="800" letter-spacing="-0.02em" textLength="${titleTextLength}" lengthAdjust="spacing" fill="${t.markerInk}" clip-path="url(#${titleClipId})">${escapeXml(titleText)}</text>
  <text x="218" y="37" font-family="${SANS_STACK}" font-size="11.5" fill="${t.muted}">미즈 · 기록</text>
  <text x="764" y="37" text-anchor="end" font-family="${MONO_STACK}" font-size="11" fill="${t.muted}">@${escapeXml(githubUsername)}  ·  miez.dev  ·  ${escapeXml(updatedDate)}</text>
  <line x1="36" y1="54" x2="764" y2="54" stroke="${t.border}" stroke-width="1" />

  ${kpiSvg}
  <line x1="218" y1="66" x2="218" y2="132" stroke="${t.border}" stroke-width="1" />
  <line x1="400" y1="66" x2="400" y2="132" stroke="${t.border}" stroke-width="1" />
  <line x1="582" y1="66" x2="582" y2="132" stroke="${t.border}" stroke-width="1" />

  <line x1="36" y1="144" x2="764" y2="144" stroke="${t.border}" stroke-width="1" />
  <line x1="432" y1="158" x2="432" y2="296" stroke="${t.border}" stroke-width="1" />

  <text x="36" y="172" font-family="${SANS_STACK}" font-size="12.5" font-weight="700" fill="${t.primary}">Languages</text>
  <text x="410" y="172" text-anchor="end" font-family="${SANS_STACK}" font-size="11" fill="${t.muted}">${escapeXml(`${formatCount(analysis.typedRepoCount)} typed repos`)}</text>

  <g clip-path="url(#${barClipId})">
${barSegmentsSvg}
  </g>
  ${legendSvg}

  <text x="454" y="172" font-family="${SANS_STACK}" font-size="12.5" font-weight="700" fill="${t.primary}">Snapshot</text>
  <text x="764" y="172" text-anchor="end" font-family="${SANS_STACK}" font-size="11" fill="${t.muted}">original repos</text>
  ${snapshotSvg}
</svg>
`;
}

function writeSvgs(analysis, commitCounts, updatedDate) {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  for (const themeKey of ["light", "dark"]) {
    const analysisPath = path.join(ASSETS_DIR, `analysis-${themeKey}.svg`);
    fs.writeFileSync(
      analysisPath,
      buildAnalysisSvg(themeKey, analysis, commitCounts, updatedDate),
      "utf8"
    );
  }
}

function updateReadme(data) {
  const template = fs.readFileSync(TEMPLATE_PATH, "utf8");
  const output = Mustache.render(template, data);
  fs.writeFileSync(README_PATH, output, "utf8");
  console.log("README.md and assets/analysis-*.svg successfully updated!");
}

async function main() {
  console.log(`Gathering repository analysis for GitHub user: ${githubUsername}...`);

  const repos = await fetchRepositories(githubUsername);
  const analysis = analyzeRepositories(repos, githubUsername);
  const commitCounts = await fetchCommitCounts(githubUsername);
  const updatedDate = formatShortDate(new Date());

  console.log("Analysis summary:", {
    username: githubUsername,
    totalRepos: analysis.totalRepos,
    originalRepos: analysis.originalRepos,
    forkedRepos: analysis.forkedRepos,
    archivedRepos: analysis.archivedRepos,
    totalStars: analysis.totalStars,
    totalCommits: commitCounts.totalCommits,
    totalCommitsInPastYear: commitCounts.totalCommitsInPastYear,
    activeLast30Days: analysis.activeLast30Days,
    activeLast90Days: analysis.activeLast90Days,
    activeLastYear: analysis.activeLastYear,
    liveProjectsCount: analysis.liveProjectsCount,
    topLanguages: analysis.languages.map((l) => `${l.name}:${l.count}`),
    latestRepo: analysis.latestRepo.name,
    topStarredRepo: `${analysis.topStarredRepo.name} (${analysis.topStarredRepo.stars})`,
    updatedDate,
  });

  writeSvgs(analysis, commitCounts, updatedDate);

  const templateData = {
    githubUsername,
    totalStars: formatCount(analysis.totalStars),
    totalRepos: formatCount(analysis.totalRepos),
    totalCommits: formatCount(commitCounts.totalCommits),
    totalCommitsInPastYear: formatCount(commitCounts.totalCommitsInPastYear),
  };

  updateReadme(templateData);
}

main().catch((err) => {
  console.error("Fatal error running updater:", err);
  process.exit(1);
});

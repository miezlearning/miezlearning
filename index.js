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

const FEATURED_OVERLAY = {
  repo: "cheat-ais",
  title: "Cheat AIS",
  summary:
    "A browser script for filling AIS course evaluation questionnaires at Mulawarman University.",
  highlights: [
    "Floating AIS-style panel with drag, minimize, and light or dark themes.",
    "Auto Batch with semester picks, dry-run mode, live log, and a Stop control.",
    "Manual modal tools fill remaining questions without overwriting manual answers.",
  ],
};

const THEMES = {
  light: {
    surface: "#ffffff",
    subtle: "#f7f7f7",
    primary: "#18181b",
    body: "#3f3f46",
    muted: "#5c5c64",
    border: "#e4e4e7",
    accent: "#4e86d6",
    marker: "#7a1b0c",
    markerInk: "#faf8f5",
    segments: ["#4e86d6", "#27272a", "#52525b", "#71717a", "#a1a1aa", "#d4d4d8"],
  },
  dark: {
    surface: "#101012",
    subtle: "#1b1b1f",
    primary: "#f4f4f5",
    body: "#d4d4d8",
    muted: "#a1a1aa",
    border: "#27272c",
    accent: "#4e86d6",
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
  userAgent: "miezlearning-profile-updater/3.0.0",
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

function sanitizeTableText(text, maxLen) {
  const normalized = truncate(text, maxLen)
    .replace(/\u2014/g, ", ")
    .replace(/\|/g, "\\|");
  return normalized || "Public repository.";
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

  const latestRepos = nonProfileOriginal.slice(0, 5).map((repo) => {
    const liveUrl = getLiveUrl(repo);
    const linksCell = liveUrl
      ? `[Repo](${repo.html_url}) · [Live](${liveUrl})`
      : `[Repo](${repo.html_url})`;

    return {
      name: repo.name,
      url: repo.html_url,
      language: repo.language || "Mixed",
      stars: repo.stargazers_count || 0,
      starsLabel: formatCount(repo.stargazers_count || 0),
      pushedShort: formatShortDate(repo.pushed_at),
      description: sanitizeTableText(repo.description, 88),
      liveUrl,
      linksCell,
    };
  });

  const latestRepo = latestRepos[0] || {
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

  const featuredCandidate =
    nonProfileOriginal.find(
      (r) => String(r.name || "").toLowerCase() === FEATURED_OVERLAY.repo
    ) || topStarredCandidate;

  const isCheatAis =
    featuredCandidate &&
    String(featuredCandidate.name || "").toLowerCase() === FEATURED_OVERLAY.repo;

  const featuredRepo = featuredCandidate
    ? {
        title: isCheatAis ? FEATURED_OVERLAY.title : featuredCandidate.name,
        repo: featuredCandidate.name,
        url: featuredCandidate.html_url,
        language: featuredCandidate.language || "Mixed",
        starsLabel: formatCount(featuredCandidate.stargazers_count || 0),
        pushedShort: formatShortDate(featuredCandidate.pushed_at),
        summary: isCheatAis
          ? FEATURED_OVERLAY.summary
          : sanitizeTableText(featuredCandidate.description, 140),
        highlights: isCheatAis ? FEATURED_OVERLAY.highlights : [],
        hasHighlights: isCheatAis,
      }
    : null;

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
    latestRepos,
    latestRepo,
    topStarredRepo,
    featuredRepo,
  };
}

function buildHeroSvg(themeKey) {
  const t = THEMES[themeKey];
  const headline = "From schema to shipped.";
  const headlineX = 40;
  const headlineY = 112;
  const headlineTextLength = 468;

  // Marker swipe intentionally covers only the trailing "ped" slice of "shipped".
  const markerX = 432;
  const markerY = 78;
  const markerWidth = 67;
  const markerHeight = 44;
  const markerCx = markerX + markerWidth / 2;
  const markerCy = markerY + markerHeight / 2;
  const markerTransform = `rotate(-1.2 ${markerCx} ${markerCy})`;
  const clipId = `hero-marker-clip-${themeKey}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="212" viewBox="0 0 840 212" role="img" aria-labelledby="hero-title-${themeKey}">
  <title id="hero-title-${themeKey}">miez: From schema to shipped.</title>
  <defs>
    <clipPath id="${clipId}">
      <rect x="${markerX}" y="${markerY}" width="${markerWidth}" height="${markerHeight}" rx="3" transform="${markerTransform}" />
    </clipPath>
  </defs>

  <rect x="0.5" y="0.5" width="839" height="211" rx="14" fill="${t.surface}" stroke="${t.border}" stroke-width="1" />

  <text x="40" y="38" font-family="${SANS_STACK}" font-size="12.5" font-weight="700" fill="${t.primary}">miez<tspan font-weight="400" fill="${t.muted}">  /  미즈</tspan></text>
  <text x="800" y="38" text-anchor="end" font-family="${SANS_STACK}" font-size="12" fill="${t.muted}">Samarinda, Indonesia  ·  miez.dev</text>
  <line x1="40" y1="54" x2="800" y2="54" stroke="${t.border}" stroke-width="1" />

  <rect x="${markerX}" y="${markerY}" width="${markerWidth}" height="${markerHeight}" rx="3" fill="${t.marker}" transform="${markerTransform}" />
  <text x="${headlineX}" y="${headlineY}" font-family="${SANS_STACK}" font-size="42" font-weight="800" letter-spacing="-0.02em" textLength="${headlineTextLength}" lengthAdjust="spacing" fill="${t.primary}">${escapeXml(headline)}</text>
  <text x="${headlineX}" y="${headlineY}" font-family="${SANS_STACK}" font-size="42" font-weight="800" letter-spacing="-0.02em" textLength="${headlineTextLength}" lengthAdjust="spacing" fill="${t.markerInk}" clip-path="url(#${clipId})">${escapeXml(headline)}</text>

  <text x="40" y="149" font-family="${SANS_STACK}" font-size="14" fill="${t.body}">Muhammad Alif, full-stack developer and photographer. Building web apps that make paper-heavy workflows feel light.</text>
  <line x1="40" y1="172" x2="800" y2="172" stroke="${t.border}" stroke-width="1" />

  <text x="40" y="194" font-family="${SANS_STACK}" font-size="12" fill="${t.muted}">Informatics, Mulawarman University</text>
  <text x="800" y="194" text-anchor="end" font-family="${SANS_STACK}" font-size="12" fill="${t.muted}">Full-Stack Dev  ·  Lab Assistant  ·  Photographer</text>
</svg>
`;
}

function buildAnalysisSvg(themeKey, analysis, commitCounts, updatedDate) {
  const t = THEMES[themeKey];
  const barX = 40;
  const barY = 198;
  const barW = 392;
  const barH = 10;
  const barGap = 2;
  const barClipId = `lang-bar-clip-${themeKey}`;

  const kpis = [
    {
      x: 40,
      label: "ORIGINAL REPOS",
      value: formatCount(analysis.originalRepos),
      sub: `of ${formatCount(analysis.totalRepos)} public`,
    },
    {
      x: 250,
      label: "TOTAL STARS",
      value: formatCount(analysis.totalStars),
      sub: "across public repos",
    },
    {
      x: 440,
      label: "COMMITS",
      value: formatCount(commitCounts.totalCommits),
      sub:
        commitCounts.totalCommitsInPastYear === null
          ? "search API unavailable"
          : `${formatCount(commitCounts.totalCommitsInPastYear)} past year`,
    },
    {
      x: 630,
      label: "ACTIVE (90D)",
      value: formatCount(analysis.activeLast90Days),
      sub: `${formatCount(analysis.liveProjectsCount)} live sites`,
    },
  ];

  const kpiSvg = kpis
    .map(
      (kpi) => `
  <text x="${kpi.x}" y="82" font-family="${SANS_STACK}" font-size="10.5" font-weight="600" letter-spacing="0.08em" fill="${t.muted}">${escapeXml(kpi.label)}</text>
  <text x="${kpi.x}" y="114" font-family="${SANS_STACK}" font-size="28" font-weight="700" fill="${t.primary}">${escapeXml(kpi.value)}</text>
  <text x="${kpi.x}" y="133" font-family="${SANS_STACK}" font-size="11.5" fill="${t.muted}">${escapeXml(kpi.sub)}</text>`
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
      const colX = col === 0 ? 40 : 248;
      const valX = col === 0 ? 222 : 432;
      const rowY = 234 + row * 28;
      const color = t.segments[idx % t.segments.length];
      const name = truncate(lang.name, 18);
      const countText = `${lang.count} (${lang.pct}%)`;

      return `
  <rect x="${colX}" y="${rowY - 8}" width="8" height="8" rx="2" fill="${color}" />
  <text x="${colX + 15}" y="${rowY}" font-family="${SANS_STACK}" font-size="12" font-weight="500" fill="${t.primary}">${escapeXml(name)}</text>
  <text x="${valX}" y="${rowY}" text-anchor="end" font-family="${MONO_STACK}" font-size="11.5" fill="${t.muted}">${escapeXml(countText)}</text>`;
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
    { label: "Latest push", value: latestPushValue, y: 212, ruleY: 224 },
    { label: "Most starred", value: topStarredValue, y: 242, ruleY: 254 },
    { label: "Active 30d / 1y", value: activeRatioValue, y: 272, ruleY: 284 },
    { label: "Primary stack", value: primaryStackValue, y: 302, ruleY: null },
  ];

  const snapshotSvg = snapshotRows
    .map((row) => {
      const rule = row.ruleY
        ? `\n  <line x1="480" y1="${row.ruleY}" x2="800" y2="${row.ruleY}" stroke="${t.border}" stroke-width="1" />`
        : "";
      return `
  <text x="480" y="${row.y}" font-family="${SANS_STACK}" font-size="12" fill="${t.muted}">${escapeXml(row.label)}</text>
  <text x="800" y="${row.y}" text-anchor="end" font-family="${SANS_STACK}" font-size="12" font-weight="600" fill="${t.primary}">${escapeXml(row.value)}</text>${rule}`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="340" viewBox="0 0 840 340" role="img" aria-labelledby="analysis-title-${themeKey}">
  <title id="analysis-title-${themeKey}">Repository analysis for ${escapeXml(githubUsername)}</title>
  <defs>
    <clipPath id="${barClipId}">
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="5" />
    </clipPath>
  </defs>

  <rect x="0.5" y="0.5" width="839" height="339" rx="14" fill="${t.surface}" stroke="${t.border}" stroke-width="1" />

  <text x="40" y="38" font-family="${SANS_STACK}" font-size="15" font-weight="700" fill="${t.primary}">Repository Analysis<tspan dx="8" font-size="12" font-weight="400" fill="${t.muted}">기록</tspan></text>
  <text x="800" y="38" text-anchor="end" font-family="${MONO_STACK}" font-size="11.5" fill="${t.muted}">@${escapeXml(githubUsername)}  ·  Updated ${escapeXml(updatedDate)}</text>
  <line x1="40" y1="54" x2="800" y2="54" stroke="${t.border}" stroke-width="1" />

  ${kpiSvg}
  <line x1="230" y1="68" x2="230" y2="138" stroke="${t.border}" stroke-width="1" />
  <line x1="420" y1="68" x2="420" y2="138" stroke="${t.border}" stroke-width="1" />
  <line x1="610" y1="68" x2="610" y2="138" stroke="${t.border}" stroke-width="1" />

  <line x1="40" y1="152" x2="800" y2="152" stroke="${t.border}" stroke-width="1" />
  <line x1="456" y1="168" x2="456" y2="316" stroke="${t.border}" stroke-width="1" />

  <text x="40" y="182" font-family="${SANS_STACK}" font-size="13" font-weight="700" fill="${t.primary}">Languages</text>
  <text x="432" y="182" text-anchor="end" font-family="${SANS_STACK}" font-size="11.5" fill="${t.muted}">${escapeXml(`${formatCount(analysis.typedRepoCount)} typed repos`)}</text>

  <g clip-path="url(#${barClipId})">
${barSegmentsSvg}
  </g>
  ${legendSvg}

  <text x="480" y="182" font-family="${SANS_STACK}" font-size="13" font-weight="700" fill="${t.primary}">Snapshot</text>
  <text x="800" y="182" text-anchor="end" font-family="${SANS_STACK}" font-size="11.5" fill="${t.muted}">original repos</text>
  ${snapshotSvg}
</svg>
`;
}

function writeSvgs(analysis, commitCounts, updatedDate) {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  for (const themeKey of ["light", "dark"]) {
    const heroPath = path.join(ASSETS_DIR, `hero-${themeKey}.svg`);
    const analysisPath = path.join(ASSETS_DIR, `analysis-${themeKey}.svg`);

    fs.writeFileSync(heroPath, buildHeroSvg(themeKey), "utf8");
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
  console.log("README.md and assets/*.svg successfully updated!");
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
    updatedDate,
    totalRepos: formatCount(analysis.totalRepos),
    originalRepos: formatCount(analysis.originalRepos),
    forkedRepos: formatCount(analysis.forkedRepos),
    archivedRepos: formatCount(analysis.archivedRepos),
    totalStars: formatCount(analysis.totalStars),
    totalCommits: formatCount(commitCounts.totalCommits),
    totalCommitsInPastYear: formatCount(commitCounts.totalCommitsInPastYear),
    activeLast30Days: formatCount(analysis.activeLast30Days),
    activeLast90Days: formatCount(analysis.activeLast90Days),
    activeLastYear: formatCount(analysis.activeLastYear),
    liveProjectsCount: formatCount(analysis.liveProjectsCount),
    topLanguagesSummary: analysis.topLanguagesSummary,
    latestRepos: analysis.latestRepos,
    featuredRepo: analysis.featuredRepo,
  };

  updateReadme(templateData);
}

main().catch((err) => {
  console.error("Fatal error running updater:", err);
  process.exit(1);
});

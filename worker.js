const SPORTS = {
  nba: { name: "NBA", k: 20, home: 55 },
  afl: { name: "AFL", k: 20, home: 55 },
  soccer: { name: "English Premier League", k: 20, home: 55 }
};

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*"
    }
  });
}

function seasonDates(sport, season) {
  const startYear = Number(season.slice(0, 4));
  const endYear = season.includes("-")
    ? (Number(season.split("-")[1]) < 100
        ? 2000 + Number(season.split("-")[1])
        : Number(season.split("-")[1]))
    : startYear;

  if (sport === "afl") {
    return { start: `${startYear}-01-01`, end: `${startYear}-12-31` };
  }

  if (sport === "soccer") {
    return { start: `${startYear}-08-01`, end: `${endYear}-06-30` };
  }

  return { start: `${startYear}-09-01`, end: `${endYear}-06-30` };
}

async function fetchGames(sport, season) {
  const dates = seasonDates(sport, season);
  let games = [];

  if (sport === "afl") {
    const url = `https://api.squiggle.com.au/?q=games;year=${season.slice(0, 4)}`;
    const result = await fetch(url, {
      headers: { "User-Agent": "ATHLENSE sports analytics" }
    });
    if (!result.ok) throw new Error("AFL data source unavailable");
    const data = await result.json();

    games = (data.games || [])
      .filter(g => Number(g.complete) === 100 && g.hscore != null && g.ascore != null)
      .map(g => ({
        id: `afl-${g.id}`,
        date: String(g.date).slice(0, 10),
        home: g.hteam,
        away: g.ateam,
        hs: Number(g.hscore),
        as: Number(g.ascore),
        source: "Squiggle"
      }));
  } else {
    const sportPath = sport === "nba" ? "basketball/nba" : "soccer/eng.1";
    const datesQuery = `${dates.start.replaceAll("-", "")}-${dates.end.replaceAll("-", "")}`;
    const url = `https://site.api.espn.com/apis/site/v2/sports/${sportPath}/scoreboard?dates=${datesQuery}&limit=1000`;
    const result = await fetch(url);
    if (!result.ok) throw new Error("ESPN data source unavailable");
    const data = await result.json();

    games = (data.events || [])
      .filter(event => event.status?.type?.completed)
      .map(event => {
        const competitors = event.competitions?.[0]?.competitors || [];
        const home = competitors.find(c => c.homeAway === "home");
        const away = competitors.find(c => c.homeAway === "away");
        if (!home || !away || home.score == null || away.score == null) return null;
        return {
          id: `${sport}-${event.id}`,
          date: event.date.slice(0, 10),
          home: home.team.displayName,
          away: away.team.displayName,
          hs: Number(home.score),
          as: Number(away.score),
          source: "ESPN"
        };
      }).filter(Boolean);
  }

  return games;
}

async function syncSeason(env, sport, season) {
  const games = await fetchGames(sport, season);
  let saved = 0;

  for (const game of games) {
    await env.DB.prepare(`
      INSERT OR REPLACE INTO games
      (id, sport, season, game_date, event, home_team, away_team,
       home_score, away_score, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      game.id, sport, season, game.date,
      `${game.away} at ${game.home}`,
      game.home, game.away, game.hs, game.as,
      game.source, new Date().toISOString()
    ).run();
    saved++;
  }

  await env.DB.prepare(`
    INSERT OR REPLACE INTO sync_jobs
    (sport, season, synced_at, record_count)
    VALUES (?, ?, ?, ?)
  `).bind(sport, season, new Date().toISOString(), saved).run();

  return saved;
}

async function getHistory(env, sport) {
  const result = await env.DB.prepare(`
    SELECT * FROM games
    WHERE sport = ?
    ORDER BY game_date ASC
    LIMIT 10000
  `).bind(sport).all();

  return result.results || [];
}

function calculateRatings(games) {
  const ratings = {};
  const k = 20;
  const homeAdvantage = 55;

  function expected(a, b) {
    return 1 / (1 + Math.pow(10, (b - a) / 400));
  }

  for (const game of games) {
    const home = game.home_team;
    const away = game.away_team;

    ratings[home] ??= 1500;
    ratings[away] ??= 1500;

    const homeRating = ratings[home] + homeAdvantage;
    const awayRating = ratings[away];

    const expectedHome = expected(homeRating, awayRating);
    const actualHome = Number(game.home_score) > Number(game.away_score) ? 1
      : Number(game.home_score) < Number(game.away_score) ? 0 : 0.5;

    const change = k * (actualHome - expectedHome);
    ratings[home] += change;
    ratings[away] -= change;
  }

  return ratings;
}

async function predict(env, sport, home, away) {
  const games = await getHistory(env, sport);
  if (games.length < 10) {
    throw new Error("Not enough historical games. Sync data first.");
  }

  const ratings = calculateRatings(games);
  const homeRating = (ratings[home] ?? 1500) + 55;
  const awayRating = ratings[away] ?? 1500;

  const probability = 1 / (1 + Math.pow(10, (awayRating - homeRating) / 400));
  const result = {
    sport,
    home,
    away,
    homeProbability: Math.round(probability * 1000) / 10,
    awayProbability: Math.round((1 - probability) * 1000) / 10,
    gamesUsed: games.length,
    model: "ATHLENSE Elo v1",
    note: "Historical-results estimate, not a guarantee."
  };

  await env.DB.prepare(`
    INSERT INTO predictions
    (id, sport, home_team, away_team, home_probability,
     away_probability, games_used, model, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    crypto.randomUUID(), sport, home, away,
    result.homeProbability, result.awayProbability,
    games.length, result.model, new Date().toISOString()
  ).run();

  return result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    try {
      if (path === "/api/health") {
        return response({ status: "online", service: "ATHLENSE API" });
      }

      if (path === "/api/sync" && request.method === "POST") {
        const body = await request.json();
        const sport = String(body.sport || "").toLowerCase();
        const season = String(body.season || "");

        if (!SPORTS[sport]) return response({ error: "Unsupported sport." }, 400);
        if (!/^(20\d{2})(-\d{2}|-20\d{2})?$/.test(season)) {
          return response({ error: "Invalid season." }, 400);
        }

        const count = await syncSeason(env, sport, season);
        return response({ sport, season, recordsSaved: count });
      }

      if (path === "/api/history") {
        const sport = (url.searchParams.get("sport") || "nba").toLowerCase();
        if (!SPORTS[sport]) return response({ error: "Unsupported sport." }, 400);
        const games = await getHistory(env, sport);
        return response({ sport, count: games.length, games });
      }

      if (path === "/api/predict" && request.method === "POST") {
        const body = await request.json();
        const sport = String(body.sport || "").toLowerCase();
        const home = String(body.home || "").trim();
        const away = String(body.away || "").trim();

        if (!SPORTS[sport]) return response({ error: "Unsupported sport." }, 400);
        if (!home || !away || home === away) {
          return response({ error: "Enter two different teams." }, 400);
        }

        return response(await predict(env, sport, home, away));
      }

      if (path === "/api/predictions") {
        const result = await env.DB.prepare(`
          SELECT * FROM predictions ORDER BY created_at DESC LIMIT 50
        `).all();
        return response(result.results || []);
      }

      return response({ error: "Route not found." }, 404);
    } catch (error) {
      return response({ error: error.message || "Server error." }, 500);
    }
  }
};

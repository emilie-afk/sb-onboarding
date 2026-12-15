// GET /api/readonly/v1[/...] — read-only API for the management dashboard's server (contract: netlify/lib/readonly-api.mjs).
//
// Reports the onboarding links and goals this app stores (Blobs store "team-links", keys "<team>_<type>"), read with
// the app's own strongly consistent reader (lib/storage.js). It never edits links or goals, never issues sessions
// and never touches the security store. The read-only credential is treated like the global administrator's read
// access (every team), never its write access. MAINTENANCE_MODE closes this path too.
import appConfig from '../lib/config.js';
import storage from '../lib/storage.js';
import { createReadonlyApi, paginate, unavailable, ApiError } from '../lib/readonly-api.mjs';

const { TEAMS, TEAM_TYPES, LINK_STORE } = appConfig;
export const app = {
  id: 'sb-onboarding', name: 'Onboarding Dashboard', url: 'https://sb-onboarding.netlify.app/',
  notes: ['Links and goals only; passwords, sessions and security records are never returned.'],
};
const LINK_TYPES = [...TEAM_TYPES, 'handbook'];
const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null);
const httpsUrl = (v) => (typeof v === 'string' && /^https:\/\//i.test(v) ? v.slice(0, 2000) : null);
const link = (team, type, year, x) => ({ id: `${team}:${type}:${year ? year + ':' : ''}${s(x?.id, 80)}`, team, type, year: year || null, name: s(x?.name, 200), url: httpsUrl(x?.url) });

async function read(open, team, type) {
  try { return (await storage.readVersioned(open(LINK_STORE), `${team}_${type}`)).data; }
  catch (e) { if (e instanceof appConfig.ConfigError) throw unavailable('Link storage is not configured.'); throw unavailable('Links could not be read.'); }
}
function itemsOf(team, type, data) {
  if (data == null) return [];
  if (type === 'kpi') return typeof data === 'object' && !Array.isArray(data) ? Object.entries(data).flatMap(([year, list]) => (Array.isArray(list) ? list : []).map((x) => link(team, type, year, x))) : [];
  return Array.isArray(data) ? data.map((x) => link(team, type, null, x)) : [];
}
const goalRows = (rows, label) => (Array.isArray(rows) ? rows.map((r) => (label === 'month' ? { month: s(r?.month, 80), goal: s(r?.goal, 200) }
  : { [label]: s(r?.[label], 80), year_goal: s(r?.yearGoal, 200), quarter_goal: s(r?.quarterGoal, 200), monthly_goal: s(r?.monthlyGoal, 200) })) : []);

export function buildHandler(open = (name) => storage.openStore(name, undefined)) {
  const guard = (env) => { if (env.MAINTENANCE_MODE === '1' || env.MAINTENANCE_MODE === 'true') throw new ApiError(503, 'maintenance', 'The app is in maintenance mode.'); };
  return createReadonlyApi({
    app,
    otherSecrets: ['SESSION_SECRET', 'NETLIFY_API_TOKEN', 'PASSWORD_ADMIN', ...TEAMS.flatMap((t) => [`PASSWORD_${t.toUpperCase()}`, `PASSWORD_ADMIN_${t.toUpperCase()}`])],
    datasets: {
      links: {
        optIn: true, // every team's onboarding documents: off until READONLY_API_DATASETS names it (open decision)
        description: 'Onboarding links by team and type (tasks, eos, kpi, handover, tools) plus the global handbook.',
        pollMinutes: 1440, cacheMs: 10 * 60_000,
        query: { params: { team: { values: [...TEAMS, 'global'] }, type: { values: LINK_TYPES } }, page: { default: 200, max: 500 } },
        list: async ({ query, env }) => {
          guard(env);
          const f = query.filters;
          const targets = [];
          for (const team of [...TEAMS, 'global']) for (const type of LINK_TYPES) {
            if ((team === 'global') !== (type === 'handbook')) continue;
            if ((f.team && f.team !== team) || (f.type && f.type !== type)) continue;
            targets.push([team, type]);
          }
          const all = [];
          for (const [team, type] of targets) all.push(...itemsOf(team, type, await read(open, team, type)));
          const { page, pagination } = paginate(all, query);
          return { data: page, pagination, links: { app: app.url } };
        },
      },
      goals: {
        optIn: true, // company goals: off until READONLY_API_DATASETS names it (open decision)
        description: 'Company goals by year (year, quarter, monthly, brand and channel goals) as entered in the app.',
        pollMinutes: 1440, cacheMs: 10 * 60_000,
        query: { params: { year: { re: /^[0-9]{4}$/ } } },
        list: async ({ query, env }) => {
          guard(env);
          const data = await read(open, 'global', 'goals');
          const years = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).filter((y) => !query.filters.year || y === query.filters.year).sort() : [];
          return { data: years.map((y) => ({ id: `goals:${y}`, year: y, year_goal: s(data[y]?.yearGoal, 200), quarter_goal: s(data[y]?.quarterGoal, 200),
            monthly_goals: goalRows(data[y]?.monthlyGoals, 'month'), brand_goals: goalRows(data[y]?.brandGoals, 'brand'), channel_goals: goalRows(data[y]?.channelGoals, 'channel') })) };
        },
      },
    },
  });
}

export const readonlyHandler = buildHandler();
export default async (req) => readonlyHandler(req, process.env);
export const config = { path: ['/api/readonly/v1', '/api/readonly/v1/*'] };

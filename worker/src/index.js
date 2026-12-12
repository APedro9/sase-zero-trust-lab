// SASE lab test Worker
// - Validates the Cloudflare Access JWT (Cf-Access-Jwt-Assertion) on every request
// - Logs every request, allowed or denied, to the D1 table access_events
// - Lets you record test results in the D1 table test_runs
//
// Routes (all require a valid Access JWT):
//   GET  /          -> who you are, as Access sees you
//   GET  /events    -> last 50 access events (?decision=allow|deny, ?limit=N up to 200)
//   GET  /tests     -> last 50 test runs (?component=Access)
//   POST /tests     -> record a test run (JSON body, see README)

import { jwtVerify, createRemoteJWKSet } from "jose";

let jwks; // cached across requests in the same isolate
let jwksDomain;

function getJwks(teamDomain) {
  if (!jwks || jwksDomain !== teamDomain) {
    jwks = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain));
    jwksDomain = teamDomain;
  }
  return jwks;
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function verifyAccess(request, env) {
  if (!env.TEAM_DOMAIN || !env.POLICY_AUD) {
    return { ok: false, present: false, reason: "worker_misconfigured" };
  }
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, present: false, reason: "missing_jwt" };
  try {
    const { payload } = await jwtVerify(token, getJwks(env.TEAM_DOMAIN), {
      issuer: env.TEAM_DOMAIN,
      audience: env.POLICY_AUD,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat"],
      clockTolerance: 30,
    });
    return { ok: true, present: true, payload };
  } catch (err) {
    return { ok: false, present: true, reason: `invalid_jwt:${err.code || err.name}` };
  }
}

function logEvent(env, ctx, request, result) {
  const cf = request.cf || {};
  const url = new URL(request.url);
  const stmt = env.DB.prepare(
    `INSERT INTO access_events
       (user_email, jwt_present, jwt_valid, decision, reason, client_ip, country, colo, asn,
        method, path, user_agent, ray_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    result.payload?.email ?? null,
    result.present ? 1 : 0,
    result.ok ? 1 : 0,
    result.ok ? "allow" : "deny",
    result.reason ?? null,
    request.headers.get("cf-connecting-ip"),
    cf.country ?? null,
    cf.colo ?? null,
    cf.asn ?? null,
    request.method,
    url.pathname,
    (request.headers.get("user-agent") || "").slice(0, 300),
    request.headers.get("cf-ray")
  );
  // Log without delaying the response
  ctx.waitUntil(stmt.run().catch((e) => console.error("D1 log failed", e)));
}

const clampLimit = (v, def = 50) => Math.min(Math.max(parseInt(v || def, 10) || def, 1), 200);

export default {
  async fetch(request, env, ctx) {
    const result = await verifyAccess(request, env);
    logEvent(env, ctx, request, result);

    if (!result.ok) {
      // Don't leak details to the caller; the reason is in D1
      return json({ error: "Access denied" }, 403);
    }

    const url = new URL(request.url);
    const p = result.payload;

    if (url.pathname === "/" && request.method === "GET") {
      const cf = request.cf || {};
      return json({
        message: "You passed Cloudflare Access and the Worker verified your token.",
        email: p.email ?? null,
        identity_type: p.type ?? null,
        country: p.country ?? cf.country ?? null,
        token_issued: p.iat ? new Date(p.iat * 1000).toISOString() : null,
        token_expires: p.exp ? new Date(p.exp * 1000).toISOString() : null,
        edge_colo: cf.colo ?? null,
        client_ip: request.headers.get("cf-connecting-ip"),
      });
    }

    if (url.pathname === "/events" && request.method === "GET") {
      const decision = url.searchParams.get("decision");
      const limit = clampLimit(url.searchParams.get("limit"));
      const q = decision
        ? env.DB.prepare("SELECT * FROM access_events WHERE decision = ? ORDER BY id DESC LIMIT ?").bind(decision, limit)
        : env.DB.prepare("SELECT * FROM access_events ORDER BY id DESC LIMIT ?").bind(limit);
      const { results } = await q.all();
      return json({ count: results.length, events: results });
    }

    if (url.pathname === "/tests" && request.method === "GET") {
      const component = url.searchParams.get("component");
      const limit = clampLimit(url.searchParams.get("limit"));
      const q = component
        ? env.DB.prepare("SELECT * FROM test_runs WHERE component = ? ORDER BY id DESC LIMIT ?").bind(component, limit)
        : env.DB.prepare("SELECT * FROM test_runs ORDER BY id DESC LIMIT ?").bind(limit);
      const { results } = await q.all();
      return json({ count: results.length, tests: results });
    }

    if (url.pathname === "/tests" && request.method === "POST") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Body must be JSON" }, 400);
      }
      const { test_id, component, description, expected, actual, result: outcome, notes } = body;
      if (!test_id || !component || !["pass", "fail", "blocked", "skip"].includes(outcome)) {
        return json({ error: "test_id, component and result (pass|fail|blocked|skip) are required" }, 400);
      }
      const r = await env.DB.prepare(
        `INSERT INTO test_runs (test_id, component, description, expected, actual, result, tester, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(test_id, component, description ?? null, expected ?? null, actual ?? null, outcome, p.email ?? null, notes ?? null).run();
      return json({ saved: true, id: r.meta.last_row_id }, 201);
    }

    return json({ error: "Not found" }, 404);
  },
};

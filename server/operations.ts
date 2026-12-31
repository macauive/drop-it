import type { RequestHandler } from "express";
import type { Database } from "./db.js";

// Never label metrics with an incoming URL, owner, search terms or provider data.
const samples = new Map<
  string,
  { requests: number; totalMs: number; slow: number }
>();
export function record(operation: string, ms: number) {
  const entry = samples.get(operation) ?? { requests: 0, totalMs: 0, slow: 0 };
  entry.requests++;
  entry.totalMs += Math.round(ms);
  if (ms >= 1000) entry.slow++;
  samples.set(operation, entry);
}
export const observeRequests: RequestHandler = (req, res, next) => {
  const start = performance.now();
  res.once("finish", () => {
    const route = req.route?.path;
    const bucket = req.path.startsWith("/assets/")
      ? "asset"
      : typeof route === "string"
        ? route
        : Array.isArray(route)
          ? "public-page"
          : "unmatched";
    const mode =
      bucket === "/api/search" ? (res.locals.searchMetric ?? "unknown") : "";
    record(
      [
        req.method === "GET" ? "read" : "other",
        bucket,
        mode,
        res.statusCode,
      ].join(" "),
      performance.now() - start,
    );
  });
  next();
};
export async function reportOperations(db: Database) {
  const result =
    await db.query(`SELECT count(*)::int AS jobs,coalesce(max(extract(epoch from now()-requested_at)),0)::bigint AS oldest_seconds,
 (SELECT coalesce(sum(octet_length(bytes)::bigint),0) FROM attachments) AS file_bytes,
 (SELECT count(*) FROM items WHERE trashed_at<=now()-interval '7 days') AS cleanup_pending,
 pg_database_size(current_database()) AS database_bytes FROM search_index_jobs`);
  console.info("Drop It operations", {
    ...(result.rows[0] as object),
    requests: Object.fromEntries(samples),
  });
  samples.clear();
}

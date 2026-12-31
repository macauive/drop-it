// Local Unix socket only. Disposable multi-owner test with no external providers.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrate } from "../server/db.js";
import { Library } from "../server/library.js";
import { Portability } from "../server/portability.js";
import { postgresFixture } from "./postgres-fixture.js";

import { reportOperations } from "../server/operations.js";

const cluster = await postgresFixture();
try {
  const db = await cluster.create("scale");
  await migrate(db);
  const library = new Library(db);
  const archives = new Portability(db);
  try {
    for (const count of [100, 1000, 10000]) {
      const owner = randomUUID(),
        other = randomUUID();
      await db.query(
        "INSERT INTO users(id,singleton,password_hash) VALUES($1,NULL,'synthetic-unusable-hash'),($2,NULL,'synthetic-unusable-hash')",
        [owner, other],
      );
      await library.save(other, {
        requestId: randomUUID(),
        title: "FOREIGN_PRIVATE_MARKER",
        source: { originalText: "Other owner" },
      });
      await db.query(
        `INSERT INTO sources(id,owner,original_text,url,fingerprint,normalized_url)
        SELECT gen_random_uuid(),$1,'Synthetic source '||n||repeat(' Sample passage.',40),'https://example.org/'||n,md5(n::text),'https://example.org/'||n
        FROM generate_series(1,$2::integer) AS n`,
        [owner, count],
      );
      await db.query(
        `INSERT INTO items(id,owner,source_id,title,summary,category,tags,notes)
        SELECT gen_random_uuid(),owner,id,'Sample '||url,'','Research',ARRAY[]::text[],''
        FROM sources WHERE owner=$1`,
        [owner],
      );
      const target = randomUUID();
      await db.query(
        "INSERT INTO users(id,singleton,password_hash) VALUES($1,NULL,'synthetic-unusable-hash')",
        [target],
      );
      const lines: Buffer[] = [];
      await archives.export(owner, async (line) => {
        lines.push(Buffer.from(line));
      });
      const start = performance.now();
      const preview = await archives.preview(
        target,
        (async function* () {
          yield* lines;
        })(),
        "ndjson",
      );
      assert.equal(preview.items, count);
      const ready = performance.now();
      const request = {
        previewId: preview.previewId,
        requestId: preview.requestId,
        confirm: true as const,
      };
      const [result, upload] = await Promise.all([
        archives.apply(target, request),
        library.upload(
          other,
          Buffer.from("Independent owner upload"),
          "text/plain",
          "fixture.txt",
        ),
      ]);
      const end = performance.now();
      assert.ok(upload.attachmentId);
      assert.equal(result.imported, count);
      assert.equal((await archives.apply(target, request)).replayed, true);
      const page = await library.search(target, { mode: "keyword" });
      assert.equal(page.total, count);
      assert.equal(
        (
          await library.search(target, {
            mode: "keyword",
            query: "FOREIGN_PRIVATE_MARKER",
          })
        ).total,
        0,
      );
      assert.equal((await library.search(other, { mode: "keyword" })).total, 1);
      console.info("PASS PostgreSQL import with unrelated upload", {
        count,
        previewMs: Math.round(ready - start),
        applyMs: Math.round(end - ready),
      });
    }
    await reportOperations(db);
  } finally {
    await archives.close();
  }
} finally {
  await cluster.close();
}

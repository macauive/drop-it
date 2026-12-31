import type { Express } from "express";
import { z } from "zod";
import type { Library } from "./library.js";
import type { Onboarding } from "./onboarding.js";
import { AppError } from "./errors.js";
import { thumbnail } from "./thumbnails.js";
import { searchSchema, idSchema } from "../shared/schema.js";

// Mounted only after authentication, origin checks and API admission.
export function addLibraryRoutes(
  app: Express,
  library: Library,
  onboarding: Onboarding,
) {
  app.get("/api/sources/:id/file", async (req, res) => {
    const file = await library.file(
      res.locals.owner,
      idSchema.parse(req.params.id),
    );
    res
      .attachment(file.filename)
      .type(file.mime)
      .set("Content-Security-Policy", "sandbox")
      .send(file.bytes);
  });
  app.get("/api/sources/:id/image", async (req, res) => {
    const image = await library.image(
      res.locals.owner,
      idSchema.parse(req.params.id),
    );
    res.type(image.mime).send(image.bytes);
  });
  app.get("/api/sources/:id/thumbnail", async (req, res) => {
    const { size } = z
      .object({ size: z.enum(["grid"]).optional() })
      .strict()
      .parse(req.query);
    const id = idSchema.parse(req.params.id);
    res.type("image/webp").send(
      await thumbnail(async () => {
        if (res.destroyed) throw new AppError(400, "CLOSED", "Preview closed.");
        return (await library.image(res.locals.owner, id)).bytes;
      }, size),
    );
  });
  app.get("/api/tags", async (req, res) => {
    const { view } = searchSchema
      .pick({ view: true })
      .strict()
      .parse(req.query);
    res.json(await library.suggestedTags(res.locals.owner, view));
  });
  app.post("/api/search", async (req, res) => {
    const input = searchSchema.parse(req.body);
    const result = await library.search(res.locals.owner, input);
    res.locals.searchMetric =
      result.searchNotice && result.mode === "keyword"
        ? "fallback"
        : result.mode;
    if (input.query?.trim() && result.items.some((item) => !item.trashedAt))
      await onboarding.found(res.locals.owner);
    res.json(result);
  });
  app.post("/api/draft", async (req, res) => {
    const controller = new AbortController();
    const stop = () => {
      if (!res.writableFinished) controller.abort();
    };
    res.once("close", stop);
    try {
      const result = await library.draft(
        res.locals.owner,
        req.body,
        controller.signal,
      );
      if (!controller.signal.aborted) res.json(result);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      res.off("close", stop);
    }
  });
  app.post("/api/items", async (req, res) =>
    res.status(201).json(await library.save(res.locals.owner, req.body)),
  );
  app.get("/api/items/:id", async (req, res) =>
    res.json(
      await library.get(res.locals.owner, idSchema.parse(req.params.id)),
    ),
  );
  app.patch("/api/items/:id", async (req, res) => {
    if (!req.body || typeof req.body !== "object" || "id" in req.body)
      throw new AppError(400, "INVALID_REQUEST", "Invalid update.");
    res.json(
      await library.update(res.locals.owner, {
        ...req.body,
        id: idSchema.parse(req.params.id),
      }),
    );
  });
  app.delete("/api/items/:id", async (req, res) => {
    const body = z
      .object({ revision: z.number().int().positive() })
      .strict()
      .parse(req.body);
    res.json(
      await library.delete(res.locals.owner, {
        ...body,
        id: idSchema.parse(req.params.id),
      }),
    );
  });
  app.post("/api/items/:id/restore", async (req, res) => {
    const body = z
      .object({ revision: z.number().int().positive() })
      .strict()
      .parse(req.body);
    res.json(
      await library.restore(res.locals.owner, {
        ...body,
        id: idSchema.parse(req.params.id),
      }),
    );
  });
}
